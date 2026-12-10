# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

from __future__ import annotations

import hashlib
from datetime import datetime, timedelta, timezone
from typing import Any, cast

from fred_core.history.history_models import SessionHistoryRow
from fred_core.history.managed_session_erasure import (
    managed_session_key,
    managed_session_writes_allowed,
)
from fred_sdk.contracts.capability.context import CapabilityIdentity
from pydantic import BaseModel
from sqlalchemy import (
    DateTime,
    Index,
    Integer,
    LargeBinary,
    String,
    Table,
    Text,
    and_,
    column,
    delete,
    false,
    func,
    insert,
    literal,
    select,
    text,
    true,
    update,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncSession, async_sessionmaker
from sqlalchemy.orm import DeclarativeBase, Mapped, aliased, mapped_column
from sqlalchemy.sql import Select, SQLColumnExpression

from .diagram import PositionedDiagram, to_drawio

LIVE = ""
MAX_DIAGRAMS = 100
_DRAFT_AGE = timedelta(days=1)
_MAX_PAYLOAD = 512 * 1024
_MAX_DRAFT_BYTES = 16 * 1024 * 1024
_DUPLICATE_REVISION = (
    "This revision is already in this conversation. Use edit_technical_diagram "
    "to change its layout or colors."
)


class DiagramBase(DeclarativeBase):
    pass


class Head(DiagramBase):
    __tablename__ = "cap_technical_diagram_head"
    __table_args__ = (
        Index(
            "ix_cap_technical_diagram_head_scope",
            "session_id",
            "exchange_id",
            "diagram_id",
        ),
    )

    session_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    diagram_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    exchange_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    user_id: Mapped[str] = mapped_column(String(128), nullable=False)
    agent_instance_id: Mapped[str] = mapped_column(String(128), nullable=False)
    revision_id: Mapped[str] = mapped_column(String(64), nullable=False)
    base_revision_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    title: Mapped[str] = mapped_column(String(100), nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False
    )


class Revision(DiagramBase):
    __tablename__ = "cap_technical_diagram_revision"
    __table_args__ = (
        Index("ix_cap_technical_diagram_revision_draft", "session_id", "retained"),
    )

    session_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    diagram_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    revision_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    graph_json: Mapped[str] = mapped_column(Text, nullable=False)
    xml: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)
    size: Mapped[int] = mapped_column(Integer, nullable=False)
    retained: Mapped[bool] = mapped_column(nullable=False, server_default=false())


class DiagramRef(BaseModel):
    diagram_id: str
    revision_id: str
    title: str


class DiagramConflict(ValueError):
    pass


def _insert(conn: AsyncSession | AsyncConnection):
    dialect = (
        conn.get_bind().dialect if isinstance(conn, AsyncSession) else conn.dialect
    )
    return pg_insert if dialect.name == "postgresql" else sqlite_insert


def _owner(identity: CapabilityIdentity):
    return (
        Head.session_id == identity.session_id,
        Head.user_id == identity.user_id,
        Head.agent_instance_id == identity.agent_instance_id,
    )


def _receipt_prefix(exchange_id: str) -> str:
    return f"{exchange_id}:receipt:"


def _receipt_key(exchange_id: str, call_id: str) -> str:
    return _receipt_prefix(exchange_id) + hashlib.sha256(call_id.encode()).hexdigest()


def payload(
    positioned: PositionedDiagram, *, xml: bytes | None = None
) -> tuple[str, str, bytes, int]:
    graph = positioned.model_dump_json()
    if xml is None:
        xml = to_drawio(positioned)
    encoded = graph.encode()
    size = len(encoded) + len(xml)
    if size > _MAX_PAYLOAD:
        if positioned.undo_cursor is None or (
            len(positioned.model_dump_json(exclude={"undo_cursor"}).encode()) + len(xml)
            > _MAX_PAYLOAD
        ):
            raise DiagramConflict("This diagram exceeds the supported file size.")
    digest = hashlib.sha256(encoded + b"\x00" + xml).hexdigest()
    return digest, graph, xml, size


async def _write_lock(session: AsyncSession | AsyncConnection, session_id: str) -> None:
    dialect = (
        session.get_bind().dialect
        if isinstance(session, AsyncSession)
        else session.dialect
    )
    if dialect.name == "postgresql":
        await session.execute(text("SET LOCAL lock_timeout = '1s'"))
        await session.execute(
            select(func.pg_advisory_xact_lock(func.hashtext(session_id)))
        )
    if not await managed_session_writes_allowed(
        session, managed_session_key(session_id)
    ):
        raise DiagramConflict("This conversation is unavailable.")


class DiagramStore:
    def __init__(self, sessions: async_sessionmaker[AsyncSession]) -> None:
        self.sessions = sessions

    async def receipt(
        self, identity: CapabilityIdentity, call_id: str
    ) -> DiagramRef | None:
        if not identity.exchange_id:
            return None
        key = _receipt_key(identity.exchange_id, call_id)
        async with self.sessions() as session:
            row = await session.scalar(
                select(Head).where(
                    *_owner(identity),
                    Head.exchange_id == key,
                    Head.updated_at >= datetime.now(timezone.utc) - _DRAFT_AGE,
                )
            )
        return (
            DiagramRef(
                diagram_id=row.diagram_id, revision_id=row.revision_id, title=row.title
            )
            if row
            else None
        )

    async def list(
        self, session_id: str, user_id: str, exchange_id: str = LIVE
    ) -> list[DiagramRef]:
        statement = (
            select(Head.diagram_id, Head.revision_id, Head.title)
            .where(
                Head.session_id == session_id,
                Head.user_id == user_id,
                Head.exchange_id.in_({LIVE, exchange_id}),
                (Head.exchange_id == LIVE)
                | (Head.updated_at >= datetime.now(timezone.utc) - _DRAFT_AGE),
            )
            .order_by(Head.diagram_id, Head.exchange_id)
            .limit(MAX_DIAGRAMS * 2)
        )
        async with self.sessions() as session:
            rows = (await session.execute(statement)).all()
        return list(
            {
                row.diagram_id: DiagramRef(
                    diagram_id=row.diagram_id,
                    revision_id=row.revision_id,
                    title=row.title,
                )
                for row in rows
            }.values()
        )

    async def read[T](
        self,
        session_id: str,
        user_id: str,
        diagram_id: str,
        revision_id: str,
        exchange_id: str = LIVE,
        *,
        field: SQLColumnExpression[T],
    ) -> T | None:
        # A retained revision is reachable through any committed head of this diagram.
        statement = select(field).where(
            Revision.session_id == session_id,
            Revision.diagram_id == diagram_id,
            Revision.revision_id == revision_id,
            select(Head.diagram_id)
            .where(
                Head.session_id == Revision.session_id,
                Head.diagram_id == Revision.diagram_id,
                Head.user_id == user_id,
                ((Head.exchange_id == LIVE) & Revision.retained)
                | (
                    (Head.exchange_id == exchange_id)
                    & (Head.revision_id == Revision.revision_id)
                    & (Head.updated_at >= datetime.now(timezone.utc) - _DRAFT_AGE)
                ),
            )
            .exists(),
        )
        async with self.sessions() as session:
            return await session.scalar(statement)

    async def read_inherited_revision(
        self, session_id: str, user_id: str, diagram_id: str, revision_id: str
    ) -> bytes | None:
        history = SessionHistoryRow
        card = {
            "type": "technical_diagram",
            "diagram_id": diagram_id,
            "revision_id": revision_id,
        }
        # A fork can carry published cards after its agent's tools were disabled.
        delivered = select(1).where(
            history.session_id == session_id,
            history.user_id == user_id,
            history.role == "assistant",
            history.channel == "final",
            history.metadata_json["ui_parts"].cast(JSONB).contains([card]),
        )
        async with self.sessions() as session:
            return await session.scalar(
                select(Revision.xml).where(
                    Revision.session_id == session_id,
                    Revision.diagram_id == diagram_id,
                    Revision.revision_id == revision_id,
                    Revision.retained,
                    delivered.exists(),
                )
            )

    async def previous_revision(
        self,
        identity: CapabilityIdentity,
        diagram_id: str,
        revision_id: str,
        before_rank: int | None,
    ) -> tuple[int, str, bytes] | None:
        history = SessionHistoryRow
        cards = history.metadata_json["ui_parts"].cast(JSONB)
        card = {"type": "technical_diagram", "diagram_id": diagram_id}
        current_card = cards.contains([{**card, "revision_id": revision_id}])
        scope = (
            history.session_id == identity.session_id,
            history.user_id == identity.user_id,
            history.agent_instance_id == identity.agent_instance_id,
            history.role == "assistant",
            history.channel == "final",
        )
        current_rank = (
            select(history.rank)
            .where(*scope, current_card)
            .order_by(history.rank.desc())
            .limit(1)
            .correlate(None)
            .scalar_subquery()
        )
        async with self.sessions() as session:
            await session.execute(text("SET LOCAL statement_timeout = '3s'"))
            row = (
                await session.execute(
                    select(history.rank, cards)
                    .where(
                        *scope,
                        cards.contains([card]),
                        ~current_card,
                        history.rank
                        < (before_rank if before_rank is not None else current_rank),
                    )
                    .order_by(history.rank.desc())
                    .limit(1)
                )
            ).one_or_none()
            if row is None:
                return None
            rank, parts = row
            if not isinstance(parts, list):
                return None
            previous = next(
                (
                    item.get("revision_id")
                    for item in parts
                    if isinstance(item, dict)
                    and item.get("type") == card["type"]
                    and item.get("diagram_id") == diagram_id
                ),
                None,
            )
            if not isinstance(previous, str):
                return None
            stored = (
                await session.execute(
                    select(Revision.graph_json, Revision.xml).where(
                        Revision.session_id == identity.session_id,
                        Revision.diagram_id == diagram_id,
                        Revision.revision_id == previous,
                        Revision.retained,
                    )
                )
            ).one_or_none()
        return (rank, stored.graph_json, stored.xml) if stored else None

    async def stage(
        self,
        identity: CapabilityIdentity,
        diagram_id: str,
        base_revision_id: str | None,
        title: str,
        data: tuple[str, str, bytes, int],
        call_id: str | None = None,
        *,
        require_empty_conversation: bool = False,
        require_published_base: bool = False,
    ) -> DiagramRef:
        session_id, exchange_id, instance_id = (
            identity.session_id,
            identity.exchange_id,
            identity.agent_instance_id,
        )
        if not session_id or not exchange_id or not instance_id:
            raise DiagramConflict("Technical diagrams require a managed conversation.")
        revision_id, graph, xml, size = data
        ref = DiagramRef(diagram_id=diagram_id, revision_id=revision_id, title=title)
        now = datetime.now(timezone.utc)
        receipt_key = _receipt_key(exchange_id, call_id) if call_id else None
        scopes = (
            [LIVE, exchange_id, receipt_key] if receipt_key else [LIVE, exchange_id]
        )
        async with self.sessions.begin() as session:
            await _write_lock(session, session_id)
            await session.execute(
                delete(Head).where(
                    Head.session_id == session_id,
                    Head.exchange_id != LIVE,
                    Head.updated_at < now - _DRAFT_AGE,
                )
            )
            await cleanup_drafts(await session.connection(), session_id)
            heads = (
                await session.scalars(
                    select(Head).where(
                        *_owner(identity),
                        Head.diagram_id == diagram_id,
                        Head.exchange_id.in_(scopes),
                    )
                )
            ).all()
            receipt = next(
                (head for head in heads if head.exchange_id == receipt_key), None
            )
            if receipt is not None:
                return DiagramRef(
                    diagram_id=receipt.diagram_id,
                    revision_id=receipt.revision_id,
                    title=receipt.title,
                )
            live = next((head for head in heads if head.exchange_id == LIVE), None)
            draft = next(
                (head for head in heads if head.exchange_id == exchange_id), None
            )
            if require_published_base and (
                draft is not None
                or live is None
                or live.revision_id != base_revision_id
            ):
                raise DiagramConflict(
                    "Undo requires the latest published revision of this diagram."
                )
            current = draft or live
            same_draft = draft is not None and draft.revision_id == revision_id
            if (
                not same_draft
                and (current.revision_id if current else None) != base_revision_id
            ):
                raise DiagramConflict(
                    "The diagram changed. Inspect its current revision before editing."
                )

            if current is None:
                matching_xml = (
                    select(1)
                    .where(
                        Revision.session_id == Head.session_id,
                        Revision.diagram_id == Head.diagram_id,
                        Revision.revision_id == Head.revision_id,
                        Revision.xml == xml,
                    )
                    .exists()
                )
                count, matches = (
                    await session.execute(
                        select(
                            func.count(func.distinct(Head.diagram_id)),
                            func.count().filter(
                                (Head.revision_id == revision_id)
                                | ((Head.title == title) & matching_xml)
                            ),
                        ).where(
                            *_owner(identity),
                            Head.exchange_id.in_((LIVE, exchange_id)),
                        )
                    )
                ).one()
                if count and require_empty_conversation:
                    raise DiagramConflict(
                        "This conversation already has a diagram. Use edit_technical_diagram to change it. "
                        "Set new_tab=true only when the user asks for a separate diagram."
                    )
                if matches:
                    raise DiagramConflict(_DUPLICATE_REVISION)
                if count >= MAX_DIAGRAMS:
                    raise DiagramConflict(
                        "This conversation has reached the diagram limit."
                    )
            await session.execute(
                _insert(session)(Revision)
                .values(
                    session_id=session_id,
                    diagram_id=diagram_id,
                    revision_id=revision_id,
                    graph_json=graph,
                    xml=xml,
                    size=size,
                )
                .on_conflict_do_nothing()
            )
            draft_bytes = await session.scalar(
                select(func.sum(Revision.size)).where(
                    Revision.session_id == session_id, ~Revision.retained
                )
            )
            if (draft_bytes or 0) > _MAX_DRAFT_BYTES:
                raise DiagramConflict(
                    "This conversation has reached the temporary diagram storage limit."
                )
            values = {
                "revision_id": revision_id,
                "base_revision_id": draft.base_revision_id
                if draft
                else (live.revision_id if live else None),
                "title": title,
                "updated_at": now,
            }
            await session.execute(
                _insert(session)(Head)
                .values(
                    session_id=session_id,
                    diagram_id=diagram_id,
                    exchange_id=exchange_id,
                    user_id=identity.user_id,
                    agent_instance_id=instance_id,
                    **values,
                )
                .on_conflict_do_update(
                    index_elements=[Head.session_id, Head.diagram_id, Head.exchange_id],
                    set_=values,
                )
            )
            if receipt_key:
                await session.execute(
                    _insert(session)(Head)
                    .values(
                        session_id=session_id,
                        diagram_id=diagram_id,
                        exchange_id=receipt_key,
                        user_id=identity.user_id,
                        agent_instance_id=instance_id,
                        **values,
                    )
                    .on_conflict_do_nothing()
                )
            await cleanup_drafts(await session.connection(), session_id)
        return ref


async def cleanup_drafts(conn: AsyncConnection, session_id: str) -> None:
    references = select(Head.diagram_id).where(
        Head.session_id == Revision.session_id,
        Head.diagram_id == Revision.diagram_id,
        Head.revision_id == Revision.revision_id,
    )
    await conn.execute(
        delete(Revision).where(
            Revision.session_id == session_id, ~Revision.retained, ~references.exists()
        )
    )


async def _check_new_tabs(conn: AsyncConnection, identity: CapabilityIdentity) -> None:
    other, other_file = aliased(Head), aliased(Revision)
    duplicate = await conn.scalar(
        select(Head.diagram_id)
        .join(
            Revision,
            and_(
                Revision.session_id == Head.session_id,
                Revision.diagram_id == Head.diagram_id,
                Revision.revision_id == Head.revision_id,
            ),
        )
        .join(
            other,
            and_(
                other.session_id == Head.session_id,
                other.user_id == Head.user_id,
                other.agent_instance_id == Head.agent_instance_id,
                other.diagram_id != Head.diagram_id,
                other.title == Head.title,
                other.exchange_id.in_((LIVE, identity.exchange_id)),
            ),
        )
        .join(
            other_file,
            and_(
                other_file.session_id == other.session_id,
                other_file.diagram_id == other.diagram_id,
                other_file.revision_id == other.revision_id,
            ),
        )
        .where(
            *_owner(identity),
            Head.exchange_id == identity.exchange_id,
            Head.base_revision_id.is_(None),
            func.length(Revision.xml) == func.length(other_file.xml),
            Revision.xml == other_file.xml,
        )
        .limit(1)
    )
    if duplicate is not None:
        raise DiagramConflict(_DUPLICATE_REVISION)


async def publish(
    conn: AsyncConnection, identity: CapabilityIdentity, items: list[dict[str, Any]]
) -> list[dict[str, Any]]:
    session_id = identity.session_id
    if session_id is None:
        raise DiagramConflict("This conversation is unavailable.")
    await _write_lock(conn, session_id)
    diagram_ids = {DiagramRef.model_validate(item).diagram_id for item in items}
    heads = (
        (
            await conn.execute(
                select(
                    Head.__table__,
                    (Head.updated_at >= datetime.now(timezone.utc) - _DRAFT_AGE).label(
                        "eligible"
                    ),
                )
                .where(
                    *_owner(identity),
                    Head.exchange_id == identity.exchange_id,
                )
                .with_for_update()
            )
        )
        .mappings()
        .all()
    )
    drafts = {row["diagram_id"]: row for row in heads}
    if not diagram_ids.issubset(drafts):
        raise DiagramConflict("A diagram awaiting publication is unavailable.")
    if not drafts:
        return []
    if any(not draft["eligible"] for draft in drafts.values()):
        raise DiagramConflict(
            "The draft expired. Ask the user to start the diagram edit again."
        )
    if any(draft["base_revision_id"] is None for draft in drafts.values()):
        await _check_new_tabs(conn, identity)
    current_heads = (
        (
            await conn.execute(
                select(Head.__table__)
                .where(
                    *_owner(identity),
                    Head.exchange_id == LIVE,
                    Head.diagram_id.in_(tuple(drafts)),
                )
                .with_for_update()
            )
        )
        .mappings()
        .all()
    )
    live = {row["diagram_id"]: row for row in current_heads}
    for diagram_id, draft in drafts.items():
        head = live.get(diagram_id)
        if (head["revision_id"] if head else None) != draft["base_revision_id"]:
            raise DiagramConflict("The diagram changed before publication.")
        values = {
            **{name: draft[name] for name in Head.__table__.c.keys()},
            "exchange_id": LIVE,
            "base_revision_id": None,
        }
        if head:
            await conn.execute(
                update(Head)
                .where(
                    *_owner(identity),
                    Head.diagram_id == diagram_id,
                    Head.exchange_id == LIVE,
                )
                .values(**values)
            )
        else:
            await conn.execute(insert(Head).values(**values))
        await conn.execute(
            update(Revision)
            .where(
                Revision.session_id == session_id,
                Revision.diagram_id == diagram_id,
                Revision.revision_id == draft["revision_id"],
            )
            .values(retained=True)
        )
    await conn.execute(
        delete(Head).where(
            *_owner(identity),
            (Head.exchange_id == identity.exchange_id)
            | Head.exchange_id.startswith(
                _receipt_prefix(identity.exchange_id or ""), autoescape=True
            ),
        )
    )
    await cleanup_drafts(conn, session_id)
    return [
        {
            "type": "technical_diagram",
            **{key: draft[key] for key in ("diagram_id", "revision_id", "title")},
        }
        for draft in drafts.values()
    ]


async def copy_revisions(
    conn: AsyncConnection,
    source: str,
    target: str,
    versions: Select[tuple[Any]],
    max_bytes: int,
) -> int:
    states = versions.subquery()
    rows = (
        func.jsonb_array_elements(states.c.state[Head.__tablename__])
        .table_valued(column("value", JSONB))
        .lateral()
    )
    required = (
        select(
            rows.c.value["diagram_id"].astext.label("diagram_id"),
            rows.c.value["revision_id"].astext.label("revision_id"),
        )
        .select_from(states.join(rows, true()))
        .distinct()
        .subquery()
    )
    table = cast(Table, Revision.__table__)
    match = (
        (table.c.session_id == source)
        & (table.c.diagram_id == required.c.diagram_id)
        & (table.c.revision_id == required.c.revision_id)
        & table.c.retained
    )
    expected, found, size = (
        await conn.execute(
            select(
                func.count(),
                func.count(table.c.revision_id),
                func.coalesce(func.sum(table.c.size), 0),
            ).select_from(required.outerjoin(table, match))
        )
    ).one()
    if found != expected:
        raise ValueError("editing_version_unavailable")
    if size > max_bytes:
        raise ValueError("editing_version_limit")
    if found:
        await conn.execute(
            insert(table).from_select(
                [item.name for item in table.c],
                select(
                    *(
                        literal(target) if item.name == "session_id" else item
                        for item in table.c
                    )
                ).select_from(required.join(table, match)),
            )
        )
    return size
