# Copyright Thales 2026
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

"""Native image delivery and LOCAL read_image across agent execution models."""

from __future__ import annotations

import base64
from collections.abc import Sequence
from types import SimpleNamespace
from typing import Any, cast

import httpx
import pytest
from deepagents.backends import StateBackend
from fred_runtime.common.session_image_previews import SessionImage
from fred_runtime.common.session_vision import SessionVision, invoke_local_builtin
from fred_runtime.deep.deep_runtime import (
    _build_deepagent_runtime_middleware,
    _create_compiled_deep_agent,
)
from fred_runtime.graph.graph_executor import GraphExecutor
from fred_runtime.graph.node_context import NodeContext
from fred_runtime.react.middleware.vision_attachments import VisionAttachmentsMiddleware
from fred_runtime.react.react_prompting import build_attachment_context_suffix
from fred_runtime.react.react_tool_binding import ReActToolBinder, read_image_tool_name
from fred_runtime.react.react_tool_loop import build_tool_loop_compiled_react_agent
from fred_runtime.react.react_tool_resolution import ReActRuntimeToolResolver
from fred_runtime.runtime_support.authority import AuthorityLostError
from fred_runtime.runtime_support.content_policy import ContentPolicyError
from fred_sdk import GraphAgent, GraphWorkflow
from fred_sdk.contracts.builtin_tool_refs import TOOL_REF_READ_IMAGE
from fred_sdk.contracts.context import (
    BoundRuntimeContext,
    PortableContext,
    PortableEnvironment,
    RuntimeContext,
)
from fred_sdk.contracts.models import ReActAgentDefinition, ToolApprovalPolicy
from fred_sdk.contracts.runtime import ExecutionConfig, RuntimeServices
from fred_sdk.graph.runtime import GraphNodeContext, GraphNodeResult
from fred_sdk.support.builtins import get_builtin_tool_spec
from langchain.agents.middleware import ModelRequest, ModelResponse
from langchain_core.language_models.chat_models import BaseChatModel
from langchain_core.messages import AIMessage, BaseMessage, HumanMessage, SystemMessage
from langchain_core.outputs import ChatGeneration, ChatResult
from langchain_core.runnables import Runnable, RunnableLambda
from langgraph.checkpoint.memory import InMemorySaver
from pydantic import BaseModel, Field


class ImageSource:
    def __init__(self) -> None:
        self.images = {
            f"uid-{i}": SessionImage(
                f"panel-{i}.png", f"uid-{i}", bytes([i]), "image/png"
            )
            for i in range(1, 8)
        }
        self.recent: list[int] = []
        self.opened: list[str] = []

    async def recent_session_images(self, limit: int) -> list[SessionImage]:
        self.recent.append(limit)
        return list(reversed(self.images.values()))[:limit]

    async def session_image(self, document_uid: str) -> SessionImage | None:
        self.opened.append(document_uid)
        return self.images.get(document_uid)


def _binding() -> BoundRuntimeContext:
    return BoundRuntimeContext(
        runtime_context=RuntimeContext(
            session_id="session",
            attachments_markdown="\n".join(
                f"- panel-{i}.png [uid-{i}]: conversation image, with description:\n"
                f"    > Vision summary:\n    > Overview of panel {i}."
                for i in range(1, 9)
            ),
        ),
        portable_context=PortableContext(
            request_id="request",
            correlation_id="correlation",
            actor="user",
            tenant="team",
            session_id="session",
            environment=PortableEnvironment.DEV,
        ),
    )


def _images(messages: Sequence[BaseMessage]) -> list[int]:
    return [
        base64.b64decode(block["image_url"]["url"].split(",", 1)[1])[0]
        for message in messages
        if isinstance(message.content, list)
        for block in message.content
        if isinstance(block, dict) and block["type"] == "image_url"
    ]


def _call(name: str, args: dict[str, Any]) -> AIMessage:
    return AIMessage(
        content="",
        tool_calls=[
            {"name": name, "args": args, "id": f"call-{name}", "type": "tool_call"}
        ],
    )


class _Selection(BaseModel):
    value: str = "selected"


class _VisionModel(BaseChatModel):
    calls: list[list[BaseMessage]] = Field(default_factory=list)
    script: list[AIMessage] = Field(default_factory=list)
    refuse_first: bool = False
    protect_data: bool = False

    @property
    def _llm_type(self) -> str:
        return "vision-test"

    def bind_tools(self, tools: Any, **kwargs: Any) -> _VisionModel:
        return self

    def _record(self, messages: list[BaseMessage]) -> None:
        self.calls.append(list(messages))
        if self.refuse_first and len(self.calls) == 1:
            request = httpx.Request("POST", "https://provider.invalid")
            response = (
                httpx.Response(
                    422,
                    request=request,
                    json={
                        "error": {
                            "type": "Dataprotection",
                            "code": "Stopped",
                            "param": "scanDetected",
                        }
                    },
                )
                if self.protect_data
                else httpx.Response(400, request=request)
            )
            raise httpx.HTTPStatusError(
                "Images refused", request=request, response=response
            )

    def _generate(
        self,
        messages: list[BaseMessage],
        stop: Any = None,
        run_manager: Any = None,
        **kwargs: Any,
    ) -> ChatResult:
        self._record(messages)
        return ChatResult(
            generations=[
                ChatGeneration(
                    message=self.script.pop(0)
                    if self.script
                    else AIMessage(content="done")
                )
            ]
        )

    def with_structured_output(
        self, schema: Any, *, include_raw: bool = False, **kwargs: Any
    ) -> Runnable[Any, Any]:
        def respond(messages: list[BaseMessage]) -> dict[str, Any]:
            self._record(messages)
            return {
                "raw": AIMessage(content=""),
                "parsed": _Selection(),
                "parsing_error": None,
            }

        return RunnableLambda(respond)


@pytest.mark.asyncio
@pytest.mark.parametrize("runtime", ["react", "deep"])
async def test_local_read_image_opens_an_older_attachment(runtime: str) -> None:
    binding, source = _binding(), ImageSource()
    vision = SessionVision.for_binding(source, binding)
    runtime_tools = ReActRuntimeToolResolver(
        declared_tool_refs=(),
        toolset_key=None,
        services=RuntimeServices(),
        binding=binding,
        vision=vision,
    ).resolve_tools()
    bound_tools = ReActToolBinder(
        runtime_tools=[
            spec for spec in runtime_tools if spec.tool_ref == TOOL_REF_READ_IMAGE
        ],
        tracer=None,
        binding=binding,
    ).build_tools()
    tools = [bound.tool for bound in bound_tools]
    names = {TOOL_REF_READ_IMAGE}
    saver = InMemorySaver()
    model = _VisionModel(script=[_call(TOOL_REF_READ_IMAGE, {"document_uid": "uid-1"})])
    agent: Any
    if runtime == "react":
        agent = build_tool_loop_compiled_react_agent(
            model=model,
            tools=tools,
            system_prompt="Read the requested image.",
            binding=binding,
            approval_policy=ToolApprovalPolicy(),
            checkpointer=saver,
            definition=cast(ReActAgentDefinition, SimpleNamespace(agent_id="vision")),
            available_tool_names=names,
            session_images=vision,
        )
    else:

        def middleware(*, child: bool):
            return _build_deepagent_runtime_middleware(
                tracer=None,
                kpi=None,
                binding=binding,
                approval_policy=ToolApprovalPolicy(),
                available_tool_names=names,
                child=child,
                vision=vision,
            )

        model.script.insert(
            0,
            _call(
                "task",
                {
                    "description": "Inspect panel 1.",
                    "subagent_type": "general-purpose",
                },
            ),
        )
        agent = _create_compiled_deep_agent(
            model=model,
            tools=tools,
            system_prompt="Read the requested image.",
            checkpointer=saver,
            middleware=middleware(child=False),
            subagent_middleware=middleware(child=True),
            backend=StateBackend(),
            permissions=[],
        )
    config = {"configurable": {"thread_id": runtime}}
    await agent.ainvoke(
        {"messages": [HumanMessage(content="What is in panel 1?")]}, config
    )
    assert source.recent == [5]
    assert source.opened == ["uid-1"]
    expected = [[7, 6, 5, 4, 3], [1, 7, 6, 5, 4]]
    if runtime == "deep":
        expected = [expected[0], *expected, expected[0]]
    assert [_images(messages) for messages in model.calls] == expected
    state = await agent.aget_state(config)
    assert "data:image/" not in str(state.values)


def _graph_context(
    binding: BoundRuntimeContext, vision: SessionVision | None, model: BaseChatModel
) -> NodeContext:
    return NodeContext(
        binding=binding,
        services=RuntimeServices(),
        model=model,
        graph_agent_id="vision-graph",
        node_id="inspect",
        allowed_tool_refs=frozenset({TOOL_REF_READ_IMAGE}),
        runtime_tools={},
        tuning_values={},
        sink=lambda _event: None,
        vision=vision,
    )


@pytest.mark.asyncio
async def test_graph_uses_image_refs_in_plain_and_structured_calls() -> None:
    binding, source, model = _binding(), ImageSource(), _VisionModel()
    context = _graph_context(binding, SessionVision.for_binding(source, binding), model)
    messages: list[BaseMessage] = [HumanMessage(content="Please inspect panel 1.")]
    await context.invoke_model(messages)
    result = await context.invoke_tool(TOOL_REF_READ_IMAGE, {"document_uid": "uid-1"})
    assert not result.is_error and "data:image/" not in result.model_dump_json()
    await context.invoke_structured_model(_Selection, messages)
    await context.invoke_model(
        [SystemMessage(content="Inspect the requested image.")],
        image_document_uids=["uid-2"],
    )
    assert [_images(call) for call in model.calls] == [
        [7, 6, 5, 4, 3],
        [1, 7, 6, 5, 4],
        [2, 7, 6, 5, 4],
    ]
    assert source.opened == ["uid-1", "uid-2"]
    assert messages[0].content == "Please inspect panel 1."


@pytest.mark.asyncio
async def test_graph_refusal_restores_text_description() -> None:
    binding, source = _binding(), ImageSource()
    model = _VisionModel(refuse_first=True)
    context = _graph_context(binding, SessionVision.for_binding(source, binding), model)
    await context.invoke_model([HumanMessage(content="Describe panel 7.")])
    assert _images(model.calls[0]) and not _images(model.calls[1])
    first, second = [
        next(m.content for m in call if isinstance(m, SystemMessage))
        for call in model.calls
    ]
    assert "Overview of panel 7." not in first
    assert "Overview of panel 7." in second


@pytest.mark.asyncio
@pytest.mark.parametrize("structured", [False, True])
async def test_graph_data_protection_error_is_not_retried_without_images(
    structured: bool,
) -> None:
    binding, source = _binding(), ImageSource()
    model = _VisionModel(
        refuse_first=True,
        protect_data=True,
        metadata={"fred_model_provider": "azure-apim"},
    )
    context = _graph_context(binding, SessionVision.for_binding(source, binding), model)
    messages: list[BaseMessage] = [HumanMessage(content="Describe panel 7.")]
    with pytest.raises(ContentPolicyError) as error:
        if structured:
            await context.invoke_structured_model(_Selection, messages)
        else:
            await context.invoke_model(messages)
    assert error.value.reason == "thales_data_protection"
    assert len(model.calls) == 1 and _images(model.calls[0])


def test_attachment_prompt_uses_the_bound_name_when_read_image_collides() -> None:
    binding, source = _binding(), ImageSource()
    binding.runtime_context.attachments_markdown = (
        "- panel-1.png [uid-1]: conversation image, "
        "description not included (too many images), re-attach it if needed"
    )
    vision = SessionVision.for_binding(source, binding)
    resolved = ReActRuntimeToolResolver(
        declared_tool_refs=(),
        toolset_key=None,
        services=RuntimeServices(),
        binding=binding,
        vision=vision,
        capability_tool_names=("read_image",),
    ).resolve_tools()
    bound = ReActToolBinder(
        runtime_tools=resolved, tracer=None, binding=binding
    ).build_tools()
    name = read_image_tool_name(bound)
    assert name == "read_image_2"
    suffix = build_attachment_context_suffix(
        binding, tabular_tools_available=False, read_image_tool=name
    )
    assert "call read_image_2" in suffix
    assert "description not included (too many images)" in suffix
    assert "re-attach it if needed" not in suffix


@pytest.mark.asyncio
@pytest.mark.parametrize("count", [3, 7])
async def test_read_image_is_offered_only_when_some_attachments_are_outside_the_pixels(
    count: int,
) -> None:
    binding, source = _binding(), ImageSource()
    source.images = dict(list(source.images.items())[:count])
    binding.runtime_context.attachments_markdown = "\n".join(
        f"- {image.name} [{image.document_uid}]: conversation image"
        for image in source.images.values()
    )
    vision = SessionVision.for_binding(source, binding)
    resolved = ReActRuntimeToolResolver(
        declared_tool_refs=(),
        toolset_key=None,
        services=RuntimeServices(),
        binding=binding,
        vision=vision,
    ).resolve_tools()
    bound = ReActToolBinder(
        runtime_tools=resolved, tracer=None, binding=binding
    ).build_tools()
    request = ModelRequest(
        model=_VisionModel(),
        messages=[HumanMessage(content="Inspect the attachment.")],
        tools=[tool.tool for tool in bound],
    )

    async def handler(effective: ModelRequest) -> ModelResponse:
        names = {getattr(tool, "name", "") for tool in effective.tools}
        assert ("read_image" in names) == (count == 7)
        assert "chart_render" in names
        assert len(_images(effective.messages)) == min(count, 5)
        return ModelResponse(result=[AIMessage(content="done")])

    await VisionAttachmentsMiddleware(vision=vision).awrap_model_call(request, handler)


class _GraphState(BaseModel):
    message: str
    answer: str = ""


async def _inspect(state: BaseModel, context: GraphNodeContext) -> GraphNodeResult:
    assert isinstance(state, _GraphState)
    await context.invoke_model([HumanMessage(content=state.message)])
    return GraphNodeResult(state_update={"answer": "done"})


async def _recover(state: BaseModel, context: GraphNodeContext) -> GraphNodeResult:
    raise AssertionError("A business fallback must not run after authority is lost.")


class _GuardedGraph(GraphAgent):
    agent_id: str = "vision-authority-test"
    role: str = "test"
    description: str = "Test graph with an image inspection step."
    input_schema = _GraphState
    state_schema = _GraphState
    input_to_state = {"message": "message"}
    output_state_field = "answer"
    workflow = GraphWorkflow(
        entry="inspect",
        nodes={"inspect": _inspect, "recover": _recover},
        error_routes={"inspect": "recover"},
    )


@pytest.mark.asyncio
async def test_graph_vision_authority_loss_stops_the_stream() -> None:
    class _RevokedSource(ImageSource):
        async def recent_session_images(self, limit: int) -> list[SessionImage]:
            raise AuthorityLostError()

    model = _VisionModel()
    executor = GraphExecutor(
        definition=_GuardedGraph(),
        binding=_binding(),
        services=RuntimeServices(),
        model=model,
        runtime_tools=(),
        checkpointer=InMemorySaver(),
        checkpoint_ns="vision-test",
        session_images=_RevokedSource(),
    )
    with pytest.raises(AuthorityLostError):
        async for _ in executor.stream(
            _GraphState(message="Describe panel 7."),
            ExecutionConfig(session_id="session"),
        ):
            pass
    assert model.calls == []


@pytest.mark.asyncio
async def test_read_image_rejects_unlisted_missing_or_nonvision_requests() -> None:
    source = ImageSource()
    vision = SessionVision.for_binding(source, _binding())
    spec = get_builtin_tool_spec(TOOL_REF_READ_IMAGE)
    assert spec is not None
    for uid, context in [
        ("another-session", vision),
        ("uid-8", vision),
        ("uid-1", None),
    ]:
        result = await invoke_local_builtin(spec, {"document_uid": uid}, context)
        assert result.is_error
        assert all(block.document_context_uids is None for block in result.blocks)
    assert source.opened == ["uid-8"]
