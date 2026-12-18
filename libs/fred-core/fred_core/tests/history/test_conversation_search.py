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

from datetime import datetime, timezone

import pytest
from fred_core.history.history_models import SessionHistoryRow
from fred_core.history.conversation_search import ASSISTANT_PROGRESS_THOUGHT_TITLE
from fred_core.history.postgres_history_store import (
    PostgresHistoryStore,
    create_history_schema,
)
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine


@pytest.mark.asyncio
async def test_search_reads_only_visible_message_parts_from_the_requested_scope() -> (
    None
):
    engine = create_async_engine("sqlite+aiosqlite://")
    try:
        await create_history_schema(engine)

        timestamp = datetime(2026, 12, 11, 9, 44, tzinfo=timezone.utc)

        def row(
            session_id: str,
            role: str,
            channel: str,
            parts: list[dict],
            *,
            owner: str = "alice",
            team: str | None = "personal-alice",
            rank: int = 0,
            delivery: str | None = None,
            command: dict[str, str] | None = None,
            extras: dict[str, str] | None = None,
        ) -> SessionHistoryRow:
            return SessionHistoryRow(
                session_id=session_id,
                user_id=owner,
                team_id=team,
                rank=rank,
                role=role,
                channel=channel,
                timestamp=timestamp,
                parts_json=parts,
                metadata_json={"command": command, "text": "needle", "extras": extras},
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
            row(
                "answer", "assistant", "final", [{"type": "code", "code": "old needle"}]
            ),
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
            row("legacy", "user", "final", text, team=None),
            row(
                "progress",
                "assistant",
                "thought",
                [
                    {
                        "type": "text",
                        "text": "I found the needle. I will check the result.",
                    }
                ],
                rank=1,
                extras={
                    "title": ASSISTANT_PROGRESS_THOUGHT_TITLE,
                    "source": "model_native",
                    "phase": "planning",
                },
            ),
            row(
                "progress",
                "assistant",
                "thought",
                text,
                rank=2,
                extras={
                    "title": "Model reasoning",
                    "source": "model_native",
                    "phase": "planning",
                },
            ),
            row(
                "authored-same-title",
                "assistant",
                "thought",
                text,
                extras={
                    "title": ASSISTANT_PROGRESS_THOUGHT_TITLE,
                    "source": "authored",
                    "phase": "planning",
                },
            ),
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
            row("other-team", "user", "final", text, team="team-elsewhere"),
            row("not-requested", "user", "final", text),
            row("metadata", "assistant", "final", []),
            row(
                "mixed", "assistant", "final", [{"type": "tool_call", "text": "needle"}]
            ),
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
        assert set(result) == {
            "question",
            "answer",
            "legacy",
            "human-reply",
            "progress",
        }
        assert result["progress"].role == "assistant"
        assert result["progress"].message_rank == 1
        assert result["progress"].matching_messages == 1
        assert (
            result["progress"].excerpt == "I found the needle. I will check the result."
        )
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
    finally:
        await engine.dispose()
