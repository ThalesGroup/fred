# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

import asyncio
import os
from collections.abc import AsyncIterator, Awaitable, Callable
from datetime import UTC, datetime
from io import BytesIO
from pathlib import Path
from types import SimpleNamespace
from typing import Any, TypedDict, cast
from unittest.mock import AsyncMock
from uuid import uuid4
from zipfile import ZipFile

import pytest
import pytest_asyncio
from alembic.migration import MigrationContext
from alembic.operations import Operations
from fastapi import APIRouter, FastAPI
from fred_capability_writable_document import router
from fred_capability_writable_document.capability import WritableDocumentCapability
from fred_capability_writable_document.store import (
    SqlWritableDocumentStore,
    WritableDocumentContent,
    WritableDocumentDoc,
    WritableDocumentRecord,
)
from fred_core import KeycloakUser, get_current_user
from fred_core.history.history_schema import make_assistant_final
from fred_core.history.managed_session_erasure import close_managed_session_write_fence
from fred_core.history.postgres_history_store import (
    PostgresHistoryStore,
    create_history_schema,
)
from fred_core.sql.async_session import make_session_factory
from fred_runtime.app.agent_app import _mount_capability_routers
from fred_runtime.capabilities.registry import CapabilityRegistry
from fred_runtime.migrations.versions.af7b400b6b16_add_conversation_fork_storage import (
    _install_checkpoint_trigger,
)
from fred_runtime.react.middleware.context_compaction import ContextCompactionMiddleware
from fred_runtime.runtime_support.conversation_editing import (
    EDITING_VERSIONS_KEY,
    capture_editing_versions,
    editing_tables,
)
from fred_runtime.runtime_support.conversation_fork import copy_managed_runtime_fork
from fred_runtime.runtime_support.sql_checkpointer import FredSqlCheckpointer
from fred_sdk.contracts.context import (
    BoundRuntimeContext,
    PortableContext,
    PortableEnvironment,
    RuntimeContext,
)
from httpx import ASGITransport, AsyncClient
from langchain.agents import create_agent
from langchain_core.language_models.fake_chat_models import FakeListChatModel
from langchain_core.messages import AIMessage, HumanMessage, ToolMessage
from langchain_core.runnables import RunnableConfig
from langgraph.checkpoint.base import empty_checkpoint
from pydantic import JsonValue
from sqlalchemy import Connection, Table, select
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine
from sqlalchemy.schema import CreateSchema, DropSchema


class _ForkOwner(TypedDict):
    user_id: str
    team_id: str
    agent_instance_id: str


def _install_history_trigger(connection: Connection) -> None:
    with Operations.context(MigrationContext.configure(connection)):
        _install_checkpoint_trigger()


@pytest_asyncio.fixture(params=["sqlite", "postgres"])
async def checkpointer(
    tmp_path: Path, request: pytest.FixtureRequest
) -> AsyncIterator[FredSqlCheckpointer]:
    postgres = request.param == "postgres"
    url = (
        os.environ.get("FRED_TEST_POSTGRES_URL")
        if postgres
        else f"sqlite+aiosqlite:///{tmp_path / 'fork.db'}"
    )
    if not url:
        pytest.skip("FRED_TEST_POSTGRES_URL is required")
    schema = f"fork_word_{uuid4().hex[:12]}"
    admin = create_async_engine(url) if postgres else None
    if admin is not None:
        async with admin.begin() as connection:
            await connection.execute(CreateSchema(schema))
    engine = create_async_engine(
        url,
        connect_args={"server_settings": {"search_path": schema}} if postgres else {},
    )
    try:
        await create_history_schema(engine)
        async with engine.begin() as connection:
            await connection.run_sync(_install_history_trigger)
            await connection.run_sync(WritableDocumentDoc.metadata.create_all)
        yield FredSqlCheckpointer(engine)
    finally:
        await engine.dispose()
        if admin is not None:
            async with admin.begin() as connection:
                await connection.execute(DropSchema(schema, cascade=True))
            await admin.dispose()


@pytest.mark.asyncio
async def test_word_survives_forks_from_a_legacy_branch_and_keeps_checkpoint_edits(
    checkpointer: FredSqlCheckpointer,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    engine = checkpointer.store.engine
    history = PostgresHistoryStore(engine)
    registry = CapabilityRegistry()
    registry.register(WritableDocumentCapability())
    tables = editing_tables(registry, registry.ids())
    word = {
        "type": "writable_document",
        "document_id": "word",
        "title": "Editable report",
        "content_md": "# Tool version at the checkpoint",
        "updated_at": datetime.now(UTC).isoformat(),
        "updated_by": "agent",
    }
    message = ToolMessage(
        name="write_document",
        tool_call_id="write-1",
        content="Saved editable document",
        artifact={
            "ui_parts": [word],
            "tool_ref": "writable_document",
            "is_error": False,
        },
    )
    store = SqlWritableDocumentStore(make_session_factory(engine))
    registry.validate()

    async def record(
        session_id: str,
        exchange_id: str,
        rank: int,
        config: RunnableConfig,
        capture: Callable[[AsyncSession], Awaitable[dict[str, JsonValue]]]
        | None = None,
    ) -> None:
        checkpoint = empty_checkpoint()
        checkpoint["channel_values"] = {"messages": [message]}
        checkpoint["channel_versions"] = {"messages": str(rank + 1)}
        saved_config = await checkpointer.aput(
            config, checkpoint, {}, checkpoint["channel_versions"]
        )
        checkpoint_id = saved_config.get("configurable", {}).get("checkpoint_id")
        assert isinstance(checkpoint_id, str)
        await history.save_managed_turn(
            session_id=session_id,
            user_id="owner",
            team_id="team",
            agent_instance_id="agent",
            messages=[
                make_assistant_final(
                    session_id, exchange_id, rank, "Saved", ui_parts=[word]
                )
            ],
            fork_checkpoint_id=checkpoint_id,
            capture_fork_settings=capture,
        )

    async def fork(source: str, target: str, exchange_id: str, *, legacy: bool = False):
        await copy_managed_runtime_fork(
            checkpointer,
            source=source,
            target=target,
            exchange_id=exchange_id,
            graph=False,
            capability_registry=None if legacy else registry,
            user_id="owner",
            team_id="team",
            agent_instance_id="agent",
        )

    async def markdown(session_id: str, document_id: str = "word") -> str | None:
        document = await store.get(session_id, document_id)
        return document.content_md if document else None

    async def write(session_id: str, document_id: str, body: str) -> None:
        await store.upsert(
            WritableDocumentRecord(
                session_id=session_id,
                user_id="owner",
                document_id=document_id,
                title="Native Word",
                content_md=body,
                updated_by="user",
            )
        )

    graph = create_agent(
        model=FakeListChatModel(
            responses=["An editable report was saved.", "Saved"],
            profile={"max_input_tokens": 12_000},
        ),
        checkpointer=checkpointer,
        middleware=[
            ContextCompactionMiddleware(
                binding=BoundRuntimeContext(
                    runtime_context=RuntimeContext(),
                    portable_context=PortableContext(
                        request_id="request",
                        correlation_id="correlation",
                        actor="owner",
                        tenant="team",
                        environment=PortableEnvironment.DEV,
                    ),
                ),
                kpi=None,
            ),
        ],
    )
    config = RunnableConfig(configurable={"thread_id": "original"})
    await graph.ainvoke(
        {
            "messages": [
                HumanMessage("Write the report"),
                AIMessage(
                    "",
                    tool_calls=[
                        {"id": "write-1", "name": "write_document", "args": {}}
                    ],
                ),
                message,
                AIMessage("The editable report is ready", id="word-ready"),
                HumanMessage("Read the data"),
                AIMessage(
                    "", tool_calls=[{"id": "read-1", "name": "read_csv", "args": {}}]
                ),
                ToolMessage(content="x" * 25_000, tool_call_id="read-1"),
                AIMessage("Data read"),
                HumanMessage("Confirm the report is saved"),
            ],
        },
        config=config,
        durability="sync",
    )
    snapshot = await graph.aget_state(config)
    assert snapshot.values["context_summary"]["through_message_id"] == "word-ready"
    checkpoint_id = snapshot.config.get("configurable", {}).get("checkpoint_id")
    assert isinstance(checkpoint_id, str)
    await history.save_managed_turn(
        session_id="original",
        user_id="owner",
        team_id="team",
        agent_instance_id="agent",
        messages=[
            make_assistant_final("original", "first", 0, "Saved", ui_parts=[word])
        ],
        fork_checkpoint_id=checkpoint_id,
    )
    await fork("original", "legacy", "first", legacy=True)
    assert await markdown("legacy") is None
    assert (await history.get("legacy", "owner"))[-1].metadata.ui_parts == []
    await history.delete_session("original", "owner")
    await checkpointer.adelete_thread("original")

    await fork("legacy", "recovered", "first")
    assert await markdown("recovered") == word["content_md"]
    cards = (await history.get("recovered", "owner"))[-1].metadata.ui_parts
    assert len(cards) == 1
    assert cards[0]["type"] == "writable_document"
    assert cards[0]["document_id"] == "word"
    assert "content_md" not in cards[0]
    descendant = "fork-d2296db0-7e06-5939-a261-a1f939bbb5a2"
    await fork("recovered", descendant, "first")
    assert await markdown(descendant) == word["content_md"]

    app = FastAPI()
    routes = APIRouter()
    _mount_capability_routers(routes, registry, security_enabled=False)
    app.include_router(routes)
    visibility = SimpleNamespace(hidden=AsyncMock(return_value={descendant}))
    app.state.pod_container = SimpleNamespace(owner_session_visibility=visibility)
    app.dependency_overrides[get_current_user] = lambda: KeycloakUser(
        uid="owner", username="owner", roles=[]
    )
    monkeypatch.setattr(router, "get_writable_document_store", lambda: store)
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        collection = f"/capabilities/writable_document/sessions/{descendant}/documents"
        route = f"{collection}/word"
        assert (await client.get(collection)).status_code == 404
        assert (await client.get(route)).status_code == 404
        assert (await client.get(f"{route}/export?format=docx")).status_code == 404
        assert (
            await client.put(route, json={"content_md": "# Blocked"})
        ).status_code == 404
        visibility.hidden.return_value = set()
        existing = await client.get(route)
        assert existing.status_code == 200
        assert existing.json()["content_md"] == word["content_md"]
        edit = await client.put(route, json={"content_md": "# Descendant only"})
        assert edit.status_code == 200
        export = await client.get(f"{route}/export?format=docx")
        assert export.status_code == 200
        assert (
            export.headers["content-type"]
            == "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        )
        with ZipFile(BytesIO(export.content)) as docx:
            assert b"Descendant only" in docx.read("word/document.xml")
        markdown_export = await client.get(f"{route}/export?format=md")
        assert markdown_export.text == "# Descendant only"

        async with make_session_factory(engine).begin() as session:
            await close_managed_session_write_fence(session, descendant)
        assert (
            await client.put(route, json={"content_md": "# Erased"})
        ).status_code == 404
        assert await markdown(descendant) == "# Descendant only"
    assert await markdown("recovered") == word["content_md"]

    if engine.dialect.name == "postgresql":
        capture_attempts = 0

        async def capture(session: AsyncSession) -> dict[str, JsonValue]:
            nonlocal capture_attempts
            capture_attempts += 1
            if capture_attempts <= 2:
                await write("recovered", "word", f"# Manual edit {capture_attempts}")
            versions: list[JsonValue] = list(
                await capture_editing_versions(
                    session, "recovered", "owner", "agent", tables
                )
            )
            return {EDITING_VERSIONS_KEY: versions}

        await write("recovered", "word", "# Uncaptured draft")
        await write("recovered", "word", "# Uncaptured draft")
        root = await checkpointer.aget_tuple(
            {"configurable": {"thread_id": "recovered"}}
        )
        assert root is not None
        await record("recovered", "second", 1, root.config, capture)
        assert capture_attempts == 3
        await write("recovered", "word", "# Later edit")

        await fork("recovered", "edited", "second")
        assert await markdown("edited") == "# Manual edit 2"
        cards = (await history.get("edited", "owner"))[-1].metadata.ui_parts
        assert [(part["document_id"], part["updated_by"]) for part in cards] == [
            ("word", "user")
        ]
        assert "content_md" not in cards[0]
        assert await markdown("recovered") == "# Later edit"

        async with engine.connect() as connection:
            assert set(
                await connection.scalars(
                    select(WritableDocumentContent.content_md).where(
                        WritableDocumentContent.session_id == "recovered"
                    )
                )
            ) == {"# Manual edit 2", "# Later edit"}
        anchors = dict(await history.editing_version_anchors("edited", "owner"))
        version_ids = anchors[1][EDITING_VERSIONS_KEY]
        assert isinstance(version_ids, list)
        (version_id,) = version_ids
        assert isinstance(version_id, str)
        snapshot = await history.editing_version("edited", "owner", version_id)
        assert snapshot is not None
        (row,) = snapshot.state[WritableDocumentDoc.__tablename__]
        assert "content_sha256" in row
        assert "content_md" not in row
        await write("edited", "word", "# Fork edit")
        assert await markdown("recovered") == "# Later edit"
        await fork("edited", "grandchild", "second")
        assert await markdown("grandchild") == "# Manual edit 2"
        await write("legacy", "native", "# New native Word")

        async def capture_legacy(session: AsyncSession) -> dict[str, JsonValue]:
            versions: list[JsonValue] = list(
                await capture_editing_versions(
                    session, "legacy", "owner", "agent", tables
                )
            )
            return {EDITING_VERSIONS_KEY: versions}

        legacy_root = await checkpointer.aget_tuple(
            {"configurable": {"thread_id": "legacy"}}
        )
        assert legacy_root is not None
        await record("legacy", "mixed", 1, legacy_root.config, capture_legacy)
        await fork("legacy", "mixed", "mixed")
        assert await markdown("mixed", "native") == "# New native Word"
        assert await markdown("mixed") == word["content_md"]
        cards = (await history.get("mixed", "owner"))[-1].metadata.ui_parts
        assert {part["document_id"] for part in cards} == {"word", "native"}


@pytest.mark.asyncio
@pytest.mark.integration
@pytest.mark.parametrize("checkpointer", ["postgres"], indirect=True)
async def test_fork_restores_the_selected_editing_version(
    checkpointer: FredSqlCheckpointer,
) -> None:
    import json

    from fred_capability_ppt_filler.builder.capability import PptBuilderCapability
    from fred_capability_ppt_filler.builder.deck_plans import (
        DeckPlanPayloadRow,
        DeckPlanRow,
        SqlDeckPlanStore,
    )
    from fred_capability_spreadsheet.capability import SpreadsheetCapability
    from fred_capability_spreadsheet.store import (
        SqlWorkbookSpecStore,
        StoredWorkbook,
        WorkbookRow,
        WorkbookSpecRow,
    )
    from fred_capability_word_template.capability import WordTemplateCapability
    from fred_capability_word_template.store import (
        WordTemplateAsset,
        WordTemplateBatch,
        WordTemplateImage,
        WordTemplateSession,
        WordTemplateSnapshot,
    )
    from fred_runtime.runtime_support.conversation_editing import erase_editing_state

    engine = checkpointer.store.engine
    history = PostgresHistoryStore(engine)
    owner: _ForkOwner = {
        "user_id": "owner",
        "team_id": "team",
        "agent_instance_id": "agent",
    }
    source, target = f"src-{uuid4().hex}", f"fork-{uuid4().hex}"
    registry = CapabilityRegistry()
    for capability in (
        SpreadsheetCapability(),
        WordTemplateCapability(),
        PptBuilderCapability(),
    ):
        registry.register(capability)
    registry.validate()
    tables = editing_tables(registry, registry.ids())
    assert len(tables) == 3

    async with engine.begin() as conn:
        for model in (
            WorkbookSpecRow,
            WorkbookRow,
            DeckPlanPayloadRow,
            DeckPlanRow,
            WordTemplateAsset,
            WordTemplateSession,
            WordTemplateBatch,
            WordTemplateImage,
            WordTemplateSnapshot,
        ):
            await conn.run_sync(cast(Table, model.__table__).create)
    rows = cast(Table, WorkbookRow.__table__)
    workbooks = SqlWorkbookSpecStore(make_session_factory(engine))
    plans = SqlDeckPlanStore(make_session_factory(engine))
    word = cast(Table, WordTemplateSession.__table__)
    images = cast(Table, WordTemplateImage.__table__)
    assets = cast(Table, WordTemplateAsset.__table__)

    async def capture(session: AsyncSession) -> dict[str, JsonValue]:
        versions: list[JsonValue] = list(
            await capture_editing_versions(session, source, "owner", "agent", tables)
        )
        return {EDITING_VERSIONS_KEY: versions}

    configured: RunnableConfig = {"configurable": {"thread_id": source}}
    for version in (1, 2):
        workbook = StoredWorkbook(
            "workbook", version, "report", json.dumps({"version": version})
        )
        await workbooks.put(source, "agent", workbook)
        await workbooks.put(source, "agent", workbook)
        await plans.put(source, "agent", str(version))
        await plans.put(source, "agent", str(version))
        async with engine.begin() as conn:
            now = datetime.now(UTC)
            label = str(version)
            if version == 2:
                await conn.execute(word.delete().where(word.c.session_id == source))
            await conn.execute(
                word.insert().values(
                    session_id=source,
                    agent_instance_id="agent",
                    user_id="owner",
                    team_id="team",
                    template_key="base",
                    base_sha256=label,
                    pinned_at=now,
                    updated_at=now,
                )
            )
            await conn.execute(
                assets.insert().values(
                    session_id=source, sha256=label, content=label.encode(), size=1
                )
            )
            if version == 1:
                await conn.execute(
                    assets.insert().values(
                        session_id=source, sha256="draft", content=b"draft", size=5
                    )
                )
                await conn.execute(
                    images.insert().values(
                        session_id=source,
                        image_id="img1",
                        filename="draft.png",
                        content_type="image/png",
                        sha256="draft",
                        size=5,
                        created_at=now,
                    )
                )
        configured = await checkpointer.aput(configured, empty_checkpoint(), {}, {})
        checkpoint_id = configured.get("configurable", {}).get("checkpoint_id")
        assert isinstance(checkpoint_id, str)
        assert await history.save_managed_turn(
            session_id=source,
            **owner,
            messages=[
                make_assistant_final(source, f"edit-{version}", version - 1, "Edited")
            ],
            fork_checkpoint_id=checkpoint_id,
            capture_fork_settings=capture,
        )

    receipt = await copy_managed_runtime_fork(
        checkpointer,
        source=source,
        target=target,
        exchange_id="edit-1",
        graph=False,
        capability_registry=registry,
        **owner,
    )
    assert receipt.composer_settings == {}
    inherited_workbook = await workbooks.get(target, "agent")
    assert inherited_workbook is not None
    assert json.loads(inherited_workbook.spec_json) == {"version": 1}
    assert await plans.get(target, "agent") == "1"
    assert await plans.get(source, "agent") == "2"
    anchors = dict(await history.editing_version_anchors(target, "owner"))
    expected_refs = {
        WorkbookRow.__tablename__: ("spec_sha256", "spec_json"),
        DeckPlanRow.__tablename__: ("plan_sha256", "plan_json"),
    }
    version_ids = anchors[0][EDITING_VERSIONS_KEY]
    assert isinstance(version_ids, list)
    actual_tables: set[str] = set()
    for version_id in version_ids:
        assert isinstance(version_id, str)
        snapshot = await history.editing_version(target, "owner", version_id)
        assert snapshot is not None
        for table_name, (reference, payload) in expected_refs.items():
            if table_name in snapshot.state:
                (row,) = snapshot.state[table_name]
                assert reference in row
                assert payload not in row
                actual_tables.add(table_name)
    assert actual_tables == set(expected_refs)

    async with engine.begin() as conn:
        assert (
            await conn.scalars(
                select(WorkbookSpecRow.spec_json).where(
                    WorkbookSpecRow.session_id == target
                )
            )
        ).all() == [inherited_workbook.spec_json]
        assert (
            await conn.scalar(select(rows.c.version).where(rows.c.session_id == target))
            == 1
        )
        assert (
            await conn.scalar(select(rows.c.version).where(rows.c.session_id == source))
            == 2
        )
        assert (
            await conn.scalars(
                select(DeckPlanPayloadRow.plan_json).where(
                    DeckPlanPayloadRow.session_id == target
                )
            )
        ).all() == ["1"]

        assert (
            await conn.scalar(
                select(word.c.base_sha256).where(word.c.session_id == target)
            )
            == "1"
        )
        assert (
            await conn.scalars(
                select(assets.c.sha256).where(assets.c.session_id == target)
            )
        ).all() == ["1"]
        assert (
            await conn.scalar(
                select(images.c.image_id).where(images.c.session_id == target)
            )
            is None
        )

    async def erase_source(session: AsyncSession) -> None:
        await erase_editing_state(session, source, registry)

    await history.delete_session(source, "owner", cleanup_editing_state=erase_source)
    replay = await copy_managed_runtime_fork(
        checkpointer,
        source=source,
        target=target,
        exchange_id="edit-1",
        graph=False,
        capability_registry=registry,
        reconcile_only=True,
        **owner,
    )
    assert replay == receipt
    descendant = f"fork-{uuid4().hex}"
    await copy_managed_runtime_fork(
        checkpointer,
        source=target,
        target=descendant,
        exchange_id="edit-1",
        graph=False,
        capability_registry=registry,
        **owner,
    )

    async def erase_target(session: AsyncSession) -> None:
        await erase_editing_state(session, target, registry)

    await history.delete_session(target, "owner", cleanup_editing_state=erase_target)
    assert await workbooks.get(descendant, "agent") == inherited_workbook
    edited_workbook = StoredWorkbook(
        "workbook", 2, "report", json.dumps({"descendant": True})
    )
    await workbooks.put(descendant, "agent", edited_workbook)
    assert await workbooks.get(descendant, "agent") == edited_workbook
    assert await workbooks.get(source, "agent") is None
    assert await workbooks.get(target, "agent") is None
    assert await plans.get(descendant, "agent") == "1"
    await plans.put(descendant, "agent", "descendant only")
    assert await plans.get(descendant, "agent") == "descendant only"
    assert await plans.get(source, "agent") is None
    assert await plans.get(target, "agent") is None
    async with engine.connect() as conn:
        assert (
            await conn.scalar(
                select(rows.c.version).where(rows.c.session_id == descendant)
            )
            == 2
        )
        assert (
            await conn.scalar(
                select(word.c.base_sha256).where(word.c.session_id == descendant)
            )
            == "1"
        )


@pytest.mark.asyncio
@pytest.mark.integration
@pytest.mark.parametrize("checkpointer", ["postgres"], indirect=True)
async def test_word_forks_keep_the_right_logo_after_undo_and_source_erasure(
    checkpointer: FredSqlCheckpointer, monkeypatch: pytest.MonkeyPatch
) -> None:
    import json
    from hashlib import sha256
    from io import BytesIO
    from zipfile import ZipFile

    from docx import Document
    from fred_capability_word_template.capability import WordTemplateCapability
    from fred_capability_word_template.store import (
        BaseRef,
        SqlWordTemplateStore,
        WordTemplateAsset,
        WordTemplateBase,
        WordTemplateBatch,
        Writer,
    )
    from fred_runtime.runtime_support.conversation_editing import erase_editing_state
    from PIL import Image

    engine = checkpointer.store.engine
    history = PostgresHistoryStore(engine)
    owner: _ForkOwner = {
        "user_id": "owner",
        "team_id": "team",
        "agent_instance_id": "agent",
    }
    source, fork, descendant = (
        f"src-{uuid4().hex}",
        f"fork-{uuid4().hex}",
        f"fork-{uuid4().hex}",
    )
    capability = WordTemplateCapability()
    registry = CapabilityRegistry()
    registry.register(capability)
    tables = editing_tables(registry, registry.ids())
    store = SqlWordTemplateStore(make_session_factory(engine))
    monkeypatch.setattr("fred_capability_word_template.store._provider", lambda: store)
    async with engine.begin() as conn:
        await conn.run_sync(WordTemplateBase.metadata.create_all)

    docx = Document()
    docx.add_paragraph("Report")
    output = BytesIO()
    docx.save(output)
    base_content = output.getvalue()
    base = BaseRef("template", "platform:1:report")
    writer = Writer(**owner)

    def png(color: str) -> bytes:
        image = BytesIO()
        Image.new("RGB", (4, 4), color).save(image, format="PNG")
        return image.getvalue()

    blue, green, draft, orphan = png("blue"), png("green"), png("red"), png("black")

    async def put_logo(session_id: str, content: bytes) -> str:
        image = await store.put_image(
            session_id,
            filename="logo.png",
            content_type="image/png",
            sha256=sha256(content).hexdigest(),
            content=content,
        )
        await store.append_batch(
            session_id,
            base,
            [
                {
                    "op": "insert_after",
                    "address": "P1",
                    "markdown": f"![Logo](img:{image.image_id})",
                }
            ],
            writer,
            expected_count=0,
            base_content=base_content,
        )
        return image.image_id

    async def capture(session: AsyncSession) -> dict[str, JsonValue]:
        versions: list[JsonValue] = list(
            await capture_editing_versions(session, source, "owner", "agent", tables)
        )
        assert len(versions) == 1
        return {EDITING_VERSIONS_KEY: versions}

    await store.claim_session(source, "owner")
    configured: RunnableConfig = {"configurable": {"thread_id": source}}
    edits = (("blue", blue), ("orphan", orphan), ("green", green))
    image_ids: dict[str, str] = {}
    previous_image: str | None = None
    for rank, (exchange, logo) in enumerate(edits):
        if previous_image is not None:
            await store.drop_last_batch(source, expected_count=1)
            removed = await store.delete_image(source, previous_image)
            assert removed
        previous_image = await put_logo(source, logo)
        image_ids[exchange] = previous_image
        # A detached history link cannot bring its assets into the fork.
        if exchange == "orphan":
            checkpoint_id = str(uuid4())
        else:
            configured = await checkpointer.aput(configured, empty_checkpoint(), {}, {})
            checkpoint_id = configured.get("configurable", {}).get("checkpoint_id")
        assert isinstance(checkpoint_id, str)
        saved = await history.save_managed_turn(
            session_id=source,
            **owner,
            messages=[make_assistant_final(source, exchange, rank, "Edited")],
            fork_checkpoint_id=checkpoint_id,
            capture_fork_settings=capture,
        )
        assert saved
    assert len(set(image_ids.values())) == len(edits)

    unused = await store.put_image(
        source,
        filename="draft.png",
        content_type="image/png",
        sha256=sha256(draft).hexdigest(),
        content=draft,
    )
    removed = await store.delete_image(source, unused.image_id)
    assert removed

    async def stored_assets(session_id: str) -> set[bytes]:
        return {
            content
            for content in await all_assets(session_id)
            if not content.startswith(b"[")
        }

    async def all_assets(session_id: str) -> set[bytes]:
        async with engine.connect() as conn:
            return set(
                await conn.scalars(
                    select(WordTemplateAsset.content).where(
                        WordTemplateAsset.session_id == session_id
                    )
                )
            )

    assert await stored_assets(source) == {base_content, blue, green, orphan}
    await copy_managed_runtime_fork(
        checkpointer,
        source=source,
        target=fork,
        exchange_id="green",
        graph=False,
        capability_registry=registry,
        **owner,
    )
    assert await stored_assets(fork) == {base_content, blue, green}
    assert len(await all_assets(fork)) == 5
    green_id = image_ids["green"]
    assert await store.get_images(fork, [green_id]) == {green_id: green}

    async def exported_logo(session_id: str, rank: int) -> set[bytes]:
        anchors = dict(await history.editing_version_anchors(session_id, "owner"))
        version_ids = anchors[rank][EDITING_VERSIONS_KEY]
        assert isinstance(version_ids, list) and len(version_ids) == 1
        version = version_ids[0]
        assert isinstance(version, str)
        snapshot = await history.editing_version(session_id, "owner", version)
        assert snapshot is not None
        (batch,) = snapshot.state[WordTemplateBatch.__tablename__]
        assert "operations" not in batch
        digest = batch["operations_sha256"]
        payloads = await store.get_assets(session_id, {digest})
        assert list(payloads) == [digest]
        assert len(json.loads(payloads[digest])) == 1
        rendered = await capability.render_conversation_version(
            session_id, snapshot.state
        )
        assert rendered is not None
        with ZipFile(BytesIO(rendered)) as archive:
            return {
                archive.read(name)
                for name in archive.namelist()
                if name.startswith("word/media/")
            }

    await store.drop_last_batch(fork, expected_count=1)
    removed = await store.delete_image(fork, green_id)
    assert removed
    fork_logo_id = await put_logo(fork, blue)
    assert fork_logo_id != green_id
    assert await store.get_images(source, [green_id]) == {green_id: green}
    assert await store.get_images(fork, [fork_logo_id]) == {fork_logo_id: blue}

    async def erase(session_id: str) -> None:
        async def cleanup(session: AsyncSession) -> None:
            await erase_editing_state(session, session_id, registry)

        await history.delete_session(session_id, "owner", cleanup_editing_state=cleanup)

    await erase(source)
    assert not await all_assets(source)
    with pytest.raises(PermissionError, match="Word session is unavailable"):
        await store.claim_session(source, "owner")
    assert await exported_logo(fork, 0) == {blue}
    assert await exported_logo(fork, 2) == {green}
    await copy_managed_runtime_fork(
        checkpointer,
        source=fork,
        target=descendant,
        exchange_id="blue",
        graph=False,
        capability_registry=registry,
        **owner,
    )
    await erase(fork)
    assert not await all_assets(fork)
    assert await stored_assets(descendant) == {base_content, blue}
    assert len(await all_assets(descendant)) == 3
    blue_id = image_ids["blue"]
    assert await store.get_images(descendant, [blue_id]) == {blue_id: blue}
    assert await exported_logo(descendant, 0) == {blue}

    # Journal replay and base/image copying have separate byte budgets.
    from fred_capability_word_template import capability as word_cap

    (operation,) = await store.list_batches(descendant)
    (serialized,) = [
        data for data in await all_assets(descendant) if data.startswith(b"[")
    ]
    monkeypatch.setattr(
        word_cap, "_MAX_VERSION_ASSET_BYTES", len(base_content) + len(blue)
    )
    monkeypatch.setattr(word_cap, "_MAX_VERSION_JOURNAL_BYTES", len(serialized))
    async with engine.connect() as conn:
        assert await capability.conversation_state_keys(conn, descendant)
    await store.append_batch(descendant, base, operation, writer, expected_count=1)
    assert len(await all_assets(descendant)) == 3
    async with engine.connect() as conn:
        with pytest.raises(ValueError, match="editing_version_limit"):
            await capability.conversation_state_keys(conn, descendant)


@pytest.mark.asyncio
async def test_diagram_continuation_keeps_the_checkpoint_exchange_and_target(
    checkpointer: FredSqlCheckpointer, monkeypatch: pytest.MonkeyPatch
) -> None:
    from fred_runtime.app import agent_app
    from fred_runtime.runtime_support.checkpoints import (
        CheckpointWriteObservation,
        active_checkpoint_write,
        graph_thread_id,
    )

    history = PostgresHistoryStore(checkpointer.store.engine)
    session_id, instance_id = "graph-session", "agent"
    await history.save_managed_turn(
        session_id=session_id,
        messages=[make_assistant_final(session_id, "previous-turn", 0, text="Done")],
        user_id="owner",
        team_id="team",
        agent_instance_id=instance_id,
    )
    targets = {
        "technical_diagram": {"diagram_id": str(uuid4()), "revision_id": "a" * 64}
    }
    thread_id = graph_thread_id(session_id, instance_id)
    observation = CheckpointWriteObservation(
        thread_id=thread_id, exchange_id="interrupted-turn", target_options=targets
    )
    token = active_checkpoint_write.set(observation)
    try:
        await checkpointer.aput(
            {"configurable": {"thread_id": thread_id}}, empty_checkpoint(), {}, {}
        )
    finally:
        active_checkpoint_write.reset(token)
    assert await history.latest_exchange_id(session_id) == "previous-turn"

    other_pod = FredSqlCheckpointer(checkpointer.store.engine)
    monkeypatch.setattr(
        agent_app,
        "get_runtime_context",
        lambda: SimpleNamespace(config=SimpleNamespace(checkpointer=other_pod)),
    )
    continuation = agent_app._AgentExecuteRequest(
        agent_instance_id=instance_id, interrupted_action="continue"
    )
    assert (
        await agent_app._resolve_exchange_id(
            resume_payload=None,
            session_id=session_id,
            history_store=history,
            continuing=True,
            graph_request=continuation,
        )
        == "interrupted-turn"
    )
    assert continuation._checkpoint_target_options == targets

    answer = {"choice_id": "continue"}
    resume = agent_app._AgentExecuteRequest(
        agent_instance_id=instance_id,
        resume_payload=answer,
        interrupt_id="interrupt",
        occurrence_id="occurrence",
    )
    assert (
        await agent_app._resolve_exchange_id(
            resume_payload=answer,
            session_id=session_id,
            history_store=history,
            graph_request=resume,
        )
        == "interrupted-turn"
    )
    assert resume._checkpoint_target_options == targets


@pytest.mark.asyncio
@pytest.mark.parametrize("checkpointer", ["postgres"], indirect=True)
async def test_diagram_cards_and_heads_survive_fork_and_source_erasure(
    checkpointer: FredSqlCheckpointer,
) -> None:
    from fred_capability_technical_diagram.capability import TechnicalDiagramCapability
    from fred_capability_technical_diagram.diagram import Diagram, Node, position
    from fred_capability_technical_diagram.store import (
        DiagramBase,
        DiagramStore,
        Revision,
        payload,
    )
    from fred_runtime.app.agent_app import _write_turn_history
    from fred_runtime.runtime_support.conversation_editing import erase_editing_state
    from fred_sdk.contracts.capability.context import CapabilityIdentity

    engine = checkpointer.store.engine
    history = PostgresHistoryStore(engine)
    store = DiagramStore(history.sessions)
    registry = CapabilityRegistry()
    registry.register(TechnicalDiagramCapability())
    registry.validate()
    tables = editing_tables(registry, registry.ids())
    async with engine.begin() as conn:
        await conn.run_sync(DiagramBase.metadata.create_all)

    owner: _ForkOwner = {
        "user_id": "owner",
        "team_id": "team",
        "agent_instance_id": "agent",
    }
    source, target = f"src-{uuid4().hex}", f"fork-{uuid4().hex}"
    first, second = str(uuid4()), str(uuid4())

    async def deliver(
        session_id: str,
        exchange_id: str,
        diagram_id: str,
        title: str,
        thread: RunnableConfig,
        base: str | None = None,
        *,
        resumed: bool = False,
    ):
        identity = CapabilityIdentity(
            session_id=session_id, exchange_id=exchange_id, **owner
        )
        document = position(Diagram(title=title, nodes=[Node(id="api", label=title)]))
        data = payload(document)
        ref = await store.stage(identity, diagram_id, base, title, data)
        thread = await checkpointer.aput(thread, empty_checkpoint(), {}, {})
        checkpoint_id = (thread.get("configurable") or {}).get("checkpoint_id")
        assert isinstance(checkpoint_id, str)
        parts = [{"type": "technical_diagram", **ref.model_dump()}]
        event = {
            "kind": "final",
            "content": "" if resumed else "Diagram",
            "ui_parts": [] if resumed else parts,
        }
        rank = await _write_turn_history(
            session_id=session_id,
            exchange_id=exchange_id,
            request_message=None,
            payloads=[event],
            history_store=history,
            observe_saved_rank=True,
            fork_checkpoint_id=checkpoint_id,
            fork_editing_tables=tables,
            resume_payload={"answer": "Continue"} if resumed else None,
            **owner,
        )
        assert rank is not None
        assert event["ui_parts"] == parts
        saved = (await history.get(session_id, "owner"))[-1]
        assert saved.metadata.ui_parts == parts
        assert saved.role == "assistant"
        return thread, ref

    thread: RunnableConfig = {"configurable": {"thread_id": source}}
    thread, topology = await deliver(source, "old-topology", first, "Topology", thread)
    thread, flow = await deliver(
        source, "old-flow", second, "Flow", thread, resumed=True
    )
    _, latest = await deliver(
        source, "edited", first, "New topology", thread, topology.revision_id
    )
    ordinary = make_assistant_final(source, "ordinary", 8, text="Existing response")
    await history.save_managed_turn(session_id=source, messages=[ordinary], **owner)
    conflicting = CapabilityIdentity(
        session_id=source, exchange_id="competing", **owner
    )
    other = await store.stage(
        conflicting,
        str(uuid4()),
        None,
        "Competing",
        payload(
            position(
                Diagram(title="Competing", nodes=[Node(id="repo", label="Repository")])
            )
        ),
    )
    for occupied_rank in (0, ordinary.rank):
        conflict_event = {
            "kind": "final",
            "content": "Competing",
            "ui_parts": [{"type": "technical_diagram", **other.model_dump()}],
        }
        assert (
            await _write_turn_history(
                session_id=source,
                exchange_id="competing",
                request_message=None,
                base_rank=occupied_rank,
                payloads=[conflict_event],
                history_store=history,
                fork_editing_tables=tables,
                observe_saved_rank=True,
                **owner,
            )
            is None
        )
        assert conflict_event["kind"] == "execution_error"
    assert (await history.get(source, "owner"))[-1].parts == ordinary.parts
    assert (
        await store.read(
            source, "owner", other.diagram_id, other.revision_id, field=Revision.xml
        )
        is None
    )

    await copy_managed_runtime_fork(
        checkpointer,
        source=source,
        target=target,
        exchange_id="old-flow",
        graph=False,
        capability_registry=registry,
        **owner,
    )
    assert {ref.diagram_id: ref for ref in await store.list(target, "owner")} == {
        first: topology,
        second: flow,
    }
    assert (
        await store.read(target, "owner", first, latest.revision_id, field=Revision.xml)
        is None
    )

    async def erase(session: AsyncSession) -> None:
        await erase_editing_state(session, source, registry)

    await history.delete_session(source, "owner", cleanup_editing_state=erase)
    assert not await store.list(source, "owner")
    assert (
        await store.read(
            target, "owner", first, topology.revision_id, field=Revision.xml
        )
        is not None
    )
    assert (
        await store.read(target, "owner", second, flow.revision_id, field=Revision.xml)
        is not None
    )
    branch_thread: RunnableConfig = {"configurable": {"thread_id": target}}
    _, edited = await deliver(
        target,
        "branch-edit",
        first,
        "Fork topology",
        branch_thread,
        topology.revision_id,
    )
    assert (
        await store.read(
            target, "owner", first, topology.revision_id, field=Revision.xml
        )
        is not None
    )
    assert (
        await store.read(target, "owner", first, edited.revision_id, field=Revision.xml)
        is not None
    )
    descendant = f"fork-{uuid4().hex}"
    await copy_managed_runtime_fork(
        checkpointer,
        source=target,
        target=descendant,
        exchange_id="old-flow",
        graph=False,
        capability_registry=registry,
        **owner,
    )
    assert (
        await store.read(
            descendant, "owner", first, topology.revision_id, field=Revision.xml
        )
        is not None
    )

    edits: list[tuple[str, dict[str, Any]]] = []
    for title in ("Concurrent edit A", "Concurrent edit B"):
        exchange_id = str(uuid4())
        identity = CapabilityIdentity(
            session_id=target, exchange_id=exchange_id, **owner
        )
        document = position(Diagram(title=title, nodes=[Node(id="api", label=title)]))
        ref = await store.stage(
            identity, first, edited.revision_id, title, payload(document)
        )
        edits.append(
            (
                exchange_id,
                {
                    "kind": "final",
                    "content": title,
                    "ui_parts": [{"type": "technical_diagram", **ref.model_dump()}],
                },
            )
        )

    base_rank = await history.next_rank(target)
    await asyncio.gather(
        *(
            _write_turn_history(
                session_id=target,
                exchange_id=exchange_id,
                request_message=None,
                base_rank=base_rank,
                payloads=[event],
                history_store=PostgresHistoryStore(engine),
                fork_editing_tables=tables,
                **owner,
            )
            for exchange_id, event in edits
        )
    )
    (published,) = [event for _, event in edits if event["kind"] == "final"]
    assert (await history.get(target, "owner"))[-1].metadata.ui_parts == published[
        "ui_parts"
    ]
    assert published["ui_parts"][0]["revision_id"] in {
        ref.revision_id for ref in await store.list(target, "owner")
    }


@pytest.mark.asyncio
@pytest.mark.parametrize("checkpointer", ["sqlite"], indirect=True)
async def test_managed_sqlite_editing_writers_cannot_recreate_an_erased_conversation(
    checkpointer: FredSqlCheckpointer,
) -> None:
    from fred_capability_ppt_filler.builder.capability import PptBuilderCapability
    from fred_capability_ppt_filler.builder.deck_plans import SqlDeckPlanStore
    from fred_capability_spreadsheet.capability import SpreadsheetCapability
    from fred_capability_spreadsheet.store import SqlWorkbookSpecStore, StoredWorkbook
    from fred_capability_word_template.capability import WordTemplateCapability
    from fred_capability_word_template.store import (
        BaseRef,
        SqlWordTemplateStore,
        Writer,
    )
    from fred_runtime.runtime_support.conversation_editing import erase_editing_state

    engine = checkpointer.store.engine
    history = PostgresHistoryStore(engine)
    registry = CapabilityRegistry()
    for capability in (
        SpreadsheetCapability(),
        PptBuilderCapability(),
        WritableDocumentCapability(),
        WordTemplateCapability(),
    ):
        registry.register(capability)
    registry.validate()
    async with engine.begin() as conn:
        for cap_id in registry.ids():
            for model in registry.capability(cap_id).manifest.tables:
                await conn.run_sync(
                    cast(Table, model.__table__).create, checkfirst=True
                )

    sid = "local-erased"
    sessions = make_session_factory(engine)
    workbook = SqlWorkbookSpecStore(sessions, managed=True)
    plans = SqlDeckPlanStore(sessions, managed=True)
    word = SqlWritableDocumentStore(sessions, managed=True)
    template = SqlWordTemplateStore(sessions, managed=True)
    writes = (
        lambda: workbook.put(sid, "agent", StoredWorkbook("book", 1, "report", "{}")),
        lambda: plans.put(sid, "agent", "{}"),
        lambda: word.upsert(
            WritableDocumentRecord(sid, "doc", "owner", "Report", "# Text")
        ),
        lambda: template.append_batch(
            sid,
            BaseRef("template", "library:report"),
            [],
            Writer("owner"),
            expected_count=0,
        ),
    )
    assert await history.save_managed_turn(
        session_id=sid,
        user_id="owner",
        team_id="team",
        agent_instance_id="agent",
        messages=[make_assistant_final(sid, "start", 0, "Saved")],
    )
    for write in writes:
        await write()

    async def erase(session: AsyncSession) -> None:
        await erase_editing_state(session, sid, registry)

    await history.delete_session(sid, "owner", cleanup_editing_state=erase)
    for write in writes:
        with pytest.raises(PermissionError):
            await write()

    async with engine.connect() as conn:
        for cap_id in registry.ids():
            capability = registry.capability(cap_id)
            erased = {
                *capability.conversation_state_tables,
                *capability.conversation_cleanup_tables,
            }
            for model in capability.manifest.tables:
                table = cast(Table, model.__table__)
                if table.name in erased:
                    assert (
                        await conn.scalar(
                            select(table.c.session_id).where(table.c.session_id == sid)
                        )
                        is None
                    )
