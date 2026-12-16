# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

from __future__ import annotations

import asyncio
import json
from collections.abc import Mapping
from pathlib import Path
from typing import Annotated, Any, Literal
from uuid import NAMESPACE_URL, uuid5

from fred_sdk.contracts.capability import (
    AgentCapability,
    CapabilityContext,
    CapabilityIdentity,
    CapabilityManifest,
    EmptyModel,
    SidePanelSpec,
)
from fred_sdk.contracts.capability.fork import CapabilityForkState
from fred_sdk.contracts.capability.preparation import CapabilityObjects
from fred_sdk.contracts.context import (
    ToolFailure,
    ToolFailureCode,
    ToolInvocationResult,
)
from langchain_core.tools import BaseTool, InjectedToolCallId, tool
from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from . import fork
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
from .router import DiagramId, RevisionId, build_router
from .store import DiagramConflict, DiagramRef, DiagramStore, Head, Revision, payload

CAPABILITY = "technical_diagram"
_ERRORS = (DiagramConflict, DiagramError, ValidationError, PermissionError)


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


def _scope(ctx: CapabilityContext[EmptyModel, DiagramTurnOptions]) -> tuple[str, str]:
    if not ctx.identity.session_id or not ctx.exchange_id or ctx.turn_writing is None:
        raise DiagramConflict("Technical diagrams require a managed conversation turn.")
    return ctx.identity.session_id, ctx.exchange_id


def _result(ref: DiagramRef) -> tuple[str, ToolInvocationResult]:
    return (
        f"Prepared {ref.title}. diagram_id={ref.diagram_id}, revision_id={ref.revision_id}. "
        "The completed reply provides an Open diagram button for the published revision. "
        "Refer to that button in plain text and omit links to this diagram.",
        ToolInvocationResult(tool_ref=CAPABILITY),
    )


def _error(exc: Exception) -> tuple[str, ToolInvocationResult]:
    return str(exc), ToolInvocationResult(
        tool_ref=CAPABILITY, failure=ToolFailure(code=ToolFailureCode.invalid_arguments)
    )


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
            session_id, exchange_id = _scope(ctx)
            diagram_id = str(
                uuid5(NAMESPACE_URL, f"{session_id}:{exchange_id}:{tool_call_id}")
            )
            store = DiagramStore()
            if previous := await store.receipt(session_id, exchange_id, tool_call_id):
                return _result(previous)
            data = await asyncio.to_thread(lambda: payload(position(diagram)))
            assert ctx.turn_writing is not None
            async with ctx.turn_writing() as sql:
                ref = await store.stage(
                    sql,
                    session_id,
                    exchange_id,
                    diagram_id,
                    None,
                    diagram.title,
                    data,
                    tool_call_id,
                    require_empty_conversation=not new_tab,
                )
            return _result(ref)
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
            session_id, exchange_id = _scope(ctx)
            store = DiagramStore()
            refs = (
                await store.list(session_id, exchange_id)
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
                diagram_id,
                version,
                exchange_id,
            )
            if data is None:
                raise DiagramConflict("That revision is unavailable.")
            positioned = await asyncio.to_thread(
                PositionedDiagram.model_validate_json, data.graph_json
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
            session_id, exchange_id = _scope(ctx)
            selected = ctx.turn_options
            target = diagram_id or selected.diagram_id
            version = base_revision_id
            if target == selected.diagram_id:
                version = version or selected.revision_id
            store = DiagramStore()
            if previous := await store.receipt(session_id, exchange_id, tool_call_id):
                return _result(previous)
            if target is None or version is None:
                refs = await store.list(session_id, exchange_id)
                if target is None and len(refs) == 1:
                    target = refs[0].diagram_id
                version = version or next(
                    (ref.revision_id for ref in refs if ref.diagram_id == target), None
                )
            if target is None or version is None:
                raise DiagramConflict("Inspect the diagrams and ask which one to edit.")
            current = await store.read(
                session_id,
                target,
                version,
                exchange_id,
            )
            if current is None:
                raise DiagramConflict(
                    "That revision is unavailable. Inspect the diagram again."
                )
            graph = await asyncio.to_thread(
                PositionedDiagram.model_validate_json, current.graph_json
            )
            undo = len(operations) == 1 and isinstance(operations[0], Undo)
            if undo:
                if relayout:
                    raise DiagramError(
                        "Undo restores the previous layout as published."
                    )
                previous = await store.previous_revision(
                    session_id,
                    target,
                    version,
                    graph.undo_cursor.rank if graph.undo_cursor else None,
                )
                if previous is None:
                    raise DiagramError(
                        "There is no earlier published revision of this diagram to restore."
                    )
                changed, data = await asyncio.to_thread(
                    _restore, previous.seq, previous.graph_json, previous.xml
                )
            else:
                changed, data = await asyncio.to_thread(
                    _apply, graph, operations, relayout
                )
            assert ctx.turn_writing is not None
            async with ctx.turn_writing() as sql:
                ref = await store.stage(
                    sql,
                    session_id,
                    exchange_id,
                    target,
                    version,
                    changed.diagram.title,
                    data,
                    tool_call_id,
                    require_published_base=undo,
                )
            return _result(ref)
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


def _restore(rank: int, graph: str, xml: bytes):
    previous = PositionedDiagram.model_validate_json(graph)
    restored = previous.model_copy(
        update={
            "undo_cursor": UndoCursor(
                rank=previous.undo_cursor.rank if previous.undo_cursor else rank,
            )
        }
    )
    return restored, payload(restored, xml=xml)


class TechnicalDiagramCapability(
    AgentCapability[EmptyModel, EmptyModel, DiagramTurnOptions]
):
    ConfigModel = EmptyModel
    TurnOptionsModel = DiagramTurnOptions
    persist_turn_options = True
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
        router=build_router(),
    )

    @classmethod
    def migrations_location(cls) -> str:
        return str(Path(__file__).parent / "migrations")

    def bind_objects(self, objects: CapabilityObjects) -> None:
        self._objects = objects

    async def capture_fork_state(
        self, session_id: str, user_id: str, agent_instance_id: str
    ) -> CapabilityForkState | None:
        return await fork.capture(self._objects, session_id)

    async def restore_fork_state(
        self,
        session: AsyncSession,
        session_id: str,
        user_id: str,
        agent_instance_id: str,
        snapshot: CapabilityForkState,
        object_bytes: Mapping[str, bytes],
    ) -> None:
        await fork.restore(session, session_id, snapshot, object_bytes)

    async def prepare_turn_publication(
        self, identity: CapabilityIdentity, exchange_id: str
    ) -> CapabilityForkState | None:
        if identity.session_id is None:
            return None
        return await fork.capture(self._objects, identity.session_id, exchange_id)

    async def publish_turn(
        self,
        session: AsyncSession,
        identity: CapabilityIdentity,
        exchange_id: str,
        prepared: CapabilityForkState,
        parts: list[dict[str, Any]],
    ) -> list[dict[str, Any]]:
        if identity.session_id is None:
            raise DiagramConflict("Technical diagrams require a conversation.")
        return await fork.publish(
            session, identity.session_id, exchange_id, prepared, parts
        )

    def tools(
        self, ctx: CapabilityContext[EmptyModel, DiagramTurnOptions]
    ) -> list[BaseTool]:
        return _tools(ctx)
