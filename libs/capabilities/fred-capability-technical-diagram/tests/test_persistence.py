# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""The actual migration and fenced store on an explicitly disposable PostgreSQL."""

import asyncio
import os
from typing import cast
from uuid import uuid4

import pytest
import pytest_asyncio
from alembic import command
from alembic.config import Config
from fred_capability_technical_diagram import fork, store
from fred_capability_technical_diagram.capability import (
    DiagramTurnOptions,
    TechnicalDiagramCapability,
    _restore,
)
from fred_capability_technical_diagram.diagram import (
    Diagram,
    Node,
    PositionedDiagram,
    position,
)
from fred_runtime.runtime_support.active_turn import (
    ACTIVE_TURN,
    ActiveTurnLost,
    ActiveTurnStore,
)
from fred_sdk.contracts.capability import (
    CapabilityContext,
    CapabilityIdentity,
    EmptyModel,
)
from fred_sdk.contracts.capability.preparation import CapabilityObjects
from fred_sdk.contracts.runtime import RuntimeServices
from sqlalchemy import event, select, text, update
from sqlalchemy.engine import make_url
from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine


class Objects:
    def __init__(self):
        self.data: dict[str, bytes] = {}

    def conversation(self, session_id):
        return self

    async def exists(self, digest):
        return digest in self.data

    async def write_bytes(self, digest, content):
        self.data[digest] = content

    async def read_bytes(self, digest):
        return self.data[digest]


@pytest_asyncio.fixture
async def database(monkeypatch):
    url = os.environ.get("FRED_TEST_POSTGRES_URL")
    if not url:
        pytest.skip("FRED_TEST_POSTGRES_URL must name a disposable local PostgreSQL")
    admin = create_async_engine(url, isolation_level="AUTOCOMMIT")
    name = f"diagram_test_{uuid4().hex}"
    async with admin.connect() as conn:
        await conn.execute(text(f"CREATE DATABASE {name}"))
    db_url = make_url(url).set(database=name)
    engine = create_async_engine(
        db_url, connect_args={"server_settings": {"search_path": "runtime"}}
    )
    try:
        async with engine.begin() as conn:
            await conn.execute(text("CREATE SCHEMA control_plane"))
            await conn.execute(
                text(
                    "CREATE TABLE control_plane.session_metadata(session_id uuid PRIMARY KEY)"
                )
            )
            await conn.execute(text("CREATE SCHEMA runtime"))
            await conn.run_sync(ACTIVE_TURN.metadata.create_all)
        monkeypatch.setenv("DATABASE_URL", db_url.render_as_string(hide_password=False))
        monkeypatch.setenv("DATABASE_SCHEMA", "runtime")

        def migrate():
            config = Config()
            config.set_main_option(
                "script_location", TechnicalDiagramCapability.migrations_location()
            )
            command.upgrade(config, "head")

        await asyncio.to_thread(migrate)
        factory = async_sessionmaker(engine, expire_on_commit=False)
        monkeypatch.setattr(store, "sessions", lambda: factory)
        yield engine, factory
    finally:
        await engine.dispose()
        async with admin.connect() as conn:
            await conn.execute(text(f"DROP DATABASE {name} WITH (FORCE)"))
        await admin.dispose()


async def conversation(engine):
    session_id = str(uuid4())
    async with engine.begin() as conn:
        await conn.execute(
            text(
                "INSERT INTO control_plane.session_metadata VALUES (CAST(:id AS uuid))"
            ),
            {"id": session_id},
        )
    turn = await ActiveTurnStore(engine).take(session_id)
    assert turn is not None
    return session_id, turn


def data(title="Architecture"):
    return store.payload(
        position(Diagram(title=title, nodes=[Node(id="api", label=title)]))
    )


async def stage(
    turn,
    session_id,
    diagram_id,
    exchange_id="turn-one",
    call_id="call-one",
    base=None,
    content=None,
):
    content = content or data()
    title = PositionedDiagram.model_validate_json(content[0]).diagram.title
    async with turn.writing() as sql:
        return await store.DiagramStore().stage(
            sql, session_id, exchange_id, diagram_id, base, title, content, call_id
        )


async def publish(turn, session_id, objects, exchange_id="turn-one"):
    prepared = await fork.capture(
        cast(CapabilityObjects, objects), session_id, exchange_id
    )
    assert prepared is not None
    async with turn.writing() as sql:
        parts = await fork.publish(sql, session_id, exchange_id, prepared, [])
    return prepared, parts


@pytest.mark.asyncio
async def test_exact_revisions_receipts_stale_bases_and_database_constraints(database):
    engine, factory = database
    sid, turn = await conversation(engine)
    diagram = str(uuid4())
    first = await stage(turn, sid, diagram)
    assert await stage(turn, sid, diagram) == first
    assert await store.DiagramStore().list(sid) == []
    assert await store.DiagramStore().read(sid, diagram, first.revision_id) is None
    assert await store.DiagramStore().list(sid, "turn-one") == [first]
    second = await stage(
        turn,
        sid,
        diagram,
        call_id="call-two",
        base=first.revision_id,
        content=data("Second"),
    )
    with pytest.raises(store.DiagramConflict, match="changed"):
        await stage(turn, sid, diagram, call_id="stale", base=first.revision_id)
    objects = Objects()
    snapshot, parts = await publish(turn, sid, objects)
    assert parts == [{"type": "technical_diagram", **second.model_dump()}]
    assert isinstance(snapshot.state["revisions"], list)
    assert len(snapshot.state["revisions"]) == 1
    assert await store.DiagramStore().read(sid, diagram, first.revision_id) is None
    assert await store.DiagramStore().list(sid) == [second]
    third = await stage(
        turn,
        sid,
        diagram,
        exchange_id="two",
        base=second.revision_id,
        content=data("Third"),
    )
    await publish(turn, sid, objects, "two")
    historic = await store.DiagramStore().read(sid, diagram, second.revision_id)
    assert historic is not None and historic.xml == data("Second")[1]
    same = await stage(
        turn,
        sid,
        diagram,
        exchange_id="three",
        base=third.revision_id,
        content=data("Third"),
    )
    assert same.revision_id != third.revision_id
    for statement in (
        update(store.Revision)
        .where(store.Revision.session_id == sid)
        .values(graph_json="changed"),
        update(store.Head)
        .where(store.Head.session_id == sid)
        .values(revision_id=same.revision_id),
    ):
        with pytest.raises(DBAPIError):
            async with factory() as sql, sql.begin():
                await sql.execute(statement)
    with pytest.raises(IntegrityError):
        async with factory() as sql, sql.begin():
            sql.add(store.Head(session_id=str(uuid4()), diagram_id=str(uuid4())))
    with pytest.raises(IntegrityError):
        async with factory() as sql, sql.begin():
            row = await sql.get(store.Revision, (sid, diagram, same.revision_id))
            assert row is not None
            sql.add(
                store.Revision(
                    session_id=sid,
                    diagram_id=diagram,
                    revision_id="a" * 64,
                    base_revision_id=third.revision_id,
                    seq=99,
                    exchange_id=row.exchange_id,
                    tool_call_id=row.tool_call_id,
                    published=False,
                    title=row.title,
                    graph_json=row.graph_json,
                    xml=row.xml,
                )
            )


@pytest.mark.asyncio
async def test_atomic_multidiagram_publication_and_preparation_conflict(database):
    engine, _ = database
    sid, turn = await conversation(engine)
    objects = Objects()
    a, b = str(uuid4()), str(uuid4())
    first = await stage(turn, sid, a)
    second = await stage(turn, sid, b, call_id="b")
    prepared = await fork.capture(cast(CapabilityObjects, objects), sid, "turn-one")
    assert prepared is not None
    await stage(
        turn, sid, b, call_id="b-two", base=second.revision_id, content=data("Changed")
    )
    with pytest.raises(store.DiagramConflict):
        async with turn.writing() as sql:
            await fork.publish(sql, sid, "turn-one", prepared, [])
    assert await store.DiagramStore().list(sid) == []
    prepared = await fork.capture(cast(CapabilityObjects, objects), sid, "turn-one")
    assert prepared is not None
    with pytest.raises(RuntimeError, match="history failure"):
        async with turn.writing() as sql:
            await fork.publish(sql, sid, "turn-one", prepared, [])
            raise RuntimeError("history failure")
    assert await store.DiagramStore().list(sid) == []
    queries = []

    def record_query(conn, cursor, statement, parameters, context, executemany):
        queries.append(statement)

    event.listen(engine.sync_engine, "before_cursor_execute", record_query)
    try:
        async with turn.writing() as sql:
            parts = await fork.publish(sql, sid, "turn-one", prepared, [])
    finally:
        event.remove(engine.sync_engine, "before_cursor_execute", record_query)
    assert all("graph_json" not in query and "xml" not in query for query in queries)
    assert len(parts) == 2 and first.revision_id in {
        part["revision_id"] for part in parts
    }
    # A different admitted exchange publishes first: the old base cannot win later.
    current = (await store.DiagramStore().list(sid))[0]
    await stage(
        turn, sid, current.diagram_id, exchange_id="older", base=current.revision_id
    )
    older = await fork.capture(cast(CapabilityObjects, objects), sid, "older")
    assert older is not None
    await stage(
        turn, sid, current.diagram_id, exchange_id="newer", base=current.revision_id
    )
    await publish(turn, sid, objects, "newer")
    with pytest.raises(store.DiagramConflict):
        async with turn.writing() as sql:
            await fork.publish(sql, sid, "older", older, [])


@pytest.mark.asyncio
async def test_recursive_historical_forks_survive_erasure_and_undo(database):
    engine, factory = database
    sid, turn = await conversation(engine)
    objects = Objects()
    diagram, version = str(uuid4()), None
    snapshots = []
    for number in range(3):
        ref = await stage(
            turn,
            sid,
            diagram,
            exchange_id=f"turn-{number}",
            base=version,
            content=data(f"Version {number}"),
        )
        snapshot, _ = await publish(turn, sid, objects, f"turn-{number}")
        snapshots.append(snapshot)
        version = ref.revision_id
    for index, expected in enumerate(("Version 1", "Version 0")):
        current = (await store.DiagramStore().list(sid))[0]
        current_row = await store.DiagramStore().read(sid, diagram, current.revision_id)
        assert current_row is not None
        cursor = PositionedDiagram.model_validate_json(
            current_row.graph_json
        ).undo_cursor
        prior = await store.DiagramStore().previous_revision(
            sid, diagram, current.revision_id, cursor.rank if cursor else None
        )
        assert prior is not None and prior.title == expected
        _, content = _restore(prior.seq, prior.graph_json, prior.xml)
        await stage(
            turn,
            sid,
            diagram,
            exchange_id=f"undo-{index}",
            base=current.revision_id,
            content=content,
        )
        await publish(turn, sid, objects, f"undo-{index}")
    # Fork the second reply, not the current source head.
    target, target_turn = await conversation(engine)
    copied = {key: objects.data[key] for key in snapshots[1].objects}
    async with target_turn.writing() as sql:
        await fork.restore(sql, target, snapshots[1], copied)
    recursive = await fork.capture(cast(CapabilityObjects, objects), target)
    assert recursive is not None and recursive == snapshots[1]
    last, last_turn = await conversation(engine)
    async with last_turn.writing() as sql:
        await fork.restore(sql, last, recursive, copied)
    async with engine.begin() as conn:
        await conn.execute(
            text(
                "DELETE FROM control_plane.session_metadata WHERE session_id IN (CAST(:source AS uuid),CAST(:target AS uuid))"
            ),
            {"source": sid, "target": target},
        )
    assert await store.DiagramStore().list(sid) == []
    assert await store.DiagramStore().list(target) == []
    current = (await store.DiagramStore().list(last))[0]
    prior = await store.DiagramStore().previous_revision(
        last, diagram, current.revision_id, None
    )
    assert prior is not None and prior.title == "Version 0"
    changed, content = _restore(prior.seq, prior.graph_json, prior.xml)
    undone = await stage(
        last_turn,
        last,
        diagram,
        exchange_id="undo",
        base=current.revision_id,
        content=content,
    )
    await publish(last_turn, last, objects, "undo")
    assert changed.undo_cursor is not None
    assert (
        await store.DiagramStore().previous_revision(
            last, diagram, undone.revision_id, changed.undo_cursor.rank
        )
        is None
    )
    historic = await store.DiagramStore().read(last, diagram, current.revision_id)
    assert historic is not None and historic.xml == data("Version 1")[1]
    async with factory() as sql:
        rows = (
            await sql.scalars(
                select(store.Revision).where(
                    store.Revision.session_id == last,
                    store.Revision.exchange_id.is_(None),
                )
            )
        ).all()
        assert len(rows) == 2 and all(r.tool_call_id is None for r in rows)
    with pytest.raises(IntegrityError):
        await stage(turn, sid, str(uuid4()), exchange_id="resurrection")


@pytest.mark.asyncio
async def test_tool_staging_has_no_actionable_parts_and_lost_turn_is_fenced(database):
    engine, _ = database
    sid, turn = await conversation(engine)
    ctx = CapabilityContext(
        identity=CapabilityIdentity(
            user_id="owner", session_id=sid, agent_instance_id="agent"
        ),
        config=EmptyModel(),
        turn_options=DiagramTurnOptions(),
        services=RuntimeServices(),
        exchange_id="waiting",
        turn_writing=turn.writing,
    )
    tools = TechnicalDiagramCapability().tools(ctx)
    created = await tools[0].ainvoke(
        {
            "type": "tool_call",
            "id": "create",
            "name": tools[0].name,
            "args": {
                "diagram": {
                    "title": "Waiting",
                    "nodes": [{"id": "one", "label": "One"}],
                }
            },
        }
    )
    assert not created.artifact.ui_parts
    assert await store.DiagramStore().list(sid) == []
    # A suspended execution can resume the same durable receipt without re-applying.
    repeated = await tools[0].ainvoke(
        {
            "type": "tool_call",
            "id": "create",
            "name": tools[0].name,
            "args": {
                "diagram": {
                    "title": "Waiting",
                    "nodes": [{"id": "one", "label": "One"}],
                }
            },
        }
    )
    assert repeated.content == created.content
    await publish(turn, sid, Objects(), "waiting")
    current = (await store.DiagramStore().list(sid))[0]
    switched = CapabilityContext(
        identity=ctx.identity.model_copy(update={"agent_instance_id": "another-agent"}),
        config=EmptyModel(),
        services=RuntimeServices(),
        exchange_id="editing",
        turn_options=DiagramTurnOptions(
            diagram_id=current.diagram_id, revision_id=current.revision_id
        ),
        turn_writing=turn.writing,
    )
    edit = TechnicalDiagramCapability().tools(switched)[2]
    edited = await edit.ainvoke(
        {
            "type": "tool_call",
            "id": "rename",
            "name": edit.name,
            "args": {"operations": [{"op": "rename", "title": "Renamed"}]},
        }
    )
    assert not edited.artifact.is_error and not edited.artifact.ui_parts
    stale = await edit.ainvoke(
        {
            "type": "tool_call",
            "id": "stale",
            "name": edit.name,
            "args": {"operations": [{"op": "rename", "title": "Stale"}]},
        }
    )
    assert stale.artifact.is_error and "changed" in stale.content
    draft = (await store.DiagramStore().list(sid, "editing"))[0]
    second = await edit.ainvoke(
        {
            "type": "tool_call",
            "id": "rename-again",
            "name": edit.name,
            "args": {
                "base_revision_id": draft.revision_id,
                "operations": [{"op": "rename", "title": "Final"}],
            },
        }
    )
    assert not second.artifact.is_error
    await publish(turn, sid, Objects(), "editing")
    assert (await store.DiagramStore().list(sid))[0].title == "Final"
    await ActiveTurnStore(engine).release(sid, turn.token)
    with pytest.raises(ActiveTurnLost):
        await stage(turn, sid, str(uuid4()), call_id="lost")


@pytest.mark.asyncio
async def test_new_exchange_retires_abandoned_drafts_but_keeps_publications(database):
    engine, factory = database
    sid, turn = await conversation(engine)
    objects = Objects()
    diagram = str(uuid4())
    first = await stage(turn, sid, diagram)
    await publish(turn, sid, objects)
    abandoned = []
    for number in range(3):
        draft_id = str(uuid4())
        abandoned.append(
            await stage(turn, sid, draft_id, exchange_id=f"cancelled-{number}")
        )
    kept = await stage(
        turn,
        sid,
        diagram,
        exchange_id="waiting",
        base=first.revision_id,
        content=data("Draft"),
    )
    assert await store.DiagramStore().list(sid) == [first]
    assert (
        await stage(
            turn,
            sid,
            diagram,
            exchange_id="waiting",
            base=first.revision_id,
            content=data("Draft"),
        )
        == kept
    )
    async with factory() as sql:
        revisions = list(
            (
                await sql.scalars(
                    select(store.Revision).where(store.Revision.session_id == sid)
                )
            ).all()
        )
        assert len(revisions) == 2
        assert {r.revision_id for r in revisions} == {
            first.revision_id,
            kept.revision_id,
        }
        assert list(
            (
                await sql.scalars(
                    select(store.Head.diagram_id).where(store.Head.session_id == sid)
                )
            ).all()
        ) == [diagram]
    await publish(turn, sid, objects, "waiting")
    previous = await store.DiagramStore().previous_revision(
        sid, diagram, kept.revision_id, None
    )
    assert previous is not None and previous.revision_id == first.revision_id
