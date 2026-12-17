# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

"""Inspect or compact the conversation in a managed ReAct checkpoint."""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from typing import Literal, cast

from fred_core.kpi import BaseKPIWriter
from fred_sdk.contracts.context import BoundRuntimeContext, RuntimeContext
from fred_sdk.contracts.execution import RuntimeExecuteRequest
from fred_sdk.contracts.runtime import TracerPort
from langchain.agents.middleware.types import ModelRequest, ModelResponse
from langchain_core.language_models.chat_models import BaseChatModel
from langchain_core.messages import AIMessage, AnyMessage
from langgraph.checkpoint.base import (
    CheckpointMetadata,
    copy_checkpoint,
    create_checkpoint,
)
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncConnection

from fred_runtime.runtime_support.checkpoints import (
    REACT_CONTEXT_SUMMARY_CHANNEL as _SUMMARY_CHANNEL,
)
from fred_runtime.runtime_support.checkpoints import active_managed_checkpoint_session
from fred_runtime.runtime_support.sql_checkpointer import (
    CheckpointHeadChanged,
    FredSqlCheckpointer,
)

from .middleware.context_compaction import (
    ConversationSummary,
    SummaryInput,
    _completed_turns,
    _message_tokens,
    _retained_history,
    _summary_input,
    _turn_starts,
    input_token_budget,
    summarize_history,
)
from .middleware.shared import state_messages
from .middleware.tracing_kpi import TracingKpiMiddleware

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


class ContextSummaryUnavailable(ValueError):
    """The routed model failed to produce a summary."""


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
    # A model or tool round may still be pending in the last exchange.
    if not isinstance(tail[-1], AIMessage) or tail[-1].tool_calls:
        raise CheckpointHeadChanged()
    completed = _completed_turns(tail, _turn_starts(tail))
    return used, _summary_input(tail, completed, prior, limit)


async def operate_conversation_context(
    checkpointer: FredSqlCheckpointer,
    model: BaseChatModel,
    binding: BoundRuntimeContext,
    *,
    compact: bool,
    kpi: BaseKPIWriter | None = None,
    tracer: TracerPort | None = None,
    mark_compacted: Callable[[AsyncConnection, str], Awaitable[int | None]]
    | None = None,
) -> ConversationContextUsage:
    """Measure retained context or write one bounded summary into an idle session."""
    limit = input_token_budget(model)
    session_id = binding.portable_context.session_id
    snapshot = (
        await checkpointer.aget_tuple(
            {"configurable": {"thread_id": session_id}},
            channels={"messages", _SUMMARY_CHANNEL},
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

    values = snapshot.checkpoint["channel_values"]
    messages = state_messages(values)
    prior = cast(ConversationSummary | None, values.get(_SUMMARY_CHANNEL))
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

    # Allocate the new checkpoint ID before calling the model so a later chat wins ties.
    step = snapshot.metadata.get("step", 0) + 1
    checkpoint = create_checkpoint(copy_checkpoint(snapshot.checkpoint), None, step)
    tracing = TracingKpiMiddleware(binding=binding, kpi=kpi, tracer=tracer)

    async def invoke(request: ModelRequest) -> ModelResponse:
        reply = await request.model.ainvoke(
            [request.system_message, *request.messages]
            if request.system_message is not None
            else request.messages
        )
        return ModelResponse(result=[reply])

    async def summarize(request: ModelRequest) -> ModelResponse:
        return await tracing.awrap_model_call(request, invoke)

    text = await summarize_history(
        ModelRequest(model=model, messages=[]), summarize, summary_input.text, kpi=kpi
    )
    if not text:
        raise ContextSummaryUnavailable()
    summary = ConversationSummary(
        thread_id=session_id,
        through_message_id=summary_input.through_message_id,
        text=text,
    )
    after, _ = await asyncio.to_thread(
        _inspect_history, messages, summary, session_id, limit, compact=False
    )
    if after >= used:
        return usage

    versions = checkpoint["channel_versions"]
    version = checkpointer.get_next_version(
        max((str(current) for current in versions.values()), default=None), None
    )
    versions[_SUMMARY_CHANNEL] = version
    checkpoint["channel_values"][_SUMMARY_CHANNEL] = summary
    checkpoint["updated_channels"] = [_SUMMARY_CHANNEL]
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

    guard = active_managed_checkpoint_session.set(session_id)
    try:
        await checkpointer.aput(
            snapshot.config,
            checkpoint,
            cast(
                CheckpointMetadata,
                {
                    "source": "update",
                    "step": step,
                    _PUBLISHED_REPLY_CHECKPOINT: reply_checkpoint_id,
                },
            ),
            {_SUMMARY_CHANNEL: version},
            expected_head=snapshot.checkpoint["id"],
            write_maintenance_receipt=write_receipt if mark_compacted else None,
        )
    finally:
        active_managed_checkpoint_session.reset(guard)
    return ConversationContextUsage(
        used_tokens=after,
        input_budget_tokens=limit,
        outcome="compacted",
        compaction_after_rank=after_rank,
    )
