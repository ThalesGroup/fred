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

import json
from datetime import datetime, timezone
from types import SimpleNamespace
from typing import cast

import httpx
import pytest
from control_plane_backend.models.session_metadata_models import SessionMetadataRow
from control_plane_backend.product import conversation_search
from control_plane_backend.product.dependencies import ProductServiceDependencies
from control_plane_backend.product.schemas import ConversationSearchRequest
from control_plane_backend.sessions.store import SessionMetadataStore
from fred_core.common import TeamId
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession


@pytest.mark.asyncio
async def test_search_pages_only_visible_owned_sessions_and_uses_their_runtime(
    control_plane_sql_engine: AsyncEngine, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(conversation_search, "CONVERSATION_SEARCH_BATCH", 2)
    recent = datetime(2026, 12, 9, tzinfo=timezone.utc)

    def metadata(session_id: str, **overrides) -> SessionMetadataRow:
        return SessionMetadataRow(
            **{
                "session_id": session_id,
                "team_id": "personal-alice",
                "user_id": "alice",
                "title": f"Title of {session_id}",
                "agent_instance_id": "agent",
                "agent_display_name": "Retained name",
                "source_runtime_id": "runtime",
                "created_at": recent,
                **overrides,
            }
        )

    rows = [
        metadata("visible-c"),
        metadata("visible-b"),
        metadata("visible-a"),
        metadata("wrong-scope", team_id="team-alpha"),
        metadata("wrong-owner", user_id="bob"),
        metadata("deleted", deleted_at=recent),
        metadata("retained", trace_retained_after_delete=True),
        metadata("erasing", trace_erasing=True),
        metadata("preparing", conversation_fork={"status": "preparing"}),
        metadata("failed", conversation_fork={"status": "failed"}),
    ]
    candidate_ids = [row.session_id for row in rows]
    async with AsyncSession(control_plane_sql_engine) as session:
        session.add_all(rows)
        await session.commit()

    owner_scope = TeamId("personal-alice")
    store = SessionMetadataStore(control_plane_sql_engine)
    requests: list[list[str]] = []

    async def runtime(req: httpx.Request) -> httpx.Response:
        assert req.headers["Authorization"] == "Bearer alice-token"
        assert (
            req.url.path
            == "/pod/agents/internal/teams/personal-alice/conversation-search"
        )
        body = json.loads(req.content)
        assert body["query"] == "needle"
        ids = body["session_ids"]
        requests.append(ids)
        return httpx.Response(
            200,
            json=[
                {
                    "session_id": session_id,
                    "role": "user",
                    "excerpt": "A needle",
                    **(
                        {
                            "message_rank": 0,
                            "message_timestamp": recent.isoformat(),
                            "matching_messages": 3,
                        }
                        if session_id != "visible-a"
                        else {}
                    ),
                }
                for session_id in reversed(ids)
            ],
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(runtime)) as client:
        deps = cast(
            ProductServiceDependencies,
            SimpleNamespace(
                configuration=SimpleNamespace(
                    platform=SimpleNamespace(
                        runtime_catalog_sources=[
                            SimpleNamespace(
                                runtime_id="runtime",
                                enabled=True,
                                base_url="http://runtime/pod",
                            ),
                        ]
                    )
                ),
                get_session_metadata_store=lambda: store,
                get_runtime_http_client=lambda: client,
            ),
        )

        async def search(request: ConversationSearchRequest):
            return await conversation_search.search_conversations(
                team_id=owner_scope,
                user_id="alice",
                authorization="Bearer alice-token",
                request=request,
                deps=deps,
            )

        page = await search(ConversationSearchRequest(query=" needle "))
        assert [item.session_id for item in page.results] == ["visible-c", "visible-b"]
        assert page.results[0].title == "Title of visible-c"
        assert page.results[0].agent_display_name == "Retained name"
        assert page.results[0].message_rank == 0
        assert page.results[0].message_timestamp == recent
        assert page.results[0].matching_messages == 3
        assert page.next_page is not None
        older = await search(
            ConversationSearchRequest(query="needle", before=page.next_page)
        )
        assert [item.session_id for item in older.results] == ["visible-a"]
        assert older.results[0].matching_messages is None
        assert older.next_page is None
        assert requests == [["visible-c", "visible-b"], ["visible-a"]]
        assert not page.history_unavailable

    assert set(
        await store.searchable_conversation_ids(owner_scope, "alice", candidate_ids)
    ) == {"visible-a", "visible-b", "visible-c"}
