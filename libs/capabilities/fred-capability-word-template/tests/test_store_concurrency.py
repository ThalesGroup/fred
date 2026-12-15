"""Cross-pod document mutations must serialize on one session row."""

from __future__ import annotations

import asyncio
import json
import os
from datetime import UTC, datetime
from hashlib import sha256
from uuid import uuid4

import pytest
from fred_capability_word_template.store import (
    AssetInUse,
    BaseRef,
    BatchConflict,
    ImageInfo,
    SqlWordTemplateStore,
    WordTemplateAsset,
    WordTemplateBase,
    WordTemplateBatch,
    WordTemplateImage,
    WordTemplateSession,
    Writer,
)
from fred_core.history.postgres_history_store import create_history_schema
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine


@pytest.mark.asyncio
@pytest.mark.integration
async def test_concurrent_session_mutations_recheck_under_the_row_lock() -> None:
    url = os.environ.get("FRED_WORD_TEMPLATE_TEST_POSTGRES_URL")
    if not url:
        pytest.skip(
            "Set FRED_WORD_TEMPLATE_TEST_POSTGRES_URL for PostgreSQL verification"
        )
    schema = f"word_concurrency_{uuid4().hex}"
    admin = create_async_engine(url)
    async with admin.begin() as connection:
        await connection.execute(text(f'CREATE SCHEMA "{schema}"'))
    engine = create_async_engine(
        url, connect_args={"server_settings": {"search_path": schema}}
    )
    try:
        await create_history_schema(engine)
        async with engine.begin() as connection:
            await connection.run_sync(WordTemplateBase.metadata.create_all)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        store = SqlWordTemplateStore(sessions)
        writer = Writer(user_id="user", team_id="team", agent_instance_id="agent")
        first = BaseRef("template", "first")
        second = BaseRef("template", "second")
        await store.select_base("session", first, writer, expected_count=0)

        async with sessions() as lock_session:
            async with lock_session.begin():
                row = await lock_session.scalar(
                    select(WordTemplateSession)
                    .where(WordTemplateSession.session_id == "session")
                    .with_for_update()
                )
                assert row is not None
                append = asyncio.create_task(
                    store.append_batch("session", first, [], writer, expected_count=0)
                )
                with pytest.raises(TimeoutError):
                    await asyncio.wait_for(asyncio.shield(append), 0.1)
                row.template_key = second.ref
        with pytest.raises(BatchConflict):
            await append
        selected = await store.get_session("session")
        assert selected is not None and selected.template_key == second.ref

        await store.append_batch("session", second, [], writer, expected_count=0)
        async with sessions() as lock_session:
            async with lock_session.begin():
                await lock_session.scalar(
                    select(WordTemplateSession.session_id)
                    .where(WordTemplateSession.session_id == "session")
                    .with_for_update()
                )
                undo = asyncio.create_task(
                    store.drop_last_batch("session", expected_count=1)
                )
                with pytest.raises(TimeoutError):
                    await asyncio.wait_for(asyncio.shield(undo), 0.1)
                lock_session.add(
                    WordTemplateBatch(
                        session_id="session",
                        seq=2,
                        operations_sha256=sha256(b"[]").hexdigest(),
                        author="model",
                    )
                )
        with pytest.raises(BatchConflict):
            await undo
        updated = await store.get_session("session")
        assert updated is not None and updated.batch_count == 2

        await store.select_base("images", first, writer, expected_count=0)
        image = await store.put_image(
            "images",
            filename="chart.png",
            content_type="image/png",
            sha256="b" * 64,
            content=b"png",
        )
        async with sessions() as lock_session:
            async with lock_session.begin():
                await lock_session.scalar(
                    select(WordTemplateSession.session_id)
                    .where(WordTemplateSession.session_id == "images")
                    .with_for_update()
                )
                remove_image = asyncio.create_task(
                    store.delete_image("images", image.image_id)
                )
                with pytest.raises(TimeoutError):
                    await asyncio.wait_for(asyncio.shield(remove_image), 0.1)
                operations = json.dumps(
                    [{"op": "write", "markdown": f"![Chart](img:{image.image_id})"}]
                ).encode()
                digest = sha256(operations).hexdigest()
                lock_session.add_all(
                    [
                        WordTemplateAsset(
                            session_id="images",
                            sha256=digest,
                            content=operations,
                            size=len(operations),
                            retained=True,
                        ),
                        WordTemplateBatch(
                            session_id="images",
                            seq=1,
                            operations_sha256=digest,
                            author="model",
                        ),
                    ]
                )
        with pytest.raises(AssetInUse):
            await remove_image
        assert (await store.get_image("images", image.image_id)) is not None

        # Older local uploads could exist before the Word session was claimed.
        async with sessions() as session, session.begin():
            session.add_all(
                [
                    WordTemplateAsset(
                        session_id="local", sha256="a" * 64, content=b"old", size=3
                    ),
                    WordTemplateImage(
                        session_id="local",
                        image_id="img7",
                        sha256="a" * 64,
                        filename="old.png",
                        content_type="image/png",
                        size=3,
                        created_at=datetime.now(UTC),
                    ),
                ]
            )
        await store.claim_session("local", "user")
        await store.append_batch(
            "local",
            first,
            [{"op": "write", "markdown": "![Old](img:img7)"}],
            writer,
            expected_count=0,
        )
        await store.drop_last_batch("local", expected_count=1)
        removed = await store.delete_image("local", "img7")
        assert removed

        async def upload_logo(writer_store: SqlWordTemplateStore) -> ImageInfo:
            return await writer_store.put_image(
                "local",
                filename="new.png",
                content_type="image/png",
                sha256="c" * 64,
                content=b"new",
            )

        first_upload, second_upload = await asyncio.gather(
            upload_logo(store),
            upload_logo(SqlWordTemplateStore(sessions)),
        )
        assert first_upload.image_id == second_upload.image_id == "img8"
        assert len(await store.list_images("local")) == 1
    finally:
        await engine.dispose()
        async with admin.begin() as connection:
            await connection.execute(text(f'DROP SCHEMA "{schema}" CASCADE'))
        await admin.dispose()
