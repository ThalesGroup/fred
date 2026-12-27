"""Delegation evidence belongs to the retained fork, including its file mappings."""

import json
from datetime import datetime, timezone
from uuid import uuid4

import pytest
from fred_core.history.history_models import SessionHistoryRow
from fred_core.history.history_schema import (
    Channel,
    ChatMessage,
    ChatMetadata,
    Role,
    TextPart,
)
from fred_runtime.app.conversation_fork_worker import _ForkInputs
from fred_runtime.runtime_support import conversation_fork as fork
from fred_runtime.runtime_support import conversation_fork_delegations as details
from fred_runtime.runtime_support.active_turn import ActiveTurnStore
from fred_runtime.runtime_support.conversation_fork_resources import ForkFileMapping
from sqlalchemy import select, text, update
from test_conversation_fork import ASSOCIATION, OTHER, SESSION, seed

pytestmark = pytest.mark.asyncio
pytest_plugins = ["test_conversation_fork"]


def arguments(lease) -> _ForkInputs:
    return _ForkInputs(
        source=SESSION,
        target=OTHER,
        exchange_id="exchange-1",
        association=ASSOCIATION,
        active_turn=lease,
    )


async def delegated(engine, control=None):
    cp, history, lease, _, _ = await seed(engine)
    child, agent, template, document, content = [str(uuid4()) for _ in range(5)]
    if control is not None:
        async with control.begin() as conn:
            await conn.execute(
                text("INSERT INTO session_metadata VALUES (:id)"), {"id": child}
            )
    binding = {**ASSOCIATION, "instance_id": agent, "template_id": template}
    await cp.abind_conversation(child, binding, allow_create=True)
    messages = [
        ChatMessage(
            session_id=child,
            exchange_id="child-exchange",
            rank=0,
            timestamp=datetime(2025, 1, 1, tzinfo=timezone.utc),
            role=Role.user,
            channel=Channel.final,
            parts=[TextPart(text="Check the clause")],
        ),
        ChatMessage(
            session_id=child,
            exchange_id="child-exchange",
            rank=1,
            timestamp=datetime(2025, 1, 1, tzinfo=timezone.utc),
            role=Role.assistant,
            channel=Channel.final,
            parts=[TextPart(text="Checked with evidence")],
            metadata=ChatMetadata(
                ui_parts=[
                    {
                        "type": "link",
                        "kind": "download",
                        "href": f"/spaces/{ASSOCIATION['space_id']}/sessions/{child}/files/{document}/content",
                        "document_uid": document,
                        "content_id": content,
                    }
                ]
            ),
        ),
        ChatMessage(
            session_id=child,
            exchange_id="replayed-later",
            rank=2,
            timestamp=datetime(2099, 1, 1, tzinfo=timezone.utc),
            role=Role.assistant,
            channel=Channel.final,
            parts=[TextPart(text="Must not copy future replay")],
        ),
    ]
    await history.save(child, messages, "alice", ASSOCIATION["space_id"], agent)
    async with engine.begin() as conn:
        await conn.execute(
            update(SessionHistoryRow)
            .where(SessionHistoryRow.session_id == SESSION, SessionHistoryRow.rank == 1)
            .values(
                parts_json=[
                    {
                        "type": "tool_call",
                        "name": "delegate",
                        "call_id": "delegate-call",
                        "args": {},
                    },
                    {
                        "type": "tool_result",
                        "call_id": "delegate-call",
                        "content": json.dumps(
                            {
                                "status": "done",
                                "agent_instance_id": agent,
                                "child_session_id": child,
                            }
                        ),
                    },
                    {"type": "text", "text": "Parent answer"},
                ]
            )
        )
    grant = {
        "session_id": child,
        "parent_exchange_id": "exchange-1",
        "agent_instance_id": agent,
        "template_id": template,
    }
    return cp, history, lease, grant


async def snapshot(engine, target):
    async with engine.connect() as conn:
        parts = await conn.scalar(
            select(SessionHistoryRow.parts_json).where(
                SessionHistoryRow.session_id == target, SessionHistoryRow.rank == 1
            )
        )
    return parts[1]["delegation_snapshot"]


async def autonomous(engine, control=None):
    cp, history, lease, grant = await delegated(engine, control)
    args = arguments(lease)
    plan = await fork.plan_runtime_fork(cp, history, **args, delegation_grants=(grant,))
    assert len(plan.files) == 1
    ref = next(iter(plan.files))
    assert ref.parent_exchange_id == "exchange-1"
    first_document, first_content = str(uuid4()), str(uuid4())
    mappings = (ForkFileMapping(ref, "copied", first_document, first_content),)
    await fork.copy_runtime_fork(
        cp, history, **args, resource_plan=plan, file_mappings=mappings
    )
    copied = await snapshot(engine, OTHER)
    assert copied["status"] == "copied"
    assert len(copied["messages"]) == 2
    assert {m["session_id"] for m in copied["messages"]} == {OTHER}
    assert first_document in json.dumps(copied)
    original_href = next(iter(plan.delegations.values()))["messages"][1]["metadata"][
        "ui_parts"
    ][0]["href"]
    assert first_document in copied["links"]["1"][original_href]
    assert "future replay" not in json.dumps(copied)
    for deleted in (SESSION, grant["session_id"]):
        await history.delete_session(deleted)
        await cp.adelete_session_threads(deleted, derived_prefix=f"{deleted}:")
    # Interrupted confirmation reads only the committed target receipt.
    receipt = await fork.read_runtime_fork(cp, history, **args)
    assert receipt is not None
    await lease.release()
    second, sibling = str(uuid4()), str(uuid4())
    for target in (second, sibling):
        if control is not None:
            async with control.begin() as conn:
                await conn.execute(
                    text("INSERT INTO session_metadata VALUES (:id)"), {"id": target}
                )
        next_lease = await ActiveTurnStore(engine).take(target)
        assert next_lease is not None
        try:
            next_args: _ForkInputs = {
                **args,
                "source": OTHER,
                "target": target,
                "active_turn": next_lease,
            }
            again = await fork.plan_runtime_fork(cp, history, **next_args)
            own = next(iter(again.files))
            assert own.source_document_id == first_document
            assert own.parent_exchange_id is None
            await fork.copy_runtime_fork(
                cp,
                history,
                **next_args,
                resource_plan=again,
                file_mappings=(
                    ForkFileMapping(own, "copied", str(uuid4()), str(uuid4())),
                ),
            )
            assert (await snapshot(engine, target))["messages"][0]["parts"][0][
                "text"
            ] == "Check the clause"
            archive = await snapshot(engine, target)
            assert target in archive["links"]["1"][original_href]
            assert first_document not in archive["links"]["1"][original_href]
        finally:
            await next_lease.release()
    await history.delete_session(OTHER)
    await cp.adelete_session_threads(OTHER, derived_prefix=f"{OTHER}:")
    await history.delete_session(second)
    await cp.adelete_session_threads(second, derived_prefix=f"{second}:")
    assert (await snapshot(engine, sibling))["status"] == "copied"
    async with engine.connect() as conn:
        assert (
            await conn.scalar(
                select(SessionHistoryRow.rank)
                .where(
                    SessionHistoryRow.session_id.in_(
                        [SESSION, grant["session_id"], OTHER, second]
                    )
                )
                .limit(1)
            )
            is None
        )


async def test_autonomous_delegation_snapshot_and_file_mappings(sqlite):
    await autonomous(sqlite)


@pytest.mark.integration_postgres
async def test_autonomous_delegation_snapshot_postgres(database):
    control, engine = database
    await autonomous(engine, control)


@pytest.mark.parametrize("missing", ["grant", "history"])
async def test_missing_details_are_explicit(sqlite, missing):
    cp, history, lease, grant = await delegated(sqlite)
    try:
        if missing == "history":
            await history.delete_session(grant["session_id"])
        plan = await fork.plan_runtime_fork(
            cp,
            history,
            **arguments(lease),
            delegation_grants=() if missing == "grant" else (grant,),
        )
        assert next(iter(plan.delegations.values())) == {
            "status": "unavailable",
            "messages": [],
        }
        await fork.copy_runtime_fork(
            cp, history, **arguments(lease), resource_plan=plan, file_mappings=()
        )
        assert (await snapshot(sqlite, OTHER))["status"] == "unavailable"
    finally:
        await lease.release()


@pytest.mark.parametrize("change", ["exchange", "person", "bytes", "rows", "aggregate"])
async def test_details_scope_and_aggregate_limits_roll_back(
    sqlite, monkeypatch, change
):
    cp, history, lease, grant = await delegated(sqlite)
    try:
        if change == "exchange":
            grant["parent_exchange_id"] = "outside-prefix"
        elif change == "person":
            async with sqlite.begin() as conn:
                await conn.execute(
                    update(cp.thread_owner_table)
                    .where(cp.thread_owner_table.c.thread_id == grant["session_id"])
                    .values(user_id="mallory")
                )
        elif change == "aggregate":
            monkeypatch.setattr(details, "_MAX_MESSAGES", 3)
            async with sqlite.begin() as conn:
                current = await conn.scalar(
                    select(SessionHistoryRow.parts_json).where(
                        SessionHistoryRow.session_id == SESSION,
                        SessionHistoryRow.rank == 1,
                    )
                )
                duplicated = [
                    {**part, "call_id": "another-call"} for part in current[:2]
                ]
                await conn.execute(
                    update(SessionHistoryRow)
                    .where(
                        SessionHistoryRow.session_id == SESSION,
                        SessionHistoryRow.rank == 1,
                    )
                    .values(parts_json=current + duplicated)
                )
        elif change == "bytes":
            monkeypatch.setattr(details, "_MAX_BYTES", 4)
        else:
            monkeypatch.setattr(details, "_MAX_MESSAGES", 1)
        with pytest.raises(
            ValueError, match="fork_delegation_(scope_mismatch|copy_limit)"
        ):
            await fork.plan_runtime_fork(
                cp, history, **arguments(lease), delegation_grants=(grant,)
            )
        async with sqlite.connect() as conn:
            assert (
                await conn.scalar(
                    select(SessionHistoryRow.rank)
                    .where(SessionHistoryRow.session_id == OTHER)
                    .limit(1)
                )
                is None
            )
    finally:
        await lease.release()


async def test_link_aliases_keep_distinct_versions_scoped_to_messages(sqlite):
    cp, history, lease, grant = await delegated(sqlite)
    try:
        async with sqlite.begin() as conn:
            metadata = await conn.scalar(
                select(SessionHistoryRow.metadata_json).where(
                    SessionHistoryRow.session_id == grant["session_id"],
                    SessionHistoryRow.rank == 1,
                )
            )
            original = metadata["ui_parts"][0]["href"]
            metadata["ui_parts"][0]["content_id"] = str(uuid4())
            await conn.execute(
                update(SessionHistoryRow)
                .where(
                    SessionHistoryRow.session_id == grant["session_id"],
                    SessionHistoryRow.rank == 2,
                )
                .values(
                    timestamp=datetime(2025, 1, 2, tzinfo=timezone.utc),
                    metadata_json=metadata,
                )
            )
        plan = await fork.plan_runtime_fork(
            cp, history, **arguments(lease), delegation_grants=(grant,)
        )
        assert len(plan.files) == 2
        mappings = tuple(
            ForkFileMapping(ref, "copied", str(uuid4()), str(uuid4()))
            for ref in plan.files
        )
        await fork.copy_runtime_fork(
            cp, history, **arguments(lease), resource_plan=plan, file_mappings=mappings
        )
        archived = await snapshot(sqlite, OTHER)
        assert archived["links"]["1"][original] != archived["links"]["2"][original]
        for rank in [1, 2]:
            card = archived["messages"][rank]["metadata"]["ui_parts"][0]
            assert archived["links"][str(rank)][original] == card["href"]
    finally:
        await lease.release()
