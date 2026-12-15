# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

from hashlib import sha256
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from fastapi import APIRouter, HTTPException
from fred_core import KeycloakUser
from fred_core.filesystem.structures import FilesystemResourceInfo, FilesystemResourceInfoResult

from knowledge_flow_backend.features.filesystem import mcp_fs_controller as controller
from knowledge_flow_backend.features.filesystem.scoped_area_filesystem import ScopedAreaFilesystem


class Workspace:
    def __init__(self) -> None:
        self.files: dict[str, bytes] = {}

    async def stat(self, user, path):
        if path not in self.files:
            raise FileNotFoundError(path)
        return FilesystemResourceInfoResult(path=path, type=FilesystemResourceInfo.FILE, size=len(self.files[path]), modified=None)

    async def read_bytes(self, user, path):
        return self.files[path]

    async def write_bytes(self, user, path, data):
        self.files[path] = data


@pytest.mark.asyncio
async def test_office_fork_is_limited_to_the_configured_workload(monkeypatch):
    settings = SimpleNamespace(conversation_fork_client_id="local-cp")
    monkeypatch.setattr(controller, "get_configuration", lambda: SimpleNamespace(security=settings, storage=SimpleNamespace(postgres=SimpleNamespace(sqlite_path=None))))
    caller = KeycloakUser(uid="cp", username="cp", client_id="local-cp", roles=[])
    with pytest.raises(HTTPException) as same_client:
        await controller._office_workload(AsyncMock(), caller)
    assert same_client.value.status_code == 403
    with pytest.raises(HTTPException) as other_workload:
        await controller._office_workload(AsyncMock(), caller.model_copy(update={"client_id": "other", "service_account": True}))
    assert other_workload.value.status_code == 403
    await controller._office_workload(AsyncMock(), caller.model_copy(update={"service_account": True}))
    settings.conversation_fork_client_id = None
    with pytest.raises(HTTPException) as disabled:
        await controller._office_workload(AsyncMock(), caller.model_copy(update={"service_account": True}))
    assert disabled.value.status_code == 403


@pytest.mark.asyncio
async def test_office_exports_copy_exact_bytes_into_the_branch_and_retry(monkeypatch):
    workspace = Workspace()
    monkeypatch.setattr(controller, "McpFilesystemService", lambda: workspace)
    filesystem = controller.McpFilesystemController(APIRouter())
    prefix = "/custom-kf/fs/download/"
    root = "teams/team/agents/agent/users/owner"
    deck = b"published deck"
    version = sha256(deck).hexdigest()
    source = f"{root}/outputs/source/office-versions/{version}/deck"
    sheet = f"{root}/spreadsheets/source/workbook-a0123456"
    target = "fork-17064879-8127-5719-8aa1-7f6ec3ad585a"
    output = f"{root}/outputs/{target}/office-versions/{version}/deck"
    expected_bytes = {
        f"{source}.pptx": deck,
        f"{source}.pdf": b"pdf preview",
        f"{sheet}.xlsx": b"published workbook",
        f"{sheet}.preview.json": b'{"sheets": []}',
    }
    workspace.files.update(expected_bytes)
    hrefs = {f"{prefix}{path}": f"{prefix}{path}" for path in expected_bytes}
    body = controller._OfficeCopyRequest(owner="owner", team="team", agent="agent", target=target, hrefs=hrefs)
    links = await filesystem._copy_office_files(body, prefix)
    assert links[f"{prefix}{source}.pptx"] == f"{prefix}{output}.pptx"
    assert links[f"{prefix}{source}.pdf"] == f"{prefix}{output}.pdf"
    assert links[f"{prefix}{sheet}.xlsx"].removesuffix(".xlsx") == links[f"{prefix}{sheet}.preview.json"].removesuffix(".preview.json")
    for path in expected_bytes:
        del workspace.files[path]
    assert await filesystem._copy_office_files(body, prefix) == links

    descendant = "fork-3f91974f-a125-5ed4-bee2-496924655e7f"
    copied = await filesystem._copy_office_files(body.model_copy(update={"target": descendant, "hrefs": links}), prefix)
    assert set(copied) == set(hrefs)
    for href in links.values():
        del workspace.files[href.removeprefix(prefix)]
    for source_path, content in expected_bytes.items():
        branch_path = copied[f"{prefix}{source_path}"].removeprefix(prefix)
        assert f"/outputs/{descendant}/" in branch_path
        assert workspace.files[branch_path] == content

    deep = f"{prefix}{root}/.deep/child/outputs/source/office-versions/{version}/deck.pptx"
    with pytest.raises(HTTPException, match="invalid_office_version"):
        await filesystem._copy_office_files(body.model_copy(update={"hrefs": {deep: deep}}), prefix)


@pytest.mark.asyncio
async def test_office_erasure_stays_in_the_branch_directories():
    target = "fork-17064879-8127-5719-8aa1-7f6ec3ad585a"
    storage = AsyncMock()
    storage.delete.side_effect = [FileNotFoundError(), None]
    scoped = ScopedAreaFilesystem(scoped_storage=storage, rebac=None)
    owner = KeycloakUser(uid="owner", username="owner", roles=[])

    await scoped.erase_conversation_exports(owner, "team", "agent", target)

    assert [call.args[1] for call in storage.delete.await_args_list] == [
        f"agents/agent/users/owner/outputs/{target}",
        f"agents/agent/users/owner/spreadsheets/{target}",
    ]
    assert all(call.kwargs == {"owner_override": "team", "root_prefix": "teams"} for call in storage.delete.await_args_list)


@pytest.mark.asyncio
async def test_erasure_removes_generated_files_and_previews_only_from_the_target(tmp_path):
    from fred_core.filesystem.local_filesystem import LocalFilesystem

    from knowledge_flow_backend.features.filesystem.workspace_filesystem import WorkspaceFilesystem

    storage = WorkspaceFilesystem(LocalFilesystem(str(tmp_path)))
    scoped = ScopedAreaFilesystem(scoped_storage=storage, rebac=None)
    owner = KeycloakUser(uid="owner", username="owner", roles=[])
    root = tmp_path / "teams/team/agents/agent/users/owner"
    files = [
        "outputs/{}/office-versions/version/slides.pptx",
        "outputs/{}/office-versions/version/slides.pdf",
        "outputs/{}/legacy.pptx",
        "spreadsheets/{}/workbook.xlsx",
        "spreadsheets/{}/workbook.preview.json",
    ]
    for session in ("chat", "chat-other"):
        for filename in files:
            path = root / filename.format(session)
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(b"content")
    for _ in range(2):
        await scoped.erase_conversation_exports(owner, "team", "agent", "chat")
    for filename in files:
        assert not (root / filename.format("chat")).exists()
        assert (root / filename.format("chat-other")).read_bytes() == b"content"


@pytest.mark.asyncio
async def test_office_erasure_requires_a_fenced_session_and_uses_its_owner(monkeypatch, tmp_path):
    from fastapi import FastAPI
    from fred_core.security.fork_workload import ForkWorkload
    from httpx import ASGITransport, AsyncClient
    from sqlalchemy import text
    from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

    monkeypatch.setenv("HOME", str(tmp_path))
    settings = SimpleNamespace(conversation_fork_client_id="local-dev", user=SimpleNamespace(enabled=False), m2m=SimpleNamespace(enabled=False), rebac=None, profile=None)
    config = SimpleNamespace(security=settings, storage=SimpleNamespace(postgres=SimpleNamespace(sqlite_path="dev.db")))
    monkeypatch.setattr(controller, "get_configuration", lambda: config)
    db = create_async_engine("sqlite+aiosqlite://")
    workspace = AsyncMock()
    monkeypatch.setattr(controller, "McpFilesystemService", lambda: workspace)
    monkeypatch.setattr(controller, "attachment_sessions", lambda: async_sessionmaker(db))
    async with db.begin() as conn:
        await conn.execute(text("CREATE TABLE session_metadata (session_id TEXT, user_id TEXT, team_id TEXT, agent_instance_id TEXT, trace_erasing BOOLEAN)"))
        await conn.execute(text("INSERT INTO session_metadata VALUES ('chat.1', 'owner', 'team', 'agent', false)"))
    app = FastAPI()
    router = APIRouter()
    controller.McpFilesystemController(router)
    app.include_router(router)
    app.dependency_overrides[controller.require_own_credential_or_service] = lambda: KeycloakUser(uid="admin", username="admin", roles=[])
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://localhost") as client:
        path = "/internal/conversation-fork/office/chat.1"
        response = await client.delete(path)
        assert response.status_code == 403
        client.headers["authorization"] = await ForkWorkload(loopback_only=True).bearer("http://localhost", None)
        response = await client.delete(path)
        assert response.status_code == 409
        workspace.scoped_areas.erase_conversation_exports.assert_not_awaited()
        async with db.begin() as conn:
            await conn.execute(text("UPDATE session_metadata SET trace_erasing=true"))
        response = await client.delete(path)
        assert response.status_code == 204
        user, team, agent, target = workspace.scoped_areas.erase_conversation_exports.await_args.args
        assert (user.uid, team, agent, target) == ("owner", "team", "agent", "chat.1")
    await db.dispose()
