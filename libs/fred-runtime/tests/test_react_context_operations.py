# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

"""Check manual context maintenance through independent SQL checkpointers."""

import asyncio
from functools import partial
from uuid import uuid4

import pytest
from fred_core.history.history_schema import make_assistant_final
from fred_core.history.postgres_history_store import PostgresHistoryStore
from fred_runtime.runtime_support import context_operations
from fred_runtime.runtime_support.context_operations import (
    ContextReplyUnavailable,
    operate_conversation_context,
)
from fred_runtime.runtime_support.context_summary_prompt import (
    CONTEXT_SUMMARY_INSTRUCTIONS,
)
from fred_runtime.runtime_support.conversation_fork import copy_managed_runtime_fork
from fred_runtime.runtime_support.sql_checkpointer import (
    CheckpointHeadChanged,
    FredSqlCheckpointer,
)
from fred_sdk.contracts.context import BoundRuntimeContext
from langchain_core.messages import AIMessage, HumanMessage
from sqlalchemy import select
from test_conversation_fork_checkpoint_probe import _config, _ForkOwner
from test_conversation_fork_checkpoint_probe import savers as savers
from test_platform_skills import Model, binding
from test_react_loop_regressions_1972 import _compile_agent


def _session_binding(thread: str) -> BoundRuntimeContext:
    base = binding()
    return base.model_copy(
        update={
            "portable_context": base.portable_context.model_copy(
                update={"session_id": thread}
            )
        }
    )


@pytest.mark.asyncio
async def test_context_session_scope_uses_the_verified_owner(
    savers: tuple[FredSqlCheckpointer, FredSqlCheckpointer],
) -> None:
    writer, reader = savers
    thread = f"session-{uuid4().hex}"
    history = PostgresHistoryStore(writer.store.engine)
    await history.save_managed_turn(
        session_id=thread,
        user_id="owner",
        team_id="team",
        agent_instance_id="agent",
        messages=[make_assistant_final(thread, "reply", 0, "done")],
    )
    scoped_history = PostgresHistoryStore(reader.store.engine)
    assert (
        await scoped_history.session_agent_instance_id(thread, user_id="owner")
        == "agent"
    )
    assert (
        await scoped_history.session_agent_instance_id(thread, user_id="other-owner")
        is None
    )


@pytest.mark.asyncio
async def test_manual_compaction_updates_context_below_the_automatic_threshold(
    savers: tuple[FredSqlCheckpointer, FredSqlCheckpointer],
) -> None:
    writer, reader = savers
    thread = f"session-{uuid4().hex}"
    config = _config(thread)
    session = _session_binding(thread)
    graph = _compile_agent(
        Model(script=[AIMessage("latest plan")]), checkpointer=writer
    )
    await graph.ainvoke(
        {
            "messages": [
                HumanMessage("prepare the audit"),
                AIMessage("evidence " * 250),
                HumanMessage("keep the last exchange"),
            ]
        },
        config=config,
        durability="sync",
    )
    saved_reply = await graph.aget_state(config)
    reply_id = (saved_reply.config.get("configurable") or {}).get("checkpoint_id")
    assert isinstance(reply_id, str)
    scope: _ForkOwner = {
        "user_id": "owner",
        "team_id": "team",
        "agent_instance_id": "agent",
    }
    history = PostgresHistoryStore(writer.store.engine)
    await history.save_managed_turn(
        session_id=thread,
        **scope,
        fork_checkpoint_id="previous-checkpoint",
        messages=[make_assistant_final(thread, "previous", 0, "first answer")],
    )
    mark_compacted = partial(
        history.mark_context_compacted_after_reply,
        session_id=thread,
        user_id=scope["user_id"],
        agent_instance_id=scope["agent_instance_id"],
    )
    summary_model = Model(
        script=[AIMessage("The audit needs the retained evidence.") for _ in range(2)],
        profile={"max_input_tokens": 16_000},
    )
    before = await operate_conversation_context(
        reader, summary_model, session, compact=False
    )
    assert 0 < before.used_tokens < before.input_budget_tokens * 85 // 100
    assert summary_model.calls == []

    with pytest.raises(ContextReplyUnavailable):
        await operate_conversation_context(
            reader, summary_model, session, compact=True, mark_compacted=mark_compacted
        )
    assert (await graph.aget_state(config)).config == saved_reply.config
    previous = await history.get(thread, scope["user_id"], rank=0)
    assert previous[0].metadata.context_compacted_after is None
    await history.save_managed_turn(
        session_id=thread,
        **scope,
        fork_checkpoint_id=reply_id,
        messages=[make_assistant_final(thread, "latest", 1, "latest plan")],
    )

    compacted = await operate_conversation_context(
        reader, summary_model, session, compact=True, mark_compacted=mark_compacted
    )
    assert compacted.outcome == "compacted"
    assert compacted.compaction_after_rank == 1
    assert (await history.get(thread, scope["user_id"]))[
        -1
    ].metadata.context_compacted_after
    assert compacted.used_tokens < before.used_tokens
    assert (await graph.aget_state(saved_reply.config)).values == saved_reply.values
    updated = await graph.aget_state(config)
    assert updated.values["messages"] == saved_reply.values["messages"]
    assert updated.values["context_summary"]["thread_id"] == thread
    assert not updated.next
    measured = await operate_conversation_context(
        writer, summary_model, session, compact=False
    )
    assert measured.used_tokens == compacted.used_tokens
    repeated = await operate_conversation_context(
        writer, summary_model, session, compact=True, mark_compacted=mark_compacted
    )
    assert repeated.outcome == "already_compact"
    assert len(summary_model.calls) == 2
    assert CONTEXT_SUMMARY_INSTRUCTIONS in summary_model.calls[-1][0].text
    assert "2400 characters" in summary_model.calls[-1][0].text

    continuation = Model(script=[AIMessage("done")])
    next_turn = _compile_agent(continuation, checkpointer=writer)
    await next_turn.ainvoke(
        {"messages": [HumanMessage("go ahead")]}, config=config, durability="sync"
    )
    texts = [message.text for message in continuation.calls[0]]
    assert any("The audit needs the retained evidence." in text for text in texts)
    assert texts[-3:] == ["keep the last exchange", "latest plan", "go ahead"]
    if writer.store.engine.dialect.name == "sqlite":
        # Force the normal and maintenance checkpoints into the same clock tick.
        original_id = (saved_reply.config.get("configurable") or {}).get(
            "checkpoint_id"
        )
        maintenance_id = (updated.config.get("configurable") or {}).get("checkpoint_id")
        assert isinstance(original_id, str) and isinstance(maintenance_id, str)
        table = writer.checkpoints_table
        original_time = (
            select(table.c.created_at)
            .where(table.c.thread_id == thread, table.c.checkpoint_id == original_id)
            .scalar_subquery()
        )
        async with writer.store.begin() as conn:
            await conn.execute(
                table.update()
                .where(
                    table.c.thread_id == thread, table.c.checkpoint_id > maintenance_id
                )
                .values(created_at=original_time)
            )
    assert (await next_turn.aget_state(config)).values["messages"][-1].text == "done"
    next_snapshot = await next_turn.aget_state(config)
    next_reply_id = (next_snapshot.config.get("configurable") or {}).get(
        "checkpoint_id"
    )
    assert isinstance(next_reply_id, str)
    await history.save_managed_turn(
        session_id=thread,
        **scope,
        fork_checkpoint_id=next_reply_id,
        messages=[make_assistant_final(thread, "next", 2, "done")],
    )
    for exchange, expected in (("latest", None), ("next", True)):
        fork = f"session-{uuid4().hex}"
        await copy_managed_runtime_fork(
            reader,
            source=thread,
            target=fork,
            exchange_id=exchange,
            graph=False,
            **scope,
        )
        inherited = await history.get(fork, scope["user_id"], rank=1)
        assert inherited[0].metadata.context_compacted_after is expected


@pytest.mark.asyncio
async def test_compaction_rejects_a_checkpoint_advanced_by_another_connection(
    savers: tuple[FredSqlCheckpointer, FredSqlCheckpointer],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    writer, reader = savers
    thread = f"session-{uuid4().hex}"
    config = _config(thread)
    graph = _compile_agent(
        Model(script=[AIMessage("latest plan"), AIMessage("newer reply")]),
        checkpointer=writer,
    )
    await graph.ainvoke(
        {
            "messages": [
                HumanMessage("prepare the audit"),
                AIMessage("evidence " * 250),
                HumanMessage("plan the next steps"),
            ]
        },
        config=config,
        durability="sync",
    )
    summarizing = asyncio.Event()
    proceed = asyncio.Event()

    async def slow_summary(*args, **kwargs):
        summarizing.set()
        await proceed.wait()
        return "The audit needs the retained evidence."

    monkeypatch.setattr(context_operations, "summarize_model_history", slow_summary)
    compaction = asyncio.create_task(
        operate_conversation_context(
            reader, Model(), _session_binding(thread), compact=True
        )
    )
    try:
        await asyncio.wait_for(summarizing.wait(), timeout=5)
        await graph.ainvoke(
            {"messages": [HumanMessage("ask a new question")]},
            config=config,
            durability="sync",
        )
        proceed.set()
        with pytest.raises(CheckpointHeadChanged):
            await compaction
    finally:
        if not compaction.done():
            compaction.cancel()
            await asyncio.gather(compaction, return_exceptions=True)
    saved = await graph.aget_state(config)
    assert saved.values["messages"][-1].text == "newer reply"
    assert "context_summary" not in saved.values


@pytest.mark.asyncio
async def test_two_manual_compactions_can_publish_only_one_summary(
    savers: tuple[FredSqlCheckpointer, FredSqlCheckpointer],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    writer, reader = savers
    thread = f"session-{uuid4().hex}"
    config = _config(thread)
    graph = _compile_agent(Model(), checkpointer=writer)
    await graph.ainvoke(
        {
            "messages": [
                HumanMessage("prepare the audit"),
                AIMessage("evidence " * 250),
                HumanMessage("plan the next steps"),
            ]
        },
        config=config,
        durability="sync",
    )
    barrier = asyncio.Barrier(2)

    async def competing_summary(*args, **kwargs):
        await asyncio.wait_for(barrier.wait(), timeout=5)
        return "The audit needs the retained evidence."

    monkeypatch.setattr(
        context_operations, "summarize_model_history", competing_summary
    )
    session = _session_binding(thread)
    results = await asyncio.gather(
        operate_conversation_context(writer, Model(), session, compact=True),
        operate_conversation_context(reader, Model(), session, compact=True),
        return_exceptions=True,
    )
    assert sum(isinstance(result, CheckpointHeadChanged) for result in results) == 1
    (winner,) = [result for result in results if not isinstance(result, BaseException)]
    assert winner.outcome == "compacted"


@pytest.mark.asyncio
async def test_compaction_waits_for_the_open_tool_approval(
    savers: tuple[FredSqlCheckpointer, FredSqlCheckpointer],
) -> None:
    writer, reader = savers
    thread = f"session-{uuid4().hex}"
    config = _config(thread)
    graph = _compile_agent(
        Model(
            script=[
                AIMessage(
                    content="",
                    tool_calls=[
                        {
                            "name": "update_ticket",
                            "args": {"ticket_id": "ticket-5"},
                            "id": "approval",
                        }
                    ],
                )
            ]
        ),
        checkpointer=writer,
        always_require_tools=("update_ticket",),
    )
    result = await graph.ainvoke(
        {"messages": [HumanMessage("update the ticket")]},
        config=config,
        durability="sync",
    )
    assert result["__interrupt__"]
    model = Model()
    with pytest.raises(CheckpointHeadChanged):
        await operate_conversation_context(
            reader, model, _session_binding(thread), compact=True
        )
    assert model.calls == []
