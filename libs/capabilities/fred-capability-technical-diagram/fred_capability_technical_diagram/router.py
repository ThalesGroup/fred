# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Exact published revisions, authorized through native conversation access."""

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from fred_core import KeycloakUser
from fred_core.security.oidc import authenticate_request
from fred_runtime.app.history_access import authorize_history_read
from pydantic import StringConstraints

from .store import DiagramRef, DiagramStore

MIME = "application/vnd.jgraph.mxfile"
DiagramId = Annotated[str, StringConstraints(pattern=r"^[a-f0-9-]{36}$")]
RevisionId = Annotated[str, StringConstraints(pattern=r"^[a-f0-9]{64}$")]
User = Annotated[KeycloakUser, Depends(authenticate_request)]


def build_router() -> APIRouter:
    router = APIRouter(tags=["Technical diagrams"])

    async def visible(
        session_id: str,
        user: User,
        request: Request,
        space_id: str | None = Query(default=None),
    ) -> None:
        await authorize_history_read(
            session_id, user, request.headers.get("authorization"), space_id=space_id
        )

    @router.get(
        "/sessions/{session_id}/diagrams",
        operation_id="listTechnicalDiagrams",
        dependencies=[Depends(visible)],
    )
    async def list_diagrams(session_id: str) -> list[DiagramRef]:
        return await DiagramStore().list(session_id)

    @router.get(
        "/sessions/{session_id}/diagrams/{diagram_id}/revisions/{revision_id}",
        operation_id="getTechnicalDiagramRevision",
        dependencies=[Depends(visible)],
        responses={200: {"content": {MIME: {"schema": {"type": "string"}}}}},
        response_class=Response,
    )
    async def get_revision(
        session_id: str, diagram_id: DiagramId, revision_id: RevisionId
    ) -> Response:
        row = await DiagramStore().read(session_id, diagram_id, revision_id)
        if row is None:
            raise HTTPException(404, "Diagram revision unavailable.")
        return Response(
            row.xml, media_type=MIME, headers={"Cache-Control": "private, no-store"}
        )

    return router
