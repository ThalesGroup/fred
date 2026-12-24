# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

import json
import re
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import httpx
import pytest
from fastapi import HTTPException
from fred_runtime.app import reasoning_probe as probe
from fred_sdk.contracts.weaver import ModelMetadata
from langchain_core.messages import AIMessage
from pydantic import ValidationError
from test_inference_connection import (
    APIM_RESPONSES,
    COMPATIBLE,
    _reply,
    _sse,
    admission_of,
    body_of,
    routed,
)
from test_inference_connection import transport as transport


def admission(
    monkeypatch,
    replay: str | None = "assistant_message",
    *,
    connection=COMPATIBLE,
    api_root=None,
    model=None,
    reasoning=True,
    **settings,
):
    inference = admission_of(
        connection,
        model=model,
        max_tokens=1024,
        reasoning_effort="high" if reasoning else None,
        extra_body=settings.get("request_parameters"),
    ).inference
    if api_root:
        inference = inference.model_copy(
            update={
                "connection": inference.connection.model_copy(
                    update={"api_root": api_root}
                ),
            }
        )
    selection = inference.selection.model_copy(update={"source": "user_choice"})
    metadata = ModelMetadata(
        chat=True,
        chat_provenance=None,
        display_name=None,
        context_window_tokens=None,
        max_input_tokens=None,
        max_output_tokens=None,
        reasoning=reasoning,
        **{
            "reasoning_transport": "reasoning",
            "reasoning_write_transport": "reasoning_content",
            **settings,
        },
        reasoning_replay=replay,
    )
    admitted = probe._Admission(
        subject_id="person",
        run_id="run",
        organization_id=uuid4(),
        inference=inference.model_copy(update={"selection": selection}),
        metadata=metadata,
    )
    monkeypatch.setattr(
        probe,
        "get_runtime_context",
        lambda: SimpleNamespace(
            config=SimpleNamespace(
                chat_model_factory=routed(
                    connection, **({"api_root": api_root} if api_root else {})
                )
            )
        ),
    )
    monkeypatch.setattr(probe, "request_admission", AsyncMock(return_value=admitted))
    return probe.ReasoningTestRequest(
        organization_id=admitted.organization_id,
        key=selection.key,
        source_revision=selection.source_revision,
        snapshot_revision=selection.snapshot_revision,
        metadata_revision=0,
        values=probe.ReasoningTestSettings(
            reasoning_write_transport="reasoning_content", reasoning_replay=replay
        ),
    )


@pytest.mark.parametrize(
    ("changes", "read", "target", "tools"),
    [
        ({}, "reasoning", "reasoning", True),
        ({"hostname": "openrouter.ai.invalid"}, None, None, False),
        ({"upstream_model_id": "deepseek/deepseek-v4.1-flash"}, None, None, False),
        ({"reasoning_replay": "none"}, "reasoning", None, False),
        ({"reasoning": False}, "reasoning", None, False),
        (
            {"reasoning_write_transport": "reasoning_content"},
            "reasoning",
            "reasoning_content",
            True,
        ),
        ({"dialect": "mistral"}, "content_blocks", "content_blocks", False),
        (
            {"wire": "openai_responses", "reasoning_replay": "auto"},
            "responses",
            "opaque_items",
            False,
        ),
    ],
)
def test_preview_only_resolves_public_fields(transport, changes, read, target, tools):
    preview = probe.ReasoningPreview.model_validate(
        {
            "wire": "openai_chat",
            "dialect": "openai_compatible",
            "hostname": "openrouter.ai",
            "upstream_model_id": "deepseek/deepseek-v4.1-flash-1214",
            **changes,
        }
    )
    assert preview.resolve().model_dump() == {
        "read_transport": read,
        "target": target,
        "requires_tools": tools,
    }
    with pytest.raises(ValidationError):
        probe.ReasoningPreview.model_validate(
            {**preview.model_dump(), "request_parameters": {}}
        )
    assert not transport.calls


@pytest.mark.asyncio
@pytest.mark.parametrize("provider", ["nemotron", "deepseek"])
async def test_probe_uses_the_admitted_provider_replay_policy(
    monkeypatch, transport, provider
):
    nemotron = provider == "nemotron"
    read = "reasoning_content" if nemotron else None
    body = admission(
        monkeypatch,
        "assistant_message" if nemotron else None,
        api_root="https://integrate.api.nvidia.com/v1"
        if nemotron
        else "https://openrouter.ai/api/v1",
        model="nvidia/nemotron-3.5-lightning-30b-a3b"
        if nemotron
        else "deepseek/deepseek-v4.1-flash-1214",
        request_parameters={
            "chat_template_kwargs": {"truncate_history_thinking": False}
        }
        if nemotron
        else {},
        reasoning_transport=read,
        reasoning_write_transport=None,
    )
    field = read or "reasoning"

    def respond(request):
        payload = body_of(request)
        if len(payload["messages"]) == 1:
            return reply(**{field: "original reasoning"})
        assistant = payload["messages"][1]
        if field in assistant:
            return reply(assistant[field].removeprefix("FRED_TEST_KEY = "))
        return reply("ABSENT")

    transport.reply = respond
    result = await probe.run(body, "person", None)
    assert result.status == "verified"
    assert result.tools_declared is not nemotron
    seed, with_thinking, without_thinking = map(body_of, transport.calls)
    assert "tools" not in seed
    assert with_thinking.get("tools") == without_thinking.get("tools")
    assert bool(with_thinking.get("tools")) is not nemotron
    assert with_thinking.get("chat_template_kwargs") == (
        {"truncate_history_thinking": False} if nemotron else None
    )
    assert (
        seed.get("chat_template_kwargs")
        == without_thinking.get("chat_template_kwargs")
        == with_thinking.get("chat_template_kwargs")
    )
    assert (
        field in with_thinking["messages"][1]
        and field not in without_thinking["messages"][1]
    )


@pytest.mark.asyncio
async def test_custom_reasoning_field_and_automatic_replay(monkeypatch, transport):
    body = admission(
        monkeypatch,
        "auto",
        reasoning_transport="field:analysis_text",
        reasoning_write_transport="field:prior_thought",
        request_parameters={"chat_template_kwargs": {"preserve_thinking": True}},
    )

    def respond(request):
        payload = body_of(request)
        assert payload["chat_template_kwargs"]["preserve_thinking"] is True
        messages = payload["messages"]
        if len(messages) == 1:
            return reply(analysis_text="synthetic reasoning")
        assert payload.get("tools")
        return reply(
            messages[1].get("prior_thought", "ABSENT").removeprefix("FRED_TEST_KEY = ")
        )

    transport.reply = respond
    result = await probe.run(body, "person", None)
    assert result.status == "verified"
    assert result.turns[0].received == "custom"
    assert result.sent_path == "messages[].prior_thought"


def reply(content="1572", **fields):
    event = {
        "id": "answer",
        "model": "test",
        "created": 0,
        "object": "chat.completion.chunk",
        "choices": [
            {
                "index": 0,
                "delta": {"role": "assistant", "content": content, **fields},
                "finish_reason": "stop",
            }
        ],
    }
    return httpx.Response(
        200,
        headers={"content-type": "text/event-stream"},
        text=_sse(event) + "data: [DONE]\n\n",
    )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("fields", "received", "status"),
    [
        ({"reasoning": "private"}, "reasoning", "detected"),
        ({"reasoning_content": "private"}, "reasoning_content", "detected"),
        ({"analysis_text": "private"}, "custom", "detected"),
        (
            {"content": [{"type": "thinking", "thinking": "private"}]},
            "content_blocks",
            "detected",
        ),
        ({"unknown": "private"}, "none", "missing"),
        (
            {"reasoning_details": [{"type": "reasoning.encrypted", "data": "private"}]},
            "structured",
            "unsupported",
        ),
    ],
)
async def test_detection_observes_one_chat_reply_without_replay(
    monkeypatch, transport, fields, received, status
):
    body = admission(monkeypatch, reasoning_transport="field:analysis_text").model_copy(
        update={"detect_only": True}
    )
    transport.reply = lambda _: reply(**fields)
    result = await probe.run(body, "person", None)
    assert result.status == status
    assert [turn.received for turn in result.turns] == [received]
    assert not result.sent and result.accepted is None
    assert "private" not in result.model_dump_json()
    assert isinstance(probe.request_admission, AsyncMock)
    assert "detect_only" not in probe.request_admission.call_args.kwargs["body"]
    [request] = transport.calls
    assert len(body_of(request)["messages"]) == 1 and "tools" not in body_of(request)


@pytest.mark.asyncio
@pytest.mark.parametrize("connection_only", [True, False])
async def test_detection_is_limited_to_chat_reasoning_requests(
    monkeypatch, transport, connection_only
):
    body = admission(monkeypatch, connection=APIM_RESPONSES).model_copy(
        update={"detect_only": True, "connection_only": connection_only}
    )
    with pytest.raises(HTTPException) as exc:
        await probe.run(body, "person", None)
    assert exc.value.status_code == 422 and not transport.calls


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("replay", "encrypted", "status"),
    [
        ("auto", True, "verified"),
        ("opaque_items", False, "missing"),
        ("none", False, "received"),
        ("server_reference", False, "verified"),
    ],
)
async def test_responses_checks_the_first_item_even_when_followup_is_text_only(
    monkeypatch, transport, replay, encrypted, status
):
    body = admission(
        monkeypatch,
        replay,
        connection=APIM_RESPONSES,
        reasoning_transport="responses",
        reasoning_write_transport=None,
    )

    def respond(request):
        response = _reply(request)
        if len(transport.calls) > 1:
            return response
        item = {"type": "reasoning", "id": "rs_first", "summary": []}
        if encrypted:
            item["encrypted_content"] = "private"
        events = _sse(
            {
                "type": "response.created",
                "response": {"id": "resp_first"},
                "sequence_number": 0,
            },
            {
                "type": "response.output_item.added",
                "output_index": 0,
                "item": item,
                "sequence_number": 1,
            },
            {
                "type": "response.output_item.done",
                "output_index": 0,
                "item": item,
                "sequence_number": 2,
            },
        )
        return httpx.Response(
            200,
            headers={"content-type": "text/event-stream"},
            text=events
            + response.text.replace('"output_index": 0', '"output_index": 1'),
        )

    transport.reply = respond
    result = await probe.run(body, "person", None)
    assert result.status == status
    assert "private" not in result.model_dump_json()
    if status == "verified":
        assert result.sent and result.accepted
        assert len(transport.calls) == 2 and result.turns[1].received == "none"
        assert result.sent_path == (
            "input[].encrypted_content" if encrypted else "previous_response_id"
        )
    else:
        assert len(transport.calls) == 1 and not result.sent and result.accepted is None


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("text", "expected"),
    [("PONG", "pong"), ("Other reply", "message_received"), ("  ", "empty_message")],
)
async def test_connection_checks_one_public_reply_without_reasoning_effort(
    monkeypatch, transport, text, expected
):
    body = admission(monkeypatch, reasoning=False)
    body = body.model_copy(
        update={"connection_only": True, "values": probe.ReasoningTestSettings()}
    )
    transport.reply = lambda request: reply(text, reasoning="private")
    result = await probe.run(body, "person", None)
    assert result.status == expected
    assert len(transport.calls) == 1
    payload = body_of(transport.calls[0])
    assert payload["messages"] == [
        {"role": "user", "content": "Reply with exactly PONG."}
    ]
    assert "reasoning_effort" not in payload and "tools" not in payload
    assert "private" not in result.model_dump_json()
    assert "Other reply" not in result.model_dump_json()
    assert result.sent_path is None


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("fields", "replay", "status", "sent", "calls"),
    [
        ({"reasoning": "private"}, "assistant_message", "verified", True, 3),
        ({"reasoning_content": "private"}, "assistant_message", "mismatch", True, 3),
        ({"reasoning": "private"}, "none", "disabled", False, 3),
        ({}, "assistant_message", "missing", False, 1),
        (
            {"reasoning_details": [{"type": "reasoning.encrypted", "data": "private"}]},
            "assistant_message",
            "unsupported",
            False,
            1,
        ),
    ],
)
async def test_real_serialization_and_evidence(
    monkeypatch, transport, fields, replay, status, sent, calls
):
    body = admission(monkeypatch, replay)

    def respond(request):
        messages = body_of(request)["messages"]
        if len(messages) == 1:
            return reply(**fields)
        marker = re.search(
            r"FRED-[0-9A-F]{16}", messages[1].get("reasoning_content", "")
        )
        return reply(f"FRED_TEST_KEY = {marker.group()}" if marker else "ABSENT")

    transport.reply = respond
    result = await probe.run(body, "person", None)
    assert result.status == status
    assert len(result.turns) == len(transport.calls) == calls
    assert result.sent is sent and result.accepted is (True if sent else None)
    assert "private" not in result.model_dump_json()
    assert "1572" not in result.model_dump_json()
    assert "FRED-" not in result.model_dump_json()
    first, *variants = map(body_of, transport.calls)
    assert len(first["messages"]) == 1
    assert first["max_tokens"] == 1024
    if variants:
        with_thinking, without_thinking = variants
        assistant = with_thinking["messages"][1]
        assert ("reasoning_content" in assistant) is sent
        assert "reasoning" not in assistant
        assert result.recall_with_thinking == ("exact" if sent else "absent")
        assert result.recall_without_thinking == "absent"
        assert with_thinking["max_tokens"] == without_thinking["max_tokens"] == 1024
        assistant.pop("reasoning_content", None)
        assert with_thinking == without_thinking
        assert "FRED-" not in json.dumps(without_thinking)
    assert isinstance(probe.request_admission, AsyncMock)
    assert probe.request_admission.call_args.kwargs["body"]["values"] == {
        "reasoning_write_transport": "reasoning_content",
        "reasoning_replay": replay,
    }


@pytest.mark.asyncio
async def test_refusal_shows_what_was_sent_without_provider_body_or_retry(
    monkeypatch, transport
):
    body = admission(monkeypatch)
    transport.reply = lambda _: (
        reply(reasoning="private")
        if len(transport.calls) == 1
        else httpx.Response(400, json={"error": {"message": "secret"}})
    )
    result = await probe.run(body, "person", None)
    assert len(transport.calls) == 2
    assert result.status == "rejected" and result.sent and result.accepted is False
    assert "secret" not in result.model_dump_json()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("status", "param", "expected"),
    [
        (400, "temperature", "temperature_rejected"),
        (422, "private_field", "rejected"),
        (401, None, "access_denied"),
        (403, "temperature", "access_denied"),
        (404, None, "model_not_found"),
    ],
)
async def test_connection_reports_only_known_rejection_causes(
    monkeypatch, transport, status, param, expected
):
    body = admission(monkeypatch, reasoning=False).model_copy(
        update={"connection_only": True, "values": probe.ReasoningTestSettings()}
    )
    transport.reply = lambda _: httpx.Response(
        status, json={"error": {"message": "private text", "param": param}}
    )
    result = await probe.run(body, "person", None)
    assert len(transport.calls) == 1
    assert result.status == expected
    assert "private" not in result.model_dump_json()


@pytest.mark.asyncio
async def test_stale_admission_and_arbitrary_connections_never_reach_model(
    monkeypatch, transport
):
    body = admission(monkeypatch)
    with pytest.raises(ValidationError):
        probe.ReasoningTestRequest.model_validate(
            {**body.model_dump(), "api_root": "https://invalid.invalid"}
        )
    with pytest.raises(HTTPException) as exc:
        await probe.run(
            body.model_copy(update={"organization_id": uuid4()}), "person", None
        )
    assert exc.value.status_code == 403 and not transport.calls


def test_replay_needs_original_opaque_item_or_reference_not_public_summary():
    summary = {
        "type": "reasoning",
        "summary": [{"type": "summary_text", "text": "public"}],
    }
    block = {**summary, "encrypted_content": "opaque"}
    answer = AIMessage(content=[block], response_metadata={"id": "resp_first"})
    assert probe._replayed(answer, "opaque_items", {"input": [block]})
    assert not probe._replayed(answer, "opaque_items", {"input": [summary]})
    assert not probe._replayed(
        answer, "opaque_items", {"input": [{**block, "encrypted_content": "other"}]}
    )
    assert probe._replayed(
        answer, "server_reference", {"previous_response_id": "resp_first"}
    )
    assert not probe._replayed(
        answer, "server_reference", {"previous_response_id": "resp_other"}
    )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("responses", "status", "recalls"),
    [
        (("ABSENT", "ABSENT"), "recall_failed", ("absent", "absent")),
        (("", "ABSENT"), "recall_failed", ("no_answer", "absent")),
        (("FRED-UNKNOWN", "invented"), "control_failed", ("other", "other")),
    ],
)
async def test_transport_acceptance_does_not_validate_recall(
    monkeypatch, transport, responses, status, recalls
):
    body = admission(monkeypatch)
    transport.reply = lambda _: (
        reply(reasoning="private")
        if len(transport.calls) == 1
        else reply(responses[len(transport.calls) - 2])
    )
    result = await probe.run(body, "person", None)
    assert result.status == status and result.sent and result.accepted
    assert (result.recall_with_thinking, result.recall_without_thinking) == recalls
    assert [turn.received for turn in result.turns] == ["reasoning", "none", "none"]
    assert [turn.displayable for turn in result.turns] == [True, False, False]


@pytest.mark.asyncio
async def test_timeout_keeps_completed_turn_but_never_confirms_acceptance(
    monkeypatch, transport
):
    body = admission(monkeypatch)

    def delayed(_):
        if len(transport.calls) == 1:
            return reply(reasoning="private")
        raise httpx.ReadTimeout("private")

    transport.reply = delayed
    result = await probe.run(body, "person", None)
    assert len(transport.calls) == 2
    assert result.status == "timeout" and result.sent and result.accepted is None
    assert len(result.turns) == 1 and "private" not in result.model_dump_json()


def test_signed_blocks_must_survive_whole():
    block = {"type": "thinking", "thinking": "text", "signature": "original"}
    answer = AIMessage(content=[block])

    def sent(item):
        return {"messages": [{"role": "assistant", "content": [item]}]}

    assert probe._replayed(answer, "content_blocks", sent(block))
    assert not probe._replayed(
        answer, "content_blocks", sent({**block, "signature": "other"})
    )
    assert not probe._replayed(
        answer, "reasoning", {"messages": [{"role": "assistant", "reasoning": "text"}]}
    )
