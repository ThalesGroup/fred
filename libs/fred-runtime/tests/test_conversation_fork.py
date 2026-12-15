"""The internal snapshot is exact and replayable, never product readiness."""

import asyncio
import json
import operator
from datetime import datetime, timezone
from typing import Annotated, Any, TypedDict
from uuid import uuid4

import pytest
import pytest_asyncio
from fred_core.history.history_models import SessionHistoryRow
from fred_core.history.history_schema import (
    Channel,
    ChatMessage,
    ChatMetadata,
    Role,
    TextPart,
)
from fred_core.history.postgres_history_store import (
    HistoryForkAnchor,
    PostgresHistoryStore,
    create_history_schema,
)
from fred_runtime.runtime_support import conversation_fork as fork
from fred_runtime.runtime_support.active_turn import ACTIVE_TURN, ActiveTurnStore
from fred_runtime.runtime_support.sql_checkpointer import FredSqlCheckpointer
from langchain_core.runnables import RunnableConfig
from langgraph.checkpoint.base import empty_checkpoint
from langgraph.graph import END, START, StateGraph
from sqlalchemy import delete, func, select, text, update
from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.ext.asyncio import create_async_engine
from test_session_ownership import OTHER, SESSION

pytestmark = pytest.mark.asyncio
pytest_plugins = ["test_session_ownership"]
ASSOCIATION = {
    "subject_id": "alice",
    "space_id": str(uuid4()),
    "instance_id": str(uuid4()),
    "runtime_id": "runtime",
    "template_id": str(uuid4()),
}


@pytest_asyncio.fixture
async def sqlite(tmp_path):
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'fork.db'}")
    async with engine.begin() as conn:
        await conn.run_sync(ACTIVE_TURN.metadata.create_all)
    await create_history_schema(engine)
    try:
        yield engine
    finally:
        await engine.dispose()


async def seed(engine, graph=False):
    cp, history = FredSqlCheckpointer(engine), PostgresHistoryStore(engine)
    await cp.abind_conversation(SESSION, ASSOCIATION, allow_create=True)
    thread = SESSION + (f":{ASSOCIATION['instance_id']}" if graph else "")
    configs = []
    for number in range(3):
        checkpoint = empty_checkpoint()
        checkpoint["channel_versions"] = {"messages": str(number)}
        checkpoint["channel_values"] = {"messages": [f"answer-{number}"]}
        config: RunnableConfig = {"configurable": {"thread_id": thread}}
        if configs:
            config["configurable"]["checkpoint_id"] = configs[-1]["configurable"][
                "checkpoint_id"
            ]
        config = await cp.aput(
            config,
            checkpoint,
            {"step": number, "source": "loop"},
            {"messages": str(number)},
        )
        configs.append(config)
        await cp.aput_writes(
            config, [("messages", f"pending-{number}")], f"task-{number}"
        )
        message = ChatMessage(
            session_id=SESSION,
            exchange_id=f"exchange-{number}",
            rank=number,
            timestamp=datetime.now(timezone.utc),
            role=Role.assistant,
            channel=Channel.final,
            parts=[TextPart(text=f"answer-{number}")],
            metadata=ChatMetadata.model_validate(
                {
                    "support_error_ref": "a" * 32,
                    "trace_failure_category": "http_400",
                    "ui_parts": [{"type": "link", "href": "unmapped-resource"}],
                }
            ),
        )
        await history.save(
            SESSION,
            [message],
            "alice",
            ASSOCIATION["space_id"],
            ASSOCIATION["instance_id"],
            fork_anchor=HistoryForkAnchor(
                thread, checkpoint["id"], {"ask_user": False}
            ),
        )
    for name, parent in (("earlier-child", 0), ("later-child", 1)):
        checkpoint = empty_checkpoint()
        await cp.aput(
            {"configurable": {"thread_id": thread, "checkpoint_ns": name}},
            checkpoint,
            {
                "step": 0,
                "parents": {"": configs[parent]["configurable"]["checkpoint_id"]},
            },
            {},
        )
    lease = await ActiveTurnStore(engine).take(OTHER)
    assert lease is not None
    return cp, history, lease, configs, thread


async def copy(cp, history, lease, **kwargs):
    args: dict[str, Any] = dict(
        source=SESSION,
        target=OTHER,
        exchange_id="exchange-1",
        association=ASSOCIATION,
        active_turn=lease,
    )
    args.update(kwargs)
    return await fork.copy_runtime_fork(cp, history, **args)


async def target_count(engine):
    async with engine.connect() as conn:
        return await conn.scalar(
            select(func.count())
            .select_from(SessionHistoryRow)
            .where(SessionHistoryRow.session_id == OTHER)
        )


async def exact_snapshot(engine, graph, control=None):
    cp, history, lease, configs, source_thread = await seed(engine, graph)
    try:
        receipt = await copy(cp, history, lease)
        assert receipt.rank == 1 and receipt.copied_from == SESSION
        assert receipt.anchor is not None
        target_thread = OTHER + source_thread[len(SESSION) :]
        assert receipt.anchor.thread_id == target_thread
        assert (
            receipt.anchor.checkpoint_id == configs[1]["configurable"]["checkpoint_id"]
        )
        async with engine.connect() as conn:
            checkpoints = (
                (
                    await conn.execute(
                        select(cp.checkpoints_table).where(
                            cp.checkpoints_table.c.thread_id == target_thread
                        )
                    )
                )
                .mappings()
                .all()
            )
            assert {row["checkpoint_ns"] for row in checkpoints} == {
                "",
                "earlier-child",
            }
            assert len(checkpoints) == 3
            assert all(
                row["metadata_json"].get("thread_id", target_thread) == target_thread
                for row in checkpoints
            )
            writes = (
                await conn.execute(
                    select(cp.writes_table.c.value_blob).where(
                        cp.writes_table.c.thread_id == target_thread
                    )
                )
            ).all()
            assert len(writes) == 1  # selected head's next-turn writes are not copied
        transcript = await history.get(OTHER, "alice")
        assert [
            part.text
            for m in transcript
            for part in m.parts
            if isinstance(part, TextPart)
        ] == ["answer-0", "answer-1"]
        assert all(
            m.metadata.support_error_ref is None
            and m.metadata.trace_failure_category is None
            for m in transcript
        )
        assert all(
            m.metadata.ui_parts == [{"type": "link", "href": "unmapped-resource"}]
            for m in transcript
        )
        assert (await history.get(SESSION, "alice"))[
            0
        ].metadata.support_error_ref == "a" * 32
        assert await cp.aget_conversation_binding(OTHER) == ASSOCIATION
        loaded = await cp.aget_tuple({"configurable": {"thread_id": target_thread}})
        assert loaded is not None
        assert loaded.checkpoint["channel_values"]["messages"] == ["answer-1"]
        assert loaded.pending_writes == []
        if control is not None:
            async with control.begin() as conn:
                await conn.execute(
                    text("DELETE FROM session_metadata WHERE session_id=:id"),
                    {"id": SESSION},
                )
        else:
            await history.delete_session(SESSION)
            await cp.adelete_session_threads(SESSION, derived_prefix=f"{SESSION}:")
        assert await copy(cp, history, lease) == receipt
        third = str(uuid4())
        if control is not None:
            async with control.begin() as conn:
                await conn.execute(
                    text("INSERT INTO session_metadata VALUES (:id)"), {"id": third}
                )
        next_lease = await ActiveTurnStore(engine).take(third)
        assert next_lease is not None
        try:
            recursive = await copy(
                cp,
                history,
                next_lease,
                source=OTHER,
                target=third,
                exchange_id="exchange-0",
            )
            assert recursive.rank == 0 and recursive.copied_from == OTHER
            assert recursive.anchor is not None
            assert recursive.anchor.thread_id == third + source_thread[len(SESSION) :]
        finally:
            await next_lease.release()
        await cp.adelete_thread(target_thread)
        with pytest.raises(ValueError):
            await copy(cp, history, lease)
        assert await target_count(engine) == 2
    finally:
        await lease.release()


@pytest.mark.parametrize("graph", [False, True])
async def test_exact_snapshot_sqlite(sqlite, graph):
    await exact_snapshot(sqlite, graph)


@pytest.mark.integration_postgres
@pytest.mark.parametrize("graph", [False, True])
async def test_exact_snapshot_postgres(database, graph):
    control, engine = database
    await exact_snapshot(engine, graph, control)


@pytest.mark.parametrize(
    "limit",
    [
        "_MAX_HISTORY_ROWS",
        "_MAX_CHECKPOINTS",
        "_MAX_VALUE_ROWS",
        "_MAX_COPY_BYTES",
        "_MAX_DECODE_BYTES",
    ],
)
async def test_limits_roll_back_every_table(sqlite, monkeypatch, limit):
    await limits_roll_back(sqlite, monkeypatch, limit)


async def limits_roll_back(engine, monkeypatch, limit):
    cp, history, lease, _, _ = await seed(engine)
    monkeypatch.setattr(fork, limit, 0)
    try:
        with pytest.raises(ValueError):
            await copy(cp, history, lease)
        assert await target_count(engine) == 0
        assert await cp.aget_conversation_binding(OTHER) is None
        assert await cp.aget_tuple({"configurable": {"thread_id": OTHER}}) is None
    finally:
        await lease.release()


@pytest.mark.integration_postgres
@pytest.mark.parametrize(
    "limit",
    [
        "_MAX_HISTORY_ROWS",
        "_MAX_CHECKPOINTS",
        "_MAX_VALUE_ROWS",
        "_MAX_COPY_BYTES",
        "_MAX_DECODE_BYTES",
    ],
)
async def test_limits_postgres(database, monkeypatch, limit):
    await limits_roll_back(database[1], monkeypatch, limit)


@pytest.mark.parametrize("payload", ["parts_json", "fork_settings_json"])
async def test_oversized_json_is_not_decoded(sqlite, monkeypatch, payload):
    _, _, lease, _, _ = await seed(sqlite)
    await lease.release()
    sentinel = "oversized-sentinel-" * 10_000
    async with sqlite.begin() as conn:
        value = (
            {"large": sentinel}
            if payload == "fork_settings_json"
            else [{"type": "text", "text": sentinel}]
        )
        await conn.execute(
            update(SessionHistoryRow)
            .where(SessionHistoryRow.rank == 1)
            .values({payload: value})
        )

    def bounded_decode(raw):
        assert "oversized-sentinel" not in raw
        return json.loads(raw)

    engine = create_async_engine(sqlite.url, json_deserializer=bounded_decode)
    cp, history = FredSqlCheckpointer(engine), PostgresHistoryStore(engine)
    lease = await ActiveTurnStore(engine).take(OTHER)
    assert lease is not None
    monkeypatch.setattr(fork, "_MAX_COPY_BYTES", 10_000)
    monkeypatch.setattr(fork, "_MAX_DECODE_BYTES", 10_000)
    try:
        with pytest.raises(ValueError, match="fork_(settings|history)_copy_limit"):
            await copy(cp, history, lease)
        assert await target_count(engine) == 0
    finally:
        await lease.release()
        await engine.dispose()


@pytest.mark.parametrize(
    "damage", ["blob", "chain", "scope", "binding", "target", "exchange"]
)
async def test_invalid_source_or_target_rolls_back(sqlite, damage):
    cp, history, lease, configs, thread = await seed(sqlite)
    try:
        async with sqlite.begin() as conn:
            if damage == "blob":
                await conn.execute(delete(cp.blobs_table))
            elif damage == "chain":
                await conn.execute(
                    delete(cp.checkpoints_table).where(
                        cp.checkpoints_table.c.checkpoint_id
                        == configs[0]["configurable"]["checkpoint_id"]
                    )
                )
            elif damage == "scope":
                await conn.execute(
                    update(SessionHistoryRow)
                    .where(SessionHistoryRow.rank == 0)
                    .values(user_id="mallory")
                )
            elif damage == "binding":
                await conn.execute(
                    update(cp.thread_owner_table).values(binding_json={})
                )
            elif damage == "target":
                await conn.execute(
                    cp.blobs_table.insert().values(
                        thread_id=OTHER,
                        checkpoint_ns="",
                        channel="foreign",
                        version="1",
                        value_type="empty",
                        value_blob=b"",
                    )
                )
        with pytest.raises(ValueError):
            await copy(
                cp,
                history,
                lease,
                exchange_id="missing" if damage == "exchange" else "exchange-1",
            )
        assert await target_count(sqlite) == 0
        assert await cp.aget_conversation_binding(OTHER) is None
    finally:
        await lease.release()


async def test_timeout_rolls_back_after_checkpoint_insert(sqlite, monkeypatch):
    cp, history, lease, _, _ = await seed(sqlite)
    started = asyncio.Event()
    timeout = asyncio.timeout(None)
    real_timeout = asyncio.timeout
    # Expire the actual copy deadline only after reaching the intended SQL
    # boundary; compilation load must not turn this into a pre-copy timeout.
    marker = 0.123456
    monkeypatch.setattr(fork, "_COPY_TIMEOUT_SECONDS", marker)
    monkeypatch.setattr(
        fork.asyncio,
        "timeout",
        lambda delay: timeout if delay == marker else real_timeout(delay),
    )

    async def stalled(*args, **kwargs):
        started.set()
        timeout.reschedule(asyncio.get_running_loop().time())
        await asyncio.Event().wait()

    monkeypatch.setattr(history, "copy_fork_prefix", stalled)
    try:
        with pytest.raises(TimeoutError):
            await copy(cp, history, lease)
        assert started.is_set()
        assert await target_count(sqlite) == 0
        assert await cp.aget_tuple({"configurable": {"thread_id": OTHER}}) is None
    finally:
        await lease.release()


@pytest.mark.integration_postgres
async def test_copy_serializes_with_purge_and_duplicate(database, monkeypatch):
    control, engine = database
    cp, history, lease, configs, thread = await seed(engine)
    reached, release = asyncio.Event(), asyncio.Event()
    original = history.copy_fork_prefix

    async def paused(*args, **kwargs):
        await original(*args, **kwargs)
        reached.set()
        await release.wait()

    monkeypatch.setattr(history, "copy_fork_prefix", paused)
    copying = asyncio.create_task(copy(cp, history, lease))
    try:
        await asyncio.wait_for(reached.wait(), 5)
        with pytest.raises(ValueError, match="busy"):
            await copy(cp, history, lease)
        # A normal source continuation remains free to write while copying.
        later = empty_checkpoint()
        await asyncio.wait_for(
            cp.aput(configs[-1], later, {"source": "input", "step": 4}, {}), 2
        )

        async def purge():
            async with control.begin() as conn:
                await conn.execute(
                    text("DELETE FROM session_metadata WHERE session_id=:id"),
                    {"id": SESSION},
                )

        purging = asyncio.create_task(purge())
        await asyncio.sleep(0.05)
        assert not purging.done()
        release.set()
        receipt = await copying
        await purging
        assert await copy(cp, history, lease) == receipt
        assert receipt.anchor is not None
        assert receipt.anchor.checkpoint_id != later["id"]
        async with control.begin() as conn:
            await conn.execute(
                text("DELETE FROM session_metadata WHERE session_id=:id"), {"id": OTHER}
            )
        with pytest.raises(Exception):
            await copy(cp, history, lease)
        assert await target_count(engine) == 0
    finally:
        release.set()
        await asyncio.gather(copying, return_exceptions=True)
        await lease.release()


@pytest.mark.integration_postgres
async def test_purge_first_and_restricted_role(database):
    control, engine = database
    cp, history, lease, _, _ = await seed(engine)
    try:
        async with engine.begin() as conn:
            with pytest.raises(DBAPIError):
                await conn.execute(text("SELECT * FROM control_plane.session_metadata"))
        async with control.begin() as conn:
            await conn.execute(
                text("DELETE FROM session_metadata WHERE session_id=:id"),
                {"id": SESSION},
            )
        with pytest.raises(ValueError):
            await copy(cp, history, lease)
        assert await target_count(engine) == 0
    finally:
        await lease.release()


class BranchState(TypedDict):
    items: Annotated[list[str], operator.add]


async def generated_subgraphs(engine):
    cp, history = FredSqlCheckpointer(engine), PostgresHistoryStore(engine)
    await cp.abind_conversation(SESSION, ASSOCIATION, allow_create=True)
    child = StateGraph(BranchState)
    child.add_node("append", lambda state: {"items": ["child"]})
    child.add_edge(START, "append")
    child.add_edge("append", END)
    parent = StateGraph(BranchState)
    parent.add_node("subgraph", child.compile())
    parent.add_edge(START, "subgraph")
    parent.add_edge("subgraph", END)
    graph = parent.compile(checkpointer=cp)
    source: RunnableConfig = {"configurable": {"thread_id": SESSION}}
    await graph.ainvoke({"items": ["selected"]}, source)
    selected = await graph.aget_state(source)
    c = cp.checkpoints_table.c

    async def children(session):
        async with engine.connect() as conn:
            return set(
                (
                    await conn.execute(
                        select(
                            c.checkpoint_ns, c.checkpoint_id, c.checkpoint_blob
                        ).where(c.thread_id == session, c.checkpoint_ns != "")
                    )
                ).all()
            )

    selected_children = await children(SESSION)
    assert selected_children
    checkpoint_id = selected.config.get("configurable", {})["checkpoint_id"]
    message = ChatMessage(
        session_id=SESSION,
        exchange_id="exchange-1",
        rank=0,
        timestamp=datetime.now(timezone.utc),
        role=Role.assistant,
        channel=Channel.final,
        parts=[],
    )
    await history.save(
        SESSION,
        [message],
        "alice",
        ASSOCIATION["space_id"],
        ASSOCIATION["instance_id"],
        fork_anchor=HistoryForkAnchor(SESSION, checkpoint_id, {}),
    )
    await graph.ainvoke({"items": ["later"]}, source)
    later_state = await graph.aget_state(source)
    lease = await ActiveTurnStore(engine).take(OTHER)
    assert lease is not None
    try:
        await copy(cp, history, lease)
    finally:
        await lease.release()
    target: RunnableConfig = {"configurable": {"thread_id": OTHER}}
    assert await children(OTHER) == selected_children
    assert (await graph.aget_state(target)).values == selected.values
    branch = await graph.ainvoke({"items": ["branch"]}, target)
    assert "branch" in branch["items"] and "later" not in branch["items"]
    assert branch["items"][: len(selected.values["items"])] == selected.values["items"]
    assert (await graph.aget_state(source)).values == later_state.values


async def test_generated_subgraphs_continue_from_selected_state(sqlite):
    await generated_subgraphs(sqlite)


@pytest.mark.integration_postgres
async def test_generated_subgraphs_postgres(database):
    await generated_subgraphs(database[1])


async def test_receipt_is_unique_and_not_rebound(sqlite):
    cp, history, lease, _, _ = await seed(sqlite)
    try:
        await copy(cp, history, lease)
        with pytest.raises(ValueError):
            await copy(cp, history, lease, source=str(uuid4()))
        with pytest.raises(ValueError):
            await copy(cp, history, lease, exchange_id="exchange-0")
        with pytest.raises(IntegrityError):
            async with sqlite.begin() as conn:
                await conn.execute(
                    update(SessionHistoryRow)
                    .where(SessionHistoryRow.session_id == OTHER)
                    .values(fork_copy_source_session_id=SESSION)
                )
    finally:
        await lease.release()


async def test_complete_receipt_replay_survives_source_and_rejects_mismatches(sqlite):
    cp, history, lease, _, _ = await seed(sqlite)
    args: dict[str, Any] = dict(
        source=SESSION,
        target=OTHER,
        exchange_id="exchange-1",
        association=ASSOCIATION,
        active_turn=lease,
    )
    try:
        assert await fork.read_runtime_fork(cp, history, **args) is None
        plan = await fork.plan_runtime_fork(cp, history, **args)
        warnings = ("Some source files are unavailable.",)
        receipt = await fork.copy_runtime_fork(
            cp, history, **args, resource_plan=plan, file_mappings=(), warnings=warnings
        )
        await history.delete_session(SESSION)
        await cp.adelete_session_threads(SESSION, derived_prefix=f"{SESSION}:")
        assert await fork.read_runtime_fork(cp, history, **args) == receipt
        assert receipt.warnings == warnings
        with pytest.raises(ValueError, match="receipt_mismatch"):
            await fork.read_runtime_fork(
                cp, history, **{**args, "source": str(uuid4())}
            )
        with pytest.raises(ValueError, match="resource_receipt_mismatch"):
            await fork.copy_runtime_fork(
                cp, history, **args, resource_plan=plan, file_mappings=()
            )
        async with sqlite.begin() as conn:
            await conn.execute(
                delete(cp.blobs_table).where(cp.blobs_table.c.thread_id == OTHER)
            )
        with pytest.raises(ValueError, match="blob_missing"):
            await fork.read_runtime_fork(cp, history, **args)
    finally:
        await lease.release()


@pytest.mark.integration_postgres
@pytest.mark.parametrize(
    "warnings", [[1], [""], ["x"] * 21, ["x" * 257], ["a\n" * 129], {}]
)
async def test_receipt_warning_sql_bounds(database, warnings):
    _, engine = database
    _, _, lease, _, _ = await seed(engine)
    try:
        with pytest.raises(DBAPIError):
            async with engine.begin() as conn:
                await conn.execute(
                    update(SessionHistoryRow)
                    .where(SessionHistoryRow.session_id == SESSION)
                    .values(fork_copy_warnings_json=warnings)
                )
    finally:
        await lease.release()
