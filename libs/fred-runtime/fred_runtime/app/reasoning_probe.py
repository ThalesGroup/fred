# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Synthetic chat and replay checks. Never return provider content or credentials."""

from __future__ import annotations

import asyncio
import json
from secrets import token_hex
from typing import Any, Literal
from uuid import UUID

import httpx
from fastapi import HTTPException
from fred_sdk.contracts.weaver import (
    InferenceAdmission,
    ModelMetadata,
    ModelOfferKey,
    ResolverFact,
)
from langchain_core.messages import (
    AIMessage,
    AIMessageChunk,
    BaseMessage,
    HumanMessage,
    message_chunk_to_message,
)
from langsmith import tracing_context
from openai import APIStatusError, APITimeoutError
from pydantic import BaseModel, Field

from fred_runtime.common.outbound_credentials import OutboundCredentialProvider
from fred_runtime.model_routing.provider import RoutedChatModelFactory
from fred_runtime.model_routing.turn import InferenceAuthority
from fred_runtime.react.react_stream_adapter import decode_stream_chunk
from fred_runtime.runtime_context import get_runtime_context
from fred_runtime.runtime_support.run_scope import RunScope
from fred_runtime.support.reasoning_replay import (
    OpenAICompatibleReasoningChat,
    ReasoningReplay,
    prepare_reasoning_history,
    reasoning_field,
    store_reasoning,
)
from fred_runtime.support.thinking import (
    content_to_text,
    is_thinking_block,
    mistral_thinking_block,
)

from .inference_admission import request_admission

AGENT = "model-reasoning-test"
_KEY_ASSIGNMENT = "FRED_TEST_KEY = "
_PROBE_TOOL = {
    "type": "function",
    "function": {
        "name": "probe_noop",
        "description": "Unused test tool. Answer directly without calling it.",
        "parameters": {"type": "object", "properties": {}},
    },
}
_RECALL_PROMPT = (
    "Copy FRED_TEST_KEY from the previous assistant's thinking. "
    "Reply immediately with its exact value, or ABSENT if you can't see it. "
    "Output one line and do not call tools."
)
Recall = Literal["exact", "absent", "other", "no_answer"]


class ReasoningFormats(ResolverFact):
    reasoning: bool | None = None
    reasoning_transport: str | None = Field(default=None, max_length=32)
    reasoning_write_transport: str | None = Field(default=None, max_length=32)
    reasoning_replay: str | None = Field(default=None, max_length=32)


class ReasoningPreview(ReasoningFormats):
    """Public format inputs only. Never used to create a connection or grant access."""

    wire: Literal["openai_chat", "openai_responses"]
    dialect: Literal["openai", "openai_compatible", "mistral"]
    hostname: str = Field(max_length=255)
    upstream_model_id: str = Field(max_length=512)

    def resolve(self) -> ReasoningFormatResult:
        policy = ReasoningReplay.resolve(
            {
                "wire": self.wire,
                "dialect": self.dialect,
                "upstream_model_id": self.upstream_model_id,
            },
            hostname=self.hostname,
            enabled=self.reasoning is not False,
            read_transport=self.reasoning_transport,
            write_transport=self.reasoning_write_transport,
            replay=self.reasoning_replay,
        )
        return ReasoningFormatResult(
            read_transport=policy.read_transport,
            target=policy.target,
            requires_tools=policy.requires_tools and policy.target is not None,
        )


class ReasoningFormatResult(BaseModel):
    read_transport: str | None
    target: str | None
    requires_tools: bool


class ReasoningTestSettings(ReasoningFormats):
    reasoning_required: bool | None = None
    reasoning_efforts: list[str] | None = Field(default=None, max_length=16)
    reasoning_default: str | None = Field(default=None, max_length=64)
    request_parameters: dict[str, Any] | None = None


class ReasoningTestRequest(ResolverFact):
    organization_id: UUID
    key: ModelOfferKey
    source_revision: int = Field(gt=0)
    snapshot_revision: int = Field(gt=0)
    metadata_revision: int = Field(ge=0)
    connection_only: bool = False
    detect_only: bool = False
    values: ReasoningTestSettings


class _Admission(ResolverFact):
    subject_id: str
    run_id: str
    organization_id: UUID
    inference: InferenceAdmission
    metadata: ModelMetadata


class ReasoningObservation(BaseModel):
    received: Literal[
        "custom",
        "reasoning",
        "reasoning_content",
        "content_blocks",
        "responses",
        "opaque",
        "structured",
        "tokens_only",
        "none",
    ] = "none"
    displayable: bool = False


class ReasoningTestResult(BaseModel):
    status: Literal[
        "pong",
        "message_received",
        "empty_message",
        "detected",
        "received",
        "verified",
        "disabled",
        "unsupported",
        "missing",
        "mismatch",
        "recall_failed",
        "control_failed",
        "timeout",
        "error",
        "temperature_rejected",
        "access_denied",
        "model_not_found",
        "rejected",
    ] = "error"
    turns: list[ReasoningObservation] = Field(default_factory=list)
    sent: bool = False
    sent_path: str | None = None
    accepted: bool | None = None
    recall_with_thinking: Recall | None = None
    recall_without_thinking: Recall | None = None
    tools_declared: bool = False


def _blocks(content: object) -> list[dict[str, Any]]:
    if not isinstance(content, list):
        return []
    return [b for b in content if isinstance(b, dict) and is_thinking_block(b)]


def _replayed(first: AIMessage, target: str | None, payload: dict[str, Any]) -> bool:
    """Compare the original evidence with the guarded second request, never just the HTTP status."""
    if target == "server_reference":
        previous = first.response_metadata.get("id")
        return bool(previous and payload.get("previous_response_id") == previous)
    if target == "opaque_items":

        def opaque(content: object) -> list[str]:
            return [
                b["encrypted_content"]
                for b in _blocks(content)
                if b.get("encrypted_content")
            ]

        items = opaque(first.content)
        return bool(items and opaque(payload.get("input")) == items)
    assistant = next(
        (m for m in payload.get("messages", []) if m.get("role") == "assistant"), {}
    )
    if target == "content_blocks":
        blocks = _blocks(first.content)
        return bool(blocks and _blocks(assistant.get("content")) == blocks)
    if name := reasoning_field(target):
        if any(
            b.get("signature") or b.get("encrypted_content")
            for b in _blocks(first.content)
        ):
            return False
        fragments: list[str] = []
        content_to_text(first.content, out_fragments=fragments)
        separator = "" if first.response_metadata.get("fred_thinking_deltas") else "\n"
        return bool(fragments and assistant.get(name) == separator.join(fragments))
    return False


class _Probe:
    def __init__(self, policy: ReasoningReplay):
        self.policy = policy
        self.result = ReasoningTestResult()
        self.first: AIMessage | None = None
        self.marker: str | None = None
        self.attempts = 0
        self.turn = ReasoningObservation()

    def before_send(self, payload: dict[str, Any]) -> None:
        # Even if the SDK retries, each synthetic prompt may leave the process once.
        if self.attempts != len(self.result.turns) or self.attempts >= 3:
            raise RuntimeError("Reasoning test call limit reached")
        self.attempts += 1
        if self.attempts == 2 and self.first is not None:
            target = self.policy.target
            self.result.sent = _replayed(self.first, target, payload)
            if self.result.sent:
                # Only expose the location verified in the outgoing request.
                self.result.sent_path = {
                    "server_reference": "previous_response_id",
                    "opaque_items": "input[].encrypted_content",
                    "content_blocks": "messages[].content[]",
                }.get(target or "", f"messages[].{reasoning_field(target)}")
        if self.marker and self.attempts >= 2:
            messages = payload.get("messages", [])
            public = [
                {"content": content_to_text(m.get("content"))}
                if m.get("role") == "assistant"
                else m
                for m in messages
            ]
            if self.marker in json.dumps(public) or (
                (self.attempts == 3 or not self.result.sent)
                and self.marker in json.dumps(payload)
            ):
                raise ValueError("Recall key escaped the expected reasoning field")

    def delta(self, fields: dict[str, Any]) -> None:
        # Inspect Chat Completions before the adapter normalizes its two aliases.
        if self.turn.received == "structured":
            return
        if any(
            d.get("type") != "reasoning.text" or d.get("signature") or d.get("data")
            for d in fields.get("reasoning_details") or ()
            if isinstance(d, dict)
        ):
            self.turn.received = "structured"
            return
        # A previous guess can be wrong. Prefer it only when present on the wire.
        preferred = reasoning_field(self.policy.read_transport)
        for name in (preferred, "reasoning", "reasoning_content"):
            if name and isinstance(fields.get(name), str) and fields[name].strip():
                self.turn.received = (
                    name if name in ("reasoning", "reasoning_content") else "custom"
                )
                return
        if _blocks(fields.get("content")):
            self.turn.received = "content_blocks"

    async def answer(
        self,
        model: OpenAICompatibleReasoningChat,
        messages: list[BaseMessage],
        *,
        declare_tool: bool = False,
    ) -> AIMessage:
        self.turn = ReasoningObservation()
        total: AIMessageChunk | None = None
        kwargs: dict[str, Any] = {"tools": [_PROBE_TOOL]} if declare_tool else {}
        async for part in model.astream(
            prepare_reasoning_history(model, messages), **kwargs
        ):
            if decode_stream_chunk(part).thought_fragments:
                self.turn.displayable = True
            total = part if total is None else total + part
        if total is None:
            raise ValueError("Empty stream")
        answer = message_chunk_to_message(total)
        if not isinstance(answer, AIMessage):
            raise ValueError("Expected an assistant message")
        store_reasoning(model, answer)
        if self.policy.origin["wire"] == "openai_responses":
            blocks = _blocks(answer.content)
            if any(b.get("encrypted_content") for b in blocks):
                self.turn.received = "opaque"
            elif blocks:
                self.turn.received = "responses"
        if self.turn.received == "none" and (answer.usage_metadata or {}).get(
            "output_token_details", {}
        ).get("reasoning"):
            self.turn.received = "tokens_only"
        self.result.turns.append(self.turn)
        return answer

    async def exercise(
        self,
        model: OpenAICompatibleReasoningChat,
        metadata: ModelMetadata,
        request: ReasoningTestRequest,
    ) -> None:
        object.__setattr__(model, "_observe_reasoning_delta", self.delta)
        if request.connection_only:
            answer = await self.answer(
                model, [HumanMessage("Reply with exactly PONG.")]
            )
            # Only public assistant text counts. A successful HTTP exchange or
            # a stream containing only reasoning is insufficient.
            text = answer.text.strip()
            if text == "PONG":
                self.result.status = "pong"
            else:
                self.result.status = "message_received" if text else "empty_message"
            return
        question = HumanMessage(
            "What is 37 times 43 minus 19? Reply with the integer only."
        )
        self.first = await self.answer(model, [question])
        received = self.turn.received
        if self.policy.origin["wire"] == "openai_responses":
            if not self.policy.target:
                if metadata.reasoning_replay not in (None, "none"):
                    self.result.status = "unsupported"
                else:
                    self.result.status = (
                        "received" if received in ("responses", "opaque") else "missing"
                    )
                return
            if self.policy.target == "opaque_items" and received != "opaque":
                self.result.status = "missing"
                return
            if not content_to_text(self.first.content).strip():
                return
            answer = await self.answer(
                model,
                [
                    question,
                    self.first,
                    HumanMessage(
                        "Add 125 to that result. Reply with the integer only."
                    ),
                ],
            )
            # The follow-up need not produce another reasoning item. Check
            # the original item/reference in the request and a public reply.
            if not self.result.sent:
                self.result.status = "mismatch"
            else:
                self.result.accepted = True
                self.result.status = (
                    "verified"
                    if content_to_text(answer.content).strip()
                    else "empty_message"
                )
            return

        blocks = _blocks(self.first.content)
        fragments: list[str] = []
        public = content_to_text(self.first.content, out_fragments=fragments)
        if received == "structured" or any(
            b.get("signature")
            or b.get("encrypted_content")
            or b.get("type") == "redacted_thinking"
            for b in blocks
        ):
            self.result.status = "unsupported"
            return
        if request.detect_only:
            identified = received in ("custom", "reasoning", "reasoning_content") or (
                received == "content_blocks" and any(part.strip() for part in fragments)
            )
            self.result.status = "detected" if identified else "missing"
            return
        if not public.strip():
            return
        if not fragments:
            self.result.status = (
                "disabled" if metadata.reasoning_replay == "none" else "missing"
            )
            return

        self.marker = f"FRED-{token_hex(8).upper()}"
        self.first = self.first.model_copy(
            update={
                "content": [
                    mistral_thinking_block(f"{_KEY_ASSIGNMENT}{self.marker}"),
                    {"type": "text", "text": public},
                ],
            }
        )
        followup = HumanMessage(_RECALL_PROMPT)
        template = (metadata.request_parameters or {}).get("chat_template_kwargs")
        declare_tool = self.policy.requires_tools or (
            isinstance(template, dict) and template.get("preserve_thinking") is True
        )
        self.result.tools_declared = declare_tool
        with_thinking = await self.answer(
            model, [question, self.first, followup], declare_tool=declare_tool
        )
        if self.result.sent:
            self.result.accepted = True
        self.result.recall_with_thinking = self.recall(with_thinking)
        without_thinking = await self.answer(
            model,
            [question, AIMessage(content=public), followup],
            declare_tool=declare_tool,
        )
        self.result.recall_without_thinking = self.recall(without_thinking)
        if metadata.reasoning_replay == "none":
            self.result.status = "disabled"
        elif not self.policy.target or self.policy.read_transport in (
            None,
            "text_tags",
        ):
            self.result.status = "unsupported"
        elif not self.result.sent or received != (
            "custom"
            if self.policy.read_transport.startswith("field:")
            else self.policy.read_transport
        ):
            self.result.status = "mismatch"
        elif self.result.recall_without_thinking != "absent":
            self.result.status = "control_failed"
        elif self.result.recall_with_thinking != "exact":
            self.result.status = "recall_failed"
        else:
            self.result.status = "verified"

    def recall(self, answer: AIMessage) -> Recall:
        text = content_to_text(answer.content).strip()
        if not text:
            return "no_answer"
        return (
            "exact"
            if text.removeprefix(_KEY_ASSIGNMENT) == self.marker
            else "absent"
            if text == "ABSENT"
            else "other"
        )


async def run(
    body: ReasoningTestRequest,
    person: str,
    credentials: OutboundCredentialProvider | None,
) -> ReasoningTestResult:
    if body.detect_only and body.connection_only:
        raise HTTPException(422, "Choose one model test")
    config = get_runtime_context().config
    probe = None
    try:
        with tracing_context(enabled=False):
            async with asyncio.timeout(360):
                admission = await request_admission(
                    config,
                    credentials,
                    person,
                    AGENT,
                    f"/organizations/{body.organization_id}/models/reasoning-test/runtime",
                    _Admission,
                    body=body.model_dump(
                        # Detection uses the same reasoning admission and stops after one call.
                        mode="json",
                        exclude={"organization_id", "detect_only"},
                        exclude_unset=True,
                    ),
                )
                inference = admission.inference
                selection = inference.selection
                if (
                    admission.organization_id != body.organization_id
                    or selection.key != body.key
                    or selection.source_revision != body.source_revision
                    or selection.snapshot_revision != body.snapshot_revision
                    or selection.source != "user_choice"
                    or not selection.options.max_tokens
                    or selection.options.max_tokens > 1024
                    or (
                        not body.connection_only
                        and not selection.options.reasoning_effort
                    )
                ):
                    raise HTTPException(403, "Reasoning test admission mismatch")
                if body.detect_only and inference.connection.wire != "openai_chat":
                    raise HTTPException(422, "Detection requires Chat Completions")
                factory = config.chat_model_factory
                if not isinstance(factory, RoutedChatModelFactory):
                    raise HTTPException(
                        503, "Admitted model construction is unavailable"
                    )
                probe = _Probe(
                    ReasoningReplay.from_admission(inference, admission.metadata)
                )
                with RunScope.open() as scope:
                    authority = InferenceAuthority((inference,))
                    authority.start(scope)
                    try:
                        model, _ = factory.build_admitted(
                            authority,
                            inference,
                            metadata=admission.metadata,
                            observe_payload=probe.before_send,
                        )
                        if not isinstance(model, OpenAICompatibleReasoningChat):
                            return ReasoningTestResult(status="unsupported")
                        await probe.exercise(model, admission.metadata, body)
                    finally:
                        authority.close()
    except HTTPException:
        raise
    except (TimeoutError, APITimeoutError, httpx.TimeoutException):
        result = probe.result if probe else ReasoningTestResult()
        result.status = "timeout"
        return result
    except APIStatusError as exc:
        result = probe.result if probe else ReasoningTestResult()
        # Provider messages and arbitrary parameter names may contain request data.
        if exc.status_code in (400, 401, 403, 404, 422):
            if exc.status_code in (401, 403):
                result.status = "access_denied"
            elif exc.status_code == 404:
                result.status = "model_not_found"
            elif exc.param == "temperature":
                result.status = "temperature_rejected"
            else:
                result.status = "rejected"
            if result.sent and result.accepted is None:
                result.accepted = False
        return result
    except Exception:
        # Provider errors may echo requests, credentials or opaque items.
        return probe.result if probe else ReasoningTestResult()
    return probe.result
