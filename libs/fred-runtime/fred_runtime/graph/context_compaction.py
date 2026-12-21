# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

"""Project SDK conversational memory into the shared summary mechanism."""

from __future__ import annotations

import asyncio
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from itertools import takewhile

from fred_core.kpi import BaseKPIWriter
from fred_sdk.contracts.context import ConversationalState, ConversationMemorySummary
from langchain_core.language_models.chat_models import BaseChatModel
from langchain_core.messages import (
    AIMessage,
    AnyMessage,
    BaseMessage,
    HumanMessage,
    SystemMessage,
)

from fred_runtime.react.middleware.tracing_kpi import TracingKpiMiddleware
from fred_runtime.runtime_support.context_compaction import (
    ContextSummaryUnavailable,
    _message_tokens,
    _recent_excerpt,
    _summary_input,
    _summary_message,
    should_compact,
    summarize_model_history,
)
from fred_runtime.runtime_support.model_metadata import (
    DEFAULT_CONTEXT_COMPACTION_THRESHOLD_PERCENT,
)


@dataclass(slots=True)
class GraphCompactionAttempt:
    """One summary attempt per execution request, shared by its graph nodes."""

    attempted: bool = False
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)


@dataclass(frozen=True)
class GraphSummaryInput:
    text: str
    cutoff: int


def _history_messages(memory: ConversationalState) -> list[AnyMessage]:
    messages: list[AnyMessage] = []
    for index, turn in enumerate(memory.conversation_history, start=1):
        answer = turn.agent_response
        if turn.agent_name:
            answer = f"[{turn.agent_name}]\n{answer}"
        messages.extend(
            [HumanMessage(turn.user_message), AIMessage(answer, id=str(index))]
        )
    return messages


def older_history_tokens(memory: ConversationalState) -> int:
    return _message_tokens(_history_messages(memory)[:-2])


def memory_messages(memory: ConversationalState) -> list[BaseMessage]:
    prior = memory.conversation_summary
    return [
        *([_summary_message(prior.text)] if prior else []),
        *_history_messages(memory),
    ]


def project_graph_history(memory: ConversationalState, budget: int) -> list[AnyMessage]:
    """Fit historical context without editing the graph's recorded exchanges."""
    prior = memory.conversation_summary
    prefix: list[AnyMessage] = [_summary_message(prior.text)] if prior else []
    history = _history_messages(memory)
    if _message_tokens([*prefix, *history]) <= budget:
        return [*prefix, *history]

    marker = HumanMessage(
        "[Earlier conversation context was reduced to fit this request.]"
    )
    prefix.append(marker)
    recent = history[-2:]
    kept = recent
    if _message_tokens([*prefix, *kept]) > budget:
        kept = [_recent_excerpt(message) for message in recent]
    if _message_tokens([*prefix, *kept]) > budget and prior:
        prefix = [marker]
        if _message_tokens([*prefix, *recent]) <= budget:
            kept = recent
    if _message_tokens([*prefix, *kept]) > budget:
        kept = []
    if _message_tokens([*prefix, *kept]) > budget:
        return []

    # Keep consecutive recent exchanges until the remaining budget is exhausted.
    remaining = budget - _message_tokens([*prefix, *kept])
    older: list[list[AnyMessage]] = []
    if kept:
        for start in range(len(history) - 4, -1, -2):
            pair = history[start : start + 2]
            cost = _message_tokens(pair)
            if cost > remaining:
                break
            older.append(pair)
            remaining -= cost
    return [*prefix, *(message for pair in reversed(older) for message in pair), *kept]


def apply_graph_summary(
    memory: ConversationalState, summary: ConversationMemorySummary
) -> ConversationalState:
    previous_count = (
        memory.conversation_summary.summarized_turns
        if memory.conversation_summary
        else 0
    )
    cutoff = summary.summarized_turns - previous_count
    if not 0 < cutoff < len(memory.conversation_history):
        raise ValueError(
            "The checkpointed summary does not match the retained graph history."
        )
    return ConversationalState(
        conversation_history=memory.conversation_history[cutoff:],
        conversation_summary=summary,
    )


def with_conversation_memory(
    messages: list[BaseMessage], history: Sequence[BaseMessage]
) -> list[BaseMessage]:
    leading = len(list(takewhile(lambda msg: isinstance(msg, SystemMessage), messages)))
    return [*messages[:leading], *history, *messages[leading:]]


def inspect_graph_memory(
    memory: ConversationalState,
    input_budget: int,
    *,
    force: bool = False,
    extra_tokens: int = 0,
    threshold_percent: int = DEFAULT_CONTEXT_COMPACTION_THRESHOLD_PERCENT,
) -> tuple[int, GraphSummaryInput | None]:
    prior = (
        _summary_message(memory.conversation_summary.text)
        if memory.conversation_summary
        else None
    )
    history = _history_messages(memory)
    used = _message_tokens([*([prior] if prior else []), *history])
    if not force and not should_compact(
        used + extra_tokens, input_budget, threshold_percent
    ):
        return used, None
    # Keep the latest full exchange, even when the summary has a smaller budget.
    older = [(start, start + 2) for start in range(0, len(history) - 2, 2)]
    candidate = _summary_input(history, older, prior, input_budget)
    return used, GraphSummaryInput(
        candidate.text, int(candidate.through_message_id)
    ) if candidate else None


async def summarize_graph_memory(
    model: BaseChatModel,
    memory: ConversationalState,
    plan: GraphSummaryInput,
    *,
    kpi: BaseKPIWriter | None,
    tracing: TracingKpiMiddleware,
    on_usage: Callable[[dict[str, int]], None] | None = None,
) -> ConversationalState | None:
    text = await summarize_model_history(
        model, plan.text, kpi=kpi, wrap_call=tracing.awrap_model_call, on_usage=on_usage
    )
    if not text:
        raise ContextSummaryUnavailable()
    previous_count = (
        memory.conversation_summary.summarized_turns
        if memory.conversation_summary
        else 0
    )
    candidate = apply_graph_summary(
        memory,
        ConversationMemorySummary(
            text=text, summarized_turns=previous_count + plan.cutoff
        ),
    )
    before, after = await asyncio.to_thread(
        lambda: (
            _message_tokens(memory_messages(memory)),
            _message_tokens(memory_messages(candidate)),
        )
    )
    return candidate if after < before else None
