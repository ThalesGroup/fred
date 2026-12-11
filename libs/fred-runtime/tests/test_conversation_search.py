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
from unittest.mock import AsyncMock, Mock

import httpx
import pytest
from fastapi import FastAPI
from fred_core import KeycloakUser, require_own_credential
from fred_core.history.conversation_search import ConversationSearchMatch
from fred_core.history.history_schema import Role
from fred_core.history.postgres_history_store import PostgresHistoryStore
from fred_core.sql.bounded_work import BoundedSqlWork
from fred_runtime.app.conversation_search import router
from fred_runtime.app.dependencies import get_pod_container


@pytest.mark.asyncio
async def test_runtime_search_rechecks_exact_candidate_ids_with_the_caller() -> None:
    history = Mock(spec=PostgresHistoryStore)
    history.search_conversations = AsyncMock(
        return_value=[
            ConversationSearchMatch(
                session_id="owned",
                role=Role.user,
                excerpt="Found",
                message_rank=0,
                message_timestamp=datetime(2026, 12, 11, 9, 44, tzinfo=timezone.utc),
                matching_messages=2,
            ),
        ]
    )
    decision = httpx.Response(200, json=["owned", "unrequested"])

    async def authorize(req: httpx.Request) -> httpx.Response:
        assert (
            req.url.path
            == "/control-plane/v1/internal/teams/team-a/searchable-conversations"
        )
        assert req.headers["Authorization"] == "Bearer alice-token"
        assert json.loads(req.content) == ["owned", "another-user"]
        return decision

    app = FastAPI()
    app.include_router(router, prefix="/runtime")
    app.dependency_overrides[require_own_credential] = lambda: KeycloakUser(
        uid="alice", username="alice", email="alice@example.test", roles=[]
    )
    async with httpx.AsyncClient(transport=httpx.MockTransport(authorize)) as backplane:
        container = SimpleNamespace(
            configuration=SimpleNamespace(
                platform=SimpleNamespace(
                    control_plane_url="http://control/control-plane/v1"
                )
            ),
            get_control_plane_http_client=lambda: backplane,
            get_history_store=lambda: history,
            conversation_search_work=BoundedSqlWork(2, queued=4),
        )
        app.dependency_overrides[get_pod_container] = lambda: container
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://runtime"
        ) as client:

            async def search() -> httpx.Response:
                return await client.post(
                    "/runtime/agents/internal/teams/team-a/conversation-search",
                    headers={"Authorization": "Bearer alice-token"},
                    json={"query": "keyword", "session_ids": ["owned", "another-user"]},
                )

            permitted = await search()
            assert permitted.status_code == 200
            assert permitted.json() == [
                {
                    "session_id": "owned",
                    "role": "user",
                    "excerpt": "Found",
                    "message_rank": 0,
                    "message_timestamp": "2026-12-11T09:44:00Z",
                    "matching_messages": 2,
                }
            ]
            history.search_conversations.assert_awaited_once_with(
                ["owned"], "alice", "team-a", "keyword"
            )

            decision = httpx.Response(403)
            refused = await search()
            assert refused.status_code == 403
            history.search_conversations.assert_awaited_once()
