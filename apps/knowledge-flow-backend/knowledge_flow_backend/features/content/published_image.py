# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Read only the fixed raster artifact from an authorized published generation."""

import asyncio
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response
from fred_core.documents.access import SpaceNotFoundError, SpacePendingDeletionError, published_artifact, resolve_scope
from fred_core.documents.image_preview import IMAGE_PREVIEW_MAX_BYTES, IMAGE_PREVIEW_TYPES
from fred_core.documents.transport import DocumentAccessContext
from fred_core.security.delegation import AssertedUser
from fred_core.sql.bounded_work import BoundedSqlWork
from fred_knowledge.artifacts.contracts import Artifact
from minio.error import S3Error

from knowledge_flow_backend.application_context import ApplicationContext
from knowledge_flow_backend.features.document_scope import document_access_context
from knowledge_flow_backend.security.weaver_admission import _space_error, delegated_person


async def published_image(person: AssertedUser, document_uid: str, access: DocumentAccessContext) -> Response:
    context = ApplicationContext.get_instance()
    try:
        document_id = UUID(document_uid)
    except ValueError:
        raise HTTPException(status_code=404, detail="document_not_found") from None
    try:
        async with context.get_pg_async_engine().connect() as conn:
            scope = await resolve_scope(conn, access, user_id=person.uid)
            for path, mime in IMAGE_PREVIEW_TYPES.items():
                artifact = await published_artifact(conn, scope, document_id, path)
                if artifact is not None:
                    break
            else:
                raise HTTPException(status_code=404, detail="document_not_found")
    except (SpaceNotFoundError, SpacePendingDeletionError) as exc:
        raise _space_error(exc) from None
    if not 0 < artifact.size <= IMAGE_PREVIEW_MAX_BYTES:
        raise HTTPException(status_code=502, detail="image_preview_invalid")
    try:
        content = await asyncio.to_thread(
            context.get_published_artifact_reader().read_bytes,
            artifact.prefix,
            Artifact(path=path, size=artifact.size, sha256=artifact.sha256),
        )
    except S3Error as exc:
        if exc.code in ("NoSuchKey", "NoSuchObject"):
            raise HTTPException(status_code=404, detail="document_not_found") from None
        raise
    # Storage integrity is checked by ArtifactReader; reject a mislabeled artifact too.
    signature = b"\x89PNG\r\n\x1a\n" if mime == "image/png" else b"\xff\xd8\xff"
    if len(content) != artifact.size or not content.startswith(signature):
        raise HTTPException(status_code=502, detail="image_preview_invalid")
    return Response(content, media_type=mime, headers={"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"})


class ImageController:
    def __init__(self, router: APIRouter):
        work = BoundedSqlWork(4, queued=4)

        @router.get(
            "/documents/{document_uid}/image",
            tags=["Documents"],
            operation_id="get_document_image",
            response_class=Response,
            responses={200: {"content": {mime: {"schema": {"type": "string", "format": "binary"}} for mime in IMAGE_PREVIEW_TYPES.values()}}, 502: {"description": "Invalid published image artifact"}},
            summary="Read a document's published image preview",
            description="Returns a verified generated PNG or JPEG up to 4 MiB within the admitted document context. Originals and arbitrary artifact paths are never read. Missing or non-visible images return 404.",
        )
        async def image(
            document_uid: str,
            context: DocumentAccessContext = Depends(document_access_context),
            person: AssertedUser = Depends(delegated_person),
        ) -> Response:
            try:
                # A timed-out/cancelled request leaves its permit with the SQL/I/O task
                # until actual completion; cancelling a thread does not stop its read.
                return await work.run(lambda: published_image(person, document_uid, context), timeout=30, finish_on_cancel=True)
            except TimeoutError:
                raise HTTPException(status_code=503, detail="image_preview_unavailable") from None
