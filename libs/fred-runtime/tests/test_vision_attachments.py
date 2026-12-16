# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
import asyncio
import json
from contextlib import contextmanager
from types import SimpleNamespace
from typing import cast
from unittest.mock import AsyncMock
from uuid import UUID

import httpx
import httpx2
import pytest
from fred_core.documents.selection import DocumentScope
from fred_runtime.common.kf_document_client import RawContentBlob
from fred_runtime.common.vision import TurnImages
from fred_runtime.graph.node_context import _stream_images
from fred_runtime.model_routing.turn import TurnAuthority
from fred_runtime.react.middleware.vision import VisionMiddleware
from fred_runtime.runtime_support.authority import AuthorityLostError
from fred_runtime.runtime_support.llm_diagnostics import MODEL_ID_METADATA
from fred_runtime.runtime_support.run_scope import RunScope
from fred_runtime.runtime_support.trace_payloads import serialize_messages
from fred_sdk.contracts.context import RuntimeContext
from fred_sdk.contracts.weaver import WeaverRuntimeBinding
from langchain.agents.middleware import ModelRequest, ModelResponse
from langchain_core.language_models.fake_chat_models import FakeListChatModel
from langchain_core.messages import (
    AIMessage,
    AIMessageChunk,
    AnyMessage,
    BaseMessage,
    HumanMessage,
)
from langchain_core.runnables import RunnableConfig
from openai import BadRequestError
from weaver_fixtures import resolved_binding

PIXELS = b"private image bytes"


@contextmanager
def turn(
    *,
    submitted=(0,),
    historical=(),
    selected=(),
    enabled=True,
    general=False,
    vision=True,
):
    data = resolved_binding().model_dump(mode="json")
    data["conversation_id"] = str(UUID(int=20))
    data["attachments"] = [
        dict(
            document_id=str(UUID(int=100 + i)),
            content_id=str(UUID(int=200 + i)),
            name=f"image-{i}.png",
            mime="image/png",
        )
        for i in range(7)
    ]
    data["models"]["offers"][0]["metadata"]["vision"] = vision
    binding = WeaverRuntimeBinding.model_validate(data)
    authority = TurnAuthority(binding, None)
    context = RuntimeContext(
        user_id=binding.subject_id,
        session_id=binding.conversation_id,
        space_id=str(binding.space.id),
        agent_instance_id=str(binding.agent.instance_id),
        selected_document_uids=[str(UUID(int=100 + i)) for i in selected] or None,
        search_rag_scope="general_only" if general else "hybrid",
    )
    model = FakeListChatModel(
        responses=["ok"],
        metadata={
            MODEL_ID_METADATA: json.dumps(
                binding.inference.selection.key.identity, separators=(",", ":")
            )
        },
    )
    fetch = AsyncMock(
        return_value=RawContentBlob(PIXELS, "image/png", "image.png", len(PIXELS))
    )
    with RunScope.open() as scope:
        scope.turn_authority = authority
        authority.start(scope)
        authority.select_attachments([str(UUID(int=100 + i)) for i in submitted])
        authority.historical_attachment_ids.update(
            str(UUID(int=100 + i)) for i in historical
        )
        authority.bind_documents(context, DocumentScope(), attachments_enabled=enabled)
        authority.images = TurnImages(authority, context, fetch)
        yield authority, model, fetch
        authority.close()


def count_images(messages):
    return sum(
        isinstance(block, dict) and block.get("type") == "image_url"
        for message in messages
        if isinstance(message.content, list)
        for block in message.content
    )


@pytest.mark.asyncio
async def test_five_images_are_reused_every_call_without_mutating_history_or_trace():
    with turn(submitted=range(7)) as (authority, model, fetch):
        messages: list[BaseMessage] = [HumanMessage(content="compare")]
        images = cast(TurnImages, authority.images)
        for _ in range(3):
            effective = await images.messages(messages, model, images.automatic)
            assert count_images(effective) == 5
            assert "base64" not in json.dumps(serialize_messages(effective))
        assert fetch.await_count == 5
        assert messages[0].content == "compare"
        assert len(messages) == 1
    assert authority.images is None


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "options", [dict(submitted=()), dict(enabled=False), dict(general=True)]
)
async def test_drafts_or_disabled_sources_never_supply_pixels(options):
    with turn(**options) as (authority, model, fetch):
        images = cast(TurnImages, authority.images)
        assert (
            count_images(
                await images.messages(
                    [HumanMessage(content="q")], model, images.automatic
                )
            )
            == 0
        )
        fetch.assert_not_awaited()
        with pytest.raises(AuthorityLostError):
            await images.load(str(UUID(int=106)))


@pytest.mark.asyncio
async def test_historical_read_is_explicit_and_child_only_sees_its_tool_result():
    with turn(submitted=(), historical=(1,)) as (authority, model, fetch):
        images = cast(TurnImages, authority.images)
        middleware = VisionMiddleware(automatic=False)
        assert images.automatic == ()
        result = await middleware.tools[0].ainvoke(
            {
                "type": "tool_call",
                "id": "child-read",
                "name": "read_image",
                "args": {"document_uid": str(UUID(int=101))},
            }
        )
        assert "base64" not in result.model_dump_json()
        assert images.requested([result], automatic=False) == (str(UUID(int=101)),)
        assert images.requested([HumanMessage(content="parent")], automatic=True) == ()
        assert (
            count_images(
                await images.messages(
                    [result], model, images.requested([result], automatic=False)
                )
            )
            == 1
        )
        fetch.assert_awaited_once()


@pytest.mark.asyncio
async def test_explicit_old_selection_and_unsupported_model_honest_fallback():
    with turn(submitted=(), selected=(2,), vision=False) as (authority, model, fetch):
        images = cast(TurnImages, authority.images)
        result = await images.messages(
            [HumanMessage(content="q")], model, images.automatic
        )
        assert count_images(result) == 0
        assert "unavailable" in result[-1].text
        fetch.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize("status", [401, 403])
async def test_authorization_failure_does_not_fall_back(status):
    with turn() as (authority, model, fetch):
        response = httpx.Response(
            status, request=httpx.Request("GET", "https://kf.invalid")
        )
        fetch.side_effect = httpx.HTTPStatusError(
            "denied", request=response.request, response=response
        )
        with pytest.raises(AuthorityLostError):
            await cast(TurnImages, authority.images).messages(
                [HumanMessage(content="q")],
                model,
                cast(TurnImages, authority.images).automatic,
            )


@pytest.mark.asyncio
async def test_failed_initial_read_cancels_pending_siblings():
    with turn(submitted=(0, 1)) as (authority, model, fetch):
        cancelled = asyncio.Event()

        async def read(uid):
            if uid.endswith("64"):
                await asyncio.sleep(0)
                raise AuthorityLostError()
            try:
                await asyncio.Event().wait()
            finally:
                cancelled.set()

        fetch.side_effect = read
        with pytest.raises(AuthorityLostError):
            await cast(TurnImages, authority.images).prepare(
                cast(TurnImages, authority.images).automatic
            )
        assert cancelled.is_set()


def refusal():
    response = httpx2.Response(
        400, request=httpx2.Request("POST", "https://model.invalid")
    )
    return BadRequestError(
        "image format refused",
        response=response,
        body={"message": "image format refused"},
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("emitted", [False, True])
async def test_stream_retries_only_before_first_chunk(emitted):
    calls = []

    async def stream(messages, config=None):
        calls.append(messages)
        if len(calls) == 1:
            if emitted:
                yield AIMessageChunk(content="partial")
            raise refusal()
        yield AIMessageChunk(content="fallback")

    model = SimpleNamespace(astream=stream)
    iterator = _stream_images(
        model,
        [HumanMessage(content="original")],
        fallback=AsyncMock(return_value=[HumanMessage(content="fallback")]),
        has_images=True,
        config=None,
    )
    if emitted:
        with pytest.raises(BadRequestError):
            _ = [item async for item in iterator]
        assert len(calls) == 1
    else:
        assert [item.content async for item in iterator] == ["fallback"]
        assert len(calls) == 2


@pytest.mark.asyncio
async def test_middleware_model_request_keeps_pixels_out_of_state():
    with turn() as (authority, model, fetch):
        middleware = VisionMiddleware()
        messages: list[AnyMessage] = [HumanMessage(content="q")]
        calls = []

        async def handler(request):
            calls.append(request.messages)
            return ModelResponse(result=[AIMessage(content="ok")])

        request = ModelRequest(
            model=model,
            messages=messages,
            tools=[],
            state={"messages": messages},
            runtime=None,
        )
        await middleware.awrap_model_call(request, handler)
        await middleware.awrap_model_call(request, handler)
        assert all(count_images(call) == 1 for call in calls)
        assert count_images(request.state["messages"]) == 0


@pytest.mark.asyncio
async def test_missing_preview_and_budget_preserve_honest_text_fallback():
    with turn() as (authority, model, fetch):
        images = cast(TurnImages, authority.images)
        fetch.side_effect = ValueError("bad preview")
        effective = await images.messages(
            [HumanMessage(content="q")], model, images.automatic
        )
        assert count_images(effective) == 0
        assert "unavailable" in effective[-1].text
    with turn() as (authority, model, fetch):
        images = cast(TurnImages, authority.images)
        effective = await images.messages(
            [HumanMessage(content="q")], model, images.automatic, max_chars=500
        )
        assert count_images(effective) == 0
        assert "unavailable" in effective[-1].text


@pytest.mark.asyncio
async def test_cancellation_stays_cancellation_and_stops_preview_reads():
    with turn(submitted=(0, 1)) as (authority, model, fetch):
        images = cast(TurnImages, authority.images)
        started = asyncio.Event()
        stopped = []

        async def read(uid):
            started.set()
            try:
                await asyncio.Event().wait()
            finally:
                stopped.append(uid)

        fetch.side_effect = read
        task = asyncio.create_task(images.prepare(images.automatic))
        await started.wait()
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        assert len(stopped) == 2


@pytest.mark.asyncio
async def test_read_image_displaces_one_automatic_image_without_exceeding_five():
    with turn(submitted=range(5), historical=(5,)) as (authority, model, fetch):
        images = cast(TurnImages, authority.images)
        middleware = VisionMiddleware()
        result = await middleware.tools[0].ainvoke(
            {
                "type": "tool_call",
                "id": "read-sixth",
                "name": "read_image",
                "args": {"document_uid": str(UUID(int=105))},
            }
        )
        selected = images.requested([result], automatic=True)
        assert len(selected) == 5
        assert selected[0] == str(UUID(int=105))
        effective = await images.messages([result], model, selected)
        assert count_images(effective) == 5


@pytest.mark.asyncio
async def test_admission_deduplicates_server_records_and_rejects_foreign_ids():
    with turn() as (authority, model, fetch):
        uid = str(UUID(int=100))
        authority.select_attachments([uid, uid])
        assert len(authority.attachments) == 1
        assert authority.attachments[0].name == "image-0.png"
        with pytest.raises(ValueError):
            authority.select_attachments([str(UUID(int=999))])


@pytest.mark.asyncio
@pytest.mark.parametrize("structured", [False, True])
@pytest.mark.parametrize("selection", ["none", "turn", "explicit"])
async def test_graph_calls_use_only_requested_images(structured, selection):
    from fred_runtime.graph.node_context import NodeContext
    from fred_sdk.contracts.context import (
        BoundRuntimeContext,
        PortableContext,
        PortableEnvironment,
    )
    from fred_sdk.contracts.runtime import RuntimeServices
    from langchain_core.runnables import RunnableLambda
    from pydantic import BaseModel, Field

    class Answer(BaseModel):
        answer: str

    class RecordingModel(FakeListChatModel):
        calls: list = Field(default_factory=list)

        async def astream(self, input, config=None, **kwargs):
            self.calls.append(input)
            yield AIMessageChunk(content="ok")

        def with_structured_output(self, schema, **kwargs):
            async def invoke(messages):
                self.calls.append(messages)
                return {
                    "raw": AIMessage(content="ok"),
                    "parsed": Answer(answer="ok"),
                    "parsing_error": None,
                }

            return RunnableLambda(invoke)

    with turn(submitted=(0,), historical=(1,)) as (authority, base, fetch):
        model = RecordingModel(responses=["ok"], metadata=base.metadata)
        images = cast(TurnImages, authority.images)
        context = images.context
        events = []
        binding = BoundRuntimeContext(
            runtime_context=context,
            portable_context=PortableContext(
                request_id="r",
                correlation_id="c",
                actor="person",
                tenant="t",
                environment=PortableEnvironment.DEV,
                user_id=context.user_id,
                session_id=context.session_id,
                space_id=context.space_id,
                agent_id="template",
                baggage={"agent_instance_id": str(authority.binding.agent.instance_id)},
            ),
        )
        node = NodeContext(
            binding=binding,
            services=RuntimeServices(),
            model=model,
            graph_agent_id="template",
            node_id="node",
            allowed_tool_refs=frozenset(),
            runtime_tools={},
            tuning_values={},
            sink=events.append,
        )
        kwargs = {
            "include_turn_images": selection == "turn",
            "image_document_uids": (str(UUID(int=101)),)
            if selection == "explicit"
            else (),
        }
        messages: list[BaseMessage] = [HumanMessage(content="q")]
        if structured:
            result = await node.invoke_structured_model(Answer, messages, **kwargs)
            assert isinstance(result, Answer) and result.answer == "ok"
        else:
            await node.invoke_model(messages, **kwargs)
            assert any(event.kind == "assistant_delta" for event in events)
        assert count_images(model.calls[0]) == (0 if selection == "none" else 1)
        assert count_images(messages) == 0


@pytest.mark.asyncio
async def test_real_agent_loop_preserves_refs_and_next_turn_rehydrates_without_pixels():
    from langchain.agents import create_agent
    from langgraph.checkpoint.memory import InMemorySaver
    from test_react_middleware_frame import ScriptedModel

    saver = InMemorySaver()
    config: RunnableConfig = {"configurable": {"thread_id": "vision-turns"}}
    with turn(submitted=(0,), historical=(1,)) as (authority, base, fetch):
        model = ScriptedModel(
            metadata=base.metadata,
            script=[
                AIMessage(
                    content="",
                    tool_calls=[
                        {
                            "id": "open-old",
                            "name": "read_image",
                            "args": {"document_uid": str(UUID(int=101))},
                        }
                    ],
                ),
                AIMessage(content="seen"),
            ],
        )
        agent = create_agent(
            model=model, middleware=[VisionMiddleware()], checkpointer=saver
        )
        state = await agent.ainvoke(
            {"messages": [HumanMessage(content="compare")]}, config
        )
        assert [count_images(call) for call in model.calls] == [1, 2]
        assert count_images(state["messages"]) == 0
        assert all(
            "base64" not in message.model_dump_json() for message in state["messages"]
        )
    with turn(submitted=(), historical=(0, 1)) as (authority, base, fetch):
        model = ScriptedModel(
            metadata=base.metadata, script=[AIMessage(content="text only")]
        )
        agent = create_agent(
            model=model, middleware=[VisionMiddleware()], checkpointer=saver
        )
        await agent.ainvoke({"messages": [HumanMessage(content="followup")]}, config)
        assert count_images(model.calls[0]) == 0
        fetch.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize("emitted", [False, True])
async def test_middleware_content_refusal_retries_only_before_model_emission(emitted):
    from langchain_core.runnables.config import (
        ensure_config,
        get_async_callback_manager_for_config,
    )

    with turn() as (authority, model, fetch):
        middleware = VisionMiddleware()
        messages: list[AnyMessage] = [HumanMessage(content="q")]
        request = ModelRequest(
            model=model,
            messages=messages,
            tools=[],
            state={"messages": messages},
            runtime=None,
        )
        captured = []

        async def handler(effective):
            captured.append(effective.messages)
            if len(captured) == 1:
                if emitted:
                    callbacks = get_async_callback_manager_for_config(ensure_config())
                    runs = await callbacks.on_chat_model_start({}, [effective.messages])
                    await runs[0].on_llm_new_token("partial")
                raise refusal()
            return ModelResponse(result=[AIMessage(content="description only")])

        if emitted:
            with pytest.raises(BadRequestError):
                await middleware.awrap_model_call(request, handler)
            assert len(captured) == 1
        else:
            await middleware.awrap_model_call(request, handler)
            assert [count_images(messages) for messages in captured] == [1, 0]
            assert "unavailable" in captured[-1][-1].text


@pytest.mark.asyncio
async def test_initial_batch_has_one_deadline_and_cancels_all_siblings(monkeypatch):
    from fred_runtime.common import vision

    deadline = asyncio.timeout
    monkeypatch.setattr(vision.asyncio, "timeout", lambda seconds: deadline(0.01))
    with turn(submitted=range(5)) as (authority, model, fetch):
        images = cast(TurnImages, authority.images)
        stopped = []

        async def read(uid):
            try:
                await asyncio.Event().wait()
            finally:
                stopped.append(uid)

        fetch.side_effect = read
        result = await images.prepare(images.automatic)
        assert len(stopped) == 5
        assert result == {uid: None for uid in images.automatic}


@pytest.mark.asyncio
@pytest.mark.parametrize("admitted_vision", [True, False])
async def test_real_deep_parent_and_child_use_admitted_vision_not_local_profile(
    tmp_path, admitted_vision
):
    from fred_core.filesystem.local_filesystem import LocalFilesystem
    from fred_runtime.conversation_filesystem import ConversationFilesystemService
    from fred_runtime.deep.deep_runtime import (
        _build_deepagent_runtime_middleware,
        _create_compiled_deep_agent,
        build_conversation_filesystem,
    )
    from fred_sdk.contracts.context import (
        BoundRuntimeContext,
        PortableContext,
        PortableEnvironment,
    )
    from fred_sdk.contracts.models import ToolApprovalPolicy
    from langgraph.checkpoint.memory import InMemorySaver
    from test_react_middleware_frame import ScriptedModel

    with turn(submitted=(0,), historical=(1,), vision=admitted_vision) as (
        authority,
        base,
        fetch,
    ):
        model = ScriptedModel(
            metadata=base.metadata,
            profile={"image_inputs": not admitted_vision},
            script=[
                AIMessage(
                    content="",
                    tool_calls=[
                        {
                            "id": "delegate",
                            "name": "task",
                            "args": {
                                "description": "Inspect the old image with read_image and report.",
                                "subagent_type": "general-purpose",
                            },
                        }
                    ],
                ),
                AIMessage(
                    content="",
                    tool_calls=[
                        {
                            "id": "child-image",
                            "name": "read_image",
                            "args": {"document_uid": str(UUID(int=101))},
                        }
                    ],
                ),
                AIMessage(content="child result"),
                AIMessage(content="parent result"),
            ],
        )
        images = cast(TurnImages, authority.images)
        context = images.context
        binding = BoundRuntimeContext(
            runtime_context=context,
            portable_context=PortableContext(
                request_id="deep",
                correlation_id="deep",
                actor="person",
                tenant="t",
                environment=PortableEnvironment.DEV,
                user_id=context.user_id,
                session_id=context.session_id,
                space_id=context.space_id,
                agent_id="template",
                baggage={"agent_instance_id": str(authority.binding.agent.instance_id)},
            ),
        )
        filesystem = ConversationFilesystemService(
            LocalFilesystem(str(tmp_path)), str(context.session_id)
        )
        backend, permissions = build_conversation_filesystem(filesystem)

        def middleware(child=False):
            return _build_deepagent_runtime_middleware(
                tracer=None,
                kpi=None,
                binding=binding,
                approval_policy=ToolApprovalPolicy(),
                available_tool_names=set(),
                child=child,
            )

        agent = _create_compiled_deep_agent(
            model=model,
            tools=[],
            system_prompt="Inspect images only when their pixels are supplied.",
            checkpointer=InMemorySaver(),
            middleware=middleware(),
            subagent_middleware=middleware(True),
            backend=backend,
            permissions=permissions,
        )
        result = await agent.ainvoke(
            {
                "messages": [
                    HumanMessage(
                        content="Inspect the current image and delegate inspection of the old one."
                    )
                ]
            },
            config={"configurable": {"thread_id": "deep-vision"}},
        )
        assert len(model.calls) == 4
        assert [count_images(messages) for messages in model.calls] == (
            [1, 0, 1, 1] if admitted_vision else [0, 0, 0, 0]
        )
        assert model.profile == {"image_inputs": not admitted_vision}
        assert count_images(result["messages"]) == 0
        assert all(
            "base64" not in message.model_dump_json() for message in result["messages"]
        )
