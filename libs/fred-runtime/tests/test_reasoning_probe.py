# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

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
from test_inference_connection import COMPATIBLE, _sse, admission_of, body_of, routed
from test_inference_connection import transport as transport


def admission(monkeypatch, replay="assistant_message"):
    inference = admission_of(
        COMPATIBLE, max_tokens=1024, reasoning_effort="high"
    ).inference
    selection = inference.selection.model_copy(update={"source": "user_choice"})
    metadata = ModelMetadata(
        chat=True,
        chat_provenance=None,
        display_name=None,
        context_window_tokens=None,
        max_input_tokens=None,
        max_output_tokens=None,
        reasoning=True,
        reasoning_transport="reasoning",
        reasoning_write_transport="reasoning_content",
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
            config=SimpleNamespace(chat_model_factory=routed(COMPATIBLE))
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


def reply(**fields):
    event = {
        "id": "answer",
        "model": "test",
        "created": 0,
        "object": "chat.completion.chunk",
        "choices": [
            {
                "index": 0,
                "delta": {"role": "assistant", "content": "1572", **fields},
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
    ("fields", "replay", "status", "sent"),
    [
        ({"reasoning": "private"}, "assistant_message", "verified", True),
        ({"reasoning_content": "private"}, "assistant_message", "mismatch", True),
        ({"reasoning": "private"}, "none", "disabled", False),
        ({}, "assistant_message", "missing", False),
        (
            {"reasoning_details": [{"type": "reasoning.encrypted", "data": "private"}]},
            "assistant_message",
            "unsupported",
            False,
        ),
    ],
)
async def test_real_serialization_and_evidence(
    monkeypatch, transport, fields, replay, status, sent
):
    body = admission(monkeypatch, replay)
    transport.reply = lambda _: reply(**fields)
    result = await probe.run(body, "person", None)
    assert result.status == status
    assert len(result.turns) == len(transport.calls) == 2
    assert result.sent is sent and result.accepted is (True if sent else None)
    assert "private" not in result.model_dump_json()
    assert "1572" not in result.model_dump_json()
    first, second = map(body_of, transport.calls)
    assert len(first["messages"]) == 1
    assert first["max_tokens"] == second["max_tokens"] == 1024
    assistant = second["messages"][1]
    assert ("reasoning_content" in assistant) is sent
    assert "reasoning" not in assistant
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
async def test_two_successful_responses_with_reasoning_only_on_first_turn(
    monkeypatch, transport
):
    body = admission(monkeypatch)
    transport.reply = lambda _: (
        reply(reasoning="private") if len(transport.calls) == 1 else reply()
    )
    result = await probe.run(body, "person", None)
    assert result.status == "missing" and result.sent and result.accepted
    assert [turn.received for turn in result.turns] == ["reasoning", "none"]
    assert [turn.displayable for turn in result.turns] == [True, False]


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
