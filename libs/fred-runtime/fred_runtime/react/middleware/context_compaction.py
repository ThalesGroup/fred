# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

"""Bound ReAct model input using a checkpointed summary and the active turn."""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass
from itertools import takewhile
from typing import Annotated, NotRequired, TypedDict

from fred_core.kpi import BaseKPIWriter
from fred_sdk.contracts.context import BoundRuntimeContext
from fred_sdk.contracts.runtime import StatusRuntimeEvent
from langchain.agents.middleware import AgentMiddleware, AgentState
from langchain.agents.middleware.types import (
    ExtendedModelResponse,
    ModelRequest,
    ModelResponse,
    PrivateStateAttr,
)
from langchain.tools import ToolRuntime, tool
from langchain_core.exceptions import ContextOverflowError
from langchain_core.messages import (
    AIMessage,
    AnyMessage,
    BaseMessage,
    HumanMessage,
    SystemMessage,
    ToolMessage,
)
from langchain_core.messages.utils import count_tokens_approximately
from langchain_core.tools import BaseTool
from langgraph.config import get_config, get_stream_writer
from langgraph.types import Command
from pydantic import Field

from fred_runtime.runtime_support.checkpoints import CONTEXT_COMPACTION_PROGRESS
from fred_runtime.runtime_support.context_compaction import (
    _CHARS_PER_TOKEN,
    SummaryInput,
    _completed_turns,
    _message_tokens,
    _preloaded_skill,
    _recent_excerpt,
    _starts_turn,
    _summary_input,
    _summary_message,
    _turn_starts,
    compaction_threshold_percent,
    input_token_budget,
    should_compact,
    summarize_history,
)
from fred_runtime.runtime_support.current_date import current_date_instruction
from fred_runtime.runtime_support.llm_diagnostics import (
    classify_error,
    exception_chain,
)
from fred_runtime.runtime_support.user_identity import user_identity_instruction
from fred_runtime.support.tool_loop import ChatTurnTooLargeError

from .shared import state_messages
from .vision_attachments import vision_request_retry

logger = logging.getLogger(__name__)

_TOOL_PREVIEW_CHARS = 1_000
_TOOL_READ_CHARS = 2_000


class ConversationSummary(TypedDict):
    thread_id: str
    through_message_id: str
    text: str


class SummaryAttempt(TypedDict):
    thread_id: str
    user_message_id: str


class CompactionState(AgentState):
    context_summary: Annotated[NotRequired[ConversationSummary], PrivateStateAttr]
    context_summary_attempt: Annotated[NotRequired[SummaryAttempt], PrivateStateAttr]


@dataclass(frozen=True)
class Projection:
    messages: list[AnyMessage]
    before: int
    after: int
    use_reader: bool = False
    leading_count: int = 0
    previous_summary: bool = False
    summary_input: SummaryInput | None = None
    user_message_id: str | None = None


def _active_tool_result(
    messages: Sequence[BaseMessage], message_id: str
) -> ToolMessage | None:
    for message in reversed(messages):
        if _starts_turn(message):
            break
        if isinstance(message, ToolMessage) and message.id == message_id:
            return message
    return None


@tool
def read_context_tool_result(
    message_id: str,
    runtime: ToolRuntime,
    offset: Annotated[int, Field(ge=0)] = 0,
) -> str:
    """Read part of a previewed tool result from this turn using its message ID."""
    message = _active_tool_result(state_messages(runtime.state), message_id)
    if message is None or message.name == "read_context_tool_result":
        return "That tool result is unavailable in this turn."
    text = message.text
    end = min(offset + _TOOL_READ_CHARS, len(text))
    if offset >= len(text):
        return "There is no more text in that tool result."
    suffix = f"\nMore text is available at offset {end}." if end < len(text) else ""
    return text[offset:end] + suffix


def _fixed_tokens(request: ModelRequest, tools: list[BaseTool | dict]) -> int:
    tokens = count_tokens_approximately(
        [], tools=tools, chars_per_token=_CHARS_PER_TOKEN
    )
    if request.system_message is not None:
        tokens += _message_tokens([request.system_message])
    return tokens


def _summary_boundary(
    messages: Sequence[BaseMessage],
    summary: ConversationSummary | None,
    thread_id: str | None,
) -> int | None:
    if not thread_id or not summary or summary["thread_id"] != thread_id:
        return None
    seen_active_turn = False
    for i in range(len(messages) - 1, -1, -1):
        message = messages[i]
        if _starts_turn(message):
            seen_active_turn = True
        if (
            seen_active_turn
            and isinstance(message, AIMessage)
            and not message.tool_calls
            and message.id == summary["through_message_id"]
        ):
            return i + 1
    return None


def _retained_history(
    messages: list[AnyMessage],
    summary: ConversationSummary | None,
    thread_id: str | None,
) -> tuple[list[AnyMessage], HumanMessage | None, list[AnyMessage]]:
    leading = list(takewhile(lambda m: isinstance(m, SystemMessage), messages))
    boundary = _summary_boundary(messages, summary, thread_id)
    prior = (
        _summary_message(summary["text"]) if boundary is not None and summary else None
    )
    return leading, prior, messages[boundary or len(leading) :]


def _tool_preview(message: AnyMessage, reader_calls: set[str]) -> AnyMessage:
    if (
        not isinstance(message, ToolMessage)
        or not message.id
        or message.tool_call_id in reader_calls
    ):
        return message
    text = message.text
    if len(text) <= _TOOL_PREVIEW_CHARS:
        return message
    return message.model_copy(
        update={
            "content": (
                f"{text[:_TOOL_PREVIEW_CHARS]}\n\n"
                f"[Tool result preview. Use read_context_tool_result with message_id "
                f"`{message.id}` and offset {_TOOL_PREVIEW_CHARS} to read more.]"
            )
        }
    )


def _project(
    request: ModelRequest,
    tools: list[BaseTool | dict],
    input_budget: int,
    summary: ConversationSummary | None,
    thread_id: str | None,
    *,
    force: bool = False,
    system_reserve: int = 0,
) -> Projection:
    leading, prior, tail = _retained_history(request.messages, summary, thread_id)
    prior_for_summary = prior
    prefix: list[AnyMessage] = [*leading, *([prior] if prior else [])]
    fixed = _fixed_tokens(request, tools) + system_reserve
    before = fixed + _message_tokens([*prefix, *tail])
    if not force and not should_compact(
        before, input_budget, compaction_threshold_percent(request.model)
    ):
        return Projection([*prefix, *tail], before, before)

    starts = _turn_starts(tail)
    if not starts:
        return Projection([*prefix, *tail], before, before)

    active_start, active_user = starts[-1]
    active = tail[active_start:]
    completed = _completed_turns(tail, starts)

    recent: list[AnyMessage] = []
    if completed:
        start, end = completed[-1]
        recent = [
            m
            for m in tail[start : end - 1]
            if isinstance(m, HumanMessage) and not _preloaded_skill(m)
        ]
        recent.append(tail[end - 1])
    full_recent = recent

    def projected_tokens() -> int:
        return fixed + _message_tokens([*prefix, *recent, *active])

    after = projected_tokens()
    if after > input_budget and recent:
        recent = [_recent_excerpt(message) for message in recent]
        after = projected_tokens()
    use_reader = False
    if after > input_budget and read_context_tool_result in request.tools:
        reader_calls = {
            call_id
            for message in active
            if isinstance(message, AIMessage)
            for call in message.tool_calls
            if call["name"] == read_context_tool_result.name
            and (call_id := call.get("id"))
        }
        previews = [_tool_preview(message, reader_calls) for message in active]
        if any(preview is not message for preview, message in zip(previews, active)):
            active = previews
            use_reader = True
            fixed = _fixed_tokens(request, request.tools) + system_reserve
            after = projected_tokens()
    if after > input_budget and prior is not None:
        prefix = leading
        after = projected_tokens()
        prior = None
    if after > input_budget and recent:
        recent = []
        after = projected_tokens()
    if use_reader and full_recent:
        candidate_tokens = fixed + _message_tokens([*prefix, *full_recent, *active])
        if candidate_tokens <= input_budget:
            recent, after = full_recent, candidate_tokens

    summary_input = None
    if len(completed) > 1 and not force and after < input_budget:
        summary_input = _summary_input(
            tail, completed[:-1], prior_for_summary, input_budget - system_reserve
        )

    return Projection(
        messages=[*prefix, *recent, *active],
        before=before,
        after=after,
        use_reader=use_reader,
        leading_count=len(leading),
        previous_summary=prior is not None,
        summary_input=summary_input,
        user_message_id=tail[active_user].id,
    )


def _context_overflow(exc: Exception) -> bool:
    chain, _ = exception_chain(exc)
    if any(isinstance(cause, ContextOverflowError) for cause in chain):
        return True
    fields = classify_error(exc)
    return (
        fields.get("provider_error_name") == "context_length_exceeded"
        or fields.get("http_status") in {400, 413, 422}
        and any(
            phrase in str(cause).lower()
            for cause in chain
            for phrase in (
                "maximum context length",
                "context length exceeded",
                "exceeds the context window",
                "prompt is too long",
            )
        )
    )


class ContextCompactionMiddleware(AgentMiddleware):
    state_schema = CompactionState
    tools = [read_context_tool_result]

    def __init__(
        self, *, binding: BoundRuntimeContext, kpi: BaseKPIWriter | None
    ) -> None:
        super().__init__()
        self._kpi = kpi
        # The date is rendered again on every provider attempt. Its length stays fixed.
        suffixes = [
            current_date_instruction(),
            user_identity_instruction(binding.runtime_context),
        ]
        self._system_reserve = _message_tokens(
            [SystemMessage(text) for text in suffixes if text]
        )

    async def awrap_model_call(
        self,
        request: ModelRequest,
        handler: Callable[[ModelRequest], Awaitable[ModelResponse]],
    ) -> ModelResponse | ExtendedModelResponse:
        active_thread = (get_config().get("configurable") or {}).get("thread_id")
        thread_id = active_thread if isinstance(active_thread, str) else None
        state = request.state
        summary = state.get("context_summary")
        limit = input_token_budget(request.model)
        tools = [tool for tool in request.tools if tool is not read_context_tool_result]
        projection = await asyncio.to_thread(
            _project,
            request,
            tools,
            limit,
            summary,
            thread_id,
            system_reserve=self._system_reserve,
        )
        if projection.after > limit:
            raise ChatTurnTooLargeError(
                limit=limit, actual=projection.after, unit="tokens"
            )

        updates: dict = {}
        messages = projection.messages
        input_tokens = projection.after
        image_retry = vision_request_retry.get()
        summary_input = projection.summary_input
        if (
            thread_id
            and projection.user_message_id
            and summary_input
            and not (image_retry and image_retry.used)
        ):
            attempt = SummaryAttempt(
                thread_id=thread_id, user_message_id=projection.user_message_id
            )
            if attempt != state.get("context_summary_attempt"):
                updates["context_summary_attempt"] = attempt
                write_progress = get_stream_writer()
                write_progress(
                    StatusRuntimeEvent(
                        status=CONTEXT_COMPACTION_PROGRESS, detail="started"
                    )
                )
                try:
                    summarized = await summarize_history(
                        request,
                        handler,
                        summary_input.text,
                        kpi=self._kpi,
                        stream_usage=True,
                    )
                finally:
                    write_progress(
                        StatusRuntimeEvent(
                            status=CONTEXT_COMPACTION_PROGRESS, detail="finished"
                        )
                    )
                if summarized:
                    summary_message = _summary_message(summarized)
                    candidate = [
                        *messages[: projection.leading_count],
                        summary_message,
                        *messages[
                            projection.leading_count + projection.previous_summary :
                        ],
                    ]
                    old_cost = _message_tokens(
                        messages[
                            projection.leading_count : projection.leading_count
                            + projection.previous_summary
                        ]
                    )
                    candidate_tokens = (
                        projection.after - old_cost + _message_tokens([summary_message])
                    )
                    if candidate_tokens <= limit:
                        messages = candidate
                        input_tokens = candidate_tokens
                        updates["context_summary"] = ConversationSummary(
                            thread_id=thread_id,
                            through_message_id=summary_input.through_message_id,
                            text=summarized,
                        )

        model_request = request.override(
            messages=messages, tools=request.tools if projection.use_reader else tools
        )
        try:
            response = await handler(model_request)
        except Exception as exc:
            if (image_retry and image_retry.used) or not _context_overflow(exc):
                raise
            retry_limit = input_tokens * 4 // 5
            retry = await asyncio.to_thread(
                _project,
                request,
                tools,
                retry_limit,
                summary,
                thread_id,
                force=True,
                system_reserve=self._system_reserve,
            )
            if retry.after >= input_tokens or retry.after > limit:
                raise
            if image_retry is not None:
                image_retry.used = True
            logger.info(
                "event=react_context_overflow_retry input_tokens=%d", retry.after
            )
            try:
                response = await handler(
                    request.override(
                        messages=retry.messages,
                        tools=request.tools if retry.use_reader else tools,
                    )
                )
            except Exception as retry_exc:
                if not _context_overflow(retry_exc):
                    raise
                raise ContextOverflowError(
                    "The provider rejected the reduced model context."
                ) from retry_exc
            input_tokens = retry.after
        if input_tokens < projection.before:
            logger.info(
                "event=react_context_compacted input_tokens_before=%d input_tokens_after=%d",
                projection.before,
                input_tokens,
            )
        if not updates:
            return response
        return ExtendedModelResponse(
            model_response=response, command=Command(update=updates)
        )
