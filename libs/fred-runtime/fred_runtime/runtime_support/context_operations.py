# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

"""Inspect or compact a managed conversation's checkpoint."""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from time import monotonic
from typing import Any, Literal, cast

from deepagents.backends import CompositeBackend
from deepagents.middleware.summarization import SummarizationEvent
from fred_core.history.managed_session_erasure import ManagedSessionWriteBusy
from fred_core.kpi import BaseKPIWriter
from fred_sdk.contracts.context import (
    BoundRuntimeContext,
    ConversationalState,
    RuntimeContext,
)
from fred_sdk.contracts.execution import RuntimeExecuteRequest
from fred_sdk.contracts.runtime import TracerPort
from langchain_core.language_models.chat_models import BaseChatModel
from langchain_core.messages import AIMessage, AnyMessage
from langgraph.checkpoint.base import (
    CheckpointMetadata,
    copy_checkpoint,
    create_checkpoint,
)
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncConnection

from fred_runtime.deep.context_compaction import (
    compact_deep_context,
    deep_context_tokens,
    detach_deep_history_path,
    load_deep_messages,
)
from fred_runtime.graph.context_compaction import (
    GraphSummaryInput,
    inspect_graph_memory,
    memory_messages,
    summarize_graph_memory,
)
from fred_runtime.react.middleware.context_compaction import (
    ConversationSummary,
    _retained_history,
)
from fred_runtime.react.middleware.shared import state_messages
from fred_runtime.react.middleware.tracing_kpi import TracingKpiMiddleware
from fred_runtime.runtime_support.checkpoints import (
    DEEP_CONTEXT_SUMMARY_CHANNEL,
    GRAPH_CONTEXT_SUMMARY_CHANNEL,
    active_managed_checkpoint_session,
    graph_thread_id,
)
from fred_runtime.runtime_support.checkpoints import (
    REACT_CONTEXT_SUMMARY_CHANNEL as _SUMMARY_CHANNEL,
)
from fred_runtime.runtime_support.sql_checkpointer import (
    CheckpointHeadChanged,
    FredSqlCheckpointer,
)

from .context_compaction import (
    ContextSummaryUnavailable,
    SummaryInput,
    _completed_turns,
    _message_tokens,
    _summary_input,
    _turn_starts,
    input_token_budget,
    summarize_model_history,
)

_PUBLISHED_REPLY_CHECKPOINT = "fred_context_compaction_reply"


class ConversationContextRequest(BaseModel):
    """Resolve the same managed session and model as a regular chat turn."""

    agent_instance_id: str = Field(min_length=1)
    team_id: str = Field(min_length=1)
    session_id: str | None = None
    chat_profile_id: str | None = None
    chat_default_profile_id: str | None = None
    compact: bool = False

    def execution_target(self) -> RuntimeExecuteRequest:
        """Supply the identity and routing fields to the shared admission gate."""
        return RuntimeExecuteRequest(
            agent_instance_id=self.agent_instance_id,
            session_id=self.session_id,
            input="/compact" if self.compact else "/context",
            runtime_context=RuntimeContext(
                team_id=self.team_id,
                chat_profile_id=self.chat_profile_id,
                chat_default_profile_id=self.chat_default_profile_id,
            ),
        )


class ConversationContextUsage(BaseModel):
    """Estimated retained conversation input and the routed token budget."""

    used_tokens: int = Field(ge=0)
    input_budget_tokens: int = Field(gt=0)
    outcome: Literal["measured", "compacted", "already_compact"] = "measured"
    compaction_after_rank: int | None = Field(default=None, ge=0)


class ContextReplyUnavailable(ValueError):
    """The completed graph checkpoint has no published reply yet."""


def _inspect_history(
    messages: list[AnyMessage],
    summary: ConversationSummary | None,
    session_id: str,
    limit: int,
    *,
    compact: bool,
) -> tuple[int, SummaryInput | None]:
    leading, prior, tail = _retained_history(messages, summary, session_id)
    used = _message_tokens([*leading, *([prior] if prior else []), *tail])
    if not compact or not tail:
        return used, None
    completed = _completed_turns(tail, _turn_starts(tail))
    return used, _summary_input(tail, completed, prior, limit)


def _inspect_deep_history(
    messages: list[AnyMessage], event: SummarizationEvent | None, *, compact: bool
) -> tuple[int, int | None]:
    used = deep_context_tokens(messages, event)
    starts = _turn_starts(messages) if compact else []
    latest = starts[-1][0] if starts else 0
    cutoff = event["cutoff_index"] if event else 0
    return used, latest if latest > cutoff else None


async def _summarize_react_context(
    model: BaseChatModel,
    text: str,
    kpi: BaseKPIWriter | None,
    tracing: TracingKpiMiddleware,
) -> str:
    summary = await summarize_model_history(
        model, text, kpi=kpi, wrap_call=tracing.awrap_model_call
    )
    if not summary:
        raise ContextSummaryUnavailable()
    return summary


async def operate_conversation_context(
    checkpointer: FredSqlCheckpointer,
    model: BaseChatModel,
    binding: BoundRuntimeContext,
    *,
    compact: bool,
    deep_backend: CompositeBackend | None = None,
    graph_agent_instance_id: str | None = None,
    commit_before: float | None = None,
    kpi: BaseKPIWriter | None = None,
    tracer: TracerPort | None = None,
    mark_compacted: Callable[[AsyncConnection, str], Awaitable[int | None]]
    | None = None,
) -> ConversationContextUsage:
    """Measure retained context or write one bounded summary into an idle session."""
    limit = input_token_budget(model)
    session_id = binding.portable_context.session_id
    channel = (
        DEEP_CONTEXT_SUMMARY_CHANNEL if deep_backend is not None else _SUMMARY_CHANNEL
    )
    graph = graph_agent_instance_id is not None
    thread_id = (
        graph_thread_id(session_id, graph_agent_instance_id)
        if session_id and graph_agent_instance_id is not None
        else session_id
    )
    snapshot = (
        await checkpointer.aget_tuple(
            {"configurable": {"thread_id": thread_id}},
            channels={"conversation_history", GRAPH_CONTEXT_SUMMARY_CHANNEL}
            if graph
            else {"messages", channel},
        )
        if session_id
        else None
    )
    if snapshot is None or session_id is None:
        return ConversationContextUsage(
            used_tokens=0,
            input_budget_tokens=limit,
            outcome="already_compact" if compact else "measured",
        )
    if compact and any(
        channel == "__interrupt__" for _, channel, _ in snapshot.pending_writes or ()
    ):
        raise CheckpointHeadChanged()
    if (
        compact
        and graph
        and any(
            name == "__start__" or name.startswith("branch:to:")
            for name in snapshot.checkpoint.get("updated_channels") or ()
        )
    ):
        raise CheckpointHeadChanged()

    values = snapshot.checkpoint["channel_values"]
    messages = (
        await load_deep_messages(checkpointer, snapshot)
        if deep_backend is not None
        else state_messages(values)
    )
    if (
        compact
        and messages
        and (not isinstance(messages[-1], AIMessage) or messages[-1].tool_calls)
    ):
        raise CheckpointHeadChanged()

    summary_input: int | SummaryInput | GraphSummaryInput | None
    deep_event = None
    graph_memory = None
    if graph:
        graph_memory = ConversationalState.model_validate(values)
        used, summary_input = await asyncio.to_thread(
            inspect_graph_memory, graph_memory, limit, force=compact
        )
        if not compact:
            summary_input = None
    elif deep_backend is not None:
        deep_event = cast(SummarizationEvent | None, values.get(channel))
        used, summary_input = await asyncio.to_thread(
            _inspect_deep_history, messages, deep_event, compact=compact
        )
    else:
        prior = cast(ConversationSummary | None, values.get(channel))
        used, summary_input = await asyncio.to_thread(
            _inspect_history, messages, prior, session_id, limit, compact=compact
        )
    usage = ConversationContextUsage(
        used_tokens=used,
        input_budget_tokens=limit,
        outcome="already_compact" if compact else "measured",
    )
    if summary_input is None:
        return usage

    if commit_before is not None and monotonic() >= commit_before:
        raise ContextSummaryUnavailable()

    # Allocate the new checkpoint ID before calling the model so a later chat wins ties.
    step = snapshot.metadata.get("step", 0) + 1
    checkpoint = create_checkpoint(copy_checkpoint(snapshot.checkpoint), None, step)
    tracing = TracingKpiMiddleware(binding=binding, kpi=kpi, tracer=tracer)
    archive = None
    updates: dict[str, Any]
    if isinstance(summary_input, GraphSummaryInput):
        assert graph_memory is not None
        compacted_memory = await summarize_graph_memory(
            model, graph_memory, summary_input, kpi=kpi, tracing=tracing
        )
        if compacted_memory is None:
            return usage
        updates = compacted_memory.model_dump(mode="json")
        after = await asyncio.to_thread(
            _message_tokens, memory_messages(compacted_memory)
        )
    elif isinstance(summary_input, int):
        assert deep_backend is not None
        candidate = await compact_deep_context(
            model, deep_backend, messages, deep_event, summary_input, tracing
        )
        if candidate is None:
            raise ContextSummaryUnavailable()
        updates, archive = candidate
        after = await asyncio.to_thread(deep_context_tokens, messages, updates[channel])
    else:
        summary = ConversationSummary(
            thread_id=session_id,
            through_message_id=summary_input.through_message_id,
            text=await _summarize_react_context(
                model, summary_input.text, kpi, tracing
            ),
        )
        updates = {channel: summary}
        after, _ = await asyncio.to_thread(
            _inspect_history, messages, summary, session_id, limit, compact=False
        )
    if after >= used:
        return usage

    if archive is not None and not await archive.publish():
        detached = cast(SummarizationEvent, detach_deep_history_path(updates[channel]))
        updates[channel] = detached
        after = await asyncio.to_thread(deep_context_tokens, messages, detached)

    versions = checkpoint["channel_versions"]
    version = checkpointer.get_next_version(
        max((str(current) for current in versions.values()), default=None), None
    )
    new_versions = dict.fromkeys(updates, version)
    versions.update(new_versions)
    checkpoint["channel_values"].update(updates)
    checkpoint["updated_channels"] = list(updates)
    bound_reply = snapshot.metadata.get(_PUBLISHED_REPLY_CHECKPOINT)
    reply_checkpoint_id = (
        bound_reply if isinstance(bound_reply, str) else snapshot.checkpoint["id"]
    )
    after_rank: int | None = None

    async def write_receipt(conn: AsyncConnection) -> None:
        nonlocal after_rank
        if mark_compacted is not None:
            after_rank = await mark_compacted(conn, reply_checkpoint_id)
            if after_rank is None:
                raise ContextReplyUnavailable()
        # A pool or lock wait can consume the deadline after the model returns.
        if commit_before is not None and monotonic() >= commit_before:
            raise ContextSummaryUnavailable()

    metadata = cast(
        CheckpointMetadata,
        {
            "source": "update",
            "step": step,
            _PUBLISHED_REPLY_CHECKPOINT: reply_checkpoint_id,
        },
    )
    if counters := snapshot.metadata.get("counters_since_delta_snapshot"):
        metadata["counters_since_delta_snapshot"] = counters

    guard = active_managed_checkpoint_session.set(session_id)
    try:
        await checkpointer.aput(
            snapshot.config,
            checkpoint,
            metadata,
            new_versions,
            expected_head=snapshot.checkpoint["id"],
            write_maintenance_receipt=write_receipt
            if mark_compacted is not None or commit_before is not None
            else None,
        )
    except (
        CheckpointHeadChanged,
        ContextReplyUnavailable,
        ContextSummaryUnavailable,
        ManagedSessionWriteBusy,
    ):
        if archive is not None:
            await archive.discard()
        raise
    finally:
        active_managed_checkpoint_session.reset(guard)
    return ConversationContextUsage(
        used_tokens=after,
        input_budget_tokens=limit,
        outcome="compacted",
        compaction_after_rank=after_rank,
    )
