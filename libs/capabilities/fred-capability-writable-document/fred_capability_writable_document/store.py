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

"""Persistence for the writable_document capability (#1905, RFC §7.1).

Why this module exists:
- document rows reference immutable Markdown stored by conversation and digest
- the store is reached through an OVERRIDABLE module-level provider
  (`get_writable_document_store`). Production resolves a `SqlWritableDocumentStore`
  built lazily from the pod's own Postgres config; offline tests substitute an
  in-memory fake via `set_store_provider` — so neither the chat-time middleware
  nor the router ever binds an engine at import time.

Record semantics (ported from Kea's `writable_document_store`, extended for the
Swift edit-notification model, RFC §5): a document is keyed by
`(session_id, document_id)`, carries the owning chat `user_id` for router authz,
tracks the last author (`updated_by`), and records `agent_notified_at` — when the
agent was last told about a user edit. A user edit clears `agent_notified_at` so
the middleware re-notifies on the next turn; `mark_agent_notified` stamps it.
"""

from __future__ import annotations

import uuid
from abc import ABC, abstractmethod
from collections.abc import Callable, Iterable
from dataclasses import dataclass, field
from datetime import datetime, timezone
from hashlib import sha256
from typing import Any, Literal, cast

from fred_core.history.history_models import SessionHistoryRow
from fred_core.history.managed_session_erasure import open_managed_session_write_fence
from fred_sdk.contracts.execution import is_managed_fork_session_id
from sqlalchemy import (
    DateTime,
    Index,
    Integer,
    String,
    Table,
    Text,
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
from sqlalchemy.ext.asyncio import (
    AsyncConnection,
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
)
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column
from sqlalchemy.sql import Select

WritableDocumentAuthor = Literal["agent", "user"]


def _utcnow() -> datetime:
    """Timezone-aware UTC now (all stored timestamps are aware)."""

    return datetime.now(timezone.utc)


def new_document_id() -> str:
    """Mint a fresh document id (Kea convention: an opaque uuid4 string)."""

    return str(uuid.uuid4())


# --- Owned table (RFC §7.1) ------------------------------------------------
#
# Under its OWN declarative base so its metadata never mixes with fred-runtime's
# or another capability's; migrations ship beside this module and apply under
# `cap_writable_document_alembic_version`.


class WritableDocumentBase(DeclarativeBase):
    """Isolated declarative base for the writable_document capability's tables."""


class WritableDocumentDoc(WritableDocumentBase):
    """
    One session-scoped collaborative Markdown document (#1905).

    Hygiene (RFC §7.1, enforced at pod boot):
    - name is prefixed `cap_writable_document_` (the `cap_<id>_` convention)
    - no foreign keys — `session_id` / `user_id` reference core ids as PLAIN
      columns, so install/uninstall ordering stays free
    """

    __tablename__ = "cap_writable_document_docs"

    session_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    document_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    # The chat user who owns the session — the router authorizes reads/edits
    # against this (a document is only reachable by its owner).
    user_id: Mapped[str] = mapped_column(String(128), nullable=False, index=True)
    title: Mapped[str] = mapped_column(String, nullable=False)
    content_sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    updated_by: Mapped[str] = mapped_column(String(16), nullable=False)
    # When the agent was last told about a user edit (Swift replacement for Kea's
    # orchestrator last-activity bookkeeping). NULL after a user edit → pending
    # notification; stamped by `mark_agent_notified`.
    agent_notified_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utcnow
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utcnow
    )


class WritableDocumentContent(WritableDocumentBase):
    __tablename__ = "cap_writable_document_contents"

    session_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    sha256: Mapped[str] = mapped_column(String(64), primary_key=True)
    content_md: Mapped[str] = mapped_column(Text, nullable=False)
    size: Mapped[int] = mapped_column(Integer, nullable=False)

    retained: Mapped[bool] = mapped_column(nullable=False, server_default=false())


Index(
    "ix_cap_writable_document_contents_unretained",
    WritableDocumentContent.session_id,
    postgresql_where=~WritableDocumentContent.retained,
    sqlite_where=~WritableDocumentContent.retained,
)

_LIVE_CONTENT = (
    WritableDocumentDoc.session_id == WritableDocumentContent.session_id
) & (WritableDocumentDoc.content_sha256 == WritableDocumentContent.sha256)


async def pin_document_contents(
    connection: AsyncConnection, session_id: str
) -> list[str]:
    digests = sorted(
        set(
            await connection.scalars(
                select(WritableDocumentDoc.content_sha256)
                .join_from(WritableDocumentDoc, WritableDocumentContent, _LIVE_CONTENT)
                .where(WritableDocumentDoc.session_id == session_id)
                .with_for_update(of=WritableDocumentDoc)
            )
        )
    )
    if digests:
        await connection.execute(
            update(WritableDocumentContent)
            .where(
                WritableDocumentContent.session_id == session_id,
                ~WritableDocumentContent.retained,
                WritableDocumentContent.sha256.in_(digests),
            )
            .values(retained=True)
        )
    return digests


async def store_document_contents(
    connection: AsyncConnection, session_id: str, contents: Iterable[str]
) -> dict[str, str]:
    digests: dict[str, str] = {}
    payloads = []
    for markdown in dict.fromkeys(contents):
        body = markdown.encode()
        digest = sha256(body).hexdigest()
        digests[markdown] = digest
        payloads.append(
            dict(
                session_id=session_id,
                sha256=digest,
                content_md=markdown,
                size=len(body),
            )
        )
    table = cast(Table, WritableDocumentContent.__table__)
    upsert = pg_insert if connection.dialect.name == "postgresql" else sqlite_insert
    await connection.execute(upsert(table).on_conflict_do_nothing(), payloads)
    return digests


async def copy_document_contents(
    connection: AsyncConnection,
    source: str,
    target: str,
    versions: Select[tuple[Any]],
    max_bytes: int,
) -> int:
    states = versions.subquery()
    documents = (
        func.jsonb_array_elements(states.c.state[WritableDocumentDoc.__tablename__])
        .table_valued(column("value", JSONB))
        .lateral()
    )
    required = (
        select(documents.c.value["content_sha256"].astext.label("sha256"))
        .select_from(states.join(documents, true()))
        .distinct()
        .subquery()
    )
    content = WritableDocumentContent
    scope = content.session_id == source, content.sha256.in_(select(required.c.sha256))
    count, size = (
        await connection.execute(
            select(func.count(), func.coalesce(func.sum(content.size), 0)).where(*scope)
        )
    ).one()
    if count != await connection.scalar(select(func.count()).select_from(required)):
        raise ValueError("editing_version_unavailable")
    if size > max_bytes:
        raise ValueError("editing_version_limit")
    await connection.execute(
        insert(cast(Table, content.__table__)).from_select(
            ["session_id", "sha256", "content_md", "size", "retained"],
            select(
                literal(target),
                content.sha256,
                content.content_md,
                content.size,
                true(),
            ).where(*scope),
        )
    )
    return size


def _documents():
    return select(WritableDocumentDoc, WritableDocumentContent.content_md).join_from(
        WritableDocumentDoc,
        WritableDocumentContent,
        _LIVE_CONTENT,
    )


# --- Record (transport between store and callers) --------------------------


@dataclass
class WritableDocumentRecord:
    """A collaborative Markdown document scoped to one chat session.

    Co-authored over time by the agent (via the ``write_document`` tool) and the
    user (via the editor pane). Only the last author is tracked (``updated_by``).
    """

    session_id: str
    document_id: str
    user_id: str
    title: str
    content_md: str
    updated_by: WritableDocumentAuthor = "agent"
    agent_notified_at: datetime | None = None
    created_at: datetime | None = None
    updated_at: datetime | None = None


def _to_record(row: WritableDocumentDoc, markdown: str) -> WritableDocumentRecord:
    return WritableDocumentRecord(
        session_id=row.session_id,
        document_id=row.document_id,
        user_id=row.user_id,
        title=row.title,
        content_md=markdown,
        updated_by=("user" if row.updated_by == "user" else "agent"),
        agent_notified_at=row.agent_notified_at,
        created_at=row.created_at,
        updated_at=row.updated_at,
    )


# --- Store contract + SQL implementation -----------------------------------


class WritableDocumentStore(ABC):
    """Persistence contract for session-scoped writable documents (RFC §7.1)."""

    @abstractmethod
    async def upsert(
        self, record: WritableDocumentRecord
    ) -> WritableDocumentRecord:  # pragma: no cover - interface
        """Create or update a document; bumps ``updated_at``, preserves ``created_at``."""

    @abstractmethod
    async def get(
        self, session_id: str, document_id: str
    ) -> WritableDocumentRecord | None:  # pragma: no cover - interface
        ...

    @abstractmethod
    async def list_for_session(
        self, session_id: str
    ) -> list[WritableDocumentRecord]:  # pragma: no cover - interface
        ...

    @abstractmethod
    async def list_user_edited_unnotified(
        self, session_id: str
    ) -> list[WritableDocumentRecord]:  # pragma: no cover - interface
        """User-edited documents the agent has not been notified about yet."""

    @abstractmethod
    async def mark_agent_notified(
        self, session_id: str, document_id: str, ts: datetime
    ) -> None:  # pragma: no cover - interface
        """Record that the agent was told about a user edit at ``ts``."""


class SqlWritableDocumentStore(WritableDocumentStore):
    """Async SQLAlchemy-backed store over ``cap_writable_document_docs``."""

    def __init__(
        self, sessionmaker: async_sessionmaker[AsyncSession], *, managed: bool = False
    ) -> None:
        self._sessionmaker = sessionmaker
        self._managed = managed

    async def upsert(self, record: WritableDocumentRecord) -> WritableDocumentRecord:
        async with self._sessionmaker() as session:
            async with session.begin():
                if is_managed_fork_session_id(record.session_id):
                    existing = select(SessionHistoryRow.rank).where(
                        SessionHistoryRow.session_id == record.session_id,
                        SessionHistoryRow.user_id == record.user_id,
                    )
                    if await session.scalar(existing.limit(1)) is None:
                        raise PermissionError("Conversation is unavailable")
                postgres = session.get_bind().dialect.name == "postgresql"
                if postgres:
                    await session.execute(text("SET LOCAL lock_timeout = '1s'"))
                    await session.execute(
                        select(
                            func.pg_advisory_xact_lock(func.hashtext(record.session_id))
                        )
                    )
                if (
                    self._managed
                    or postgres
                    or is_managed_fork_session_id(record.session_id)
                ) and not await open_managed_session_write_fence(
                    session, record.session_id
                ):
                    raise PermissionError("Conversation is unavailable")
                digests = await store_document_contents(
                    await session.connection(), record.session_id, [record.content_md]
                )
                digest = digests[record.content_md]
                now = _utcnow()
                values = {
                    "user_id": record.user_id,
                    "title": record.title,
                    "content_sha256": digest,
                    "updated_by": record.updated_by,
                    "agent_notified_at": record.agent_notified_at,
                    "updated_at": now,
                }
                upsert = (
                    pg_insert
                    if session.get_bind().dialect.name == "postgresql"
                    else sqlite_insert
                )
                row = (
                    await session.scalars(
                        upsert(WritableDocumentDoc)
                        .values(
                            session_id=record.session_id,
                            document_id=record.document_id,
                            created_at=record.created_at or now,
                            **values,
                        )
                        .on_conflict_do_update(
                            index_elements=[
                                WritableDocumentDoc.session_id,
                                WritableDocumentDoc.document_id,
                            ],
                            set_=values,
                        )
                        .returning(WritableDocumentDoc)
                    )
                ).one()
                active = select(WritableDocumentDoc.content_sha256).where(
                    WritableDocumentDoc.session_id == record.session_id
                )
                await session.execute(
                    delete(WritableDocumentContent).where(
                        WritableDocumentContent.session_id == record.session_id,
                        ~WritableDocumentContent.retained,
                        WritableDocumentContent.sha256.not_in(active),
                    )
                )
                return _to_record(row, record.content_md)

    async def get(
        self, session_id: str, document_id: str
    ) -> WritableDocumentRecord | None:
        async with self._sessionmaker() as session:
            result = await session.execute(
                _documents().where(
                    WritableDocumentDoc.session_id == session_id,
                    WritableDocumentDoc.document_id == document_id,
                )
            )
            row = result.one_or_none()
            return _to_record(*row) if row is not None else None

    async def list_for_session(self, session_id: str) -> list[WritableDocumentRecord]:
        async with self._sessionmaker() as session:
            result = await session.execute(
                _documents().where(WritableDocumentDoc.session_id == session_id)
            )
            return [_to_record(row, markdown) for row, markdown in result]

    async def list_user_edited_unnotified(
        self, session_id: str
    ) -> list[WritableDocumentRecord]:
        async with self._sessionmaker() as session:
            result = await session.execute(
                _documents().where(
                    WritableDocumentDoc.session_id == session_id,
                    WritableDocumentDoc.updated_by == "user",
                    WritableDocumentDoc.agent_notified_at.is_(None),
                )
            )
            return [_to_record(row, markdown) for row, markdown in result]

    async def mark_agent_notified(
        self, session_id: str, document_id: str, ts: datetime
    ) -> None:
        async with self._sessionmaker() as session:
            async with session.begin():
                row = await session.get(WritableDocumentDoc, (session_id, document_id))
                if row is not None:
                    row.agent_notified_at = ts


# --- Overridable provider (RFC §3.5 — services never bind at import time) ---

_provider: Callable[[], WritableDocumentStore] | None = None


@dataclass
class _EngineCache:
    """Lazily-built async engine + sessionmaker, cached for the process."""

    engine: AsyncEngine | None = field(default=None)
    sessionmaker: async_sessionmaker[AsyncSession] | None = field(default=None)


_engine_cache = _EngineCache()


def _default_sessionmaker() -> async_sessionmaker[AsyncSession]:
    """Build (once) the async sessionmaker from the pod's own Postgres config.

    Reads `storage.postgres` through fred-core rather than the host backend's
    configuration model: this package owns a table, not a dependency on whatever
    pod it is installed into. `create_async_engine_from_config` then keeps the
    sqlite laptop escape hatch and pool settings identical to every other store.
    """

    if _engine_cache.sessionmaker is None:
        from fred_core.common import load_postgres_config
        from fred_core.sql import create_async_engine_from_config

        engine = create_async_engine_from_config(load_postgres_config())
        _engine_cache.engine = engine
        _engine_cache.sessionmaker = async_sessionmaker(engine, expire_on_commit=False)
    return _engine_cache.sessionmaker


def get_writable_document_store() -> WritableDocumentStore:
    """Resolve the writable-document store (test-overridable provider seam)."""

    if _provider is not None:
        return _provider()
    return SqlWritableDocumentStore(_default_sessionmaker(), managed=True)


def set_store_provider(provider: Callable[[], WritableDocumentStore]) -> None:
    """Override the store resolution (tests inject an in-memory fake)."""

    global _provider
    _provider = provider


def clear_store_provider() -> None:
    """Restore the default (Postgres-backed) store resolution."""

    global _provider
    _provider = None
