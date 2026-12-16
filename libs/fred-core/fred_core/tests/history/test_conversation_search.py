# Copyright Thales 2026
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

import asyncio
import os
from datetime import datetime, timezone
from uuid import uuid4

import pytest
import pytest_asyncio
from fred_core.history import postgres_history_store
from fred_core.history.conversation_search import ConversationSearchMatch
from fred_core.history.history_models import SessionHistoryRow
from fred_core.history.postgres_history_store import (
    PostgresHistoryStore,
    create_history_schema,
)
from pydantic import ValidationError
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, create_async_engine


@pytest_asyncio.fixture(params=["sqlite", "postgres"])
async def engine(request):
    if request.param == "sqlite":
        engine = create_async_engine("sqlite+aiosqlite://")
        try:
            yield engine
        finally:
            await engine.dispose()
        return
    url = os.environ.get("FRED_TEST_POSTGRES_URL")
    if not url:
        pytest.skip("FRED_TEST_POSTGRES_URL must name an isolated local database")
    schema = f"search_{uuid4().hex}"
    admin = create_async_engine(url)
    async with admin.begin() as connection:
        await connection.execute(text(f'CREATE SCHEMA "{schema}"'))
    engine = create_async_engine(
        url, connect_args={"server_settings": {"search_path": schema}}
    )
    try:
        yield engine
    finally:
        await engine.dispose()
        async with admin.begin() as connection:
            await connection.execute(text(f'DROP SCHEMA "{schema}" CASCADE'))
        await admin.dispose()


@pytest.mark.asyncio
async def test_search_reads_only_visible_message_parts_from_the_requested_scope(
    engine: AsyncEngine,
) -> None:
    await create_history_schema(engine)

    timestamp = datetime(2026, 12, 11, 9, 44, tzinfo=timezone.utc)

    def row(
        session_id: str,
        role: str,
        channel: str,
        parts: list[dict],
        *,
        owner: str = "alice",
        space: str | None = "personal-alice",
        rank: int = 0,
        delivery: str | None = None,
        command: dict[str, str] | None = None,
    ) -> SessionHistoryRow:
        return SessionHistoryRow(
            session_id=session_id,
            user_id=owner,
            space_id=space,
            rank=rank,
            role=role,
            channel=channel,
            timestamp=timestamp,
            parts_json=parts,
            metadata_json={"command": command, "text": "needle"},
            delivery_state=delivery,
        )

    text = [{"type": "text", "text": "needle"}]
    excluded_channels = [
        ("reasoning", "assistant", "thought"),
        ("plan", "assistant", "plan"),
        ("tool-call", "assistant", "tool_call"),
        ("tool-result", "tool", "tool_result"),
        ("system", "system", "final"),
    ]
    rows = [
        row(
            "question",
            "user",
            "final",
            [{"type": "text", "text": "The NeedLE is here."}],
        ),
        row("answer", "assistant", "final", [{"type": "code", "code": "old needle"}]),
        row(
            "answer",
            "assistant",
            "final",
            [
                {
                    "type": "text",
                    "text": "Earlier text " * 40
                    + "needle served by a reply"
                    + " Later words " * 40,
                },
                {
                    "type": "text",
                    "text": "needle in a second part of the same reply",
                },
            ],
            rank=1,
        ),
        row("unbound", "user", "final", text, space=None),
        row(
            "human-reply",
            "user",
            "hitl_response",
            [{"type": "hitl_response", "text": "needle"}],
        ),
        row(
            "human-choice",
            "user",
            "hitl_response",
            [{"type": "hitl_response", "label": "needle"}],
        ),
        row(
            "skipped-answer",
            "user",
            "hitl_response",
            [{"type": "hitl_response", "text": "needle", "skipped": True}],
        ),
        row(
            "tool-question",
            "assistant",
            "hitl_request",
            [{"type": "hitl_request", "question": "needle"}],
        ),
        row("pending", "user", "final", text, delivery="pending"),
        row("other-user", "user", "final", text, owner="bob"),
        row("other-space", "user", "final", text, space="space-elsewhere"),
        row("not-requested", "user", "final", text),
        row("metadata", "assistant", "final", []),
        row("mixed", "assistant", "final", [{"type": "tool_call", "text": "needle"}]),
        row(
            "malformed",
            "assistant",
            "final",
            [{"type": "text", "text": {"nested": "needle"}}],
        ),
        row("literal", "user", "final", [{"type": "text", "text": "script_%"}]),
        row(
            "accented",
            "user",
            "final",
            [{"type": "text", "text": "Échéance vendredi"}],
        ),
        row(
            "command-draft",
            "user",
            "final",
            [{"type": "text", "text": "Only in the prompt: needle\n\nthe report"}],
            command={"command": "summary", "draft_text": "/summary the report"},
        ),
        row(
            "legacy-command",
            "user",
            "final",
            [
                {
                    "type": "text",
                    "text": "Only in the prompt: needle\n\nfocus on risks",
                }
            ],
            command={"command": "summary", "appended_text": " focus on risks "},
        ),
        row(
            "command-empty-draft",
            "user",
            "final",
            [{"type": "text", "text": "Only in the prompt: needle"}],
            command={"command": "summary", "draft_text": ""},
        ),
        *(
            row(session_id, role, channel, text)
            for session_id, role, channel in excluded_channels
        ),
    ]
    candidate_ids = [
        row.session_id for row in rows if row.session_id != "not-requested"
    ]
    async with AsyncSession(engine) as session:
        session.add_all(rows)
        await session.commit()

    store = PostgresHistoryStore(engine)
    matches = await store.search_conversations(
        candidate_ids,
        "alice",
        "personal-alice",
        "needle",
    )
    result = {match.session_id: match for match in matches}
    assert set(result) == {"question", "answer", "human-reply"}
    assert result["question"].role == "user"
    assert result["question"].message_rank == 0
    assert result["question"].matching_messages == 1
    assert result["answer"].role == "assistant"
    assert result["answer"].message_rank == 1
    assert result["answer"].message_timestamp == timestamp
    assert result["answer"].matching_messages == 2
    assert len(result["answer"].excerpt) <= 286
    assert result["answer"].excerpt.startswith("...")
    assert "needle served by a reply" in result["answer"].excerpt
    assert result["answer"].excerpt.endswith("...")

    limited = await store.search_conversations(
        ["pending", "answer", "question"],
        "alice",
        "personal-alice",
        "needle",
        limit=1,
    )
    assert [(match.session_id, match.matching_messages) for match in limited] == [
        ("answer", 2)
    ]

    literal = await store.search_conversations(
        ["literal", "question"], "alice", "personal-alice", "_%"
    )
    assert [match.session_id for match in literal] == ["literal"]
    accented = await store.search_conversations(
        ["accented"], "alice", "personal-alice", "échéance"
    )
    assert [match.excerpt for match in accented] == ["Échéance vendredi"]

    commands = await store.search_conversations(
        candidate_ids, "alice", "personal-alice", "/summary"
    )
    assert {match.session_id: match.excerpt for match in commands} == {
        "command-draft": "/summary the report",
        "legacy-command": "/summary focus on risks",
        "command-empty-draft": "/summary",
    }


@pytest.mark.asyncio
async def test_search_keeps_old_matches_and_scans_full_visible_text(
    engine: AsyncEngine,
) -> None:
    await create_history_schema(engine)
    async with AsyncSession(engine) as session:
        session.add_all(
            SessionHistoryRow(
                session_id="long",
                user_id="alice",
                space_id="space",
                rank=rank,
                role="user",
                channel="final",
                timestamp=datetime.now(timezone.utc),
                parts_json=[
                    {
                        "type": "text",
                        "text": "x" * 100_000 + " fin ÉCHÉANCE"
                        if rank == 0
                        else "unrelated",
                    }
                ],
                metadata_json={},
            )
            for rank in range(260)
        )
        await session.commit()
    matches = await PostgresHistoryStore(engine).search_conversations(
        ["long"], "alice", "space", "échéance"
    )
    assert len(matches) == 1
    assert matches[0].message_rank == 0
    assert matches[0].matching_messages == 1
    assert matches[0].excerpt.endswith("fin ÉCHÉANCE")
    assert len(matches[0].excerpt) <= 286


@pytest.mark.asyncio
async def test_search_preserves_dollar_drafts_and_treats_sql_syntax_literally(
    engine: AsyncEngine,
) -> None:
    await create_history_schema(engine)
    async with AsyncSession(engine) as session:
        for session_id, visible in (
            ("command", "$summary rapport"),
            ("literal", "' OR 1=1 --"),
        ):
            session.add(
                SessionHistoryRow(
                    session_id=session_id,
                    user_id="alice",
                    space_id="space",
                    rank=0,
                    role="user",
                    channel="final",
                    timestamp=datetime.now(timezone.utc),
                    parts_json=[
                        {
                            "type": "text",
                            "text": "expanded secret"
                            if session_id == "command"
                            else visible,
                        }
                    ],
                    metadata_json={
                        "command": {"command": "summary", "draft_text": visible}
                    }
                    if session_id == "command"
                    else {},
                )
            )
        await session.commit()
    store = PostgresHistoryStore(engine)
    assert [
        m.excerpt
        for m in await store.search_conversations(
            ["command", "literal"], "alice", "space", "$summary"
        )
    ] == ["$summary rapport"]
    assert [
        m.session_id
        for m in await store.search_conversations(
            ["command", "literal"], "alice", "space", "' OR 1=1 --"
        )
    ] == ["literal"]
    assert not await store.search_conversations(
        ["command", "literal"], "alice", "space", "secret"
    )
    assert not await store.search_conversations(
        ["command' OR 1=1 --"], "alice", "space", "rapport"
    )
    assert not await store.search_conversations(
        ["command"], "alice' OR 1=1 --", "space", "rapport"
    )
    assert not await store.search_conversations(
        ["command"], "alice", "space' OR 1=1 --", "rapport"
    )


@pytest.mark.asyncio
async def test_search_bounds_running_and_queued_sql(monkeypatch, engine):
    await create_history_schema(engine)
    store = PostgresHistoryStore(engine)
    entered = asyncio.Event()
    release = asyncio.Event()
    running = 0
    select_matches = postgres_history_store.select_message_matches

    async def hold(*args, **kwargs):
        nonlocal running
        running += 1
        if running == 2:
            entered.set()
        await release.wait()
        return await select_matches(*args, **kwargs)

    monkeypatch.setattr(postgres_history_store, "select_message_matches", hold)
    tasks = [
        asyncio.create_task(
            store.search_conversations(["s"], "alice", "space", "query")
        )
        for _ in range(10)
    ]
    try:
        await asyncio.wait_for(entered.wait(), 1)
        with pytest.raises(TimeoutError):
            await store.search_conversations(["s"], "alice", "space", "query")
        queued = await asyncio.gather(*tasks[2:], return_exceptions=True)
        assert all(isinstance(result, TimeoutError) for result in queued)
        assert running == 2
        release.set()
        assert await asyncio.gather(*tasks[:2]) == [[], []]
    finally:
        release.set()
        await asyncio.gather(*tasks, return_exceptions=True)


@pytest.mark.asyncio
async def test_cancelled_search_keeps_its_slot_until_driver_cleanup(
    monkeypatch, engine
):
    store = PostgresHistoryStore(engine)
    entered = asyncio.Event()
    cleaning = asyncio.Event()
    release = asyncio.Event()

    async def hold(*args, **kwargs):
        entered.set()
        try:
            await asyncio.Event().wait()
        finally:
            cleaning.set()
            await release.wait()
        return []

    monkeypatch.setattr(postgres_history_store, "select_message_matches", hold)
    task = asyncio.create_task(
        store.search_conversations(["s"], "alice", "space", "query")
    )
    try:
        await asyncio.wait_for(entered.wait(), 1)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        await asyncio.wait_for(cleaning.wait(), 1)
        # The request is gone, but the existing BoundedSqlWork retains the SQL
        # worker and its slot until the driver releases the physical connection.
        assert len(store._search_sql._tasks) == 1
        assert store._search_sql._slots._value == 1
    finally:
        release.set()
        await asyncio.gather(*store._search_sql._tasks, return_exceptions=True)
    assert not store._search_sql._tasks


@pytest.mark.parametrize(
    "field", ["message_rank", "message_timestamp", "matching_messages"]
)
@pytest.mark.parametrize("missing", [True, False])
def test_match_requires_exact_navigation_and_count(field, missing):
    payload = {
        "session_id": "s",
        "role": "user",
        "excerpt": "visible",
        "message_rank": 0,
        "message_timestamp": datetime.now(timezone.utc),
        "matching_messages": 1,
    }
    if missing:
        del payload[field]
    else:
        payload[field] = None
    with pytest.raises(ValidationError):
        ConversationSearchMatch.model_validate(payload)


@pytest.mark.parametrize(
    "field,value", [("message_rank", -1), ("matching_messages", 0)]
)
def test_match_rejects_pending_rank_or_empty_count(field, value):
    payload = {
        "session_id": "s",
        "role": "user",
        "excerpt": "visible",
        "message_rank": 0,
        "message_timestamp": datetime.now(timezone.utc),
        "matching_messages": 1,
        field: value,
    }
    with pytest.raises(ValidationError):
        ConversationSearchMatch.model_validate(payload)
