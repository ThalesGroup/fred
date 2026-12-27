# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Prepared M5b cases. No inference, run admission or external identity provider."""

from dataclasses import dataclass, replace
from unittest.mock import AsyncMock

import httpx
import pytest
import pytest_asyncio
from fastapi import FastAPI
from fred_core.filesystem.local_filesystem import LocalFilesystem
from fred_core.security.delegation import AssertedUser
from fred_core.security.structure import KeycloakUser
from fred_runtime.app import agent_app, conversation_filesystem_routes, history_access
from fred_runtime.app.security import current_user
from fred_runtime.runtime_context import RuntimeConfig, RuntimeContext
from fred_runtime.runtime_support.checkpoints import checkpoint_config, graph_thread_id
from fred_runtime.runtime_support.sql_checkpointer import FredSqlCheckpointer
from langgraph.checkpoint.base import empty_checkpoint
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import create_async_engine

SESSION = "conversation"
BINDING = {
    "subject_id": "alice",
    "space_id": "11111111-1111-4111-8111-111111111111",
    "instance_id": "22222222-2222-4222-8222-222222222222",
    "template_id": "33333333-3333-4333-8333-333333333333",
    "runtime_id": "pod",
}


@dataclass
class _Case:
    client: httpx.AsyncClient
    store: AsyncMock
    checkpointer: AsyncMock
    calls: list[httpx.Request]
    metadata: dict
    app: FastAPI
    filesystem: LocalFilesystem
    status: int = 200
    unavailable: bool = False


@pytest_asyncio.fixture
async def case(monkeypatch, tmp_path):
    filesystem = LocalFilesystem(root=str(tmp_path))
    store = AsyncMock()
    store.get.return_value = []
    store.list_sessions.return_value = [SESSION]
    cp = AsyncMock()
    cp.aget_conversation_binding.return_value = dict(BINDING)
    calls = []
    metadata = {
        "session_id": SESSION,
        "space_id": BINDING["space_id"],
        "agent_instance_id": BINDING["instance_id"],
        "template_id": BINDING["template_id"],
        "runtime_id": BINDING["runtime_id"],
        "agent_deleted": False,
        "agent_disabled": False,
    }

    def respond(request):
        calls.append(request)
        if value.unavailable:
            raise httpx.ConnectError("offline", request=request)
        return httpx.Response(value.status, json=metadata)

    async with httpx.AsyncClient(
        transport=httpx.MockTransport(respond),
        auth=httpx.BasicAuth("must-not", "override-person"),
    ) as authority:
        context = RuntimeContext(
            RuntimeConfig(
                knowledge_flow_url="https://unused.invalid",
                service_name="pod",
                control_plane_url="https://cp.invalid/api",
                control_plane_http_client=authority,
                history_store=store,
                checkpointer=cp,
                filesystem=filesystem,
            )
        )
        monkeypatch.setattr(agent_app, "get_runtime_context", lambda: context)
        monkeypatch.setattr(history_access, "get_runtime_context", lambda: context)
        monkeypatch.setattr(
            conversation_filesystem_routes, "get_runtime_context", lambda: context
        )
        app = FastAPI()
        app.include_router(agent_app._build_agent_router({}, True, 10000))
        # Admission is supplied at the existing authenticated dependency boundary.
        # The outbound PersonCredentialProvider remains the real implementation.
        app.dependency_overrides[current_user] = lambda: KeycloakUser(
            uid="alice", username="alice", roles=[]
        )
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app, raise_app_exceptions=False),
            base_url="https://pod.invalid",
            headers={"Authorization": "Bearer synthetic-person-token"},
        ) as client:
            value = _Case(client, store, cp, calls, metadata, app, filesystem)
            yield value


@pytest.mark.asyncio
@pytest.mark.parametrize("instance_state", [None, "agent_deleted", "agent_disabled"])
@pytest.mark.parametrize("fork", [None, {"state": "ready"}])
async def test_owned_empty_history_uses_person_metadata_api(case, instance_state, fork):
    case.metadata["fork"] = fork
    if instance_state:
        case.metadata[instance_state] = True
    response = await case.client.get(f"/agents/sessions/{SESSION}/messages")
    assert response.status_code == 200
    assert response.json() == []
    assert response.headers["Cache-Control"] == "no-store"
    case.store.get.assert_awaited_once_with(session_id=SESSION, user_id="alice")
    (sent,) = case.calls
    assert sent.headers["Authorization"] == "Bearer synthetic-person-token"
    assert not sent.url.query
    assert sent.url.path == f"/api/spaces/{BINDING['space_id']}/sessions/{SESSION}"
    case.checkpointer.abind_conversation.assert_not_called()


@pytest.mark.asyncio
@pytest.mark.parametrize("fork", [None, {"state": "ready"}])
@pytest.mark.parametrize(
    "field",
    ["session_id", "space_id", "agent_instance_id", "template_id", "runtime_id"],
)
async def test_control_plane_provenance_mismatch_precedes_content(case, field, fork):
    case.metadata["fork"] = fork
    case.metadata[field] = "different"
    response = await case.client.get(f"/agents/sessions/{SESSION}/messages")
    assert response.status_code == 404
    case.store.get.assert_not_called()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "fork",
    [
        {"state": "pending"},
        {"state": "failed"},
        {"state": "unknown"},
        {},
        {"state": None},
        {"state": ["ready"]},
        "ready",
        [],
        False,
    ],
)
@pytest.mark.parametrize(
    "path",
    [
        f"/agents/sessions/{SESSION}/messages",
        f"/agents/checkpoints/{SESSION}",
        f"/agents/sessions/{SESSION}/workspace/files",
        f"/agents/sessions/{SESSION}/workspace/content?path=report.md",
    ],
)
async def test_unready_fork_never_reads_private_content(case, monkeypatch, fork, path):
    case.metadata["fork"] = fork
    read = AsyncMock(wraps=case.filesystem.read)
    listing = AsyncMock(wraps=case.filesystem.list)
    monkeypatch.setattr(case.filesystem, "read", read)
    monkeypatch.setattr(case.filesystem, "list", listing)
    response = await case.client.get(path)
    assert response.status_code == 404
    assert response.json() == {"detail": "Conversation unavailable"}
    assert response.headers["Cache-Control"] == "no-store"
    assert len(case.calls) == 1
    case.store.get.assert_not_called()
    case.checkpointer._ensure_tables.assert_not_called()
    read.assert_not_awaited()
    listing.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize("path", ["/agents/sessions", "/agents/checkpoints"])
@pytest.mark.parametrize("state", ["pending", "failed"])
async def test_unready_fork_is_omitted_from_private_indexes(case, path, state):
    case.metadata["fork"] = {"state": state}
    response = await case.client.get(path)
    assert response.status_code == 200
    assert response.json() == []
    case.store.get.assert_not_called()
    case.checkpointer._ensure_tables.assert_not_called()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "binding",
    [None, {}, {**BINDING, "subject_id": "bob"}, {**BINDING, "runtime_id": "other"}],
)
async def test_foreign_old_or_wrong_runtime_never_queries_authority(case, binding):
    case.checkpointer.aget_conversation_binding.return_value = binding
    response = await case.client.get(f"/agents/sessions/{SESSION}/messages")
    assert response.status_code == 404
    assert case.calls == []
    case.store.get.assert_not_called()
    case.checkpointer.abind_conversation.assert_not_called()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "path",
    [
        f"/agents/sessions/{SESSION}/messages",
        f"/agents/checkpoints/{SESSION}",
        f"/agents/sessions/{SESSION}/workspace/files",
        f"/agents/sessions/{SESSION}/workspace/content?path=report.md",
    ],
)
@pytest.mark.parametrize(
    "upstream, expected",
    [(401, 401), (403, 404), (404, 404), (409, 404), (503, 503), (302, 503)],
)
async def test_refusal_and_failure_cover_both_content_readers(
    case, path, upstream, expected
):
    case.status = upstream
    response = await case.client.get(path)
    assert response.status_code == expected
    case.store.get.assert_not_called()
    case.checkpointer._ensure_tables.assert_not_called()
    assert len(case.calls) == 1


@pytest.mark.asyncio
async def test_independent_read_rechecks_revocation_and_query_ids_cannot_broaden(case):
    path = f"/agents/sessions/{SESSION}/messages?user_id=bob&space_id=other&runtime_id=other"
    assert (await case.client.get(path)).status_code == 200
    case.status = 403
    assert (await case.client.get(path)).status_code == 404
    assert len(case.calls) == 2
    assert all(str(call.url).endswith(f"/sessions/{SESSION}") for call in case.calls)
    assert case.store.get.await_count == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("where", ["authority", "provenance", "messages"])
async def test_technical_failure_is_never_empty_history(case, where):
    if where == "authority":
        case.unavailable = True
    elif where == "provenance":
        case.checkpointer.aget_conversation_binding.side_effect = SQLAlchemyError(
            "offline"
        )
    else:
        case.store.get.side_effect = SQLAlchemyError("offline")
    response = await case.client.get(f"/agents/sessions/{SESSION}/messages")
    assert response.status_code >= 500
    assert response.text != "[]"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "principal",
    [
        KeycloakUser(uid="alice", username="service", roles=[], service_account=True),
        KeycloakUser(uid="alice", username="service", roles=["service_agent"]),
        AssertedUser(
            uid="alice", client_id="workload", run_id="old-run", agent_id="agent"
        ),
    ],
)
async def test_service_or_asserted_person_has_no_read_authority(case, principal):
    case.app.dependency_overrides[current_user] = lambda: principal
    response = await case.client.get(f"/agents/sessions/{SESSION}/messages")
    assert response.status_code == 403
    case.checkpointer.aget_conversation_binding.assert_not_called()
    assert case.calls == []


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "path", ["/agents/sessions?user_id=bob", "/agents/checkpoints"]
)
async def test_indexes_filter_revocation_but_surface_infrastructure_errors(case, path):
    case.status = 403
    response = await case.client.get(path)
    assert response.status_code == 200
    assert response.json() == []
    case.store.list_sessions.assert_awaited_with(user_id="alice")
    case.status = 503
    assert (await case.client.get(path)).status_code == 503
    case.checkpointer._ensure_tables.assert_not_called()


@pytest.mark.asyncio
async def test_absent_bearer_and_substituted_session_cannot_load_content(case):
    response = await case.client.get(
        f"/agents/sessions/{SESSION}/messages", headers={"Authorization": ""}
    )
    assert response.status_code == 403
    case.checkpointer.aget_conversation_binding.assert_not_called()
    response = await case.client.get("/agents/sessions/other-session/messages")
    assert response.status_code == 404
    case.store.get.assert_not_called()


@pytest.mark.asyncio
async def test_personal_history_index_ignores_browser_user_id(case):
    response = await case.client.get("/agents/sessions?user_id=bob")
    assert response.status_code == 200
    assert response.json() == [SESSION]
    case.store.list_sessions.assert_awaited_once_with(user_id="alice")
    assert len(case.calls) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("forbidden", ["conversation_a_extra", "conversationXa"])
async def test_checkpoint_index_includes_only_authorized_graph_threads(
    case, monkeypatch, tmp_path, forbidden
):
    allowed = "conversation_a"
    allowed_threads = {
        graph_thread_id(allowed, "graph"),
        graph_thread_id(allowed, "child"),
    }
    spaces = {
        allowed: BINDING["space_id"],
        forbidden: "44444444-4444-4444-8444-444444444444",
    }
    case.store.list_sessions.return_value = [allowed, forbidden]
    case.metadata["session_id"] = allowed
    requests = []

    def respond(request):
        requests.append(request)
        if request.url.path.endswith(f"/sessions/{allowed}"):
            return httpx.Response(200, json=case.metadata)
        return httpx.Response(403)

    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'graph.sqlite3'}")
    try:
        cp = FredSqlCheckpointer(engine)
        # Both are owned locally; only one retains current M5a space access.
        for session_id in (allowed, forbidden):
            assert await cp.abind_conversation(
                session_id,
                {**BINDING, "space_id": spaces[session_id]},
                allow_create=True,
            )
        # The allowed session has no root checkpoint, only Graph-derived threads.
        for thread in (
            *allowed_threads,
            forbidden,
            graph_thread_id(forbidden, "graph"),
        ):
            await cp.aput(
                checkpoint_config(thread_id=thread), empty_checkpoint(), {}, {}
            )
        async with httpx.AsyncClient(
            transport=httpx.MockTransport(respond)
        ) as authority:
            runtime = RuntimeContext(
                replace(
                    agent_app.get_runtime_context().config,
                    checkpointer=cp,
                    control_plane_http_client=authority,
                )
            )
            monkeypatch.setattr(agent_app, "get_runtime_context", lambda: runtime)
            monkeypatch.setattr(history_access, "get_runtime_context", lambda: runtime)
            response = await case.client.get("/agents/checkpoints")

        assert response.status_code == 200
        assert response.headers["Cache-Control"] == "no-store"
        rows = response.json()
        # Keep the existing per-thread response, without folding it into a session row.
        assert {row["session_id"] for row in rows} == allowed_threads
        assert all(row["checkpoint_count"] == 1 for row in rows)
        assert all(row["checkpoint_bytes_total"] > 0 for row in rows)
        assert [request.url.path for request in requests] == [
            f"/api/spaces/{spaces[session_id]}/sessions/{session_id}"
            for session_id in (allowed, forbidden)
        ]
        assert all(
            request.headers["Authorization"] == "Bearer synthetic-person-token"
            for request in requests
        )
        case.store.get.assert_not_called()
    finally:
        await engine.dispose()


@pytest.mark.asyncio
@pytest.mark.parametrize("authority_status", [200, 403])
async def test_history_hitl_availability_follows_weaver_authorization(
    case, monkeypatch, tmp_path, authority_status
):
    from fred_core.history.history_schema import ChatMetadata
    from test_hitl_history_availability import availability, request, seed

    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'hitl.sqlite3'}")
    cp = FredSqlCheckpointer(engine, prefix="v2_")
    try:
        assert await cp.abind_conversation(SESSION, dict(BINDING), allow_create=True)
        thread = graph_thread_id(SESSION, BINDING["instance_id"])
        await seed(cp, thread=thread)
        await seed(cp, thread=thread, identities=())
        original = request().model_copy(
            update={
                "session_id": SESSION,
                "metadata": ChatMetadata(agent_id=BINDING["instance_id"]),
            }
        )
        case.store.get.return_value = [original]
        case.status = authority_status
        runtime = RuntimeContext(
            replace(agent_app.get_runtime_context().config, checkpointer=cp)
        )
        monkeypatch.setattr(agent_app, "get_runtime_context", lambda: runtime)
        monkeypatch.setattr(history_access, "get_runtime_context", lambda: runtime)
        lookup = AsyncMock(wraps=cp.aget_hitl_resume_state)
        monkeypatch.setattr(cp, "aget_hitl_resume_state", lookup)
        response = await case.client.get(f"/agents/sessions/{SESSION}/messages")
        if authority_status == 200:
            assert response.status_code == 200
            assert response.headers["Cache-Control"] == "no-store"
            assert response.json()[0]["parts"][0]["resume_status"] == "unavailable"
            case.store.get.assert_awaited_once_with(session_id=SESSION, user_id="alice")
            lookup.assert_awaited_once()
        else:
            assert response.status_code == 404
            case.store.get.assert_not_called()
            lookup.assert_not_awaited()
        assert availability(original) is None
        case.store.save.assert_not_called()
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_deep_written_files_list_and_download_without_publication(case):
    from fred_runtime.conversation_filesystem import ConversationFilesystemService
    from fred_runtime.deep.deep_runtime import build_conversation_filesystem

    service = ConversationFilesystemService(case.filesystem, SESSION)
    backend, _ = build_conversation_filesystem(service)
    contents = {
        "compliance-matrix.csv": "critère,conforme\nprix,oui\n",
        "bid-recommendation.md": "# Recommandation\nRépondre.",
        "plans/response plan.md": "# Plan\n<img src=x onerror=alert(1)>",
    }
    for path, text in contents.items():
        assert (await backend.awrite(f"/{path}", text)).error is None
    await service.namespace(".deep", max_bytes=100, max_files=10).write_text(
        "internal.md", "secret"
    )
    # A shadow of a reserved mount is never available through the public API.
    await service.scratchpad().write_text(".deep/shadow.md", "secret")
    await (
        ConversationFilesystemService(case.filesystem, "other")
        .scratchpad()
        .write_text("private.md", "secret")
    )

    response = await case.client.get(f"/agents/sessions/{SESSION}/workspace/files")
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    rows = response.json()
    assert {row["path"] for row in rows} == set(contents)
    for row in rows:
        assert row["name"] == row["path"].rsplit("/", 1)[-1]
        assert row["size"] == len(contents[row["path"]].encode())
        assert row["modified"] is not None
        download = await case.client.get(
            f"/agents/sessions/{SESSION}/workspace/content",
            params={"path": row["path"]},
        )
        assert download.status_code == 200
        assert download.content == contents[row["path"]].encode()
        assert download.headers["cache-control"] == "no-store"
        assert download.headers["x-content-type-options"] == "nosniff"
        assert download.headers["content-type"].startswith("text/plain")
        assert download.headers["content-disposition"].startswith("attachment;")
    assert len(case.calls) == 4  # Each request rechecks current CP rights.
    assert all(call.method == "GET" for call in case.calls)


@pytest.mark.asyncio
@pytest.mark.parametrize("resource", ["files", "content?path=report.md"])
async def test_workspace_foreign_user_and_revocation_never_read_storage(
    case, monkeypatch, resource
):
    read = AsyncMock(wraps=case.filesystem.read)
    listing = AsyncMock(wraps=case.filesystem.list)
    monkeypatch.setattr(case.filesystem, "read", read)
    monkeypatch.setattr(case.filesystem, "list", listing)
    case.app.dependency_overrides[current_user] = lambda: KeycloakUser(
        uid="bob", username="bob", roles=[]
    )
    assert (
        await case.client.get(f"/agents/sessions/{SESSION}/workspace/{resource}")
    ).status_code == 404
    assert case.calls == []
    case.app.dependency_overrides[current_user] = lambda: KeycloakUser(
        uid="alice", username="alice", roles=[]
    )
    case.status = 403
    assert (
        await case.client.get(f"/agents/sessions/{SESSION}/workspace/{resource}")
    ).status_code == 404
    assert len(case.calls) == 1
    read.assert_not_awaited()
    listing.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "path",
    [
        ".deep/internal.md",
        ".deep/shadow.md",
        "../.deep/internal.md",
        "/report.md",
        "a/../../other/scratchpad/private.md",
        "a\\b",
        "a//b",
        "missing.md",
    ],
)
async def test_workspace_cannot_escape_root_or_read_missing_files(case, path):
    response = await case.client.get(
        f"/agents/sessions/{SESSION}/workspace/content", params={"path": path}
    )
    assert response.status_code == 404
    assert response.json() == {"detail": "Workspace file unavailable"}


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "resource, operation", [("files", "list"), ("content?path=report.md", "read")]
)
async def test_workspace_storage_failure_is_not_an_empty_list(
    case, monkeypatch, resource, operation
):
    monkeypatch.setattr(
        case.filesystem, operation, AsyncMock(side_effect=OSError("secret storage URL"))
    )
    response = await case.client.get(f"/agents/sessions/{SESSION}/workspace/{resource}")
    assert response.status_code == 503
    assert "secret" not in response.text


@pytest.mark.asyncio
async def test_workspace_delete_is_scoped_to_one_public_file(case):
    from fred_runtime.conversation_filesystem import ConversationFilesystemService

    workspace = ConversationFilesystemService(case.filesystem, SESSION).scratchpad()
    await workspace.write_text("docs/remove.md", "remove")
    await workspace.write_text("docs/keep.md", "keep")
    await workspace.write_text(".deep/private.md", "private")
    url = f"/agents/sessions/{SESSION}/workspace/content"
    for path in ["docs", ".deep/private.md", "../other", "missing.md"]:
        assert (await case.client.delete(url, params={"path": path})).status_code == 404
    assert (
        await case.client.delete(url, params={"path": "docs/remove.md"})
    ).status_code == 204
    assert not await workspace.exists("docs/remove.md")
    assert await workspace.read_text("docs/keep.md") == "keep"
    assert await workspace.read_text(".deep/private.md") == "private"


@pytest.mark.asyncio
async def test_workspace_delete_rechecks_ownership_and_current_rights(
    case, monkeypatch
):
    deletion = AsyncMock(wraps=case.filesystem.delete)
    monkeypatch.setattr(case.filesystem, "delete", deletion)
    url = f"/agents/sessions/{SESSION}/workspace/content?path=report.md"
    case.app.dependency_overrides[current_user] = lambda: KeycloakUser(
        uid="bob", username="bob", roles=[]
    )
    assert (await case.client.delete(url)).status_code == 404
    assert case.calls == []
    case.app.dependency_overrides[current_user] = lambda: KeycloakUser(
        uid="alice", username="alice", roles=[]
    )
    case.status = 403
    assert (await case.client.delete(url)).status_code == 404
    deletion.assert_not_awaited()
