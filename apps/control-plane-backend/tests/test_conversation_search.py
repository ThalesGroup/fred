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
import json
from datetime import datetime, timezone
from types import SimpleNamespace
from typing import cast
from unittest.mock import AsyncMock

import httpx
import pytest
from control_plane_backend.app.container import ControlPlaneContainer
from control_plane_backend.models.session_metadata_models import SessionMetadataRow
from control_plane_backend.product import api, conversation_search
from control_plane_backend.product.dependencies import ProductServiceDependencies
from control_plane_backend.product.schemas import ConversationSearchRequest
from control_plane_backend.sessions.store import (
    ConversationSearchCandidate,
    SessionMetadataStore,
)
from fastapi import Request, Response
from fred_core import KeycloakUser
from fred_core.common import TeamId
from fred_core.security.fork_workload import ForkWorkload
from fred_core.sql.bounded_work import BoundedSqlWork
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


@pytest.mark.asyncio
@pytest.mark.parametrize("legacy_response", [404, 403])
async def test_group_crosses_empty_batches_and_resumes_after_the_last_displayed_match(
    control_plane_sql_engine: AsyncEngine,
    monkeypatch: pytest.MonkeyPatch,
    legacy_response: int,
) -> None:
    monkeypatch.setattr(conversation_search, "CONVERSATION_SEARCH_BATCH", 6)
    created_at = datetime(2026, 12, 9, tzinfo=timezone.utc)
    async with AsyncSession(control_plane_sql_engine) as session:
        session.add_all(
            [
                SessionMetadataRow(
                    session_id=f"s{index:02}",
                    created_at=created_at,
                    team_id="personal-alice",
                    user_id="alice",
                    agent_instance_id="agent",
                    source_runtime_id="modern" if index % 2 else "legacy",
                )
                for index in range(1, 21)
            ]
        )
        await session.commit()

    calls: list[tuple[str, bool, list[str]]] = []

    async def runtime(req: httpx.Request) -> httpx.Response:
        body = json.loads(req.content)
        ids = body["session_ids"]
        trusted = req.url.path.endswith("/authorized")
        calls.append((req.url.host, trusted, ids))
        if trusted:
            assert req.headers["Authorization"] == "Bearer workload"
            assert body["owner_user_id"] == "alice"
            assert 1 <= body["limit"] <= 5
            if req.url.host == "legacy":
                return httpx.Response(legacy_response)
        else:
            assert req.url.host == "legacy"
            assert req.headers["Authorization"] == "Bearer alice-token"
        return httpx.Response(
            200,
            json=[
                {
                    "session_id": session_id,
                    "role": "user",
                    "excerpt": "needle",
                    "matching_messages": 1,
                }
                for session_id in reversed(ids)
                if session_id <= "s14"
            ],
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(runtime)) as client:
        deps = cast(
            ProductServiceDependencies,
            SimpleNamespace(
                configuration=SimpleNamespace(
                    security=SimpleNamespace(m2m=SimpleNamespace(enabled=True)),
                    platform=SimpleNamespace(
                        runtime_catalog_sources=[
                            SimpleNamespace(
                                runtime_id=name,
                                enabled=True,
                                base_url=f"http://{name}",
                                preparation_client_id=None,
                            )
                            for name in ("modern", "legacy")
                        ]
                    ),
                ),
                fork_workload=ForkWorkload("control-plane"),
                get_service_bearer=AsyncMock(return_value="Bearer workload"),
                get_session_metadata_store=lambda: SessionMetadataStore(
                    control_plane_sql_engine
                ),
                get_runtime_http_client=lambda: client,
            ),
        )

        async def search(before=None):
            return await conversation_search.search_conversations(
                team_id=TeamId("personal-alice"),
                user_id="alice",
                authorization="Bearer alice-token",
                request=ConversationSearchRequest(
                    query="needle", before=before, limit=5
                ),
                deps=deps,
            )

        first = await search()
        assert [item.session_id for item in first.results] == [
            "s14",
            "s13",
            "s12",
            "s11",
            "s10",
        ]
        assert first.next_page is not None and first.next_page.session_id == "s10"
        assert [call[1] for call in calls if call[0] == "legacy"] == [
            True,
            False,
            False,
        ]

        second = await search(first.next_page)
        assert [item.session_id for item in second.results] == [
            "s09",
            "s08",
            "s07",
            "s06",
            "s05",
        ]
        assert second.next_page is not None
        last = await search(second.next_page)
        assert [item.session_id for item in last.results] == [
            "s04",
            "s03",
            "s02",
            "s01",
        ]
        assert last.next_page is None
        assert not any(
            group.history_unavailable or group.timed_out
            for group in (first, second, last)
        )


@pytest.mark.asyncio
@pytest.mark.parametrize("slow_cleanup", [False, True])
async def test_group_timeout_returns_completed_matches_and_their_resume_cursor(
    monkeypatch: pytest.MonkeyPatch,
    slow_cleanup: bool,
) -> None:
    monkeypatch.setattr(conversation_search, "CONVERSATION_SEARCH_BATCH", 1)
    monkeypatch.setattr(api, "SEARCH_TIMEOUT_SECONDS", 0.3)
    monkeypatch.setattr(
        api, "require_team_access", AsyncMock(return_value=TeamId("personal-alice"))
    )
    created_at = datetime(2026, 12, 9, tzinfo=timezone.utc)
    cleanup_started = asyncio.Event()
    finish_cleanup = asyncio.Event()
    work = BoundedSqlWork(1, queued=0)
    candidates = [
        ConversationSearchCandidate(
            session_id, None, "agent", None, "runtime", created_at
        )
        for session_id in ("s2", "s1")
    ]

    async def page(_team_id, _owner, *, limit, before):
        if before is None:
            return candidates
        try:
            await asyncio.Event().wait()
        finally:
            cleanup_started.set()
            if slow_cleanup:
                await finish_cleanup.wait()
        raise AssertionError("the deadline must stop the scan")

    async def runtime(req: httpx.Request) -> httpx.Response:
        assert json.loads(req.content)["session_ids"] == ["s2"]
        return httpx.Response(
            200, json=[{"session_id": "s2", "role": "user", "excerpt": "needle"}]
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(runtime)) as client:
        deps = cast(
            ProductServiceDependencies,
            SimpleNamespace(
                team_dependencies=object(),
                configuration=SimpleNamespace(
                    security=SimpleNamespace(m2m=SimpleNamespace(enabled=False)),
                    platform=SimpleNamespace(
                        runtime_catalog_sources=[
                            SimpleNamespace(
                                runtime_id="runtime",
                                enabled=True,
                                base_url="http://runtime",
                            ),
                        ]
                    ),
                ),
                fork_workload=ForkWorkload(),
                get_session_metadata_store=lambda: SimpleNamespace(
                    conversation_search_page=page
                ),
                get_runtime_http_client=lambda: client,
            ),
        )
        result = await api.post_team_conversation_search(
            team_id=TeamId("personal-alice"),
            search=ConversationSearchRequest(query="needle", limit=5),
            deps=deps,
            request=cast(
                Request,
                SimpleNamespace(
                    headers={}, is_disconnected=AsyncMock(return_value=False)
                ),
            ),
            response=Response(),
            container=cast(
                ControlPlaneContainer,
                SimpleNamespace(conversation_search_work=work),
            ),
            user=KeycloakUser(uid="alice", username="alice", roles=[]),
        )
        try:
            await asyncio.wait_for(cleanup_started.wait(), timeout=1)
            if slow_cleanup:
                with pytest.raises(TimeoutError, match="saturated"):
                    await work.run(AsyncMock(return_value=None), timeout=1)
        finally:
            finish_cleanup.set()
    assert result.timed_out
    assert [match.session_id for match in result.results] == ["s2"]
    assert result.next_page is not None and result.next_page.session_id == "s2"
