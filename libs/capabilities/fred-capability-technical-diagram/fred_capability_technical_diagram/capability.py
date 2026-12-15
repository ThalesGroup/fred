# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from typing import Annotated, Any, Literal, cast
from uuid import NAMESPACE_URL, uuid5

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fred_core import KeycloakUser
from fred_core.history.postgres_history_store import PostgresHistoryStore
from fred_core.security.oidc import require_own_credential
from fred_runtime.app.dependencies import get_pod_container
from fred_runtime.app.session_visibility import owner_hidden_sessions
from fred_runtime.runtime_context import get_runtime_context
from fred_sdk.contracts.capability.base import AgentCapability
from fred_sdk.contracts.capability.context import (
    CapabilityContext,
    CapabilityIdentity,
    EmptyModel,
)
from fred_sdk.contracts.capability.manifest import CapabilityManifest, SidePanelSpec
from fred_sdk.contracts.context import ToolInvocationResult, UiPart
from fred_sdk.contracts.execution import is_managed_fork_session_id
from langchain_core.tools import BaseTool, InjectedToolCallId, tool
from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    ValidationError,
    model_validator,
)
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncConnection
from sqlalchemy.sql import Select

from .diagram import (
    Diagram,
    DiagramError,
    ElementId,
    Node,
    Operations,
    PositionedDiagram,
    Undo,
    UndoCursor,
    patch,
    position,
)
from .store import (
    LIVE,
    DiagramConflict,
    DiagramRef,
    DiagramStore,
    Head,
    Revision,
    copy_revisions,
    payload,
    publish,
)

CAPABILITY = "technical_diagram"
MIME = "application/vnd.jgraph.mxfile"
DiagramId = Annotated[str, StringConstraints(pattern=r"^[a-f0-9-]{36}$")]
RevisionId = Annotated[str, StringConstraints(pattern=r"^[a-f0-9]{64}$")]
_ERRORS = (DiagramConflict, DiagramError, ValidationError, PermissionError)
User = Annotated[KeycloakUser, Depends(require_own_credential)]


class DiagramPart(DiagramRef):
    type: Literal["technical_diagram"] = "technical_diagram"


class DiagramTurnOptions(BaseModel):
    model_config = ConfigDict(extra="forbid")

    diagram_id: DiagramId | None = None
    revision_id: RevisionId | None = None

    @model_validator(mode="after")
    def complete_selection(self) -> DiagramTurnOptions:
        if (self.diagram_id is None) != (self.revision_id is None):
            raise ValueError("A diagram selection requires a revision.")
        return self


def _store() -> DiagramStore:
    history = get_runtime_context().config.history_store
    if not isinstance(history, PostgresHistoryStore):
        raise DiagramConflict("Technical diagrams require managed SQL history.")
    return DiagramStore(history.sessions)


def _scope(identity: CapabilityIdentity) -> tuple[str, str, str]:
    if (
        not identity.session_id
        or not identity.exchange_id
        or not identity.agent_instance_id
    ):
        raise DiagramConflict("Technical diagrams require a managed conversation.")
    return identity.session_id, identity.user_id, identity.exchange_id


def _result(ref: DiagramRef) -> tuple[str, ToolInvocationResult]:
    part = DiagramPart(**ref.model_dump())
    return (
        f"Prepared {ref.title}. diagram_id={ref.diagram_id}, revision_id={ref.revision_id}. "
        "The completed reply provides an Open diagram button for the published revision. "
        "Refer to that button in plain text and omit links to this diagram.",
        ToolInvocationResult(tool_ref=CAPABILITY, ui_parts=(cast(UiPart, part),)),
    )


def _error(exc: Exception) -> tuple[str, ToolInvocationResult]:
    return str(exc), ToolInvocationResult(tool_ref=CAPABILITY, is_error=True)


def _tools(ctx: CapabilityContext[EmptyModel, DiagramTurnOptions]) -> list[BaseTool]:
    @tool("create_technical_diagram", response_format="content_and_artifact")
    async def create_technical_diagram(
        diagram: Diagram,
        tool_call_id: Annotated[str, InjectedToolCallId],
        new_tab: bool = False,
    ) -> tuple[str, ToolInvocationResult]:
        """Create a separate native draw.io diagram in a new tab.

        Set new_tab only if the user requests an additional diagram with distinct
        content or title. Use edit_technical_diagram for changes to an existing
        diagram, including colors and spacing.
        """
        try:
            session_id, _, exchange_id = _scope(ctx.identity)
            diagram_id = str(
                uuid5(NAMESPACE_URL, f"{session_id}:{exchange_id}:{tool_call_id}")
            )
            store = _store()
            if previous := await store.receipt(ctx.identity, tool_call_id):
                return _result(previous)
            data = await asyncio.to_thread(lambda: payload(position(diagram)))
            return _result(
                await store.stage(
                    ctx.identity,
                    diagram_id,
                    None,
                    diagram.title,
                    data,
                    tool_call_id,
                    require_empty_conversation=not new_tab,
                )
            )
        except _ERRORS as exc:
            return _error(exc)
        except DBAPIError:
            return _error(
                DiagramConflict(
                    "Could not save this diagram. Inspect the current state before retrying."
                )
            )

    @tool("inspect_technical_diagram", response_format="content_and_artifact")
    async def inspect_technical_diagram(
        diagram_id: DiagramId | None = None,
        revision_id: RevisionId | None = None,
        element_ids: Annotated[list[ElementId], Field(max_length=30)] | None = None,
        offset: Annotated[int, Field(ge=0, le=550)] = 0,
    ) -> tuple[str, ToolInvocationResult]:
        """List diagrams or inspect a revision's nodes and links. Read more elements with offset."""
        try:
            session_id, user_id, exchange_id = _scope(ctx.identity)
            store = _store()
            refs = (
                await store.list(session_id, user_id, exchange_id)
                if not diagram_id or not revision_id
                else []
            )
            if diagram_id is None:
                listing = "\n".join(
                    f"{r.title}: diagram_id={r.diagram_id}, revision_id={r.revision_id}"
                    for r in refs
                )
                selected = ctx.turn_options
                hint = (
                    f"Displayed diagram: {selected.diagram_id}, revision {selected.revision_id}.\n"
                    if selected.diagram_id
                    else ""
                )
                return hint + (
                    listing or "There are no diagrams in this conversation."
                ), ToolInvocationResult(tool_ref=CAPABILITY)
            version = revision_id or next(
                (item.revision_id for item in refs if item.diagram_id == diagram_id),
                None,
            )
            if version is None:
                raise DiagramConflict(
                    "That diagram is unavailable in this conversation."
                )
            data = await store.read(
                session_id,
                user_id,
                diagram_id,
                version,
                exchange_id,
                field=Revision.graph_json,
            )
            if data is None:
                raise DiagramConflict("That revision is unavailable.")
            positioned = await asyncio.to_thread(
                PositionedDiagram.model_validate_json, data
            )
            graph = positioned.diagram
            ids = set(element_ids or ())
            elements: list[BaseModel] = [
                node
                for node in graph.nodes
                if not ids or node.id in ids or node.parent in ids
            ]
            elements.extend(
                edge
                for edge in graph.edges
                if not ids or ids.intersection((edge.id, edge.source, edge.target))
            )
            window = elements[offset : offset + 30]
            body = "\n".join(
                json.dumps(
                    {
                        **element.model_dump(),
                        "geometry": positioned.boxes[element.id].model_dump(),
                    },
                    ensure_ascii=False,
                )
                if isinstance(element, Node)
                else element.model_dump_json()
                for element in window
            )
            page = (
                f"\nMore elements at offset={offset + 30}."
                if offset + 30 < len(elements)
                else ""
            )
            return (
                f"{graph.title} revision_id={version} spacing={positioned.spacing}px\n{body}{page}",
                ToolInvocationResult(tool_ref=CAPABILITY),
            )
        except _ERRORS as exc:
            return _error(exc)

    @tool("edit_technical_diagram", response_format="content_and_artifact")
    async def edit_technical_diagram(
        operations: Operations,
        tool_call_id: Annotated[str, InjectedToolCallId],
        diagram_id: DiagramId | None = None,
        base_revision_id: RevisionId | None = None,
        relayout: bool = False,
    ) -> tuple[str, ToolInvocationResult]:
        """Apply changes by element ID. Supply another diagram ID when the user identifies it.

        For a generic request, omit diagram_id to target the displayed diagram.
        Use update_nodes for labels, shapes, group membership and colors.
        Use update_edges for endpoints, labels, colors, dashes and arrow direction.
        Use move_node for placement relative to a sibling, set_node_geometry for
        exact coordinates or sizes, and arrange_nodes for alignment, rows or columns.
        For a horizontal line with gaps, use arrange_nodes with alignment="row".
        Use set_spacing for a new gap across the diagram, or undo alone to restore
        the previous published state in the same tab.
        For a second edit in the same response, use the revision returned by the first.
        Only set relayout when the user requests or agrees to a global re-layout.
        """
        try:
            session_id, user_id, exchange_id = _scope(ctx.identity)
            selected = ctx.turn_options
            target = diagram_id or selected.diagram_id
            version = base_revision_id
            if target == selected.diagram_id:
                version = version or selected.revision_id
            store = _store()
            if previous := await store.receipt(ctx.identity, tool_call_id):
                return _result(previous)
            if target is None or version is None:
                refs = await store.list(session_id, user_id, exchange_id)
                if target is None and len(refs) == 1:
                    target = refs[0].diagram_id
                version = version or next(
                    (ref.revision_id for ref in refs if ref.diagram_id == target), None
                )
            if target is None or version is None:
                raise DiagramConflict("Inspect the diagrams and ask which one to edit.")
            current = await store.read(
                session_id,
                user_id,
                target,
                version,
                exchange_id,
                field=Revision.graph_json,
            )
            if current is None:
                raise DiagramConflict(
                    "That revision is unavailable. Inspect the diagram again."
                )
            graph = await asyncio.to_thread(
                PositionedDiagram.model_validate_json, current
            )
            undo = len(operations) == 1 and isinstance(operations[0], Undo)
            if undo:
                if relayout:
                    raise DiagramError(
                        "Undo restores the previous layout as published."
                    )
                previous = await store.previous_revision(
                    ctx.identity,
                    target,
                    version,
                    graph.undo_cursor.rank if graph.undo_cursor else None,
                )
                if previous is None:
                    raise DiagramError(
                        "There is no earlier published revision of this diagram to restore."
                    )
                changed, data = await asyncio.to_thread(
                    _restore, *previous, exchange_id
                )
            else:
                changed, data = await asyncio.to_thread(
                    _apply, graph, operations, relayout
                )
            return _result(
                await store.stage(
                    ctx.identity,
                    target,
                    version,
                    changed.diagram.title,
                    data,
                    tool_call_id,
                    require_published_base=undo,
                )
            )
        except _ERRORS as exc:
            return _error(exc)
        except DBAPIError:
            return _error(
                DiagramConflict(
                    "Could not save this diagram. Inspect the current state before retrying."
                )
            )

    return [create_technical_diagram, inspect_technical_diagram, edit_technical_diagram]


def _apply(graph: PositionedDiagram, operations: Operations, relayout: bool):
    changed = patch(graph, operations, relayout=relayout)
    if changed.diagram == graph.diagram and changed.boxes == graph.boxes:
        raise DiagramError(
            "The diagram is unchanged. Inspect the current values and specify the desired change."
        )
    return changed, payload(changed)


def _restore(rank: int, graph: str, xml: bytes, exchange_id: str):
    previous = PositionedDiagram.model_validate_json(graph)
    restored = previous.model_copy(
        update={
            "undo_cursor": UndoCursor(
                rank=previous.undo_cursor.rank if previous.undo_cursor else rank,
                exchange_id=exchange_id,
            )
        }
    )
    return restored, payload(restored, xml=xml)


def _router() -> APIRouter:
    router = APIRouter(tags=["Technical diagrams"])

    async def require_visible(session_id: str, user: User, request: Request) -> None:
        history = get_runtime_context().config.history_store
        if not isinstance(
            history, PostgresHistoryStore
        ) or not await history.session_belongs_to_user(session_id, user.uid):
            raise HTTPException(404, "Conversation unavailable.")
        if not is_managed_fork_session_id(session_id) and await owner_hidden_sessions(
            get_pod_container(request),
            user.uid,
            request.headers.get("Authorization"),
            [session_id],
        ):
            raise HTTPException(404, "Conversation unavailable.")

    @router.get("/sessions/{session_id}/diagrams", operation_id="listTechnicalDiagrams")
    async def list_diagrams(
        session_id: str, user: User, request: Request
    ) -> list[DiagramRef]:
        await require_visible(session_id, user, request)
        return await _store().list(session_id, user.uid)

    @router.get(
        "/sessions/{session_id}/diagrams/{diagram_id}/revisions/{revision_id}",
        operation_id="getTechnicalDiagramRevision",
        responses={200: {"content": {MIME: {"schema": {"type": "string"}}}}},
        response_class=Response,
    )
    async def get_revision(
        session_id: str,
        diagram_id: DiagramId,
        revision_id: RevisionId,
        user: User,
        request: Request,
    ) -> Response:
        await require_visible(session_id, user, request)
        store = _store()
        data = await store.read(
            session_id, user.uid, diagram_id, revision_id, field=Revision.xml
        )
        if data is None and is_managed_fork_session_id(session_id):
            data = await store.read_inherited_revision(
                session_id, user.uid, diagram_id, revision_id
            )
        if data is None:
            raise HTTPException(404, "Diagram revision unavailable.")
        return Response(
            data, media_type=MIME, headers={"Cache-Control": "private, no-store"}
        )

    return router


class TechnicalDiagramCapability(
    AgentCapability[EmptyModel, EmptyModel, DiagramTurnOptions]
):
    ConfigModel = EmptyModel
    TurnOptionsModel = DiagramTurnOptions
    conversation_publication_kind = CAPABILITY
    conversation_state_tables = (Head.__tablename__,)
    conversation_cleanup_tables = (Revision.__tablename__,)
    require_ready_fork_routes = True
    manifest = CapabilityManifest(
        id=CAPABILITY,
        version="1.0.0",
        name="capability.technical_diagram.name",
        description="capability.technical_diagram.description",
        icon="schema",
        available_to_subagents=False,
        supports_default_activation=True,
        tables=[Head, Revision],
        chat_parts=[DiagramPart],
        side_panels=[SidePanelSpec(widget=CAPABILITY)],
        router=_router(),
    )

    @classmethod
    def migrations_location(cls) -> str:
        return str(Path(__file__).parent / "migrations")

    async def conversation_state_keys(
        self, connection: AsyncConnection, session_id: str
    ):
        return {(Head.__tablename__, "exchange_id"): [LIVE]}

    async def copy_conversation_version_assets(
        self,
        connection: AsyncConnection,
        source_session_id: str,
        target_session_id: str,
        versions: Select[tuple[Any]],
        max_bytes: int,
    ) -> int:
        return await copy_revisions(
            connection, source_session_id, target_session_id, versions, max_bytes
        )

    async def publish_conversation_parts(
        self,
        connection: AsyncConnection,
        identity: CapabilityIdentity,
        parts: list[dict[str, Any]],
    ) -> list[dict[str, Any]]:
        return await publish(connection, identity, parts)

    def tools(
        self, ctx: CapabilityContext[EmptyModel, DiagramTurnOptions]
    ) -> list[BaseTool]:
        return _tools(ctx)
