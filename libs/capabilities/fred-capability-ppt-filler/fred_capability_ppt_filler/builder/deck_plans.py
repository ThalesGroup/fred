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

"""The last deck ``build_presentation`` delivered, per conversation and
agent: the base a ``changes`` call applies to. In the capability's own table,
so any replica and any later turn reads it."""

from __future__ import annotations

from abc import ABC, abstractmethod
from collections.abc import Callable
from datetime import datetime, timezone
from hashlib import sha256
from typing import Any, Dict, Optional, Tuple, cast

from fred_core.history.managed_session_erasure import open_managed_session_write_fence
from sqlalchemy import (
    DateTime,
    Integer,
    String,
    Table,
    Text,
    func,
    insert,
    literal,
    select,
)
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncSession, async_sessionmaker
from sqlalchemy.orm import Mapped, mapped_column
from sqlalchemy.sql import Select

from fred_capability_ppt_filler.builder.analysis_job import (
    PptBuilderBase,
    default_sessionmaker,
)


class DeckPlanPayloadRow(PptBuilderBase):
    __tablename__ = "cap_ppt_builder_deck_plan_payloads"

    session_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    sha256: Mapped[str] = mapped_column(String(64), primary_key=True)
    plan_json: Mapped[str] = mapped_column(Text, nullable=False)
    size: Mapped[int] = mapped_column(Integer, nullable=False)


class DeckPlanRow(PptBuilderBase):
    """The current plan reference per conversation and agent instance."""

    __tablename__ = "cap_ppt_builder_deck_plan"
    session_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    agent_instance_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    plan_sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False
    )


async def copy_plan_payloads(
    connection: AsyncConnection,
    source: str,
    target: str,
    versions: Select[tuple[Any]],
    max_bytes: int,
) -> int:
    retained = versions.subquery()
    required = (
        select(
            retained.c.state[DeckPlanRow.__tablename__][0]["plan_sha256"].astext.label(
                "sha256"
            )
        )
        .distinct()
        .subquery()
    )
    payload = DeckPlanPayloadRow
    scope = payload.session_id == source, payload.sha256.in_(select(required.c.sha256))
    count, size = (
        await connection.execute(
            select(func.count(), func.coalesce(func.sum(payload.size), 0)).where(*scope)
        )
    ).one()
    if count != await connection.scalar(select(func.count()).select_from(required)):
        raise ValueError("editing_version_unavailable")
    if size > max_bytes:
        raise ValueError("editing_version_limit")
    await connection.execute(
        insert(cast(Table, payload.__table__)).from_select(
            ["session_id", "sha256", "plan_json", "size"],
            select(
                literal(target), payload.sha256, payload.plan_json, payload.size
            ).where(*scope),
        )
    )
    return size


class DeckPlanStore(ABC):
    @abstractmethod
    async def get(self, session_id: str, instance_id: str) -> Optional[str]:
        """The stored plan JSON, or None."""

    @abstractmethod
    async def put(self, session_id: str, instance_id: str, plan_json: str) -> None: ...


class SqlDeckPlanStore(DeckPlanStore):
    def __init__(
        self, sessionmaker: async_sessionmaker[AsyncSession], *, managed: bool = False
    ) -> None:
        self._sessionmaker = sessionmaker
        self._managed = managed

    async def get(self, session_id: str, instance_id: str) -> Optional[str]:
        async with self._sessionmaker() as session:
            return (
                await session.execute(
                    select(DeckPlanPayloadRow.plan_json)
                    .join_from(
                        DeckPlanRow,
                        DeckPlanPayloadRow,
                        (DeckPlanRow.session_id == DeckPlanPayloadRow.session_id)
                        & (DeckPlanRow.plan_sha256 == DeckPlanPayloadRow.sha256),
                    )
                    .where(
                        DeckPlanRow.session_id == session_id,
                        DeckPlanRow.agent_instance_id == instance_id,
                    )
                )
            ).scalar_one_or_none()

    async def put(self, session_id: str, instance_id: str, plan_json: str) -> None:
        content = plan_json.encode()
        digest = sha256(content).hexdigest()
        async with self._sessionmaker.begin() as session:
            postgres = session.get_bind().dialect.name == "postgresql"
            if (
                postgres or self._managed
            ) and not await open_managed_session_write_fence(session, session_id):
                raise PermissionError("Presentation session is unavailable")
            upsert = pg_insert if postgres else sqlite_insert
            await session.execute(
                upsert(DeckPlanPayloadRow)
                .values(
                    session_id=session_id,
                    sha256=digest,
                    plan_json=plan_json,
                    size=len(content),
                )
                .on_conflict_do_nothing()
            )
            updated_at = datetime.now(timezone.utc)
            await session.execute(
                upsert(DeckPlanRow)
                .values(
                    session_id=session_id,
                    agent_instance_id=instance_id,
                    plan_sha256=digest,
                    updated_at=updated_at,
                )
                .on_conflict_do_update(
                    index_elements=[
                        DeckPlanRow.session_id,
                        DeckPlanRow.agent_instance_id,
                    ],
                    set_={"plan_sha256": digest, "updated_at": updated_at},
                )
            )


class MemoryDeckPlanStore(DeckPlanStore):
    """For the evaluation harness and tests: one process, no database."""

    def __init__(self) -> None:
        self.plans: Dict[Tuple[str, str], str] = {}

    async def get(self, session_id: str, instance_id: str) -> Optional[str]:
        return self.plans.get((session_id, instance_id))

    async def put(self, session_id: str, instance_id: str, plan_json: str) -> None:
        self.plans[(session_id, instance_id)] = plan_json


_provider: Callable[[], DeckPlanStore] | None = None


def get_deck_plan_store() -> DeckPlanStore:
    if _provider is not None:
        return _provider()
    return SqlDeckPlanStore(default_sessionmaker(), managed=True)


def set_deck_plan_store_provider(provider: Callable[[], DeckPlanStore]) -> None:
    global _provider
    _provider = provider


def clear_deck_plan_store_provider() -> None:
    global _provider
    _provider = None
