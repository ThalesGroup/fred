"""The object HTTP boundary runs without the agent execution application."""

from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from fred_core.security.structure import KeycloakUser
from fred_runtime.app import conversation_filesystem_routes as routes
from fred_runtime.runtime_support.session_fence import SessionWritesPending
from test_conversation_filesystem import _MemoryFilesystem


@pytest.fixture
def boundary(monkeypatch):
    user = KeycloakUser(uid="alice", username="alice", roles=[])
    runtime = SimpleNamespace(
        filesystem=_MemoryFilesystem(),
        session_fence=SimpleNamespace(close=AsyncMock(), acknowledge_purge=AsyncMock()),
    )
    monkeypatch.setattr(
        routes, "get_runtime_context", lambda: SimpleNamespace(config=runtime)
    )
    authorize = AsyncMock(return_value=user)
    monkeypatch.setattr(routes, "authorize_history_read", authorize)
    admin = AsyncMock(return_value=False)
    monkeypatch.setattr(routes, "caller_can_manage_platform", admin)
    app = FastAPI()
    app.include_router(
        routes.build_conversation_filesystem_router(True, lambda: user, lambda: user),
        prefix="/agents",
    )
    with TestClient(app) as client:
        yield client, runtime, authorize, admin


def test_purge_requires_platform_authority_and_preserves_partial_route_absence(
    boundary,
):
    client, runtime, _, admin = boundary
    runtime.filesystem.files["conversations/source/capability-retired/file"] = (
        b"private"
    )
    assert client.delete("/agents/sessions/source").status_code == 403
    runtime.session_fence.close.assert_not_awaited()
    admin.return_value = True
    assert client.delete("/agents/sessions/source/filesystem").status_code == 404
    assert runtime.filesystem.files
    response = client.delete("/agents/sessions/source")
    assert response.status_code == 200 and response.json() == {"purged": True}
    assert not runtime.filesystem.files
    runtime.session_fence.acknowledge_purge.assert_awaited_once_with("source")


def test_pending_purge_neither_deletes_objects_nor_acknowledges(boundary, monkeypatch):
    client, runtime, _, admin = boundary
    admin.return_value = True
    runtime.filesystem.files["conversations/source/capability-retired/file"] = (
        b"private"
    )
    runtime.session_fence.close.side_effect = SessionWritesPending()
    context = Mock()
    monkeypatch.setattr(routes, "bind_operation_context", context)
    response = client.delete("/agents/sessions/source")
    assert response.status_code == 503
    assert response.json() == {"detail": "session_writes_pending"}
    assert context.call_args_list[0].kwargs == {"session_id": "source"}
    assert context.call_args_list[1].kwargs == {
        "purge_stage": "filesystem_writes_pending"
    }
    assert runtime.filesystem.files
    runtime.session_fence.acknowledge_purge.assert_not_awaited()


def test_workspace_rechecks_authority_and_never_exposes_internal_or_recursive_paths(
    boundary,
):
    client, runtime, authorize, _ = boundary
    runtime.filesystem.files.update(
        {
            "conversations/source/scratchpad/note.html": b"<script>private</script>",
            "conversations/source/scratchpad/.deep/internal": b"internal",
            "conversations/other/scratchpad/note": b"other",
        }
    )
    authorize.side_effect = HTTPException(404, "Unavailable")
    assert client.get("/agents/sessions/source/workspace/files").status_code == 404
    authorize.side_effect = None
    listing = client.get("/agents/sessions/source/workspace/files")
    assert listing.status_code == 200
    assert [item["path"] for item in listing.json()] == ["note.html"]
    content = client.get(
        "/agents/sessions/source/workspace/content", params={"path": "note.html"}
    )
    assert content.text == "<script>private</script>"
    assert content.headers["content-type"].startswith("text/plain")
    assert content.headers["x-content-type-options"] == "nosniff"
    for path in (".deep/internal", ".deep", "../other"):
        assert (
            client.get(
                "/agents/sessions/source/workspace/content", params={"path": path}
            ).status_code
            == 404
        )
        assert (
            client.delete(
                "/agents/sessions/source/workspace/content", params={"path": path}
            ).status_code
            == 404
        )
    assert (
        client.delete(
            "/agents/sessions/source/workspace/content", params={"path": "note.html"}
        ).status_code
        == 204
    )
    assert set(runtime.filesystem.files) == {
        "conversations/source/scratchpad/.deep/internal",
        "conversations/other/scratchpad/note",
    }
