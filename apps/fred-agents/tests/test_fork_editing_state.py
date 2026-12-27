# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Real capability stores follow reply anchors through independent recursive forks."""

import asyncio
import hashlib
import json
import os
from datetime import datetime, timezone
from io import BytesIO
from uuid import uuid4

import httpx
import pytest
import pytest_asyncio
from alembic import command
from alembic.config import Config
from docx import Document
from fred_capability_ppt_filler.builder import analysis_job, deck_plans, editing
from fred_capability_ppt_filler.builder.analysis_job import PptBuilderBase
from fred_capability_ppt_filler.builder.builtin import builtin_template
from fred_capability_ppt_filler.builder.capability import (
    PptBuilderCapability,
    PptBuilderConfig,
)
from fred_capability_ppt_filler.builder.deck_plans import SqlDeckPlanStore
from fred_capability_ppt_filler.builder.plan import DeckPlan
from fred_capability_word_template import fork as word_fork
from fred_capability_word_template import preparation as word_preparation
from fred_capability_word_template import store as word_stores
from fred_capability_word_template.capability import WordTemplateCapability
from fred_capability_word_template.session_document import session_docx
from fred_capability_word_template.store import (
    BaseRef,
    SqlWordTemplateStore,
    WordTemplateAnalysis,
    WordTemplateBase,
    Writer,
)
from fred_core.filesystem.local_filesystem import LocalFilesystem
from fred_core.history.history_models import SessionHistoryRow
from fred_core.history.history_schema import Channel, ChatMessage, Role, TextPart
from fred_core.history.postgres_history_store import (
    HistoryForkAnchor,
    PostgresHistoryStore,
    create_history_schema,
)
from fred_runtime.app.conversation_fork_worker import ConversationForkWorker
from fred_runtime.capabilities.objects import bind_capability_objects
from fred_runtime.capabilities.registry import CapabilityRegistry
from fred_runtime.conversation_filesystem import ConversationFilesystemService
from fred_runtime.migrations import RUNTIME_ALEMBIC_DIR
from fred_runtime.runtime_support.active_turn import ACTIVE_TURN, ActiveTurnStore
from fred_runtime.runtime_support.conversation_fork import (
    copy_runtime_fork,
    plan_runtime_fork,
)
from fred_runtime.runtime_support.conversation_fork_capabilities import (
    capture_capability_fork,
    prepare_capability_fork,
)
from fred_runtime.runtime_support.session_fence import SessionFence
from fred_runtime.runtime_support.sql_checkpointer import FredSqlCheckpointer
from langchain_core.runnables import RunnableConfig
from langgraph.checkpoint.base import empty_checkpoint
from sqlalchemy import delete, select, text
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from temporalio.exceptions import ApplicationError
from temporalio.testing import ActivityEnvironment


@pytest_asyncio.fixture(
    params=["sqlite", pytest.param("postgres", marks=pytest.mark.integration)]
)
async def editor_database(tmp_path, monkeypatch, request):
    if request.param == "sqlite":
        engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'editors.db'}")
        try:
            async with engine.begin() as conn:
                await conn.run_sync(ACTIVE_TURN.metadata.create_all)
                await conn.run_sync(WordTemplateBase.metadata.create_all)
                await conn.run_sync(PptBuilderBase.metadata.create_all)
            await create_history_schema(engine)
            yield engine
        finally:
            await engine.dispose()
        return
    url = os.environ.get("FRED_TEST_POSTGRES_URL")
    if not url:
        pytest.skip("FRED_TEST_POSTGRES_URL must name a disposable local PostgreSQL")
    admin = create_async_engine(url, isolation_level="AUTOCOMMIT")
    name = f"editor_fork_{uuid4().hex}"
    async with admin.connect() as conn:
        await conn.execute(text(f"CREATE DATABASE {name}"))
    database_url = make_url(url).set(database=name)
    engine = create_async_engine(
        database_url, connect_args={"server_settings": {"search_path": "runtime"}}
    )
    try:
        async with engine.begin() as conn:
            await conn.execute(text("CREATE SCHEMA control_plane"))
            await conn.execute(
                text("CREATE TABLE control_plane.space(id uuid PRIMARY KEY)")
            )
            await conn.execute(
                text(
                    "CREATE TABLE control_plane.session_metadata(session_id uuid PRIMARY KEY)"
                )
            )
            await conn.execute(text("CREATE SCHEMA runtime"))
        monkeypatch.setenv(
            "DATABASE_URL", database_url.render_as_string(hide_password=False)
        )
        monkeypatch.setenv("DATABASE_SCHEMA", "runtime")

        def migrate():
            for location in (
                RUNTIME_ALEMBIC_DIR,
                WordTemplateCapability.migrations_location(),
                PptBuilderCapability.migrations_location(),
            ):
                config = Config()
                config.set_main_option("script_location", str(location))
                command.upgrade(config, "head")

        await asyncio.to_thread(migrate)
        yield engine
    finally:
        await engine.dispose()
        async with admin.connect() as conn:
            await conn.execute(text(f"DROP DATABASE {name} WITH (FORCE)"))
        await admin.dispose()


@pytest.mark.asyncio
@pytest.mark.parametrize("selected_rank", [0, 1])
@pytest.mark.parametrize("through_worker", [False, True])
async def test_editor_reply_states_survive_source_erasure_and_recursive_fork(
    tmp_path, monkeypatch, selected_rank, through_worker, editor_database
):
    engine = editor_database
    fence = SessionFence(engine) if engine.dialect.name == "postgresql" else None
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    store = SqlWordTemplateStore(sessions)
    monkeypatch.setattr(word_fork, "_default_sessionmaker", lambda: sessions)
    monkeypatch.setattr(word_stores, "_provider", lambda: store)
    monkeypatch.setattr(word_preparation, "_objects", None)
    ppt_store = SqlDeckPlanStore(sessions)
    monkeypatch.setattr(deck_plans, "_provider", lambda: ppt_store)
    monkeypatch.setattr(analysis_job, "_objects", None)
    registry = CapabilityRegistry()
    registry.register(WordTemplateCapability())
    registry.register(PptBuilderCapability())
    filesystem = LocalFilesystem(str(tmp_path / "objects"))
    bind_capability_objects(registry, filesystem, fence)
    source, target, grandchild = [str(uuid4()) for _ in range(3)]
    association = dict(
        subject_id="editor",
        space_id=str(uuid4()),
        instance_id=str(uuid4()),
        runtime_id="runtime",
        template_id=str(uuid4()),
    )
    try:
        if fence is not None:
            async with engine.begin() as conn:
                for session_id in (source, target, grandchild):
                    await conn.execute(
                        text("INSERT INTO control_plane.session_metadata VALUES (:id)"),
                        {"id": session_id},
                    )
        cp, history = FredSqlCheckpointer(engine), PostgresHistoryStore(engine)
        await cp.abind_conversation(source, association, allow_create=True)
        document = Document()
        document.add_paragraph("Original template")
        output = BytesIO()
        document.save(output)
        template = output.getvalue()
        base = BaseRef("template", "prepared-report")
        writer = Writer(user_id="editor", agent_instance_id=association["instance_id"])
        config: RunnableConfig = {"configurable": {"thread_id": source}}
        ppt_template, inventory = builtin_template()
        for rank, reply_text in enumerate(("Reply A", "Later B")):
            await store.append_batch(
                source,
                base,
                [{"op": "set_text", "address": "P1", "text": reply_text}],
                writer,
                expected_count=rank,
                base_content=template if rank == 0 else None,
            )
            if rank == 0:
                await store.put_analysis(
                    f"{source}:{hashlib.sha256(template).hexdigest()}", '{"parts": []}'
                )
                await store.put_image(
                    source,
                    filename="figure.png",
                    content_type="image/png",
                    sha256=hashlib.sha256(b"figure A").hexdigest(),
                    content=b"figure A",
                    context_text="Retained image",
                )
            deck = DeckPlan.model_validate(
                {"slides": [{"kind": "cover", "title": reply_text}], "delivered": True}
            )
            ppt_snapshot = await editing.retain(
                source,
                deck,
                PptBuilderConfig(),
                inventory,
                ppt_template,
                {"image-source-id": b"exact-image"},
                previous=None,
            )
            await ppt_store.put(
                source, association["instance_id"], deck.model_dump_json(), ppt_snapshot
            )
            snapshots = await capture_capability_fork(
                registry, source, "editor", association["instance_id"]
            )
            checkpoint = empty_checkpoint()
            checkpoint["channel_versions"] = {"messages": str(rank)}
            checkpoint["channel_values"] = {"messages": [reply_text]}
            config = await cp.aput(
                config, checkpoint, {"step": rank}, {"messages": str(rank)}
            )
            await history.save(
                source,
                [
                    ChatMessage(
                        session_id=source,
                        exchange_id=f"reply-{rank}",
                        rank=rank,
                        timestamp=datetime.now(timezone.utc),
                        role=Role.assistant,
                        channel=Channel.final,
                        parts=[TextPart(text=reply_text)],
                    )
                ],
                "editor",
                association["space_id"],
                association["instance_id"],
                fork_anchor=HistoryForkAnchor(
                    source, checkpoint["id"], {}, files=[], capabilities=snapshots
                ),
            )

        installation = uuid4()
        worker_states = {}
        confirmations = {}

        async def fork(origin, destination, rank, *, resume=False):
            if through_worker:
                if destination not in worker_states:
                    worker_states[destination] = {
                        "session_id": destination,
                        "attempt_id": str(uuid4()),
                        "source_session_id": origin,
                        "source_exchange_id": f"reply-{rank}",
                        "subject_id": association["subject_id"],
                        "space_id": association["space_id"],
                        "agent_instance_id": association["instance_id"],
                        "template_id": association["template_id"],
                        "runtime_id": association["runtime_id"],
                        "agent_configuration_revision": 1,
                        "installation_id": str(installation),
                        "state": "pending",
                        "files_ready": True,
                        "files_error": None,
                        "file_warnings": [],
                    }
                    confirmations[destination] = []
                work = worker_states[destination]

                async def control_plane(request):
                    if request.url.path.endswith("/work"):
                        assert request.url.params["attempt_id"] == work["attempt_id"]
                        return httpx.Response(200, json=work)
                    assert request.url.path.endswith("/confirm")
                    result = json.loads(request.content)
                    assert result["error"] is None
                    confirmations[destination].append(result)
                    if destination == target and not resume:
                        raise httpx.ReadError("lost acknowledgement", request=request)
                    work["state"] = "ready"
                    return httpx.Response(204)

                async with httpx.AsyncClient(
                    base_url="http://cp.invalid",
                    transport=httpx.MockTransport(control_plane),
                ) as client:

                    async def request(method, path, **kwargs):
                        response = await client.request(method, path, **kwargs)
                        response.raise_for_status()
                        return response

                    # A new worker instance represents process restart; no cached plan.
                    worker = ConversationForkWorker(
                        request,
                        association["runtime_id"],
                        installation,
                        registry,
                        filesystem,
                        fence,
                        cp,
                        history,
                        None,
                    )
                    submission = {
                        "session_id": destination,
                        "attempt_id": work["attempt_id"],
                    }
                    if destination == target and not resume:
                        with pytest.raises(ApplicationError, match="fork_interrupted"):
                            await ActivityEnvironment().run(worker.prepare, submission)
                    else:
                        await ActivityEnvironment().run(worker.prepare, submission)
                        assert work["state"] == "ready"
                        if resume:
                            assert (
                                confirmations[destination][0]
                                == confirmations[destination][1]
                            )
                return
            lease = await ActiveTurnStore(engine).take(destination)
            assert lease is not None
            args = dict(
                source=origin,
                target=destination,
                exchange_id=f"reply-{rank}",
                association=association,
                active_turn=lease,
            )
            try:
                plan = await plan_runtime_fork(cp, history, **args)
                prepared = await prepare_capability_fork(
                    registry,
                    filesystem,
                    source=origin,
                    target=destination,
                    plan=plan,
                    fence=fence,
                )
                receipt = await copy_runtime_fork(
                    cp,
                    history,
                    source=origin,
                    target=destination,
                    exchange_id=f"reply-{rank}",
                    association=association,
                    active_turn=lease,
                    resource_plan=plan,
                    file_mappings=(),
                    capability_registry=registry,
                    prepared_capabilities=prepared,
                )
                assert receipt.anchor is not None
            finally:
                await lease.release()

        await fork(source, target, selected_rank)
        # PostgreSQL exercises the real write fence and conversation cascades.
        if fence is not None:
            await fence.close(source)
        await ConversationFilesystemService(filesystem, source).purge()
        if fence is not None:
            await fence.acknowledge_purge(source)
            async with engine.begin() as conn:
                await conn.execute(
                    text(
                        "DELETE FROM control_plane.session_metadata WHERE session_id=:id"
                    ),
                    {"id": source},
                )
        else:
            async with engine.begin() as conn:
                for table in (
                    *WordTemplateBase.metadata.sorted_tables,
                    *PptBuilderBase.metadata.sorted_tables,
                ):
                    if "session_id" in table.c:
                        await conn.execute(
                            delete(table).where(table.c.session_id == source)
                        )
                await conn.execute(
                    delete(WordTemplateAnalysis).where(
                        WordTemplateAnalysis.template_key.startswith(f"{source}:")
                    )
                )
                for table in (
                    cp.checkpoints_table,
                    cp.writes_table,
                    cp.blobs_table,
                    cp.thread_owner_table,
                ):
                    await conn.execute(delete(table).where(table.c.thread_id == source))
                await conn.execute(
                    delete(SessionHistoryRow).where(
                        SessionHistoryRow.session_id == source
                    )
                )
        assert not await filesystem.exists(f"conversations/{source}")
        async with engine.connect() as conn:
            assert (
                await conn.scalar(
                    select(SessionHistoryRow.session_id)
                    .where(SessionHistoryRow.session_id == source)
                    .limit(1)
                )
                is None
            )

        if through_worker:
            # Both source SQL and objects are gone. Only target receipt can recover.
            await fork(source, target, selected_rank, resume=True)

        async def rendered(session):
            async def load_base():
                content = await store.get_base_content(session, base.ref)
                assert content is not None
                return content

            content = await session_docx(
                session, base, await store.list_batches(session), load_base
            )
            return Document(BytesIO(content)).paragraphs[0].text

        async def retained_deck(session):
            snapshot = await ppt_store.snapshot(session, association["instance_id"])
            assert snapshot is not None
            state = editing.EditingState.read(snapshot)
            assert state.restored
            assert state.template == hashlib.sha256(ppt_template).hexdigest()
            assert await editing.retained_images(
                snapshot, session, {"image-source-id"}
            ) == {"image-source-id": b"exact-image"}
            return state.plan.slides[0].title

        assert await retained_deck(target) == ("Reply A", "Later B")[selected_rank]
        assert await rendered(target) == ("Reply A", "Later B")[selected_rank]
        image = await store.get_image(target, "img1")
        assert image is not None and image[1] == b"figure A"
        await fork(target, grandchild, 0)
        assert await retained_deck(grandchild) == "Reply A"
        assert await rendered(grandchild) == "Reply A"
        await store.drop_last_batch(grandchild, expected_count=1)
        assert await rendered(grandchild) == "Original template"
        assert await rendered(target) == ("Reply A", "Later B")[selected_rank]
        async with engine.connect() as conn:
            private = await conn.scalar(
                select(SessionHistoryRow.fork_capabilities_json).where(
                    SessionHistoryRow.session_id == grandchild,
                    SessionHistoryRow.rank == 0,
                )
            )
            assert set(private) == {"word_template", "ppt_builder"}
    finally:
        await engine.dispose()
