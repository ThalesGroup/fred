# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Conversation-owned diagram identities and immutable revision payloads."""

from __future__ import annotations

import hashlib
from functools import lru_cache

from pydantic import BaseModel
from sqlalchemy import (
    Boolean,
    CheckConstraint,
    ForeignKeyConstraint,
    Integer,
    LargeBinary,
    String,
    Text,
    UniqueConstraint,
    Uuid,
    delete,
    exists,
    func,
    select,
)
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from sqlalchemy.orm import DeclarativeBase, Mapped, defer, mapped_column

from .diagram import PositionedDiagram, to_drawio

MAX_DIAGRAMS = 100
MAX_PAYLOAD = 512 * 1024
MAX_DRAFT_BYTES = 16 * 1024 * 1024


class DiagramConflict(ValueError):
    pass


class DiagramRef(BaseModel):
    diagram_id: str
    revision_id: str
    title: str


class DiagramBase(DeclarativeBase):
    pass


class Head(DiagramBase):
    __tablename__ = "cap_technical_diagram_head"
    __table_args__ = (
        ForeignKeyConstraint(
            ["session_id", "diagram_id", "revision_id"],
            [
                "cap_technical_diagram_revision.session_id",
                "cap_technical_diagram_revision.diagram_id",
                "cap_technical_diagram_revision.revision_id",
            ],
            name="technical_diagram_published_head_fk",
            deferrable=True,
            initially="DEFERRED",
            use_alter=True,
        ),
    )
    session_id: Mapped[str] = mapped_column(Uuid(as_uuid=False), primary_key=True)
    diagram_id: Mapped[str] = mapped_column(Uuid(as_uuid=False), primary_key=True)
    revision_id: Mapped[str | None] = mapped_column(String(64))


class Revision(DiagramBase):
    __tablename__ = "cap_technical_diagram_revision"
    __table_args__ = (
        ForeignKeyConstraint(
            ["session_id", "diagram_id"],
            [
                "cap_technical_diagram_head.session_id",
                "cap_technical_diagram_head.diagram_id",
            ],
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["session_id", "diagram_id", "base_revision_id"],
            [
                "cap_technical_diagram_revision.session_id",
                "cap_technical_diagram_revision.diagram_id",
                "cap_technical_diagram_revision.revision_id",
            ],
        ),
        UniqueConstraint(
            "session_id",
            "exchange_id",
            "tool_call_id",
            name="technical_diagram_tool_receipt",
        ),
        UniqueConstraint(
            "session_id", "diagram_id", "seq", name="technical_diagram_revision_order"
        ),
        CheckConstraint("seq > 0", name="technical_diagram_positive_seq"),
        CheckConstraint(
            "(exchange_id IS NULL) = (tool_call_id IS NULL)",
            name="technical_diagram_complete_receipt",
        ),
        CheckConstraint(
            "published OR exchange_id IS NOT NULL",
            name="technical_diagram_draft_receipt",
        ),
    )
    session_id: Mapped[str] = mapped_column(Uuid(as_uuid=False), primary_key=True)
    diagram_id: Mapped[str] = mapped_column(Uuid(as_uuid=False), primary_key=True)
    revision_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    base_revision_id: Mapped[str | None] = mapped_column(String(64))
    seq: Mapped[int] = mapped_column(Integer)
    exchange_id: Mapped[str | None] = mapped_column(String(128))
    tool_call_id: Mapped[str | None] = mapped_column(String(256))
    published: Mapped[bool] = mapped_column(Boolean, default=False)
    title: Mapped[str] = mapped_column(String(100))
    graph_json: Mapped[str] = mapped_column(Text)
    xml: Mapped[bytes] = mapped_column(LargeBinary)

    def ref(self) -> DiagramRef:
        return DiagramRef(
            diagram_id=self.diagram_id, revision_id=self.revision_id, title=self.title
        )


def payload(
    positioned: PositionedDiagram, *, xml: bytes | None = None
) -> tuple[str, bytes]:
    graph = positioned.model_dump_json()
    document = to_drawio(positioned) if xml is None else xml
    if len(graph.encode()) + len(document) > MAX_PAYLOAD:
        raise DiagramConflict("This diagram exceeds the supported file size.")
    return graph, document


@lru_cache(maxsize=1)
def sessions() -> async_sessionmaker[AsyncSession]:
    from fred_core.common import load_postgres_config
    from fred_core.sql import create_async_engine_from_config

    return async_sessionmaker(
        create_async_engine_from_config(load_postgres_config()), expire_on_commit=False
    )


async def heads(
    sql: AsyncSession, session_id: str, exchange_id: str | None = None
) -> list[Revision]:
    statement = (
        select(Revision)
        .options(defer(Revision.graph_json), defer(Revision.xml))
        .join(
            Head,
            (Head.session_id == Revision.session_id)
            & (Head.diagram_id == Revision.diagram_id),
        )
        .where(Head.session_id == session_id)
    )
    visible = Revision.revision_id == Head.revision_id
    if exchange_id:
        visible |= (Revision.exchange_id == exchange_id) & ~Revision.published
    rows = (
        await sql.scalars(
            statement.where(visible).order_by(
                Revision.diagram_id, Revision.published.desc(), Revision.seq
            )
        )
    ).all()
    return list({row.diagram_id: row for row in rows}.values())


class DiagramStore:
    def __init__(self, factory: async_sessionmaker[AsyncSession] | None = None):
        self.sessions = factory or sessions()

    async def receipt(
        self, session_id: str, exchange_id: str, call_id: str
    ) -> DiagramRef | None:
        async with self.sessions() as sql:
            row = await sql.scalar(
                select(Revision)
                .options(defer(Revision.graph_json), defer(Revision.xml))
                .where(
                    Revision.session_id == session_id,
                    Revision.exchange_id == exchange_id,
                    Revision.tool_call_id == call_id,
                )
            )
            return row.ref() if row else None

    async def list(
        self, session_id: str, exchange_id: str | None = None
    ) -> list[DiagramRef]:
        async with self.sessions() as sql:
            return [row.ref() for row in await heads(sql, session_id, exchange_id)]

    async def read(
        self,
        session_id: str,
        diagram_id: str,
        revision_id: str,
        exchange_id: str | None = None,
    ) -> Revision | None:
        async with self.sessions() as sql:
            return await sql.scalar(
                select(Revision).where(
                    Revision.session_id == session_id,
                    Revision.diagram_id == diagram_id,
                    Revision.revision_id == revision_id,
                    Revision.published
                    | ((Revision.exchange_id == exchange_id) if exchange_id else False),
                )
            )

    async def previous_revision(
        self, session_id: str, diagram_id: str, revision_id: str, cursor: int | None
    ) -> Revision | None:
        async with self.sessions() as sql:
            current = await sql.scalar(
                select(Revision).where(
                    Revision.session_id == session_id,
                    Revision.diagram_id == diagram_id,
                    Revision.revision_id == revision_id,
                    Revision.published,
                )
            )
            if current is None:
                raise DiagramConflict("Undo requires the current published revision.")
            return await sql.scalar(
                select(Revision)
                .where(
                    Revision.session_id == session_id,
                    Revision.diagram_id == diagram_id,
                    Revision.published,
                    Revision.seq < (cursor if cursor is not None else current.seq),
                )
                .order_by(Revision.seq.desc())
                .limit(1)
            )

    async def stage(
        self,
        sql: AsyncSession,
        session_id: str,
        exchange_id: str,
        diagram_id: str,
        base_revision_id: str | None,
        title: str,
        data: tuple[str, bytes],
        call_id: str,
        *,
        require_empty_conversation: bool = False,
        require_published_base: bool = False,
    ) -> DiagramRef:
        graph, xml = data
        if len(graph.encode()) + len(xml) > MAX_PAYLOAD:
            raise DiagramConflict("This diagram exceeds the supported file size.")
        # The operation/base participates even when two edits happen to produce identical bytes.
        digest = hashlib.sha256(
            "\0".join((exchange_id, call_id, base_revision_id or "", graph)).encode()
            + b"\0"
            + xml
        ).hexdigest()
        receipt = await sql.scalar(
            select(Revision)
            .options(defer(Revision.graph_json), defer(Revision.xml))
            .where(
                Revision.session_id == session_id,
                Revision.exchange_id == exchange_id,
                Revision.tool_call_id == call_id,
            )
        )
        if receipt:
            return receipt.ref()
        # A new admitted exchange retires abandoned/intermediate drafts. HITL resumes
        # the same exchange, so its receipts and draft geometry remain intact.
        await sql.execute(
            delete(Revision).where(
                Revision.session_id == session_id,
                ~Revision.published,
                Revision.exchange_id != exchange_id,
            )
        )
        await sql.execute(
            delete(Head).where(
                Head.session_id == session_id,
                Head.revision_id.is_(None),
                ~exists().where(
                    Revision.session_id == Head.session_id,
                    Revision.diagram_id == Head.diagram_id,
                ),
            )
        )
        head = await sql.get(Head, (session_id, diagram_id))
        visible = await heads(sql, session_id, exchange_id)
        current = next((row for row in visible if row.diagram_id == diagram_id), None)
        if (current.revision_id if current else None) != base_revision_id or (
            require_published_base and (current is None or not current.published)
        ):
            raise DiagramConflict(
                "The diagram has changed. Inspect its current revision before editing."
            )
        count = (
            await sql.scalar(
                select(func.count())
                .select_from(Head)
                .where(Head.session_id == session_id)
            )
            or 0
        )
        if head is None and (
            count >= MAX_DIAGRAMS or (require_empty_conversation and visible)
        ):
            raise DiagramConflict(
                "Use edit_technical_diagram for the existing diagram, or new_tab for a separate diagram (maximum 100)."
            )
        pending_size = (
            await sql.scalar(
                select(
                    func.coalesce(
                        func.sum(
                            func.octet_length(Revision.graph_json)
                            + func.octet_length(Revision.xml)
                        ),
                        0,
                    )
                ).where(Revision.session_id == session_id, ~Revision.published)
            )
            or 0
        )
        if pending_size + len(graph.encode()) + len(xml) > MAX_DRAFT_BYTES:
            raise DiagramConflict("Pending diagrams exceed the supported size.")
        seq = (
            await sql.scalar(
                select(func.max(Revision.seq)).where(
                    Revision.session_id == session_id, Revision.diagram_id == diagram_id
                )
            )
            or 0
        ) + 1
        if head is None:
            head = Head(session_id=session_id, diagram_id=diagram_id)
            sql.add(head)
            await sql.flush()
        row = Revision(
            session_id=session_id,
            diagram_id=diagram_id,
            revision_id=digest,
            base_revision_id=head.revision_id,
            seq=seq,
            exchange_id=exchange_id,
            tool_call_id=call_id,
            published=False,
            title=title,
            graph_json=graph,
            xml=xml,
        )
        sql.add(row)
        return row.ref()
