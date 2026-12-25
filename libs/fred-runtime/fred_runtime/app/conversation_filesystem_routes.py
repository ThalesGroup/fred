# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Conversation object HTTP boundary: current reads and lifecycle-owned erasure."""

import logging
from collections.abc import Callable
from datetime import datetime
from pathlib import PurePosixPath
from urllib.parse import quote

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from fred_core.logs.context import bind_operation_context
from fred_core.security.structure import KeycloakUser
from pydantic import BaseModel

from fred_runtime.app.history_access import authorize_history_read
from fred_runtime.app.security import (
    caller_can_manage_platform,
    refuse_reserved_session_id,
)
from fred_runtime.conversation_filesystem import (
    ConversationFilesystemService,
    ConversationScratchpadFileNotFoundError,
    ConversationScratchpadInvalidPathError,
    ConversationScratchpadStorageError,
    ConversationTextNamespacePort,
)
from fred_runtime.runtime_context import get_runtime_context
from fred_runtime.runtime_support.session_fence import SessionWritesPending

logger = logging.getLogger(__name__)


class WorkspaceFile(BaseModel):
    """Current object metadata, not a published Control Plane document."""

    path: str
    name: str
    size: int
    modified: datetime | None


class _ConversationFilesystemPurgeResponse(BaseModel):
    """Stable acknowledgement for an idempotent runtime filesystem purge."""

    purged: bool


def build_conversation_filesystem_router(
    security_enabled: bool,
    authenticated_user: Callable[..., KeycloakUser | None],
    purge_subject: Callable[..., KeycloakUser | None],
) -> APIRouter:
    router = APIRouter()

    async def readable_workspace(
        session_id: str,
        http_request: Request,
        caller: KeycloakUser | None = Depends(authenticated_user),
    ) -> ConversationTextNamespacePort:
        # Independent reads use current CP authority, never a turn's admission.
        await authorize_history_read(
            session_id, caller, http_request.headers.get("Authorization")
        )
        storage = get_runtime_context().config.filesystem
        if storage is None:
            raise HTTPException(503, "Conversation filesystem unavailable")
        return ConversationFilesystemService(storage, session_id).scratchpad()

    @router.get(
        "/sessions/{session_id}/workspace/files",
        operation_id="list_session_workspace_files",
        response_model=list[WorkspaceFile],
    )
    async def list_session_workspace_files(
        response: Response,
        workspace: ConversationTextNamespacePort = Depends(readable_workspace),
    ) -> list[WorkspaceFile]:
        """List the current root workspace, excluding runtime-internal mounts."""
        try:
            entries = await workspace.list_metadata()
        except ConversationScratchpadStorageError:
            raise HTTPException(503, "Conversation filesystem unavailable") from None
        response.headers["Cache-Control"] = "no-store"
        return [
            WorkspaceFile(
                path=entry.path,
                name=PurePosixPath(entry.path).name,
                size=entry.size,
                modified=entry.modified,
            )
            for entry in entries
            if entry.path.split("/", 1)[0] != ".deep"
        ]

    @router.get(
        "/sessions/{session_id}/workspace/content",
        operation_id="read_session_workspace_file",
        response_class=Response,
        responses={200: {"content": {"text/plain": {"schema": {"type": "string"}}}}},
    )
    async def read_session_workspace_file(
        path: str = Query(min_length=1, max_length=4096),
        workspace: ConversationTextNamespacePort = Depends(readable_workspace),
    ) -> Response:
        """Download current bytes; never execute or render agent-authored HTML."""
        if path.split("/", 1)[0] == ".deep":
            raise HTTPException(404, "Workspace file unavailable")
        try:
            content = await workspace.read_bytes(path)
        except (
            ConversationScratchpadInvalidPathError,
            ConversationScratchpadFileNotFoundError,
        ):
            raise HTTPException(404, "Workspace file unavailable") from None
        except ConversationScratchpadStorageError:
            raise HTTPException(503, "Conversation filesystem unavailable") from None
        return Response(
            content,
            media_type="text/plain",
            headers={
                "Cache-Control": "no-store",
                "X-Content-Type-Options": "nosniff",
                "Content-Disposition": f"attachment; filename*=UTF-8''{quote(PurePosixPath(path).name, safe='')}",
            },
        )

    @router.delete(
        "/sessions/{session_id}/workspace/content",
        operation_id="delete_session_workspace_file",
        status_code=204,
        response_class=Response,
    )
    async def delete_session_workspace_file(
        path: str = Query(min_length=1, max_length=4096),
        workspace: ConversationTextNamespacePort = Depends(readable_workspace),
    ) -> Response:
        # Only a listed file can be deleted; never expose recursive directory removal.
        if path.split("/", 1)[0] == ".deep":
            raise HTTPException(404, "Workspace file unavailable")
        try:
            if not any(entry.path == path for entry in await workspace.list_metadata()):
                raise HTTPException(404, "Workspace file unavailable")
            await workspace.delete(path, recursive=False)
        except (
            ConversationScratchpadInvalidPathError,
            ConversationScratchpadFileNotFoundError,
        ):
            raise HTTPException(404, "Workspace file unavailable") from None
        except ConversationScratchpadStorageError:
            raise HTTPException(503, "Conversation filesystem unavailable") from None
        return Response(status_code=204)

    @router.delete(
        "/sessions/{session_id}",
        response_model=_ConversationFilesystemPurgeResponse,
    )
    async def purge_session(
        http_request: Request,
        session_id: str,
        caller: KeycloakUser | None = Depends(purge_subject),
    ) -> _ConversationFilesystemPurgeResponse:
        """Close object writes permanently, then erase conversation files.

        Only platform maintenance may perform physical lifecycle erasure.
        """
        refuse_reserved_session_id(session_id)
        if security_enabled and not await caller_can_manage_platform(
            caller, http_request.headers.get("Authorization")
        ):
            raise HTTPException(status_code=403, detail="Access denied.")
        bind_operation_context(session_id=session_id)
        runtime = get_runtime_context().config
        fence = runtime.session_fence
        if fence is None:
            raise HTTPException(status_code=503, detail="session_purge_unavailable")
        if runtime.filesystem is None:
            raise HTTPException(
                status_code=503, detail="session_filesystem_unavailable"
            )
        try:
            await fence.close(session_id)
            # The delimiter keeps neighbouring sessions isolated; erase every
            # namespace, including namespaces removed from a newer capability.
            await ConversationFilesystemService(runtime.filesystem, session_id).purge()
            await fence.acknowledge_purge(session_id)
        except SessionWritesPending as exc:
            bind_operation_context(purge_stage="filesystem_writes_pending")
            raise HTTPException(
                status_code=503, detail="session_writes_pending"
            ) from exc
        except Exception as exc:
            logger.warning("Session purge failed: %s", type(exc).__name__)
            raise HTTPException(
                status_code=503, detail="session_purge_unavailable"
            ) from exc
        return _ConversationFilesystemPurgeResponse(purged=True)

    return router
