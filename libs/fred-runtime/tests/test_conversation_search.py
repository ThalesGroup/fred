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
from fred_core.security.oidc import require_own_credential_or_service
from fred_core.security.structure import LOCAL_DEV_CLIENT_ID, SecurityConfiguration
from fred_core.sql.bounded_work import BoundedSqlWork
from fred_runtime.app.conversation_search import router
from fred_runtime.app.dependencies import get_pod_container


@pytest.mark.asyncio
@pytest.mark.parametrize("local_fork", [False, True])
async def test_runtime_search_rechecks_exact_candidate_ids_with_the_caller(
    local_fork: bool,
) -> None:
    caller_uid = "admin" if local_fork else "alice"
    session_id = "fork-886313e1-3b8a-5372-9b90-0c9aee199e5d" if local_fork else "owned"
    headers = {} if local_fork else {"Authorization": "Bearer alice-token"}
    history = Mock(spec=PostgresHistoryStore)
    history.search_conversations = AsyncMock(
        return_value=[
            ConversationSearchMatch(
                session_id=session_id,
                role=Role.user,
                excerpt="Found",
                message_rank=0,
                message_timestamp=datetime(2026, 12, 11, 9, 44, tzinfo=timezone.utc),
                matching_messages=2,
            ),
        ]
    )
    decision = httpx.Response(200, json=[session_id, "unrequested"])

    async def authorize(req: httpx.Request) -> httpx.Response:
        assert (
            req.url.path
            == "/control-plane/v1/internal/teams/team-a/searchable-conversations"
        )
        assert req.headers.get("Authorization") == headers.get("Authorization")
        assert json.loads(req.content) == [session_id, "another-user"]
        return decision

    app = FastAPI()
    app.include_router(router, prefix="/runtime")
    app.dependency_overrides[require_own_credential] = lambda: KeycloakUser(
        uid=caller_uid, username=caller_uid, email="alice@example.test", roles=[]
    )
    async with httpx.AsyncClient(transport=httpx.MockTransport(authorize)) as backplane:
        container = SimpleNamespace(
            configuration=SimpleNamespace(
                platform=SimpleNamespace(
                    control_plane_url="http://control/control-plane/v1"
                ),
                ai=SimpleNamespace(knowledge_flow_url="http://127.0.0.1:8111"),
                storage=SimpleNamespace(
                    postgres=SimpleNamespace(sqlite_path="history.db")
                ),
                security=SecurityConfiguration.model_validate(
                    {
                        "conversation_fork_client_id": LOCAL_DEV_CLIENT_ID,
                        "user": {
                            "enabled": False,
                            "realm_url": "http://localhost",
                            "client_id": "user",
                        },
                        "m2m": {
                            "enabled": False,
                            "realm_url": "http://localhost",
                            "client_id": "runtime",
                        },
                    }
                ),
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
                    headers=headers,
                    json={
                        "query": "keyword",
                        "session_ids": [session_id, "another-user"],
                    },
                )

            permitted = await search()
            assert permitted.status_code == 200
            assert permitted.json() == [
                {
                    "session_id": session_id,
                    "role": "user",
                    "excerpt": "Found",
                    "message_rank": 0,
                    "message_timestamp": "2026-12-11T09:44:00Z",
                    "matching_messages": 2,
                }
            ]
            history.search_conversations.assert_awaited_once_with(
                [session_id],
                "unknown" if local_fork else caller_uid,
                "team-a",
                "keyword",
                limit=None,
            )

            decision = httpx.Response(403)
            refused = await search()
            assert refused.status_code == 403
            history.search_conversations.assert_awaited_once()


@pytest.mark.asyncio
async def test_authorized_search_accepts_only_the_configured_workload() -> None:
    history = Mock(spec=PostgresHistoryStore)
    history.search_conversations = AsyncMock(return_value=[])
    backplane = Mock()
    container = SimpleNamespace(
        configuration=SimpleNamespace(
            ai=SimpleNamespace(knowledge_flow_url="http://knowledge-flow"),
            storage=SimpleNamespace(postgres=SimpleNamespace(sqlite_path=None)),
            security=SimpleNamespace(conversation_fork_client_id="control-plane"),
        ),
        get_control_plane_http_client=backplane,
        get_history_store=lambda: history,
        conversation_search_work=BoundedSqlWork(2, queued=4),
    )
    app = FastAPI()
    app.include_router(router)
    caller = KeycloakUser(
        uid="alice", username="alice", roles=[], client_id="control-plane"
    )
    app.dependency_overrides[require_own_credential_or_service] = lambda: caller
    app.dependency_overrides[get_pod_container] = lambda: container
    body = {
        "query": "keyword",
        "session_ids": ["s2", "s1"],
        "owner_user_id": "alice",
        "limit": 2,
    }
    path = "/agents/internal/teams/team-a/conversation-search/authorized"
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://runtime"
    ) as client:
        assert (await client.post(path, json=body)).status_code == 403
        caller = caller.model_copy(
            update={"service_account": True, "client_id": "another-service"}
        )
        assert (await client.post(path, json=body)).status_code == 403
        history.search_conversations.assert_not_awaited()

        caller = caller.model_copy(update={"client_id": "control-plane"})
        assert (await client.post(path, json=body)).status_code == 200
    history.search_conversations.assert_awaited_once_with(
        ["s2", "s1"], "alice", "team-a", "keyword", limit=2
    )
    backplane.assert_not_called()
