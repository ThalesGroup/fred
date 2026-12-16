# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Search with real SQL history/provenance and the current CP HTTP boundary."""

from dataclasses import dataclass
from datetime import datetime, timezone
from unittest.mock import AsyncMock

import httpx
import pytest
import pytest_asyncio
from fastapi import FastAPI
from fred_core.history.history_models import SessionHistoryRow
from fred_core.history.postgres_history_store import (
    PostgresHistoryStore,
    create_history_schema,
)
from fred_core.security.delegation import AssertedUser
from fred_core.security.structure import KeycloakUser
from fred_runtime.app import conversation_search, history_access
from fred_runtime.app.security import current_user
from fred_runtime.runtime_context import RuntimeConfig, RuntimeContext
from fred_runtime.runtime_support.sql_checkpointer import FredSqlCheckpointer
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

SPACE = "11111111-1111-4111-8111-111111111111"
OTHER_SPACE = "99999999-9999-4999-8999-999999999999"
BINDING = {
    "subject_id": "alice",
    "space_id": SPACE,
    "instance_id": "22222222-2222-4222-8222-222222222222",
    "template_id": "33333333-3333-4333-8333-333333333333",
    "runtime_id": "pod",
}
PATH = f"/agents/spaces/{SPACE}/sessions/search"


@dataclass
class _Case:
    client: httpx.AsyncClient
    app: FastAPI
    store: PostgresHistoryStore
    checkpointer: FredSqlCheckpointer
    calls: list[httpx.Request]
    status: int = 200
    metadata_patch: dict | None = None


@pytest_asyncio.fixture
async def case(monkeypatch, tmp_path):
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'history.sqlite'}")
    try:
        await create_history_schema(engine)
        store = PostgresHistoryStore(engine)
        checkpointer = FredSqlCheckpointer(engine)
        cases = {
            "owned": BINDING,
            "foreign": {**BINDING, "subject_id": "bob"},
            "other-space": {**BINDING, "space_id": OTHER_SPACE},
            "other-runtime": {**BINDING, "runtime_id": "elsewhere"},
            "unbound": None,
        }
        for session_id, binding in cases.items():
            if binding:
                assert await checkpointer.abind_conversation(
                    session_id, binding, allow_create=True
                )
        async with AsyncSession(engine) as session:
            for session_id, binding in cases.items():
                scope = binding or BINDING
                session.add(
                    SessionHistoryRow(
                        session_id=session_id,
                        user_id=scope["subject_id"],
                        space_id=scope["space_id"],
                        rank=0,
                        role="user",
                        channel="final",
                        timestamp=datetime.now(timezone.utc),
                        parts_json=[{"type": "text", "text": "visible needle"}],
                        metadata_json={},
                    )
                )
            await session.commit()
        calls = []

        def respond(request):
            calls.append(request)
            session_id = request.url.path.rsplit("/", 1)[-1]
            binding = cases.get(session_id) or BINDING
            metadata = {
                "session_id": session_id,
                "space_id": binding["space_id"],
                "agent_instance_id": binding["instance_id"],
                "template_id": binding["template_id"],
                "runtime_id": binding["runtime_id"],
                **(value.metadata_patch or {}),
            }
            return httpx.Response(value.status, json=metadata)

        async with httpx.AsyncClient(
            transport=httpx.MockTransport(respond),
            auth=httpx.BasicAuth("must-not", "replace-person"),
        ) as authority:
            context = RuntimeContext(
                RuntimeConfig(
                    knowledge_flow_url="https://unused.invalid",
                    service_name="pod",
                    control_plane_url="https://cp.invalid/api",
                    control_plane_http_client=authority,
                    history_store=store,
                    checkpointer=checkpointer,
                )
            )
            monkeypatch.setattr(history_access, "get_runtime_context", lambda: context)
            monkeypatch.setattr(
                conversation_search, "get_runtime_context", lambda: context
            )
            app = FastAPI()
            app.include_router(conversation_search.router)
            app.dependency_overrides[current_user] = lambda: KeycloakUser(
                uid="alice", username="alice", roles=[]
            )
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app, raise_app_exceptions=False),
                base_url="https://pod.invalid",
                headers={"Authorization": "Bearer synthetic-person"},
            ) as client:
                value = _Case(client, app, store, checkpointer, calls)
                yield value
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_search_requires_persisted_owner_runtime_space_and_cp_read(case):
    response = await case.client.post(
        PATH,
        json={
            "query": " needle ",
            "session_ids": [
                "foreign",
                "other-space",
                "other-runtime",
                "unbound",
                "owned",
                "owned",
                "../../escape",
            ],
        },
    )
    assert response.status_code == 200
    assert response.headers["Cache-Control"] == "no-store"
    matches = response.json()
    assert len(matches) == 1
    assert matches[0]["session_id"] == "owned"
    assert matches[0]["excerpt"] == "visible needle"
    assert matches[0]["matching_messages"] == 1
    assert matches[0]["message_rank"] == 0
    assert matches[0]["message_timestamp"].endswith("Z")
    assert len(case.calls) == 2  # other-space is readable but SQL rejects its placement
    assert {request.headers["Authorization"] for request in case.calls} == {
        "Bearer synthetic-person"
    }
    assert all(not request.url.query for request in case.calls)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "status,expected",
    [(401, 401), (403, 200), (404, 200), (409, 200), (500, 503), (302, 503)],
)
async def test_fresh_cp_refusals_and_failures_are_never_matches(case, status, expected):
    case.status = status
    response = await case.client.post(
        PATH, json={"query": "needle", "session_ids": ["owned"]}
    )
    assert response.status_code == expected
    assert response.headers["Cache-Control"] == "no-store"
    assert "visible needle" not in response.text
    if expected == 200:
        assert response.json() == []


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "patch",
    [
        {"fork": {"state": "preparing"}},
        {"runtime_id": "elsewhere"},
        {"space_id": OTHER_SPACE},
        {"agent_instance_id": OTHER_SPACE},
        {"template_id": OTHER_SPACE},
    ],
)
async def test_cp_binding_mismatch_and_unready_fork_are_hidden(case, patch):
    case.metadata_patch = patch
    response = await case.client.post(
        PATH, json={"query": "needle", "session_ids": ["owned"]}
    )
    assert response.status_code == 200
    assert response.json() == []


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "caller",
    [
        KeycloakUser(uid="service", username="service", roles=[], service_account=True),
        AssertedUser(uid="alice", client_id="workload", run_id="run", agent_id="agent"),
    ],
)
async def test_workload_or_delegated_person_cannot_search(case, caller):
    case.app.dependency_overrides[current_user] = lambda: caller
    response = await case.client.post(
        PATH, json={"query": "needle", "session_ids": ["owned"]}
    )
    assert response.status_code == 403
    assert response.headers["Cache-Control"] == "no-store"
    assert not case.calls


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "body",
    [
        {"query": " x ", "session_ids": ["owned"]},
        {"query": "x" * 201, "session_ids": ["owned"]},
        {"query": "needle", "session_ids": []},
        {"query": "needle", "session_ids": ["owned"] * 51},
        {"query": "needle", "session_ids": ["owned"], "limit": 0},
        {"query": "needle", "session_ids": ["owned"], "limit": 6},
    ],
)
async def test_search_request_bounds(case, body):
    response = await case.client.post(PATH, json=body)
    assert response.status_code == 422
    assert not case.calls


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "error", [TimeoutError("private timeout"), SQLAlchemyError("private storage")]
)
async def test_storage_errors_are_unavailable_and_not_cacheable(
    case, monkeypatch, error
):
    monkeypatch.setattr(
        case.store, "search_conversations", AsyncMock(side_effect=error)
    )
    response = await case.client.post(
        PATH, json={"query": "needle", "session_ids": ["owned"]}
    )
    assert response.status_code == 503
    assert response.headers["Cache-Control"] == "no-store"
    assert response.json() == {"detail": "conversation_search_unavailable"}


def test_search_is_registered_in_native_app_openapi(tmp_path):
    from fred_runtime.app.agent_app import create_agent_app
    from test_agent_app import _build_test_config

    schema = create_agent_app({}, _build_test_config(tmp_path)).openapi()
    operation = schema["paths"]["/pod/v1/agents/spaces/{space_id}/sessions/search"][
        "post"
    ]
    assert operation["responses"]["200"]["content"]["application/json"]["schema"][
        "items"
    ]["$ref"].endswith("/ConversationSearchMatch")
    request = schema["components"]["schemas"]["RuntimeConversationSearch"]["properties"]
    assert request["limit"]["default"] == 5
    assert request["session_ids"]["maxItems"] == 50


@pytest.mark.asyncio
async def test_search_does_not_cache_authority_between_requests(case):
    body = {"query": "needle", "session_ids": ["owned"]}
    assert (await case.client.post(PATH, json=body)).json()
    case.status = 403
    response = await case.client.post(PATH, json=body)
    assert response.status_code == 200
    assert response.json() == []
    assert len(case.calls) == 2


@pytest.mark.asyncio
async def test_missing_person_credential_prevents_any_lookup(case):
    case.client.headers.pop("Authorization")
    response = await case.client.post(
        PATH, json={"query": "needle", "session_ids": ["owned"]}
    )
    assert response.status_code == 403
    assert response.headers["Cache-Control"] == "no-store"
    assert not case.calls
