# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

"""Shared token budgets and bounded conversation summarization."""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass
from math import ceil

from fred_core.kpi import BaseKPIWriter, KPIActor
from langchain.agents.middleware.types import ModelRequest, ModelResponse
from langchain_core.language_models.chat_models import BaseChatModel
from langchain_core.messages import (
    AIMessage,
    AnyMessage,
    BaseMessage,
    HumanMessage,
    SystemMessage,
    ToolMessage,
)
from langchain_core.messages.utils import count_tokens_approximately
from langchain_core.runnables.config import (
    ensure_config,
    merge_configs,
    set_config_context,
)
from langgraph.config import get_stream_writer
from langgraph.constants import TAG_NOSTREAM
from langgraph.errors import GraphBubbleUp

from .authority import RunStopError
from .context_summary_prompt import CONTEXT_SUMMARY_INSTRUCTIONS
from .llm_diagnostics import REACT_INPUT_LIMIT_METADATA
from .model_metadata import (
    CONTEXT_COMPACTION_THRESHOLD_METADATA,
    DEFAULT_CONTEXT_COMPACTION_THRESHOLD_PERCENT,
    runtime_metadata_from_message,
)
from .turn_steering import INLINE_STEERING_PREAMBLE

logger = logging.getLogger(__name__)

UNKNOWN_INPUT_TOKENS = 16_000
_CHARS_PER_TOKEN = 1.3
_SUMMARY_INPUT_CHARS = 32_000
_SUMMARY_CHARS = 2_400
_RECENT_MESSAGE_CHARS = 1000
_SUMMARY_SOURCE = "context_compaction"
_SUMMARY_PROMPT = SystemMessage(
    f"{CONTEXT_SUMMARY_INSTRUCTIONS}\nUse at most 400 words and {_SUMMARY_CHARS} characters."
)


class ContextSummaryUnavailable(ValueError):
    """The routed model failed to produce a summary."""


@dataclass(frozen=True)
class ContextSummaryUsage:
    usage: dict[str, int]


@dataclass(frozen=True)
class SummaryInput:
    text: str
    through_message_id: str


def input_token_budget(model: BaseChatModel) -> int:
    """Return the same routed input limit for model calls and the composer."""
    profile = model.profile or {}
    return (model.metadata or {}).get(
        REACT_INPUT_LIMIT_METADATA, profile.get("max_input_tokens")
    ) or UNKNOWN_INPUT_TOKENS


def _preloaded_skill(message: BaseMessage) -> bool:
    return isinstance(message, HumanMessage) and (message.id or "").startswith("skill:")


def _starts_turn(message: BaseMessage) -> bool:
    if not isinstance(message, HumanMessage) or _preloaded_skill(message):
        return False
    if (message.id or "").startswith("steered:"):
        return bool(
            message.additional_kwargs.get("fred_turn_start")
        ) or not message.text.startswith(INLINE_STEERING_PREAMBLE)
    return message.additional_kwargs.get("lc_source") not in {
        _SUMMARY_SOURCE,
        "summarization",
        "pinned_skill",
    }


def _turn_starts(messages: Sequence[BaseMessage]) -> list[tuple[int, int]]:
    starts = []
    for i, message in enumerate(messages):
        if not _starts_turn(message):
            continue
        start = i
        while start and _preloaded_skill(messages[start - 1]):
            start -= 1
        starts.append((start, i))
    return starts


def _completed_turns(
    messages: Sequence[BaseMessage], starts: Sequence[tuple[int, int]]
) -> list[tuple[int, int]]:
    return [
        (start, end)
        for (start, _), (end, _) in zip(starts, starts[1:])
        if isinstance(final := messages[end - 1], AIMessage) and not final.tool_calls
    ]


def _message_tokens(messages: Sequence[BaseMessage]) -> int:
    tokens = count_tokens_approximately(
        messages, chars_per_token=_CHARS_PER_TOKEN, tokens_per_image=4096
    )
    # LangChain assumes list-valued AI content contains the native tool arguments.
    for message in messages:
        if (
            isinstance(message, AIMessage)
            and isinstance(message.content, list)
            and message.tool_calls
        ):
            tokens += ceil(len(repr(message.tool_calls)) / _CHARS_PER_TOKEN)
    return tokens


def _summary_message(text: str) -> HumanMessage:
    return HumanMessage(
        f"Summary of earlier completed turns. Resolve references through current tools.\n\n{text}",
        additional_kwargs={"lc_source": _SUMMARY_SOURCE},
    )


def _recent_excerpt(message: AnyMessage) -> AnyMessage:
    text = message.text
    if len(text) > _RECENT_MESSAGE_CHARS:
        text = f"{text[:_RECENT_MESSAGE_CHARS]}\n[Earlier message excerpt]"
    return message.model_copy(update={"content": text})


def _summary_input(
    history: Sequence[BaseMessage],
    turns: Sequence[tuple[int, int]],
    prior: HumanMessage | None,
    input_budget: int,
) -> SummaryInput | None:
    parts: list[str] = [prior.text] if prior else []
    history_tokens = max(
        0, input_budget - _message_tokens([_SUMMARY_PROMPT, HumanMessage("")])
    )
    remaining = min(
        _SUMMARY_INPUT_CHARS, input_budget, int(history_tokens * _CHARS_PER_TOKEN)
    ) - sum(len(part) + 2 for part in parts)
    through = None
    for start, end in turns:
        final = history[end - 1]
        if not final.id:
            break
        turn = history[start:end]
        opening = next(message for message in turn if _starts_turn(message))
        details = []
        detail_budget = 600
        for message in turn:
            if detail_budget < 60:
                break
            if (
                message is not opening
                and isinstance(message, (HumanMessage, ToolMessage))
                and not _preloaded_skill(message)
            ):
                detail = (
                    f"{message.type}\n{message.text[: min(300, detail_budget - 16)]}"
                )
                details.append(detail)
                detail_budget -= len(detail) + 2
        part = "\n\n".join(
            [
                f"user\n{opening.text[:1000]}",
                *details,
                f"assistant\n{final.text[:1000]}",
            ]
        )
        if len(part) + 2 > remaining:
            break
        parts.append(part)
        remaining -= len(part) + 2
        through = final.id
    return SummaryInput("\n\n".join(parts), through) if through else None


async def summarize_history(
    request: ModelRequest,
    handler: Callable[[ModelRequest], Awaitable[ModelResponse]],
    history: str,
    *,
    kpi: BaseKPIWriter | None,
    stream_usage: bool = False,
    on_usage: Callable[[dict[str, int]], None] | None = None,
) -> str:
    """Summarize bounded history with the same model policy for both triggers."""
    summary_request = request.override(
        system_message=_SUMMARY_PROMPT,
        messages=[HumanMessage(history)],
        tools=[],
        tool_choice=None,
        response_format=None,
    )
    config = merge_configs(ensure_config(), {"tags": [TAG_NOSTREAM]})

    async def invoke_summary() -> ModelResponse:
        return await handler(summary_request)

    try:
        async with asyncio.timeout(20):
            with set_config_context(config) as context:
                response = await asyncio.create_task(invoke_summary(), context=context)
        message = response.result[-1] if response.result else None
        if (stream_usage or on_usage is not None) and isinstance(message, AIMessage):
            _, usage, _ = runtime_metadata_from_message(message)
            if usage:
                if stream_usage:
                    get_stream_writer()(ContextSummaryUsage(usage))
                if on_usage is not None:
                    on_usage(usage)
        text = (
            message.text.strip()[:_SUMMARY_CHARS]
            if isinstance(message, AIMessage)
            else ""
        )
    except (RunStopError, GraphBubbleUp):
        raise
    except Exception as exc:
        logger.warning(
            "event=context_summary_failed exception_type=%s",
            type(exc).__name__,
        )
        text = ""
    if kpi is not None:
        kpi.count(
            "agent.context_summary_total",
            1,
            dims={"status": "ok" if text else "error"},
            actor=KPIActor(type="system"),
        )
    return text


def compaction_threshold_percent(model: BaseChatModel) -> int:
    return (model.metadata or {}).get(
        CONTEXT_COMPACTION_THRESHOLD_METADATA,
        DEFAULT_CONTEXT_COMPACTION_THRESHOLD_PERCENT,
    )


def should_compact(
    used_tokens: int,
    input_budget: int,
    threshold_percent: int = DEFAULT_CONTEXT_COMPACTION_THRESHOLD_PERCENT,
) -> bool:
    return used_tokens > input_budget * threshold_percent // 100


async def summarize_model_history(
    model: BaseChatModel,
    history: str,
    *,
    kpi: BaseKPIWriter | None,
    wrap_call: Callable[
        [ModelRequest, Callable[[ModelRequest], Awaitable[ModelResponse]]],
        Awaitable[ModelResponse],
    ],
    on_usage: Callable[[dict[str, int]], None] | None = None,
) -> str:
    """Use the same summary prompt for callers outside the ReAct model loop."""

    async def invoke(request: ModelRequest) -> ModelResponse:
        reply = await request.model.ainvoke(
            [request.system_message, *request.messages]
            if request.system_message is not None
            else request.messages
        )
        return ModelResponse(result=[reply])

    async def handler(request: ModelRequest) -> ModelResponse:
        return await wrap_call(request, invoke)

    return await summarize_history(
        ModelRequest(model=model, messages=[]),
        handler,
        history,
        kpi=kpi,
        on_usage=on_usage,
    )
