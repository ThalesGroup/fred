# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

import os
from collections.abc import AsyncIterator
from datetime import UTC, datetime
from io import BytesIO
from pathlib import Path
from types import SimpleNamespace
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
    WritableDocumentDoc,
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
from fred_runtime.runtime_support.conversation_editing import (
    EDITING_VERSIONS_KEY,
    capture_editing_versions,
    editing_tables,
)
from fred_runtime.runtime_support.conversation_fork import copy_managed_runtime_fork
from fred_runtime.runtime_support.sql_checkpointer import FredSqlCheckpointer
from httpx import ASGITransport, AsyncClient
from langchain_core.messages import ToolMessage
from langgraph.checkpoint.base import empty_checkpoint
from sqlalchemy import Connection, select
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine
from sqlalchemy.schema import CreateSchema, DropSchema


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
            await connection.run_sync(WritableDocumentDoc.__table__.create)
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
    owner = {"user_id": "owner", "team_id": "team", "agent_instance_id": "agent"}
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
    table = WritableDocumentDoc.__table__

    async def record(
        session_id: str, exchange_id: str, rank: int, config, capture=None
    ):
        checkpoint = empty_checkpoint()
        checkpoint["channel_values"] = {"messages": [message]}
        checkpoint["channel_versions"] = {"messages": str(rank + 1)}
        saved_config = await checkpointer.aput(
            config, checkpoint, {}, checkpoint["channel_versions"]
        )
        await history.save_managed_turn(
            session_id=session_id,
            **owner,
            messages=[
                make_assistant_final(
                    session_id, exchange_id, rank, "Saved", ui_parts=[word]
                )
            ],
            fork_checkpoint_id=saved_config["configurable"]["checkpoint_id"],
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
            **owner,
        )

    async def markdown(session_id: str, document_id: str = "word") -> str | None:
        async with engine.connect() as connection:
            return await connection.scalar(
                select(table.c.content_md).where(
                    table.c.session_id == session_id, table.c.document_id == document_id
                )
            )

    await record("original", "first", 0, {"configurable": {"thread_id": "original"}})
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
    store = SqlWritableDocumentStore(make_session_factory(engine))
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

        async def capture(session: AsyncSession):
            return {
                EDITING_VERSIONS_KEY: await capture_editing_versions(
                    session, "recovered", "owner", "agent", tables
                )
            }

        async with engine.begin() as connection:
            await connection.execute(
                table.update()
                .where(table.c.session_id == "recovered")
                .values(content_md="# Manual edit", updated_by="user")
            )
        root = await checkpointer.aget_tuple(
            {"configurable": {"thread_id": "recovered"}}
        )
        assert root is not None
        await record("recovered", "second", 1, root.config, capture)
        async with engine.begin() as connection:
            await connection.execute(
                table.update()
                .where(table.c.session_id == "recovered")
                .values(content_md="# Later edit")
            )

        await fork("recovered", "edited", "second")
        assert await markdown("edited") == "# Manual edit"
        cards = (await history.get("edited", "owner"))[-1].metadata.ui_parts
        assert [(part["document_id"], part["updated_by"]) for part in cards] == [
            ("word", "user")
        ]
        assert "content_md" not in cards[0]
        assert await markdown("recovered") == "# Later edit"

        async with engine.begin() as connection:
            await connection.execute(
                table.insert().values(
                    session_id="legacy",
                    user_id="owner",
                    document_id="native",
                    title="Native Word",
                    content_md="# New native Word",
                    updated_by="user",
                )
            )

        async def capture_legacy(session: AsyncSession):
            return {
                EDITING_VERSIONS_KEY: await capture_editing_versions(
                    session, "legacy", "owner", "agent", tables
                )
            }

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
