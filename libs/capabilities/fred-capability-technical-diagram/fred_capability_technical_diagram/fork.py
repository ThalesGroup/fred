# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Reply snapshots reuse capability objects; publication never performs object I/O."""

from __future__ import annotations

import asyncio
import hashlib
from collections.abc import Mapping
from typing import Any

from fred_sdk.contracts.capability.fork import (
    FORK_MAX_BYTES,
    FORK_MAX_OBJECTS,
    CapabilityForkState,
    write_fork_object,
)
from fred_sdk.contracts.capability.preparation import CapabilityObjects
from pydantic import BaseModel, ConfigDict
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import defer

from . import store
from .diagram import PositionedDiagram
from .store import DiagramConflict, DiagramRef, Head, Revision


class _Record(BaseModel):
    model_config = ConfigDict(extra="forbid")


class _Revision(_Record):
    diagram_id: str
    revision_id: str
    base_revision_id: str | None
    seq: int
    object_digest: str


class _State(_Record):
    diagrams: list[DiagramRef]
    revisions: list[_Revision]


async def _rows(
    sql: AsyncSession,
    session_id: str,
    exchange_id: str | None,
    *,
    include_payload: bool = False,
) -> tuple[list[Revision], list[Revision]]:
    final = await store.heads(sql, session_id, exchange_id)
    selected = {row.revision_id for row in final if not row.published}
    if not final or (include_payload and exchange_id is not None and not selected):
        return final, []
    scope = (
        Revision.session_id == session_id,
        Revision.published | Revision.revision_id.in_(selected),
    )
    statement = (
        select(Revision).where(*scope).order_by(Revision.diagram_id, Revision.seq)
    )
    if include_payload:
        count, size = (
            await sql.execute(
                select(
                    func.count(),
                    func.coalesce(
                        func.sum(
                            func.octet_length(Revision.graph_json)
                            + func.octet_length(Revision.xml)
                            + 1
                        ),
                        0,
                    ),
                ).where(*scope)
            )
        ).one()
        if count > FORK_MAX_OBJECTS or size > FORK_MAX_BYTES:
            raise DiagramConflict("Diagram history exceeds the supported fork size.")
    else:
        # Payloads are immutable. Publication compares only their revision identities.
        statement = statement.options(defer(Revision.graph_json), defer(Revision.xml))
    rows = list((await sql.scalars(statement)).all())
    return final, rows


def _snapshot(
    final: list[Revision], rows: list[Revision]
) -> tuple[CapabilityForkState, dict[str, bytes]]:
    blobs = {}
    entries = []
    for row in rows:
        content = row.graph_json.encode() + b"\0" + row.xml
        digest = hashlib.sha256(content).hexdigest()
        blobs[digest] = content
        entries.append(
            _Revision(
                diagram_id=row.diagram_id,
                revision_id=row.revision_id,
                base_revision_id=row.base_revision_id,
                seq=row.seq,
                object_digest=digest,
            )
        )
    state = _State(diagrams=[row.ref() for row in final], revisions=entries)
    return CapabilityForkState(
        state=state.model_dump(mode="json"),
        objects={digest: len(data) for digest, data in blobs.items()},
    ), blobs


async def capture(
    objects: CapabilityObjects, session_id: str, exchange_id: str | None = None
) -> CapabilityForkState | None:
    async with store.sessions()() as sql, sql.begin():
        await sql.execute(
            text(
                "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ"
                if sql.get_bind().dialect.name == "postgresql"
                else "BEGIN"
            )
        )
        final, rows = await _rows(sql, session_id, exchange_id, include_payload=True)
        if not final or (
            exchange_id is not None and not any(not row.published for row in final)
        ):
            return None
    snapshot, blobs = await asyncio.to_thread(_snapshot, final, rows)
    for data in blobs.values():
        await write_fork_object(objects, session_id, data)
    return snapshot


async def publish(
    sql: AsyncSession,
    session_id: str,
    exchange_id: str,
    prepared: CapabilityForkState,
    parts: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    expected = _State.model_validate(prepared.state)
    final, rows = await _rows(sql, session_id, exchange_id)
    if [row.ref() for row in final] != expected.diagrams or [
        (r.diagram_id, r.revision_id, r.base_revision_id, r.seq) for r in rows
    ] != [
        (r.diagram_id, r.revision_id, r.base_revision_id, r.seq)
        for r in expected.revisions
    ]:
        raise DiagramConflict(
            "The diagrams changed before publication. Retry from their current revisions."
        )
    published = []
    for row in final:
        if row.published:
            continue
        head = await sql.get(Head, (session_id, row.diagram_id))
        if head is None or head.revision_id != row.base_revision_id:
            raise DiagramConflict("The diagram has changed before publication.")
        row.published = True
        head.revision_id = row.revision_id
        published.append({"type": "technical_diagram", **row.ref().model_dump()})
    return [*parts, *published]


async def restore(
    sql: AsyncSession,
    session_id: str,
    snapshot: CapabilityForkState,
    object_bytes: Mapping[str, bytes],
) -> None:
    state = _State.model_validate(snapshot.state)
    if len(state.diagrams) > store.MAX_DIAGRAMS or len(
        {d.diagram_id for d in state.diagrams}
    ) != len(state.diagrams):
        raise ValueError("Invalid diagram fork heads")
    wanted = {r.object_digest for r in state.revisions}
    if set(snapshot.objects) != wanted or not wanted.issubset(object_bytes):
        raise ValueError("Invalid diagram fork objects")
    rows = []
    for revision in state.revisions:
        content = object_bytes[revision.object_digest]
        if (
            len(content) != snapshot.objects[revision.object_digest]
            or hashlib.sha256(content).hexdigest() != revision.object_digest
        ):
            raise ValueError("Diagram fork object changed")
        graph, separator, xml = content.partition(b"\0")
        if not separator or len(graph) + len(xml) > store.MAX_PAYLOAD:
            raise ValueError("Invalid diagram fork payload")
        positioned = PositionedDiagram.model_validate_json(graph)
        rows.append(
            Revision(
                session_id=session_id,
                diagram_id=revision.diagram_id,
                revision_id=revision.revision_id,
                base_revision_id=revision.base_revision_id,
                seq=revision.seq,
                published=True,
                title=positioned.diagram.title,
                graph_json=graph.decode(),
                xml=xml,
            )
        )
    refs = {(r.diagram_id, r.revision_id): r for r in rows}
    if len(refs) != len(rows) or {r.diagram_id for r in rows} != {
        d.diagram_id for d in state.diagrams
    }:
        raise ValueError("Invalid diagram fork revisions")
    for diagram in state.diagrams:
        row = refs.get((diagram.diagram_id, diagram.revision_id))
        if (
            row is None
            or row.title != diagram.title
            or row.seq != max(r.seq for r in rows if r.diagram_id == diagram.diagram_id)
        ):
            raise ValueError("Invalid diagram fork head")
    for row in rows:
        base = (
            refs.get((row.diagram_id, row.base_revision_id))
            if row.base_revision_id
            else None
        )
        if row.base_revision_id and (base is None or base.seq >= row.seq):
            raise ValueError("Invalid diagram fork ancestry")
    if await sql.scalar(
        select(Head.diagram_id).where(Head.session_id == session_id).limit(1)
    ):
        raise ValueError("Diagram fork target already exists")
    sql.add_all(
        Head(session_id=session_id, diagram_id=d.diagram_id) for d in state.diagrams
    )
    await sql.flush()
    # Base revisions precede their successors, including after recursive forks.
    for row in sorted(rows, key=lambda row: row.seq):
        sql.add(row)
        await sql.flush()
    for diagram in state.diagrams:
        head = await sql.get(Head, (session_id, diagram.diagram_id))
        assert head is not None
        head.revision_id = diagram.revision_id
