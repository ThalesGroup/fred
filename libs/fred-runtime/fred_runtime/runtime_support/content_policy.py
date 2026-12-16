# Copyright Thales 2026
# Licensed under the Apache License, Version 2.0.
"""Normalize structured provider content-policy decisions at model boundaries."""

from __future__ import annotations

import re
from collections.abc import Iterable, Iterator, Sequence
from contextlib import contextmanager
from itertools import islice

from fred_core.history.history_schema import (
    MAX_CONTENT_DOCUMENTS,
    ContentInputKind,
    ContentNotice,
    ContentPolicyContext,
    ContentPolicyReason,
)
from fred_core.model.content_policy import classify_model_error, classify_model_message
from fred_sdk.contracts.context import ToolInvocationResult
from langchain_core.language_models import BaseChatModel
from langchain_core.messages import (
    BaseMessage,
    HumanMessage,
    SystemMessage,
    ToolMessage,
)

from fred_runtime.execution_errors import UserFacingExecutionError

from .llm_diagnostics import exception_chain

_DOCUMENT_UID = re.compile(r"[A-Za-z0-9_-]{1,255}")


class ContentPolicyError(UserFacingExecutionError):
    def __init__(
        self,
        notice: ContentNotice,
        *,
        context: ContentPolicyContext | None = None,
        reason: ContentPolicyReason | None = None,
    ) -> None:
        if notice.origin == "tool":
            message = "A tool blocked content in this turn."
        elif notice.kind == "model_refusal":
            message = "The model declined to answer."
        else:
            message = "The model provider blocked content in this turn."
        super().__init__(message)
        self.notice = notice
        self.context = context
        self.reason: ContentPolicyReason | None = reason


def content_policy_error_from_exception(
    exc: BaseException,
) -> ContentPolicyError | None:
    """Find the typed decision after model or tool middleware wraps it."""
    chain, _ = exception_chain(exc)
    return next((item for item in chain if isinstance(item, ContentPolicyError)), None)


def notice_from_exception(exc: BaseException) -> ContentNotice | None:
    error = content_policy_error_from_exception(exc)
    return error.notice if error is not None else None


def content_document_uids(values: Iterable[object]) -> tuple[str, ...]:
    """Bound trusted references before they enter a public error envelope."""
    selected: dict[str, None] = {}
    for uid in values:
        if isinstance(uid, str) and _DOCUMENT_UID.fullmatch(uid):
            selected[uid] = None
            if len(selected) == MAX_CONTENT_DOCUMENTS:
                break
    return tuple(selected)


def _tool_document_uids(results: Sequence[ToolMessage]) -> Iterator[object]:
    for message in reversed(results):
        artifact = message.artifact
        if (
            not isinstance(artifact, ToolInvocationResult)
            or artifact.is_error
            or message.status == "error"
        ):
            continue
        if artifact.tool_ref in {
            "read_document",
            "summarize_document",
            "extract_from_document",
        }:
            yield from (
                block.data.get("document_uid")
                for block in islice(artifact.blocks, 32)
                if block.text and block.data
            )
        for block in islice(artifact.blocks, 32):
            if (document_uids := block.document_context_uids) is not None:
                yield from islice(document_uids, 128)
        yield from (hit.uid for hit in islice(artifact.sources, 32) if hit.content)


def _with_context(
    notice: ContentNotice,
    messages: Sequence[BaseMessage],
    *,
    has_other_inputs: bool,
    has_system_message: bool,
    conversation_messages: bool,
    reason: ContentPolicyReason | None = None,
) -> ContentPolicyError:
    """Describe the blocked call without promoting context to a known cause."""
    inputs: list[ContentInputKind] = []
    if has_system_message or any(isinstance(m, SystemMessage) for m in messages):
        inputs.append("system_instructions")
    last_human = next(
        (
            i
            for i in range(len(messages) - 1, -1, -1)
            if isinstance(messages[i], HumanMessage)
        ),
        None,
    )
    if conversation_messages and last_human is not None:
        inputs.append("current_message")
        if any(not isinstance(messages[i], SystemMessage) for i in range(last_human)):
            inputs.append("conversation_history")
    elif any(
        not isinstance(message, (SystemMessage, ToolMessage)) for message in messages
    ):
        inputs.append("model_input")
    tool_results = [m for m in messages if isinstance(m, ToolMessage)]
    if tool_results:
        inputs.append("tool_results")

    system_origin = False
    if (
        notice.kind == "prompt_blocked"
        and len(messages) == 1
        and not (has_other_inputs or has_system_message)
    ):
        message = messages[0]
        if (
            isinstance(message, (HumanMessage, SystemMessage))
            and isinstance(message.content, str)
            and not message.additional_kwargs
            and not message.name
        ):
            if isinstance(message, HumanMessage) and conversation_messages:
                notice = notice.model_copy(update={"origin": "user_message"})
            elif isinstance(message, SystemMessage):
                system_origin = True
    return ContentPolicyError(
        notice,
        context=ContentPolicyContext(
            system_instructions_are_origin=system_origin,
            evaluated_inputs=tuple(inputs),
            related_document_uids=content_document_uids(
                _tool_document_uids(tool_results)
            ),
        ),
        reason=reason,
    )


@contextmanager
def normalize_model_error(
    model: BaseChatModel,
    messages: Sequence[BaseMessage],
    *,
    has_other_inputs: bool = False,
    has_system_message: bool = False,
    conversation_messages: bool = True,
) -> Iterator[None]:
    try:
        yield
    except Exception as exc:
        decision = classify_model_error(model, exc, passthrough=(ContentPolicyError,))
        if decision is None:
            raise
        raise _with_context(
            decision.notice,
            messages,
            has_other_inputs=has_other_inputs,
            has_system_message=has_system_message,
            conversation_messages=conversation_messages,
            reason=decision.reason,
        ) from exc


def check_model_message(
    model: BaseChatModel,
    message: BaseMessage,
    messages: Sequence[BaseMessage],
    *,
    has_other_inputs: bool = False,
    has_system_message: bool = False,
    conversation_messages: bool = True,
) -> None:
    notice = classify_model_message(model, message)
    if notice is not None:
        raise _with_context(
            notice,
            messages,
            has_other_inputs=has_other_inputs,
            has_system_message=has_system_message,
            conversation_messages=conversation_messages,
        )
