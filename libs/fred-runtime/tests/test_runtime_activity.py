# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Native activity under real PostgreSQL leases and conversation ownership."""

import asyncio
from dataclasses import replace
from datetime import datetime, timezone
from uuid import uuid4

import pytest
from fred_runtime.runtime_support.active_turn import ActiveTurnLost, ActiveTurnStore
from fred_runtime.runtime_support.activity import TurnActivity
from fred_runtime.runtime_support.run_scope import RunScope
from fred_runtime.runtime_support.tool_execution import ToolExecution
from fred_sdk.authoring import ReActAgent
from fred_sdk.contracts.context import (
    PortableContext,
    PortableEnvironment,
    RuntimeContext,
)
from fred_sdk.contracts.skills import SkillLoadAttribution
from langgraph.errors import GraphBubbleUp
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError, IntegrityError
from test_session_ownership import SESSION
from test_session_ownership import database as _database
from weaver_fixtures import local_binding, turn_binding

database = _database

pytestmark = [
    pytest.mark.integration,
    pytest.mark.integration_postgres,
    pytest.mark.asyncio,
]


class ActivityAgent(ReActAgent):
    agent_id: str = "template"
    role: str = "Assistant"
    description: str = "Activity wiring fixture"
    system_prompt_template: str = "Respond"


async def activity_for(runtime, *, binding=None):
    lease = await ActiveTurnStore(runtime).take(SESSION)
    assert lease is not None
    return TurnActivity(
        binding or turn_binding("template", session=SESSION),
        str(uuid4()),
        lease,
        delegated=False,
    )


async def rows(runtime, table):
    async with runtime.connect() as conn:
        return (await conn.execute(text(f"SELECT * FROM {table}"))).mappings().all()


async def test_receipt_replay_concurrency_conflict_and_atomic_rollback(database):
    _, runtime = database
    activity = await activity_for(runtime)
    fact = activity.fact("tool", "call-1", "succeeded", tool_name="search")
    await asyncio.gather(*(activity.save(fact) for _ in range(8)))
    await activity.save(replace(fact, occurred_at=datetime.now(timezone.utc)))
    assert len(await rows(runtime, "runtime_activity")) == 1
    assert (await rows(runtime, "runtime_activity_daily"))[0]["successes"] == 1
    with pytest.raises(ValueError, match="Contradictory"):
        await activity.save(replace(fact, outcome="failed"))
    with pytest.raises(RuntimeError, match="rollback"):
        async with activity.lease.writing() as sql:
            await replace(fact, occurrence_id="call-2").save(sql)
            raise RuntimeError("rollback")
    assert len(await rows(runtime, "runtime_activity")) == 1
    assert (await rows(runtime, "runtime_activity_daily"))[0]["successes"] == 1


async def test_distinct_hitl_execution_receipts_and_all_tool_outcomes(database):
    _, runtime = database
    activity = await activity_for(runtime)
    for outcome in ("succeeded", "failed", "cancelled", "awaiting_human"):
        await activity.save(activity.fact("tool", outcome, outcome, tool_name="search"))
    # Same call_id after a new admitted execution is another tool attempt.
    resumed = TurnActivity(
        activity.binding, str(uuid4()), activity.lease, delegated=False
    )
    await resumed.save(
        resumed.fact("tool", "awaiting_human", "succeeded", tool_name="search")
    )
    aggregate = (await rows(runtime, "runtime_activity_daily"))[0]
    assert [
        aggregate[key]
        for key in ("successes", "failures", "cancelled", "awaiting_human")
    ] == [2, 1, 1, 1]


async def test_purge_removes_receipts_but_retains_anonymous_counts(database):
    control, runtime = database
    activity = await activity_for(runtime)
    activity.finish("succeeded")
    assert activity.terminal is not None
    await activity.save(activity.terminal)
    async with control.begin() as conn:
        await conn.execute(
            text("DELETE FROM session_metadata WHERE session_id=:id"), {"id": SESSION}
        )
    assert await rows(runtime, "runtime_activity") == []
    aggregate = (await rows(runtime, "runtime_activity_daily"))[0]
    assert aggregate["successes"] == 1
    assert aggregate["agent_name"] == "Named assistant"
    assert (
        not {
            "user_id",
            "conversation_id",
            "execution_id",
            "occurrence_id",
            "exchange_id",
        }
        & aggregate.keys()
    )
    with pytest.raises(ActiveTurnLost):
        await activity.save(activity.fact("turn", "turn", "failed"))
    assert (await rows(runtime, "runtime_activity_daily"))[0]["successes"] == 1


async def test_purge_serializes_with_receipt_and_increment(database):
    control, runtime = database
    activity = await activity_for(runtime)
    fact = activity.fact("tool", "call", "succeeded", tool_name="search")
    entered, release = asyncio.Event(), asyncio.Event()

    async def writer():
        async with activity.lease.writing() as sql:
            await fact.save(sql)
            entered.set()
            await release.wait()

    async def purge():
        async with control.begin() as conn:
            await conn.execute(
                text("DELETE FROM session_metadata WHERE session_id=:id"),
                {"id": SESSION},
            )

    writing = asyncio.create_task(writer())
    await entered.wait()
    deleting = asyncio.create_task(purge())
    await asyncio.sleep(0.03)
    assert not deleting.done()
    release.set()
    await asyncio.gather(writing, deleting)
    assert await rows(runtime, "runtime_activity") == []
    assert (await rows(runtime, "runtime_activity_daily"))[0]["successes"] == 1


async def test_no_write_after_takeover_or_purge_even_without_fence(database):
    control, runtime = database
    activity = await activity_for(runtime)
    async with runtime.begin() as conn:
        await conn.execute(
            text("UPDATE session_active_turn SET owner_token='another-owner'")
        )
    with pytest.raises(ActiveTurnLost):
        await activity.save(activity.fact("turn", "turn", "succeeded"))
    assert await rows(runtime, "runtime_activity_daily") == []
    async with control.begin() as conn:
        await conn.execute(
            text("DELETE FROM session_metadata WHERE session_id=:id"), {"id": SESSION}
        )
    from sqlalchemy.ext.asyncio import AsyncSession

    async with AsyncSession(runtime) as sql, sql.begin():
        with pytest.raises(IntegrityError):
            await activity.fact("turn", "turn", "succeeded").save(sql)


async def test_private_dimensions_never_reach_daily_and_personal_has_no_daily(database):
    _, runtime = database
    activity = await activity_for(runtime)
    private_space = uuid4()
    skill = SkillLoadAttribution(
        skill_id=str(uuid4()),
        space_id=str(private_space),
        space_name="Personal",
        name="secret-skill-name",
        origin="user",
        revision="one",
        load_id="load",
        agent_id="template",
    )
    await activity.skill(skill)
    aggregate = (await rows(runtime, "runtime_activity_daily"))[0]
    assert (
        aggregate["skill_id"]
        is aggregate["skill_name"]
        is aggregate["skill_space_id"]
        is None
    )
    assert aggregate["skill_origin"] == "user" and aggregate["successes"] == 1
    assert "secret-skill-name" not in str(aggregate) and str(private_space) not in str(
        aggregate
    )
    retained = (await rows(runtime, "runtime_activity"))[0]
    assert (
        retained["skill_name"] == skill.name and retained["collective_skill"] is False
    )
    personal = activity.binding.model_copy(
        update={
            "space": activity.binding.space.model_copy(update={"kind": "personal"}),
        }
    )
    personal_activity = TurnActivity(
        personal, str(uuid4()), activity.lease, delegated=False
    )
    await personal_activity.save(personal_activity.fact("turn", "turn", "succeeded"))
    assert len(await rows(runtime, "runtime_activity_daily")) == 1


async def test_builtin_and_collective_skill_provenance_is_explicit(database):
    _, runtime = database
    activity = await activity_for(runtime)
    source = uuid4()
    data = activity.binding.model_dump(mode="json")
    data["space_contexts"] = [{"space_id": str(source), "kind": "team", "name": "Team"}]
    from fred_sdk.contracts.weaver import WeaverRuntimeBinding

    activity.binding = WeaverRuntimeBinding.model_validate(data)
    for builtin, space, load in [
        (True, "local", "builtin"),
        (False, str(source), "collective"),
    ]:
        await activity.skill(
            SkillLoadAttribution(
                skill_id=load,
                space_id=space,
                space_name="Skills",
                name=load,
                origin="agent",
                revision="one",
                load_id=load,
                agent_id="template",
                builtin=builtin,
            )
        )
    aggregates = {
        row["skill_id"]: row for row in await rows(runtime, "runtime_activity_daily")
    }
    assert aggregates["builtin"]["skill_builtin"] is True
    assert aggregates["builtin"]["skill_space_id"] is None
    assert aggregates["collective"]["skill_space_id"] == source


async def test_cp_reads_only_typed_views_and_sql_rejects_malformed_variants(database):
    control, runtime = database
    async with runtime.begin() as conn:
        await conn.execute(text("GRANT USAGE ON SCHEMA runtime TO fred_cp"))
    activity = await activity_for(runtime)
    await activity.save(activity.fact("turn", "turn", "succeeded"))
    async with control.connect() as conn:
        assert (
            await conn.scalar(text("SELECT count(*) FROM runtime.analytics_activity"))
            == 1
        )
        assert (
            await conn.scalar(
                text("SELECT count(*) FROM runtime.analytics_activity_daily")
            )
            == 1
        )
    for statement in (
        "SELECT * FROM runtime.runtime_activity",
        "SELECT * FROM runtime.session_history",
        "DELETE FROM runtime.analytics_activity",
        "UPDATE runtime.analytics_activity_daily SET successes=0",
    ):
        async with control.begin() as conn:
            with pytest.raises(DBAPIError):
                await conn.execute(text(statement))
    with pytest.raises(IntegrityError):
        await activity.save(activity.fact("tool", "broken", "succeeded"))
    with pytest.raises(IntegrityError):
        await activity.save(
            activity.fact("turn", "bad", "succeeded", skill_name="not-a-turn-field")
        )


@pytest.mark.parametrize(
    "outcome", ["succeeded", "failed", "cancelled", "awaiting_human"]
)
async def test_tool_execution_persists_observed_outcome_without_payload(
    database, monkeypatch, outcome
):
    _, runtime = database
    activity = await activity_for(runtime)
    from fred_runtime.model_routing.turn import TurnAuthority

    authority = TurnAuthority(activity.binding, None)
    authority.activity = activity
    executor = ToolExecution(
        kpi=None,
        binding=local_binding(
            "template",
            runtime_context=RuntimeContext(session_id=SESSION),
            portable_context=PortableContext(
                request_id="request",
                correlation_id="correlation",
                actor="user",
                tenant="test",
                environment=PortableEnvironment.DEV,
            ),
        ),
    )

    async def invoke():
        if outcome == "failed":
            raise RuntimeError("secret raw error")
        if outcome == "cancelled":
            raise asyncio.CancelledError()
        if outcome == "awaiting_human":
            raise GraphBubbleUp()
        return "secret reply"

    async def run(inner, **kwargs):
        return await inner()

    monkeypatch.setattr(executor, "_run", run)
    with RunScope.open() as scope:
        scope.turn_authority = authority
        try:
            await executor.run(
                invoke,
                tool_name="search",
                source="builtin",
                call_id="call",
                arguments={"prompt": "secret prompt"},
            )
        except (RuntimeError, asyncio.CancelledError, GraphBubbleUp):
            pass
    facts = await rows(runtime, "runtime_activity")
    assert len(facts) == 1 and facts[0]["outcome"] == outcome
    assert "secret" not in str(facts)


async def test_cancelled_tool_cleanup_finishes_before_propagating(
    database, monkeypatch
):
    _, runtime = database
    activity = await activity_for(runtime)
    from fred_runtime.model_routing.turn import TurnAuthority

    authority = TurnAuthority(activity.binding, None)
    authority.activity = activity
    executor = ToolExecution(
        kpi=None,
        binding=local_binding(
            "template",
            runtime_context=RuntimeContext(session_id=SESSION),
            portable_context=PortableContext(
                request_id="request",
                correlation_id="correlation",
                actor="user",
                tenant="test",
                environment=PortableEnvironment.DEV,
            ),
        ),
    )
    invoked, writing, finish_write = asyncio.Event(), asyncio.Event(), asyncio.Event()
    save = activity.save

    async def delayed_save(fact):
        writing.set()
        await finish_write.wait()
        await save(fact)

    async def invoke():
        invoked.set()
        await asyncio.Future()

    async def run(inner, **kwargs):
        return await inner()

    monkeypatch.setattr(activity, "save", delayed_save)
    monkeypatch.setattr(executor, "_run", run)
    with RunScope.open() as scope:
        scope.turn_authority = authority
        task = asyncio.create_task(
            executor.run(invoke, tool_name="search", source="builtin", call_id="call")
        )
        await invoked.wait()
        task.cancel()
        await writing.wait()
        task.cancel()
        finish_write.set()
        with pytest.raises(asyncio.CancelledError):
            await task
    assert (await rows(runtime, "runtime_activity"))[0]["outcome"] == "cancelled"


@pytest.mark.parametrize(
    ("terminal", "finish_reason", "expected_outcome"),
    [
        ("final", None, "succeeded"),
        ("final", "error", "failed"),
        ("execution_error", None, "failed"),
        ("awaiting_human", None, "awaiting_human"),
    ],
)
async def test_runtime_terminal_joins_history_transaction(
    database, monkeypatch, terminal, finish_reason, expected_outcome
):
    from fred_core.history.postgres_history_store import PostgresHistoryStore
    from fred_runtime.app import agent_app
    from fred_runtime.model_routing.turn import TurnAuthority

    _, runtime = database
    lease = await ActiveTurnStore(runtime).take(SESSION)
    assert lease is not None
    request = agent_app._AgentExecuteRequest(agent_id="template", message="question")
    request._active_turn = lease
    request._turn_authority = TurnAuthority(
        turn_binding("template", session=SESSION), None
    )

    async def events(*args, **kwargs):
        yield {
            "kind": terminal,
            "content": "answer",
            "message": "error",
            "finish_reason": finish_reason,
        }

    monkeypatch.setattr(agent_app, "_iterate_runtime_event_payloads_inner", events)
    payloads = [
        payload
        async for payload in agent_app._iterate_runtime_event_payloads(
            ActivityAgent(),
            request,
            owns_run_record=True,
        )
    ]
    activity = request._turn_authority.activity
    assert activity is not None and activity.terminal is not None
    assert activity.terminal.outcome == expected_outcome
    # The caller's short history transaction is the durable completion boundary.
    assert await rows(runtime, "runtime_activity") == []
    history = PostgresHistoryStore(runtime)
    await agent_app._write_turn_history(
        session_id=SESSION,
        user_id="alice",
        request_message="question",
        payloads=[{"kind": "final", "content": "answer"}],
        history_store=history,
        space_id=str(activity.binding.space.id),
        agent_instance_id=str(activity.binding.agent.instance_id),
        exchange_id="exchange",
        active_turn=lease,
        activity=activity,
        base_rank=0,
    )
    facts = await rows(runtime, "runtime_activity")
    assert len(facts) == 1
    assert facts[0]["outcome"] == expected_outcome
    aggregate = (await rows(runtime, "runtime_activity_daily"))[0]
    assert [
        aggregate[key]
        for key in ("successes", "failures", "cancelled", "awaiting_human")
    ] == [
        int(expected_outcome == outcome)
        for outcome in ("succeeded", "failed", "cancelled", "awaiting_human")
    ]
    assert len(await history.get(SESSION)) == 2
    # A refused history write must also roll back its corresponding new count.
    next_activity = TurnActivity(activity.binding, str(uuid4()), lease, delegated=False)
    next_activity.finish("failed")
    save = history.save

    async def refused(**kwargs):
        await save(**kwargs)
        raise RuntimeError("write refused")

    monkeypatch.setattr(history, "save", refused)
    await agent_app._write_turn_history(
        session_id=SESSION,
        user_id="alice",
        request_message="next question",
        payloads=[{"kind": "final", "content": "next answer"}],
        history_store=history,
        active_turn=lease,
        activity=next_activity,
        base_rank=2,
    )
    assert len(await rows(runtime, "runtime_activity")) == 1
    assert (await rows(runtime, "runtime_activity_daily"))[0] == aggregate
    assert len(await history.get(SESSION)) == 2
    assert payloads[0]["kind"] == terminal
    assert payloads[0]["finish_reason"] == finish_reason


@pytest.mark.parametrize("lost", [False, True])
async def test_runtime_iterator_cleanup_records_cancel_only_while_lease_valid(
    database, monkeypatch, lost
):
    from fred_runtime.app import agent_app
    from fred_runtime.model_routing.turn import TurnAuthority

    _, runtime = database
    lease = await ActiveTurnStore(runtime).take(SESSION)
    assert lease is not None
    request = agent_app._AgentExecuteRequest(agent_id="template", message="question")
    request._active_turn = lease
    request._turn_authority = TurnAuthority(
        turn_binding("template", session=SESSION), None
    )
    closed = asyncio.Event()

    async def events(*args, **kwargs):
        try:
            yield {"kind": "status", "status": "working"}
            await asyncio.Future()
        finally:
            closed.set()

    monkeypatch.setattr(agent_app, "_iterate_runtime_event_payloads_inner", events)
    iterator = agent_app._iterate_runtime_event_payloads(
        ActivityAgent(),
        request,
        owns_run_record=True,
    )
    await anext(iterator)
    if lost:
        lease._mark_lost()
    await iterator.aclose()
    assert closed.is_set()
    facts = await rows(runtime, "runtime_activity")
    if lost:
        assert facts == []
    else:
        assert len(facts) == 1 and facts[0]["outcome"] == "cancelled"


@pytest.mark.parametrize(
    "outcome", ["succeeded", "failed", "cancelled", "awaiting_human"]
)
async def test_statistics_failure_preserves_tool_outcome_and_marks_incomplete(
    database, monkeypatch, outcome
):
    from fred_runtime.model_routing.turn import TurnAuthority

    _, runtime = database
    activity = await activity_for(runtime)
    authority = TurnAuthority(activity.binding, None)
    authority.activity = activity
    executor = ToolExecution(
        kpi=None,
        binding=local_binding(
            "template",
            runtime_context=RuntimeContext(session_id=SESSION),
            portable_context=PortableContext(
                request_id="request",
                correlation_id="correlation",
                actor="user",
                tenant="test",
                environment=PortableEnvironment.DEV,
            ),
        ),
    )
    exception = {
        "failed": RuntimeError("tool failed"),
        "cancelled": asyncio.CancelledError(),
        "awaiting_human": GraphBubbleUp(),
    }.get(outcome)

    async def invoke():
        if exception is not None:
            raise exception
        return "executed once"

    async def run(inner, **kwargs):
        return await inner()

    async def unavailable(fact):
        raise RuntimeError("statistics database unavailable")

    monkeypatch.setattr(executor, "_run", run)
    monkeypatch.setattr(activity, "save", unavailable)
    with RunScope.open() as scope:
        scope.turn_authority = authority
        if exception is None:
            assert (
                await executor.run(
                    invoke, tool_name="write", source="builtin", call_id="call"
                )
                == "executed once"
            )
        else:
            with pytest.raises(type(exception)) as caught:
                await executor.run(
                    invoke, tool_name="write", source="builtin", call_id="call"
                )
            assert caught.value is exception
    activity.finish("succeeded")
    assert activity.terminal is not None
    assert activity.earliest_failed_tool_at is not None
    assert activity.earliest_failed_skill_at is None
    async with activity.lease.writing() as sql:
        await activity.terminal.save(sql)
    aggregate = (await rows(runtime, "runtime_activity_daily"))[0]
    assert (
        aggregate["kind"] == "turn" and aggregate["earliest_failed_tool_at"] is not None
    )
    assert aggregate["earliest_failed_skill_at"] is None


async def test_organization_purge_removes_its_anonymous_aggregates(database):
    control, runtime = database
    activity = await activity_for(runtime)
    await activity.save(activity.fact("turn", "turn", "succeeded"))
    async with control.begin() as conn:
        await conn.execute(
            text("DELETE FROM space WHERE id=:id"),
            {"id": activity.binding.space.organization_id},
        )
    assert await rows(runtime, "runtime_activity_daily") == []


@pytest.mark.parametrize("analytics_lock", [False, True])
async def test_terminal_analytics_lock_keeps_history_and_publication(
    database, monkeypatch, analytics_lock
):
    from fred_runtime.app import agent_app
    from test_turn_publication import observe, setup

    _, runtime = database
    publisher, observation, args = await setup(runtime, monkeypatch)
    first = TurnActivity(
        turn_binding("template", session=SESSION),
        str(uuid4()),
        args["active_turn"],
        delegated=False,
    )
    first.finish("succeeded")
    assert first.terminal is not None
    await first.save(first.terminal)
    second = TurnActivity(first.binding, str(uuid4()), first.lease, delegated=False)
    second.finish("succeeded")
    payloads = await observe(
        observation, [{"kind": "final", "content": "successful answer"}]
    )
    async with runtime.connect() as blocker, blocker.begin():
        if analytics_lock:
            await blocker.execute(
                text("SELECT * FROM runtime_activity_daily FOR UPDATE")
            )
        await agent_app._write_turn_history(
            **args,
            payloads=payloads,
            activity=second,
            turn_completed=True,
            fork_anchor=observation.fork_anchor(),
        )
    messages = await args["history_store"].get(SESSION)
    assert len(messages) == 5
    assert messages[-1].parts[0].text == "successful answer"
    assert publisher.published == 1 and payloads[-1]["kind"] == "final"
    assert payloads[-1]["ui_parts"][0]["title"] == "Published"
    async with runtime.connect() as conn:
        assert await conn.scalar(text("SELECT count(*) FROM published")) == 2
    assert len(await rows(runtime, "runtime_activity")) == (1 if analytics_lock else 2)


async def test_earliest_failed_write_survives_midnight_and_conversation_purge(
    database, monkeypatch
):
    control, runtime = database
    activity = await activity_for(runtime)
    original_save = activity.save

    async def unavailable(fact):
        raise RuntimeError("stats unavailable")

    monkeypatch.setattr(activity, "save", unavailable)
    for hour in (23, 22):
        await activity.record(
            replace(
                activity.fact("tool", str(hour), "succeeded", tool_name="write"),
                occurred_at=datetime(2026, 12, 15, hour, tzinfo=timezone.utc),
            )
        )
    activity.finish("succeeded")
    assert activity.terminal is not None
    await original_save(
        replace(
            activity.terminal,
            occurred_at=datetime(2026, 12, 16, 1, tzinfo=timezone.utc),
        )
    )
    async with control.begin() as conn:
        await conn.execute(
            text("DELETE FROM session_metadata WHERE session_id=:id"), {"id": SESSION}
        )
    aggregate = (await rows(runtime, "runtime_activity_daily"))[0]
    assert aggregate["day"].isoformat() == "2026-12-16"
    assert aggregate["earliest_failed_tool_at"] == datetime(
        2026, 12, 15, 22, tzinfo=timezone.utc
    )
    assert aggregate["earliest_failed_skill_at"] is None
