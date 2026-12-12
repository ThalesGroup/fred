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

import logging
import mimetypes
from contextlib import asynccontextmanager, suppress
from hashlib import sha256
from typing import Annotated, NoReturn
from urllib.parse import quote

from fastapi import APIRouter, Depends, File, HTTPException, Path, Query, Request, Response, UploadFile
from fred_core import AuthorizationError, KeycloakUser, get_current_user
from fred_core.filesystem.office_files import OFFICE_DOWNLOAD_ROUTE, OFFICE_SESSION_PATTERN, office_workspace_path
from fred_core.security.local_forks import local_fork_request, local_forks_enabled
from fred_core.security.oidc import is_conversation_fork_workload, require_own_credential_or_service
from pydantic import BaseModel, Field
from sqlalchemy import text

from knowledge_flow_backend.application_context import get_configuration
from knowledge_flow_backend.features.filesystem.mcp_fs_service import McpFilesystemService
from knowledge_flow_backend.features.filesystem.virtual_fs_contract import (
    FileReadPage,
    absolute_virtual_path,
    normalize_virtual_path,
)
from knowledge_flow_backend.features.ingestion.attachment_references import attachment_sessions

logger = logging.getLogger(__name__)

_FORK_ID = r"^fork-[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$"


class _OfficeCopyRequest(BaseModel):
    target: str = Field(pattern=_FORK_ID)
    owner: str = Field(pattern=r"^[^/\\]+$")
    team: str = Field(pattern=r"^[^/\\]+$")
    agent: str = Field(pattern=r"^[^/\\]+$")
    hrefs: dict[str, str] = Field(max_length=250)


async def _office_workload(request: Request, caller: KeycloakUser = Depends(require_own_credential_or_service)) -> None:
    config = get_configuration()
    authorized = (
        await local_fork_request(request)
        if local_forks_enabled(config.security, config.storage.postgres.sqlite_path)
        else is_conversation_fork_workload(caller, config.security.conversation_fork_client_id)
    )
    if not authorized:
        raise HTTPException(403)


@asynccontextmanager
async def _office_copy_lock(session_id: str):
    async with attachment_sessions()() as session, session.begin():
        if session.get_bind().dialect.name == "sqlite":
            # SQLite has no advisory locks. Serialize with other writers,
            # including any concurrent erasure of the reservation.
            await session.execute(text("BEGIN IMMEDIATE"))
            yield session
            return
        # The dedicated Temporal queue bounds concurrent copies. A conflicting request retries.
        acquired = await session.scalar(
            text("SELECT pg_try_advisory_xact_lock(hashtextextended(:key, 0))"),
            {"key": "fork-office:" + session_id},
        )
        if not acquired:
            raise HTTPException(503, "office_copy_busy")
        yield session


class McpFilesystemController:
    """
    Controller exposing filesystem operations via API.
    Works directly with the selected backend (local or MinIO).
    """

    def __init__(self, router: APIRouter):
        self.service = McpFilesystemService()
        self._register_routes(router)

    # ----------- Helpers -----------

    @staticmethod
    def _download_href(request: Request, path: str) -> str:
        """Build the origin-relative `/fs/download/{path}` href for any `/fs/*` request."""
        full = request.url.path
        index = full.find("/fs/")
        prefix = full[:index] if index >= 0 else ""
        return f"{prefix}/fs/download/{normalize_virtual_path(path)}"

    def _handle_exception(self, e: Exception, context: str) -> NoReturn:
        if isinstance(e, AuthorizationError):
            # An expected, routine denial — not a bug. The audit trail (see
            # `_run` below) already carries the structured record; avoid a
            # second ERROR-level traceback for what ReBAC already logged as a
            # WARNING at the point of denial.
            raise HTTPException(403, str(e))
        if isinstance(e, PermissionError):
            raise HTTPException(403, str(e))
        if isinstance(e, FileNotFoundError):
            raise HTTPException(404, str(e) or "Path not found")
        if isinstance(e, ValueError):
            raise HTTPException(400, str(e))
        logger.exception("%s failed", context)
        raise HTTPException(500, "Internal server error")

    # ----------- Routes -----------

    def _register_routes(self, router: APIRouter):
        @router.post("/internal/conversation-fork/office", include_in_schema=False, dependencies=[Depends(_office_workload)])
        async def copy_office_files(body: _OfficeCopyRequest, request: Request) -> dict[str, str]:
            async with _office_copy_lock(body.target) as session:
                allowed = await session.scalar(
                    text("""
                    SELECT 1 FROM session_metadata WHERE session_id=:target AND user_id=:owner
                      AND team_id=:team AND agent_instance_id=:agent AND deleted_at IS NULL
                      AND trace_erasing=false AND conversation_fork->>'status'='preparing'
                """),
                    {"target": body.target, "owner": body.owner, "team": body.team, "agent": body.agent},
                )
                if not allowed:
                    raise HTTPException(409, "office_target_unavailable")
                base = request.url.path.removesuffix("/internal/conversation-fork/office")
                return await self._copy_office_files(body, base + OFFICE_DOWNLOAD_ROUTE)

        @router.delete("/internal/conversation-fork/office/{target}", status_code=204, include_in_schema=False, dependencies=[Depends(_office_workload)])
        async def erase_office_files(target: Annotated[str, Path(pattern=OFFICE_SESSION_PATTERN)]) -> Response:
            async with _office_copy_lock(target) as session:
                scope = (
                    await session.execute(
                        text("""
                    SELECT user_id, team_id, agent_instance_id FROM session_metadata
                    WHERE session_id=:target AND trace_erasing=true
                """),
                        {"target": target},
                    )
                ).one_or_none()
                if scope is None or any(not item or item in {".", ".."} or "/" in item or "\\" in item for item in scope):
                    raise HTTPException(409, "office_target_unavailable")
                owner, team, agent = scope
                with suppress(FileNotFoundError):
                    await self.service.scoped_areas.erase_conversation_exports(KeycloakUser(uid=owner, username=owner, roles=[]), team, agent, target)
            return Response(status_code=204)

        self._register_public_routes(router)

    async def _copy_office_files(self, body: _OfficeCopyRequest, download_prefix: str) -> dict[str, str]:
        user = KeycloakUser(uid=body.owner, username=body.owner, roles=[])
        root = f"teams/{body.team}/agents/{body.agent}/users/{body.owner}/outputs/{body.target}/office-versions"
        result = {}
        total = 0
        for original, href in body.hrefs.items():
            source = office_workspace_path(href, body.owner, body.team, body.agent)
            if source is None or office_workspace_path(original, body.owner, body.team, body.agent) is None:
                raise HTTPException(422, "invalid_office_version")
            parent, name = source.rsplit("/", 1)
            version = parent.rsplit("/", 1)[1]
            has_deck_digest = "/office-versions/" in source and source.endswith((".pptx", ".pdf"))
            if not has_deck_digest:
                workbook = source.removesuffix(".preview.json").removesuffix(".xlsx")
                version = sha256(workbook.encode()).hexdigest()
            target = f"{root}/{version}/{name}"
            try:
                destination = await self.service.stat(user, target)
            except FileNotFoundError:
                try:
                    current = await self.service.stat(user, source)
                except FileNotFoundError:
                    continue
                if not current.is_file() or current.size is None or current.size > 64 * 1024 * 1024 or total + current.size > 128 * 1024 * 1024:
                    raise HTTPException(409, "office_copy_limit")
                try:
                    data = await self.service.read_bytes(user, source)
                except FileNotFoundError:
                    continue
                if len(data) != current.size:
                    raise HTTPException(503, "office_version_changed")
                if has_deck_digest and source.endswith(".pptx") and sha256(data).hexdigest() != version:
                    raise HTTPException(409, "invalid_office_version")
                await self.service.write_bytes(user, target, data)
                total += len(data)
            else:
                if not destination.is_file():
                    raise HTTPException(409, "invalid_office_version")
            result[original] = download_prefix + quote(target, safe="/")
        return result

    def _register_public_routes(self, router: APIRouter):
        @router.get("/fs/list", tags=["Filesystem"], summary="List a directory", operation_id="ls")
        async def list_entries(
            path: str = "/",
            user: KeycloakUser = Depends(get_current_user),
        ):
            try:
                return await self.service.ls(user, path)
            except Exception as e:
                return self._handle_exception(e, "List")

        @router.get("/fs/stat/{path:path}", tags=["Filesystem"], summary="Get file information", operation_id="stat_file_or_directory")
        async def stat(
            path: str,
            user: KeycloakUser = Depends(get_current_user),
        ):
            try:
                return await self.service.stat(user, path)
            except Exception as e:
                return self._handle_exception(e, "Stat")

        @router.get("/fs/cat/{path:path}", tags=["Filesystem"], summary="Read a file", operation_id="read_file")
        async def cat(
            path: str,
            offset: Annotated[int, Query(ge=0)] = 0,
            limit: Annotated[int | None, Query(ge=1)] = None,
            max_chars: Annotated[int | None, Query(ge=1)] = None,
            user: KeycloakUser = Depends(get_current_user),
        ):
            try:
                return await self.service.read_file(
                    user,
                    path,
                    offset=offset,
                    limit=limit,
                    max_chars=max_chars,
                )
            except Exception as e:
                return self._handle_exception(e, "Cat")

        @router.get(
            "/fs/page/{path:path}",
            tags=["Filesystem"],
            summary="Read a paginated file page",
            operation_id="read_file_page",
            response_model=FileReadPage,
        )
        async def read_file_page(
            path: str,
            offset: Annotated[int, Query(ge=0)] = 0,
            limit: Annotated[int | None, Query(ge=1)] = None,
            max_chars: Annotated[int | None, Query(ge=1)] = None,
            user: KeycloakUser = Depends(get_current_user),
        ):
            try:
                return await self.service.read_file_page(
                    user,
                    path,
                    offset=offset,
                    limit=limit,
                    max_chars=max_chars,
                )
            except Exception as e:
                return self._handle_exception(e, "ReadFilePage")

        @router.delete("/fs/delete/{path:path}", tags=["Filesystem"], summary="Delete a file", operation_id="delete_file")
        async def delete(path: str, user: KeycloakUser = Depends(get_current_user)):
            try:
                return await self.service.delete(user, path)
            except Exception as e:
                return self._handle_exception(e, "Delete")

        @router.post("/fs/upload/{path:path}", tags=["Filesystem"], summary="Upload a binary file", operation_id="upload_file")
        async def upload(
            path: str,
            request: Request,
            file: UploadFile = File(..., description="Binary payload"),
            user: KeycloakUser = Depends(get_current_user),
        ):
            try:
                data = await file.read()
                await self.service.write_bytes(user, path, data)
                return {
                    "path": absolute_virtual_path(path),
                    "file_name": file.filename,
                    "size": len(data),
                    "download_url": self._download_href(request, path),
                }
            except Exception as e:
                return self._handle_exception(e, "Upload")

        @router.get("/fs/download/{path:path}", tags=["Filesystem"], summary="Download a binary file", operation_id="download_file")
        async def download(
            path: str,
            user: KeycloakUser = Depends(get_current_user),
        ):
            try:
                data = await self.service.read_bytes(user, path)
                media_type = mimetypes.guess_type(path)[0] or "application/octet-stream"
                return Response(content=data, media_type=media_type)
            except Exception as e:
                return self._handle_exception(e, "Download")

        @router.get("/fs/glob", tags=["Filesystem"], summary="Find files matching a glob", operation_id="glob")
        async def glob(pattern: str, path: str = "/", user: KeycloakUser = Depends(get_current_user)):
            try:
                return await self.service.glob(user, pattern, path)
            except Exception as e:
                return self._handle_exception(e, "Glob")

        @router.get("/fs/grep", tags=["Filesystem"], summary="Search files by regex", operation_id="grep")
        async def grep(pattern: str, path: str = "/", user: KeycloakUser = Depends(get_current_user)):
            try:
                return await self.service.grep(user, pattern, path)
            except Exception as e:
                return self._handle_exception(e, "Grep")
