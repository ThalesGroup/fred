"""An anchored reply is private, immutable, and owned by its history row."""

from uuid import uuid4

import pytest
from fred_core.history.history_models import SessionHistoryRow
from fred_core.history.history_schema import make_assistant_final, make_user_text
from fred_core.history.postgres_history_store import (
    HistoryForkAnchor,
    PostgresHistoryStore,
    create_history_schema,
)
from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import create_async_engine


@pytest.mark.asyncio
async def test_reply_anchor_survives_retries_generic_save_and_later_turns(tmp_path):
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'history.sqlite'}")
    await create_history_schema(engine)
    store = PostgresHistoryStore(engine)
    reply = make_assistant_final("s", "e", 1, "original")
    private_marker = str(uuid4())
    anchor = HistoryForkAnchor(
        "s", "cp", {"reasoning": False, "access_token": private_marker}
    )
    try:
        await store.save(
            "s", [reply], "u", agent_instance_id="agent", fork_anchor=anchor
        )
        changed = make_assistant_final("s", "different-exchange", 1, "replacement")
        await store.save(
            "s",
            [changed],
            "u",
            agent_instance_id="agent",
            fork_anchor=HistoryForkAnchor("s", "wrong", {}),
        )
        await store.save("s", [changed], "u")
        await store.save(
            "s",
            [make_assistant_final("s", "next", 2, "later")],
            "u",
            agent_instance_id="agent",
            fork_anchor=HistoryForkAnchor("s", "next-cp", {}),
        )
        async with engine.connect() as conn:
            row = (
                (
                    await conn.execute(
                        select(SessionHistoryRow.__table__).where(
                            SessionHistoryRow.rank == 1
                        )
                    )
                )
                .mappings()
                .one()
            )
        assert row["fork_checkpoint_id"] == "cp"
        assert row["exchange_id"] == "e"
        messages = await store.get("s", "u")
        assert messages[0].parts[0].model_dump()["text"] == "original"
        assert "fork_checkpoint" not in messages[0].model_dump_json()
        assert messages[0].metadata.forkable
        assert messages[0].metadata.fork_settings is not None
        assert messages[0].metadata.fork_settings.reasoning is False
        assert private_marker not in messages[0].model_dump_json()
        # PostgreSQL's FK uses SET NULL: losing state preserves text and settings.
        async with engine.begin() as conn:
            await conn.execute(
                update(SessionHistoryRow)
                .where(SessionHistoryRow.rank == 1)
                .values(
                    fork_checkpoint_thread_id=None,
                    fork_checkpoint_ns=None,
                    fork_checkpoint_id=None,
                )
            )
        await store.save("s", [changed], "u")
        assert not (await store.get("s", "u"))[0].metadata.forkable
        assert (await store.get("s", "u"))[0].parts[0].model_dump()[
            "text"
        ] == "original"
        await store.delete_session("s", "u")
        assert await store.get("s", "u") == []
    finally:
        await engine.dispose()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "values",
    [
        {"fork_checkpoint_id": "cp"},
        {
            "fork_checkpoint_thread_id": "other",
            "fork_checkpoint_ns": "",
            "fork_checkpoint_id": "cp",
            "fork_settings_json": {},
        },
        {
            "fork_checkpoint_thread_id": "s",
            "fork_checkpoint_ns": "child",
            "fork_checkpoint_id": "cp",
            "fork_settings_json": {},
        },
        {
            "fork_checkpoint_thread_id": "s",
            "fork_checkpoint_ns": "",
            "fork_checkpoint_id": "",
            "fork_settings_json": {},
        },
    ],
)
async def test_sql_rejects_partial_foreign_or_nonroot_anchors(tmp_path, values):
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'history.sqlite'}")
    await create_history_schema(engine)
    store = PostgresHistoryStore(engine)
    try:
        unanchored = make_assistant_final("s", "e", 1, "answer")
        unanchored.metadata.forkable = True
        await store.save(
            "s",
            [unanchored],
            "u",
            agent_instance_id="agent",
        )
        assert not (await store.get("s", "u"))[0].metadata.forkable
        with pytest.raises(IntegrityError):
            async with engine.begin() as conn:
                await conn.execute(update(SessionHistoryRow).values(**values))
        with pytest.raises(ValueError, match="successful final"):
            await store.save(
                "s",
                [make_user_text("s", "e", 2, "question")],
                "u",
                fork_anchor=HistoryForkAnchor("s", "cp", {}),
            )
    finally:
        await engine.dispose()
