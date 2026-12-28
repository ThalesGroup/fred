# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Resume the same SQL-backed agent with another admitted Chat Completions offer."""

import json
from typing import Any, cast
from unittest.mock import Mock
from uuid import uuid4

import httpx
import pytest
from fred_runtime.model_routing.turn import InferenceAuthority
from fred_runtime.react.middleware import CheckpointHygieneMiddleware
from fred_runtime.runtime_support.run_scope import RunScope
from fred_runtime.support.reasoning_replay import store_reasoning
from fred_sdk.contracts.context import BoundRuntimeContext
from fred_sdk.contracts.weaver import ModelMetadata, WeaverRuntimeBinding
from langchain.agents import create_agent
from langchain_core.messages import AIMessage, HumanMessage
from langchain_core.runnables import RunnableConfig
from langchain_core.tools import tool
from langchain_openai import ChatOpenAI
from test_inference_admission import build
from test_inference_connection import (
    COMPATIBLE,
    MISTRAL_GATEWAY,
    _sse,
    admission_of,
    body_of,
    routed,
    turn,
)
from test_inference_connection import transport as transport
from test_reasoning_replay import _thinking
from test_sql_checkpointer_owner import checkpointer as checkpointer
from test_sql_checkpointer_owner import engine as engine


@tool
def hours() -> str:
    """Look up today's closing time."""
    return "18:00"


def _reply(request, *, field, step):
    """Each provider calls a tool once and then returns an ordinary answer."""
    body = body_of(request)
    model = body["model"]
    base = {"id": f"answer-{step}", "model": model, "created": 0}
    message: dict[str, Any] = {"role": "assistant", "content": "Closes at 18:00."}
    finish = "stop"
    if step in (1, 3):
        finish = "tool_calls"
        message["content"] = None
        message["tool_calls"] = [
            {
                "id": f"hours000{step}",
                "type": "function",
                "function": {"name": "hours", "arguments": "{}"},
            }
        ]
        if step == 1:
            message["content"] = [{**_thinking("Check hours"), "signature": "sig-A"}]
        else:
            message[field] = "Check again"
            alias = "reasoning" if field == "reasoning_content" else "reasoning_content"
            message[alias] = "unused alias"

    choice = {"index": 0, "finish_reason": finish}
    if not body["stream"]:
        return httpx.Response(
            200,
            json={
                **base,
                "object": "chat.completion",
                "choices": [{**choice, "message": message}],
            },
        )

    if finish == "tool_calls":
        message["tool_calls"][0]["index"] = 0
    base["object"] = "chat.completion.chunk"
    events = []
    if step == 1:
        first = {"role": "assistant", "content": [_thinking("Check ")]}
        events.append({**base, "choices": [{"index": 0, "delta": first}]})
        message["content"] = [{**_thinking("hours"), "signature": "sig-A"}]
    elif step == 3:
        first = {"role": "assistant", field: "Check "}
        events.append({**base, "choices": [{"index": 0, "delta": first}]})
        message[field] = "again"
    events.append({**base, "choices": [{**choice, "delta": message}]})
    return httpx.Response(
        200,
        headers={"content-type": "text/event-stream"},
        text=_sse(*events) + "data: [DONE]\n\n",
    )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "field,write_field,replay,stream",
    [
        ("reasoning_content", None, "assistant_message", True),
        ("reasoning_content", None, "assistant_message", False),
        ("reasoning", None, "assistant_message", True),
        ("reasoning", None, "assistant_message", False),
        ("reasoning_content", "reasoning", "assistant_message", True),
        ("reasoning", "reasoning_content", "assistant_message", False),
        ("reasoning_content", "reasoning", "none", True),
    ],
)
async def test_routed_reasoning_across_checkpoints(
    transport, checkpointer, field, write_field, replay, stream
):
    conversation = str(uuid4())
    config: RunnableConfig = {"configurable": {"thread_id": conversation}}
    transport.reply = lambda request: _reply(
        request, field=field, step=len(transport.calls)
    )

    async def ask(connection, model_id, question):
        data = admission_of(connection, model=model_id).model_dump(mode="json")
        data.update(conversation_id=conversation, platform_prompt="")
        data["models"]["offers"][1]["metadata"].update(
            reasoning=True,
            reasoning_transport=field,
            reasoning_write_transport=write_field,
            reasoning_replay=replay,
        )
        binding = WeaverRuntimeBinding.model_validate(data)
        with turn(binding):
            model = cast(ChatOpenAI, build(routed(connection), binding))
            model.streaming = stream
            agent = create_agent(
                model,
                tools=[hours],
                middleware=[
                    CheckpointHygieneMiddleware(
                        max_history_messages=None,
                        binding=cast(BoundRuntimeContext, Mock()),
                        kpi=None,
                    )
                ],
                checkpointer=checkpointer,
            )
            await agent.ainvoke({"messages": [HumanMessage(question)]}, config)
            return (await agent.aget_state(config)).values["messages"]

    before = await ask(MISTRAL_GATEWAY, "first", "When does it close?")
    after = await ask(COMPATIBLE, "second", "Can you check again?")
    returned = await ask(MISTRAL_GATEWAY, "first", "What did you find?")

    assert before[1].content == (
        [_thinking("Check "), {**_thinking("hours"), "signature": "sig-A"}]
        if stream
        else [{**_thinking("Check hours"), "signature": "sig-A"}]
    )
    assert after[:4] == before
    assert after[5].content == [_thinking("Check again")]
    assert returned[:8] == after
    for index, model_id in ((1, "first"), (5, "second")):
        metadata = returned[index].additional_kwargs
        assert metadata["fred_replay"]["origin"]["upstream_model_id"] == model_id
        assert not {"reasoning", "reasoning_content"} & metadata.keys()
    first, native, resumed, last, back = map(body_of, transport.calls)
    assert first["model"] == "first"
    assert native["messages"][1]["content"] == before[1].content
    assert resumed["model"] == last["model"] == "second"
    assert resumed["stream"] is last["stream"] is stream
    wire = last["messages"]
    assert wire[:5] == resumed["messages"]
    assert wire[3] == {"role": "assistant", "content": "Closes at 18:00."}
    for index, thought, call_id in (
        (1, "Check hours", "hours0001"),
        (5, "Check again", "hours0003"),
    ):
        call, result = wire[index : index + 2]
        assert call["tool_calls"][0]["id"] == result["tool_call_id"] == call_id
        assert result["content"] == "18:00"
        assert not call["content"]
        expected = (
            {write_field or field: thought} if replay == "assistant_message" else {}
        )
        assert {
            k: call[k] for k in ("reasoning", "reasoning_content") if k in call
        } == expected
    for private in ("signature", "sig-A", "fred_replay", "unused alias"):
        assert private not in json.dumps(wire)

    # Switching back reuses each thought once. Only its origin gets the signature.
    assert back["messages"][1]["content"] == before[1].content
    assert back["messages"][5]["content"] == after[5].content
    assert "fred_replay" not in json.dumps(back["messages"])


def _chat_offer(connection=COMPATIBLE, **metadata: Any) -> ChatOpenAI:
    data = admission_of(connection, model="first").model_dump(mode="json")
    data["models"]["offers"][0]["metadata"].update(
        {
            "reasoning": True,
            "reasoning_transport": "reasoning_content",
            "reasoning_replay": "assistant_message",
            **metadata,
        }
    )
    binding = WeaverRuntimeBinding.model_validate(data)
    with turn(binding):
        return cast(ChatOpenAI, build(routed(connection), binding))


@pytest.mark.asyncio
@pytest.mark.parametrize("host", ["openrouter.ai", "other.example"])
async def test_deepseek_replay_requires_tools_at_the_verified_gateway(transport, host):
    root = f"https://{host}/api/v1"
    binding = admission_of(COMPATIBLE, model="deepseek/deepseek-v4.1-flash-1214")
    original = binding.inference
    admission = original.model_copy(
        update={
            "connection": original.connection.model_copy(update={"api_root": root}),
        }
    )
    factory = routed(COMPATIBLE, api_root=root)
    answer = AIMessage(content=[_thinking("private"), "Answer"])
    messages = [answer, HumanMessage("Next")]
    for mode in (None, "none"):
        metadata = ModelMetadata(
            chat=True,
            chat_provenance=None,
            display_name=None,
            context_window_tokens=None,
            max_input_tokens=None,
            max_output_tokens=None,
            reasoning=True,
            reasoning_replay=mode,
        )
        with RunScope.open() as scope:
            authority = InferenceAuthority((admission,))
            authority.start(scope)
            built, _ = factory.build_admitted(authority, admission, metadata=metadata)
            model = cast(ChatOpenAI, built)
            assert (
                "reasoning" not in model._get_request_payload(messages)["messages"][0]
            )
            wire = model._get_request_payload(
                messages, tools=[{"type": "function", "function": {"name": "hours"}}]
            )["messages"][0]
            if host == "openrouter.ai" and mode is None:
                assert wire["reasoning"] == "private"
            else:
                assert "reasoning" not in wire
            authority.close()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("host", "model_id", "declare_tool", "replay", "preserve"),
    [
        (
            "integrate.api.nvidia.com",
            "qwen/qwen4-35b-a3b",
            True,
            "assistant_message",
            True,
        ),
        (
            "integrate.api.nvidia.com",
            "qwen/qwen4-35b-a3b",
            False,
            "assistant_message",
            True,
        ),
        ("integrate.api.nvidia.com", "qwen/qwen4-35b-a3b", True, "none", False),
        ("other.example", "other/model", False, "assistant_message", True),
        (
            "integrate.api.nvidia.com",
            "qwen/qwen4-35b-a3b",
            True,
            "assistant_message",
            None,
        ),
    ],
)
async def test_qwen_template_option_on_guarded_chat_request(
    transport, host, model_id, declare_tool, replay, preserve
):
    root = f"https://{host}/v1"
    extra: dict[str, Any] = {"vendor_setting": ["sample"]}
    if preserve is not None:
        extra["chat_template_kwargs"] = {"preserve_thinking": preserve}
    original = admission_of(
        COMPATIBLE, model=model_id, max_tokens=128, extra_body=extra
    ).inference
    admission = original.model_copy(
        update={"connection": original.connection.model_copy(update={"api_root": root})}
    )
    metadata = ModelMetadata(
        chat=True,
        chat_provenance=None,
        display_name=None,
        context_window_tokens=None,
        max_input_tokens=None,
        max_output_tokens=None,
        reasoning=True,
        reasoning_transport="reasoning_content",
        reasoning_replay=replay,
        request_parameters=extra,
    )
    with RunScope.open() as scope:
        authority = InferenceAuthority((admission,))
        authority.start(scope)
        model, _ = routed(COMPATIBLE, api_root=root).build_admitted(
            authority, admission, metadata=metadata
        )
        chat = model.bind_tools([hours]) if declare_tool else model
        messages = [
            AIMessage(content=[_thinking("private"), "Answer"]),
            HumanMessage("Next"),
        ]
        assert [chunk async for chunk in chat.astream(messages)]
        authority.close()
    (request,) = transport.calls
    payload = body_of(request)
    assert payload["max_tokens"] == 128
    assert payload["vendor_setting"] == ["sample"]
    assert bool(payload.get("tools")) is declare_tool
    assert payload.get("chat_template_kwargs") == (
        {"preserve_thinking": preserve} if preserve is not None else None
    )
    assert payload["messages"][0].get("reasoning_content") == (
        "private" if replay == "assistant_message" else None
    )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "tools", [[], [{"type": "function", "function": {"name": "hours"}}]]
)
async def test_remap_only_readable_blocks_and_preserve_final_answer(transport, tools):
    model = _chat_offer()
    answer = AIMessage(
        content=[
            {**_thinking("first"), "signature": "foreign"},
            {"type": "redacted_thinking", "data": "redacted"},
            {"type": "reasoning", "encrypted_content": "opaque", "text": "hidden"},
            {
                "type": "reasoning",
                "summary": [{"type": "summary_text", "text": "summary"}],
            },
            _thinking("second"),
            {"type": "text", "text": "Answer"},
        ]
    )
    original = answer.model_copy(deep=True)
    wire = model._get_request_payload([answer, HumanMessage("Next")], tools=tools)
    assert wire["messages"][0] == {
        "role": "assistant",
        "content": "Answer",
        "reasoning_content": "first\nsecond",
    }
    assert answer == original


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "connection,metadata",
    [
        (COMPATIBLE, {"reasoning_replay": None}),
        (COMPATIBLE, {"reasoning_replay": "auto", "reasoning_transport": None}),
        (COMPATIBLE, {"reasoning_replay": "auto", "reasoning_transport": "text_tags"}),
        (
            COMPATIBLE,
            {"reasoning_replay": "auto", "reasoning_write_transport": "unknown"},
        ),
        (COMPATIBLE, {"reasoning_replay": "auto", "reasoning": False}),
        (MISTRAL_GATEWAY, {"reasoning_replay": None}),
        (
            MISTRAL_GATEWAY,
            {
                "reasoning_transport": "content_blocks",
                "reasoning_write_transport": "reasoning",
                "reasoning_replay": None,
            },
        ),
        (COMPATIBLE, {"reasoning": False}),
        (COMPATIBLE, {"reasoning_transport": "text_tags"}),
        (COMPATIBLE, {"reasoning_write_transport": "text_tags"}),
        (COMPATIBLE, {"reasoning_write_transport": "responses"}),
        (COMPATIBLE, {"reasoning_write_transport": "tool_calls"}),
        (COMPATIBLE, {"reasoning_write_transport": "field:content"}),
        (COMPATIBLE, {"reasoning_write_transport": "field:tool_calls"}),
        (COMPATIBLE, {"reasoning_write_transport": ""}),
        (
            COMPATIBLE,
            {"reasoning_write_transport": "reasoning", "reasoning_replay": None},
        ),
        (COMPATIBLE, {"reasoning_replay": "opaque_items"}),
        (
            MISTRAL_GATEWAY,
            {"reasoning_replay": "none", "reasoning_transport": "content_blocks"},
        ),
    ],
)
async def test_no_inferred_replay_for_unconfirmed_or_disabled_contracts(
    transport, connection, metadata
):
    model = _chat_offer(connection, **metadata)
    answer = AIMessage(content=[_thinking("private"), "Answer"])
    wire = model._get_request_payload([answer])["messages"]
    assert wire == [{"role": "assistant", "content": "Answer"}]


@pytest.mark.asyncio
async def test_chat_can_read_a_flat_field_and_write_blocks(transport):
    model = _chat_offer(reasoning_write_transport="content_blocks")
    answer = AIMessage(content=[_thinking("Check"), "Answer"])
    wire = model._get_request_payload([answer])["messages"]
    assert wire == [
        {
            "role": "assistant",
            "content": [_thinking("Check"), {"type": "text", "text": "Answer"}],
        }
    ]


@pytest.mark.asyncio
async def test_tools_require_a_previously_supplied_thought_even_on_a_final_answer(
    transport,
):
    model = _chat_offer()
    answer = AIMessage(content=[_thinking("first"), "Answer"])
    store_reasoning(model, answer)
    lost = answer.model_copy(update={"content": "Answer"})
    tools = [{"type": "function", "function": {"name": "hours"}}]
    with pytest.raises(ValueError, match="Missing reasoning"):
        model._get_request_payload([lost, HumanMessage("Next")], tools=tools)
    assert not transport.calls
    plain = AIMessage(content="Answer")
    store_reasoning(model, plain)
    assert model._get_request_payload([plain], tools=tools)["messages"] == [
        {"role": "assistant", "content": "Answer"}
    ]


@pytest.mark.asyncio
async def test_empty_flat_field_round_trips_only_when_received(transport):
    model = _chat_offer()
    response = {
        "model": "first",
        "choices": [
            {
                "index": 0,
                "finish_reason": "stop",
                "message": {
                    "role": "assistant",
                    "content": "Answer",
                    "reasoning_content": "",
                },
            }
        ],
    }
    message = model._create_chat_result(response).generations[0].message
    assert message.content == "Answer"
    assert (
        model._get_request_payload([message])["messages"][0]["reasoning_content"] == ""
    )
