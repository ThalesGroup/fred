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

"""The last workbook `create_spreadsheet` delivered, per conversation and agent:
the base a `changes` call applies to (design.md D11).

In the capability's own tables, so any replica and any later turn reads it, after
history trimming too. Services never bind at import time: the store resolves
through an overridable provider, and the engine is built on first use.
"""

from __future__ import annotations

import asyncio
import hashlib
from abc import ABC, abstractmethod
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, cast

from fred_core.history.managed_session_erasure import (
    managed_session_key,
    managed_session_writes_allowed,
)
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
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncSession, async_sessionmaker
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column
from sqlalchemy.sql import ColumnElement, Select


class SpreadsheetBase(DeclarativeBase):
    """The capability's own metadata: never shared with core or another capability."""


class WorkbookSpecRow(SpreadsheetBase):
    """Immutable workbook content, shared by live rows and versions of a session."""

    __tablename__ = "cap_spreadsheet_workbook_specs"

    session_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    sha256: Mapped[str] = mapped_column(String(64), primary_key=True)
    spec_json: Mapped[str] = mapped_column(Text, nullable=False)
    size: Mapped[int] = mapped_column(Integer, nullable=False)
    retained: Mapped[bool] = mapped_column(nullable=False, server_default=false())


Index(
    "ix_cap_spreadsheet_workbook_specs_unretained",
    WorkbookSpecRow.session_id,
    postgresql_where=~WorkbookSpecRow.retained,
    sqlite_where=~WorkbookSpecRow.retained,
)


class WorkbookRow(SpreadsheetBase):
    """The live workbook reference per conversation and agent instance."""

    __tablename__ = "cap_spreadsheet_workbook"

    session_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    agent_instance_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    workbook_id: Mapped[str] = mapped_column(String(64), nullable=False)
    version: Mapped[int] = mapped_column(Integer, nullable=False)
    file_name: Mapped[str] = mapped_column(String(128), nullable=False)
    spec_sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False
    )


_LIVE_SPEC_MATCH = (WorkbookRow.session_id == WorkbookSpecRow.session_id) & (
    WorkbookRow.spec_sha256 == WorkbookSpecRow.sha256
)


@dataclass(frozen=True)
class StoredWorkbook:
    workbook_id: str
    version: int
    file_name: str
    # The request as delivered (sheets, columns, values, formulas), as JSON.
    spec_json: str


class WorkbookSpecStore(ABC):
    @abstractmethod
    async def get(self, session_id: str, instance_id: str) -> StoredWorkbook | None:
        """The last delivered workbook, or None."""

    @abstractmethod
    async def put(
        self, session_id: str, instance_id: str, workbook: StoredWorkbook
    ) -> None: ...

    @abstractmethod
    async def clear(self, session_id: str, instance_id: str) -> None: ...


class SqlWorkbookSpecStore(WorkbookSpecStore):
    def __init__(
        self, sessionmaker: async_sessionmaker[AsyncSession], *, managed: bool = False
    ) -> None:
        self._sessionmaker = sessionmaker
        self._managed = managed

    @staticmethod
    def _key(
        session_id: str, instance_id: str
    ) -> tuple[ColumnElement[bool], ColumnElement[bool]]:
        """Address the active row for this agent within its session."""
        return (
            WorkbookRow.session_id == session_id,
            WorkbookRow.agent_instance_id == instance_id,
        )

    async def get(self, session_id: str, instance_id: str) -> StoredWorkbook | None:
        async with self._sessionmaker() as session:
            row = (
                await session.execute(
                    select(
                        WorkbookRow.workbook_id,
                        WorkbookRow.version,
                        WorkbookRow.file_name,
                        WorkbookSpecRow.spec_json,
                    )
                    .join_from(WorkbookRow, WorkbookSpecRow, _LIVE_SPEC_MATCH)
                    .where(*self._key(session_id, instance_id))
                )
            ).one_or_none()
        if row is None:
            return None
        return StoredWorkbook(
            row.workbook_id, row.version, row.file_name, row.spec_json
        )

    async def put(
        self, session_id: str, instance_id: str, workbook: StoredWorkbook
    ) -> None:
        digest, size = await asyncio.to_thread(_spec_identity, workbook.spec_json)
        values = {
            "workbook_id": workbook.workbook_id,
            "version": workbook.version,
            "file_name": workbook.file_name,
            "spec_sha256": digest,
            "updated_at": datetime.now(timezone.utc),
        }
        async with self._sessionmaker.begin() as session:
            await self._lock_session(session, session_id)
            upsert = (
                pg_insert
                if session.get_bind().dialect.name == "postgresql"
                else sqlite_insert
            )
            await session.execute(
                upsert(WorkbookSpecRow)
                .values(
                    session_id=session_id,
                    sha256=digest,
                    spec_json=workbook.spec_json,
                    size=size,
                )
                .on_conflict_do_nothing()
            )
            await session.execute(
                upsert(WorkbookRow)
                .values(session_id=session_id, agent_instance_id=instance_id, **values)
                .on_conflict_do_update(
                    index_elements=[
                        WorkbookRow.session_id,
                        WorkbookRow.agent_instance_id,
                    ],
                    set_=values,
                )
            )
            await self._discard_unused_specs(session, session_id)

    async def clear(self, session_id: str, instance_id: str) -> None:
        async with self._sessionmaker.begin() as session:
            await self._lock_session(session, session_id)
            await session.execute(
                delete(WorkbookRow).where(*self._key(session_id, instance_id))
            )
            await self._discard_unused_specs(session, session_id)

    async def _lock_session(self, session: AsyncSession, session_id: str) -> None:
        """Coordinate writes and pruning with Runtime erasure across pods."""
        postgres = session.get_bind().dialect.name == "postgresql"
        if postgres:
            await session.execute(text("SET LOCAL lock_timeout = '1s'"))
            await session.execute(
                select(func.pg_advisory_xact_lock(func.hashtext(session_id)))
            )
        if (postgres or self._managed) and not await managed_session_writes_allowed(
            session, managed_session_key(session_id)
        ):
            raise PermissionError("Spreadsheet session is unavailable")

    @staticmethod
    async def _discard_unused_specs(session: AsyncSession, session_id: str) -> None:
        """Drop only unretained content with no remaining live reference."""
        active = select(WorkbookRow.spec_sha256).where(
            WorkbookRow.session_id == session_id
        )
        await session.execute(
            delete(WorkbookSpecRow).where(
                WorkbookSpecRow.session_id == session_id,
                ~WorkbookSpecRow.retained,
                WorkbookSpecRow.sha256.not_in(active),
            )
        )


def _spec_identity(spec_json: str) -> tuple[str, int]:
    """Key and size are computed from the same UTF-8 bytes used at migration."""
    content = spec_json.encode()
    return hashlib.sha256(content).hexdigest(), len(content)


async def retain_workbook_specs(
    connection: AsyncConnection, session_id: str
) -> list[str]:
    """Lock the live references and pin their payloads until the session is erased."""
    digests = sorted(
        set(
            await connection.scalars(
                select(WorkbookRow.spec_sha256)
                .join_from(WorkbookRow, WorkbookSpecRow, _LIVE_SPEC_MATCH)
                .where(WorkbookRow.session_id == session_id)
                .with_for_update(of=WorkbookRow)
            )
        )
    )
    if not digests:
        return []
    await connection.execute(
        update(WorkbookSpecRow)
        .where(
            WorkbookSpecRow.session_id == session_id,
            ~WorkbookSpecRow.retained,
            WorkbookSpecRow.sha256.in_(digests),
        )
        .values(retained=True)
    )
    return digests


async def copy_workbook_specs(
    connection: AsyncConnection,
    source: str,
    target: str,
    versions: Select[tuple[Any]],
    max_bytes: int,
) -> int:
    """Copy each digest from the retained states once, within the fork byte budget."""
    states = versions.subquery()
    refs = (
        func.jsonb_array_elements(states.c.state[WorkbookRow.__tablename__])
        .table_valued(column("value", JSONB))
        .lateral()
    )
    required = (
        select(refs.c.value["spec_sha256"].astext.label("sha256"))
        .select_from(states.join(refs, true()))
        .distinct()
        .subquery()
    )
    specs = cast(Table, WorkbookSpecRow.__table__)
    match = (specs.c.session_id == source) & (specs.c.sha256 == required.c.sha256)
    expected, found, size = (
        await connection.execute(
            select(
                func.count(),
                func.count(specs.c.sha256),
                func.coalesce(func.sum(specs.c.size), 0),
            ).select_from(required.outerjoin(specs, match))
        )
    ).one()
    if found != expected:
        raise ValueError("editing_version_unavailable")
    if size > max_bytes:
        raise ValueError("editing_version_limit")
    if found:
        await connection.execute(
            insert(specs).from_select(
                ["session_id", "sha256", "spec_json", "size", "retained"],
                select(
                    literal(target),
                    specs.c.sha256,
                    specs.c.spec_json,
                    specs.c.size,
                    true(),
                ).select_from(required.join(specs, match)),
            )
        )
    return size


class MemoryWorkbookSpecStore(WorkbookSpecStore):
    """For tests and evaluations: one process, no database."""

    def __init__(self) -> None:
        self.rows: dict[tuple[str, str], StoredWorkbook] = {}

    async def get(self, session_id: str, instance_id: str) -> StoredWorkbook | None:
        return self.rows.get((session_id, instance_id))

    async def put(
        self, session_id: str, instance_id: str, workbook: StoredWorkbook
    ) -> None:
        self.rows[(session_id, instance_id)] = workbook

    async def clear(self, session_id: str, instance_id: str) -> None:
        self.rows.pop((session_id, instance_id), None)


_provider: Callable[[], WorkbookSpecStore] | None = None
_sessionmaker: async_sessionmaker[AsyncSession] | None = None


def _default_sessionmaker() -> async_sessionmaker[AsyncSession]:
    """One engine per pod, from the pod's own `storage.postgres` configuration."""

    global _sessionmaker
    if _sessionmaker is None:
        from fred_core.common import load_postgres_config
        from fred_core.sql import create_async_engine_from_config

        engine = create_async_engine_from_config(load_postgres_config())
        _sessionmaker = async_sessionmaker(engine, expire_on_commit=False)
    return _sessionmaker


def get_workbook_spec_store() -> WorkbookSpecStore:
    if _provider is not None:
        return _provider()
    return SqlWorkbookSpecStore(_default_sessionmaker(), managed=True)


def set_workbook_spec_store_provider(provider: Callable[[], WorkbookSpecStore]) -> None:
    global _provider
    _provider = provider


def clear_workbook_spec_store_provider() -> None:
    global _provider
    _provider = None
