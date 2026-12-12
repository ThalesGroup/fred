# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

import sqlite3
from types import SimpleNamespace

import pytest
from fred_core.sql import SchemaNotMigratedError
from sqlalchemy import text

from knowledge_flow_backend.features.ingestion.attachment_references import register_attachment_ingestion, session_attachment_uids
from knowledge_flow_backend.models.local_sqlite import required_main_tables
from knowledge_flow_backend.models.table_ownership import OWNED_TABLES, REQUIRED_TABLES


@pytest.fixture
def local_stores(app_context, tmp_path, monkeypatch):
    storage = app_context.configuration.storage
    knowledge = tmp_path / "knowledge-flow.db"
    control = tmp_path / "control plane #1.sqlite3"
    storage.postgres.sqlite_path = str(knowledge)
    storage.control_plane_sqlite_path = str(control)
    monkeypatch.setattr("knowledge_flow_backend.application_context.atexit", SimpleNamespace(register=lambda callback: None))
    monkeypatch.setattr("knowledge_flow_backend.application_context.init_user_store", lambda engine: None)
    with sqlite3.connect(knowledge) as db:
        db.executescript("CREATE TABLE metadata (name TEXT); INSERT INTO metadata VALUES ('existing');")
    return knowledge, control


def _create_control_tables(path):
    with sqlite3.connect(path) as db:
        db.executescript("""
            CREATE TABLE users (id TEXT);
            CREATE TABLE teammetadata (id TEXT);
            CREATE TABLE session_metadata (session_id TEXT, user_id TEXT, team_id TEXT, deleted_at TEXT, trace_erasing BOOLEAN);
            CREATE TABLE session_attachments (session_id TEXT, attachment_id TEXT, document_uid TEXT, released_at TEXT);
            CREATE TABLE session_attachment_ingestions (document_uid TEXT, user_id TEXT, session_id TEXT);
            INSERT INTO session_metadata VALUES ('branch', 'owner', 'team', NULL, false);
            INSERT INTO session_attachments VALUES ('branch', 'file', 'doc', NULL);
        """)


@pytest.mark.asyncio
async def test_local_fork_references_use_control_plane_on_each_connection(app_context, local_stores):
    knowledge, control = local_stores
    _create_control_tables(control)
    assert required_main_tables(app_context.configuration.storage) == OWNED_TABLES
    engine = app_context.get_pg_async_engine()
    try:
        # Hold a checkout while the attachment helpers use a second connection.
        async with engine.connect() as conn:
            assert await conn.scalar(text("SELECT name FROM metadata")) == "existing"
            assert await conn.scalar(text("SELECT user_id FROM session_metadata")) == "owner"
            await register_attachment_ingestion("doc", "owner", "source")
            assert await session_attachment_uids("branch", "owner", "team") == {"doc"}
            assert await session_attachment_uids("branch", "other", "team") == set()
        with sqlite3.connect(control) as db:
            assert db.execute("SELECT session_id FROM session_attachment_ingestions").fetchone() == ("source",)
            db.execute("UPDATE session_attachments SET released_at = CURRENT_TIMESTAMP")
        assert await session_attachment_uids("branch", "owner", "team") == set()
        with sqlite3.connect(knowledge) as db:
            assert db.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall() == [("metadata",)]
    finally:
        await engine.dispose()


@pytest.mark.asyncio
@pytest.mark.parametrize("problem", ["absent", "unmigrated", "shadowed"])
async def test_invalid_fork_store_fails_closed(app_context, local_stores, problem):
    knowledge, control = local_stores
    if problem == "unmigrated":
        control.touch()
    if problem == "shadowed":
        _create_control_tables(control)
        with sqlite3.connect(knowledge) as db:
            db.execute("CREATE TABLE session_metadata (session_id TEXT)")
    engine = app_context.get_pg_async_engine()
    try:
        with pytest.raises(SchemaNotMigratedError, match="Control Plane"):
            async with engine.connect():
                pytest.fail("unverified local connection")
        if problem == "absent":
            assert not control.exists()
    finally:
        await engine.dispose()


def test_shared_database_keeps_all_startup_checks(app_context, tmp_path):
    storage = app_context.configuration.storage
    storage.control_plane_sqlite_path = str(tmp_path / "shared.db")
    assert required_main_tables(storage) == REQUIRED_TABLES  # PostgreSQL
    storage.postgres.sqlite_path = storage.control_plane_sqlite_path
    assert required_main_tables(storage) == REQUIRED_TABLES
    storage.control_plane_sqlite_path = None
    assert required_main_tables(storage) == REQUIRED_TABLES
