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

"""The writable_document capability's own routes (#1905, RFC §9.1).

Auto-mounted by the pod under `/capabilities/writable_document` with the same
bearer the pod validates for `/agents/*`. The pod applies its explicit admission
guard (including terms). Like the conversation's other drafts, handlers accept
only the person's own credential, never a delegated run or a workload, and check
with Control Plane that the person can still read the conversation (the same
404 as its history), then authorize `row.user_id == user.uid` (404 on missing,
403 on a foreign user). Typed request/response models so the per-capability
OpenAPI dump generates a fully-typed RTK Query slice.

The route `operation_id`s are stable and meaningful because they become the
generated frontend hook names (`listWritableDocuments`, `getWritableDocument`,
`updateWritableDocument`, `exportWritableDocument`).
"""

from __future__ import annotations

import hashlib
import re
from datetime import datetime
from enum import Enum
from typing import Annotated, List, Optional
from urllib.parse import quote

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from fastapi.responses import Response, StreamingResponse
from fred_core import AssertedUser, KeycloakUser
from fred_core.security.oidc import authenticate_request
from fred_runtime.app.history_access import (
    authorize_history_read,
    require_history_person,
)
from pydantic import BaseModel, Field

from fred_capability_writable_document.docx_export import markdown_to_docx_bytes
from fred_capability_writable_document.store import (
    WritableDocumentAuthor,
    WritableDocumentRecord,
    get_writable_document_store,
)

_DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
_MARKDOWN_MIME = "text/markdown"


class WritableDocumentExportFormat(str, Enum):
    """Supported export formats (future-proofed as an enum)."""

    docx = "docx"
    md = "md"


class WritableDocumentResponse(BaseModel):
    """Writable document as returned to the frontend."""

    session_id: str
    document_id: str
    title: str
    content_md: str
    updated_by: WritableDocumentAuthor
    created_at: Optional[datetime] = None
    updated_at: Optional[datetime] = None

    @classmethod
    def from_record(cls, record: WritableDocumentRecord) -> "WritableDocumentResponse":
        return cls(
            session_id=record.session_id,
            document_id=record.document_id,
            title=record.title,
            content_md=record.content_md,
            updated_by=record.updated_by,
            created_at=record.created_at,
            updated_at=record.updated_at,
        )


class WritableDocumentUpdate(BaseModel):
    """Payload for a user edit of a writable document."""

    content_md: str
    title: Optional[str] = Field(default=None)


def _sanitize_filename(name: str) -> str:
    """Make a safe, non-empty filename stem from a document title."""
    cleaned = re.sub(r"[^\w\-. ]+", "", name).strip().replace(" ", "_")
    return cleaned or "document"


Caller = Annotated[KeycloakUser | AssertedUser, Depends(authenticate_request)]


def _person(request: Request, caller: Caller) -> KeycloakUser:
    """A draft's content is the person's own: a delegated run or a workload never
    reads or changes it, so it cannot reach the person's other conversations."""
    return require_history_person(caller, request.headers.get("Authorization"))


async def _reader(session_id: str, request: Request, caller: Caller) -> KeycloakUser:
    """The person, while Control Plane still lets them read the conversation.

    A draft exists only after a turn, which binds the conversation: no space is
    needed to locate it."""
    return await authorize_history_read(
        session_id, caller, request.headers.get("Authorization")
    )


Person = Annotated[KeycloakUser, Depends(_person)]
Reader = Annotated[KeycloakUser, Depends(_reader)]


async def _authorized_record(
    session_id: str, document_id: str, user: KeycloakUser
) -> WritableDocumentRecord:
    """Fetch one document and authorize the caller (404 missing / 403 foreign)."""
    record = await get_writable_document_store().get(session_id, document_id)
    if record is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Writable document {document_id} not found for session {session_id}.",
        )
    if record.user_id != user.uid:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You are not allowed to access this document.",
        )
    return record


def build_router() -> APIRouter:
    """Build the capability's APIRouter (no prefix — the pod mounts it under
    `/capabilities/writable_document`)."""

    router = APIRouter(tags=["Writable Documents"])

    @router.get(
        "/sessions/{session_id}/documents",
        response_model=List[WritableDocumentResponse],
        operation_id="listWritableDocuments",
        summary="List writable documents for a session",
    )
    async def list_writable_documents(
        session_id: str,
        request: Request,
        user: Person,
    ) -> List[WritableDocumentResponse]:
        records = await get_writable_document_store().list_for_session(session_id)
        # A session belongs to one user; still scope by user_id defensively.
        mine = [r for r in records if r.user_id == user.uid]
        # No draft yet (as before the first turn binds the conversation): nothing
        # to protect, so no Control Plane round trip.
        if mine:
            await authorize_history_read(
                session_id, user, request.headers.get("Authorization")
            )
        return [WritableDocumentResponse.from_record(r) for r in mine]

    @router.get(
        "/sessions/{session_id}/documents/{document_id}",
        response_model=WritableDocumentResponse,
        operation_id="getWritableDocument",
        summary="Get a single writable document",
    )
    async def get_writable_document(
        session_id: str,
        document_id: str,
        user: Reader,
    ) -> WritableDocumentResponse:
        record = await _authorized_record(session_id, document_id, user)
        return WritableDocumentResponse.from_record(record)

    @router.put(
        "/sessions/{session_id}/documents/{document_id}",
        response_model=WritableDocumentResponse,
        operation_id="updateWritableDocument",
        summary="Update a writable document (user edit)",
    )
    async def update_writable_document(
        session_id: str,
        document_id: str,
        payload: WritableDocumentUpdate,
        user: Reader,
    ) -> WritableDocumentResponse:
        existing = await _authorized_record(session_id, document_id, user)
        # A user edit: mark authorship user, CLEAR agent_notified_at so the
        # middleware re-notifies the agent, preserve created_at (the store does).
        try:
            updated = await get_writable_document_store().upsert(
                WritableDocumentRecord(
                    session_id=session_id,
                    document_id=document_id,
                    user_id=existing.user_id,
                    title=payload.title
                    if payload.title is not None
                    else existing.title,
                    content_md=payload.content_md,
                    updated_by="user",
                    agent_notified_at=None,
                    created_at=existing.created_at,
                ),
                require_existing=True,
            )
        except LookupError:
            raise HTTPException(404, "Document no longer exists") from None
        return WritableDocumentResponse.from_record(updated)

    @router.delete(
        "/sessions/{session_id}/documents/{document_id}",
        operation_id="deleteWritableDocument",
        status_code=204,
        response_class=Response,
    )
    async def delete_writable_document(
        session_id: str,
        document_id: str,
        user: Reader,
    ) -> Response:
        await _authorized_record(session_id, document_id, user)
        await get_writable_document_store().delete(session_id, document_id, user.uid)
        return Response(status_code=204)

    @router.get(
        "/sessions/{session_id}/documents/{document_id}/export",
        operation_id="exportWritableDocument",
        summary="Export a writable document (Word .docx or Markdown)",
    )
    async def export_writable_document(
        session_id: str,
        document_id: str,
        user: Reader,
        format: WritableDocumentExportFormat = Query(WritableDocumentExportFormat.docx),
        expected_sha256: str | None = Query(default=None, pattern=r"^[0-9a-f]{64}$"),
    ) -> StreamingResponse:
        record = await _authorized_record(session_id, document_id, user)
        source_digest = hashlib.sha256(record.content_md.encode("utf-8")).hexdigest()
        if expected_sha256 is not None and source_digest != expected_sha256:
            raise HTTPException(status_code=409, detail="The saved document changed")

        if format is WritableDocumentExportFormat.md:
            # The document is stored as Markdown, so this is a passthrough.
            data = record.content_md.encode("utf-8")
            media_type = _MARKDOWN_MIME
        else:
            data = markdown_to_docx_bytes(
                record.content_md,
                title=record.title,
                author=user,
            )
            media_type = _DOCX_MIME

        stem = re.sub(r"\.(md|docx)$", "", record.title, flags=re.IGNORECASE)
        filename = f"{_sanitize_filename(stem)}.{format.value}"
        quoted_filename = quote(filename)
        if quoted_filename != filename:
            content_disposition = f"attachment; filename*=utf-8''{quoted_filename}"
        else:
            content_disposition = f'attachment; filename="{filename}"'
        headers = {
            "Content-Disposition": content_disposition,
            "X-Source-Sha256": source_digest,
            "Cache-Control": "no-store",
        }
        return StreamingResponse(iter([data]), media_type=media_type, headers=headers)

    return router
