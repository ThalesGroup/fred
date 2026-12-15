# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""A Word fork keeps its reply's edits and assets independently of the source."""

import hashlib
from types import SimpleNamespace

import pytest
import pytest_asyncio
from conftest import _png, load
from fred_capability_word_template import fork
from fred_capability_word_template import store as stores
from fred_capability_word_template.config import WordTemplateConfig, WordTemplateEntry
from fred_capability_word_template.documents import Documents
from fred_capability_word_template.middleware import WordTemplateMiddleware
from fred_capability_word_template.session_document import session_docx
from fred_capability_word_template.store import (
    BaseRef,
    SqlWordTemplateStore,
    WordTemplateAnalysis,
    WordTemplateBase,
    WordTemplateBatch,
    WordTemplateImage,
    WordTemplateSession,
    WordTemplateSnapshot,
    Writer,
)
from fred_sdk.contracts.capability import (
    CapabilityContext,
    CapabilityIdentity,
    EmptyModel,
)
from fred_sdk.contracts.runtime import RuntimeServices
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

_ANALYSIS = '{"summary": "Frozen report", "parts": []}'


@pytest_asyncio.fixture
async def setup(monkeypatch):
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    async with engine.begin() as conn:
        await conn.run_sync(WordTemplateBase.metadata.create_all)
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    monkeypatch.setattr(fork, "_default_sessionmaker", lambda: sessions)
    objects = {}

    class Namespace:
        async def exists(self, key):
            return key in objects

        async def read_bytes(self, key):
            return objects[key]

        async def write_bytes(self, key, content):
            objects[key] = content

    monkeypatch.setattr(
        fork, "objects", lambda: SimpleNamespace(conversation=lambda _: Namespace())
    )
    store = SqlWordTemplateStore(sessions)
    stores.set_store_provider(lambda: store)
    yield store, sessions, objects
    stores.clear_store_provider()
    await engine.dispose()


async def seed(store, content):
    base = BaseRef("template", "prepared-report")
    writer = Writer(user_id="owner", team_id="team", agent_instance_id="agent")
    await store.append_batch(
        "source",
        base,
        [{"op": "set_text", "address": "T1.R1.C2", "text": "First"}],
        writer,
        expected_count=0,
        base_content=content,
    )
    await store.put_image(
        "source",
        filename="chart.png",
        content_type="image/png",
        sha256=hashlib.sha256(_png()).hexdigest(),
        content=_png(),
        context_text="Chart",
    )
    await store.append_batch(
        "source",
        base,
        [
            {"op": "set_text", "address": "T1.R1.C2", "text": "Second"},
            {"op": "insert_after", "address": "P1", "markdown": "![Chart](img:img1)"},
        ],
        writer,
        expected_count=1,
        author="collaborator",
    )
    await store.put_analysis(f"source:{hashlib.sha256(content).hexdigest()}", _ANALYSIS)
    return base


@pytest.mark.asyncio
async def test_reply_state_survives_later_edits_source_purge_and_undo(
    setup, form_bytes
):
    store, sessions, objects = setup
    base = await seed(store, form_bytes)
    snapshot = await fork.capture("source", "owner", "agent")
    assert snapshot is not None
    await store.drop_last_batch("source")
    await store.delete_image("source", "img1")
    async with sessions() as sql, sql.begin():
        for table in (
            WordTemplateSession,
            WordTemplateBatch,
            WordTemplateImage,
            WordTemplateSnapshot,
        ):
            await sql.execute(delete(table).where(table.session_id == "source"))
        await sql.execute(delete(WordTemplateAnalysis))
    # Mimic the runtime's independent object copy, then discard source objects.
    copied = dict(objects)
    objects.clear()
    async with sessions() as sql, sql.begin():
        await fork.restore(sql, "target", "owner", "agent", snapshot, copied)
    records = await store.list_batch_records("target")
    assert [r.author for r in records] == ["model", "collaborator"]
    assert (await store.get_image("target", "img1"))[1] == _png()
    assert (
        await store.get_analysis(f"target:{hashlib.sha256(form_bytes).hexdigest()}")
        == _ANALYSIS
    )
    assert await fork.capture("target", "owner", "agent") == snapshot
    entry = WordTemplateEntry(
        template_key=base.ref,
        sha256=hashlib.sha256(form_bytes).hexdigest(),
        label="Report",
    )
    ctx = CapabilityContext(
        identity=CapabilityIdentity(
            session_id="target",
            user_id="owner",
            team_id="team",
            agent_instance_id="agent",
        ),
        config=WordTemplateConfig(template_library=[entry]),
        turn_options=EmptyModel(),
        services=RuntimeServices(),
    )
    docs = Documents(ctx)
    active = await docs.active()
    assert active is not None
    # No preparation reference survives; both prompt and tools use session analysis.
    analysis = await WordTemplateMiddleware(ctx)._analysis(active, None)
    assert analysis is not None and analysis.summary == "Frozen report"
    analysis = await docs.prepared_analysis(entry)
    assert analysis is not None and analysis.summary == "Frozen report"

    async def load_base():
        return await store.get_base_content("target", base.ref)

    docx = await session_docx(
        "target", base, await store.list_batches("target"), load_base
    )
    assert load(docx).tables[0].cell(0, 1).text == "Second"
    assert len(load(docx).inline_shapes) == 1
    await store.drop_last_batch("target", expected_count=2)
    docx = await session_docx(
        "target", base, await store.list_batches("target"), load_base
    )
    assert load(docx).tables[0].cell(0, 1).text == "First"
    assert len(load(docx).inline_shapes) == 0
    async with sessions() as sql, sql.begin():
        with pytest.raises(ValueError, match="target already exists"):
            await fork.restore(sql, "target", "owner", "agent", snapshot, copied)


@pytest.mark.asyncio
async def test_restore_rolls_back_with_history_and_rejects_bad_objects(
    setup, form_bytes
):
    store, sessions, objects = setup
    await seed(store, form_bytes)
    snapshot = await fork.capture("source", "owner", "agent")
    assert snapshot is not None
    with pytest.raises(RuntimeError, match="history failed"):
        async with sessions() as sql, sql.begin():
            await fork.restore(sql, "target", "owner", "agent", snapshot, objects)
            raise RuntimeError("history failed")
    assert await store.get_session("target") is None
    broken = {key: b"corrupt" for key in objects}
    async with sessions() as sql, sql.begin():
        with pytest.raises(ValueError, match="object changed"):
            await fork.restore(sql, "target", "owner", "agent", snapshot, broken)
    assert await store.get_session("target") is None


@pytest.mark.asyncio
async def test_capture_is_absent_without_materialized_base_and_checks_identity(
    setup, form_bytes
):
    store, _, _ = setup
    assert await fork.capture("source", "owner", "agent") is None
    await store.claim_session("source", "owner")
    assert await fork.capture("source", "owner", "agent") is None
    await seed(store, form_bytes)
    with pytest.raises(ValueError, match="ownership"):
        await fork.capture("source", "other", "agent")
    with pytest.raises(ValueError, match="ownership"):
        await fork.capture("source", "owner", "other")


@pytest.mark.asyncio
async def test_capture_checks_size_before_loading_content(
    setup, form_bytes, monkeypatch
):
    store, sessions, objects = setup
    await seed(store, form_bytes)
    monkeypatch.setattr(fork, "FORK_MAX_BYTES", len(form_bytes) - 1)
    with pytest.raises(ValueError, match="bound"):
        await fork.capture("source", "owner", "agent")
    assert not objects
    async with sessions() as sql:
        assert await sql.scalar(select(WordTemplateSession.session_id)) == "source"
