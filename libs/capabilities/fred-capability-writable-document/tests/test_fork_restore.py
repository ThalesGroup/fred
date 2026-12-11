"""A fork reconstructs retained cards and owns independently editable records."""

from datetime import datetime, timezone

import pytest
from fred_capability_writable_document.store import (
    SqlWritableDocumentStore,
    WritableDocumentBase,
    WritableDocumentRecord,
)
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine


@pytest.mark.asyncio
async def test_restore_uses_retained_card_and_preserves_source(tmp_path):
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'documents.db'}")
    async with engine.begin() as conn:
        await conn.run_sync(WritableDocumentBase.metadata.create_all)
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    store = SqlWritableDocumentStore(sessions)
    await store.upsert(
        WritableDocumentRecord(
            "source", "same-id", "alice", "Current", "Future source edits"
        )
    )
    snapshot = dict(
        type="writable_document",
        document_id="same-id",
        title="Past",
        content_md="Historical text",
        updated_by="user",
        updated_at="2026-01-01T00:00:00+00:00",
    )
    async with sessions.begin() as session:
        await store.restore_fork_documents(session, "target", "alice", [snapshot])
    restored = await store.get("target", "same-id")
    assert restored is not None
    assert restored.content_md == "Historical text" and restored.title == "Past"
    assert restored.updated_by == "user" and restored.agent_notified_at is None
    assert restored.updated_at is not None
    assert restored.updated_at.replace(tzinfo=timezone.utc) == datetime(
        2026, 1, 1, tzinfo=timezone.utc
    )
    restored.content_md = "Target edits"
    await store.upsert(restored)
    source = await store.get("source", "same-id")
    assert source is not None and source.content_md == "Future source edits"
    await engine.dispose()
