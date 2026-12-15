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

"""The last deck plan ``build_presentation`` delivered or proposed, per
conversation and agent: the base a ``changes`` call applies to. In the
capability's own table, so any replica and any later turn reads it."""

from __future__ import annotations

import json
from abc import ABC, abstractmethod
from collections.abc import Callable
from datetime import datetime, timezone
from typing import Dict, Optional, Tuple

from fred_core.history.postgres_history_store import dialect_insert
from fred_sdk.contracts.capability.fork import CapabilityForkState
from sqlalchemy import DateTime, String, Text, insert, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from sqlalchemy.orm import Mapped, mapped_column

from fred_capability_ppt_filler.builder.analysis_job import (
    PptBuilderBase,
    default_sessionmaker,
)


class DeckPlanRow(PptBuilderBase):
    """One row per conversation and agent instance. The model has no foreign
    key; on PostgreSQL, a migration binds ``session_id`` to the conversation
    root, so the row disappears with its conversation."""

    __tablename__ = "cap_ppt_builder_deck_plan"

    session_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    agent_instance_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    plan_json: Mapped[str] = mapped_column(Text, nullable=False)
    fork_state_json: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False
    )


class DeckPlanStore(ABC):
    @abstractmethod
    async def get(self, session_id: str, instance_id: str) -> Optional[str]:
        """The stored plan JSON, or None."""

    @abstractmethod
    async def put(
        self,
        session_id: str,
        instance_id: str,
        plan_json: str,
        snapshot: CapabilityForkState | None = None,
    ) -> None: ...

    @abstractmethod
    async def snapshot(
        self, session_id: str, instance_id: str, *, required: bool = True
    ) -> CapabilityForkState | None: ...


def _snapshot(
    plan: str, manifest: str | None, required: bool
) -> CapabilityForkState | None:
    if manifest is None:
        if not required:
            return None
        raise ValueError("ppt_builder_editing_state_unavailable")
    value = CapabilityForkState.model_validate_json(manifest)
    return CapabilityForkState(
        state={**value.state, "plan": json.loads(plan)}, objects=value.objects
    )


def _values(plan: str, snapshot: CapabilityForkState | None) -> dict:
    manifest = (
        None
        if snapshot is None
        else snapshot.model_copy(
            update={"state": {k: v for k, v in snapshot.state.items() if k != "plan"}}
        ).model_dump_json()
    )
    return {
        "plan_json": plan,
        "fork_state_json": manifest,
        "updated_at": datetime.now(timezone.utc),
    }


async def restore_plan(
    session: AsyncSession,
    session_id: str,
    instance_id: str,
    plan: str,
    snapshot: CapabilityForkState,
) -> None:
    # The caller owns the transaction, including history, checkpoints and receipt.
    await session.execute(
        insert(DeckPlanRow).values(
            session_id=session_id,
            agent_instance_id=instance_id,
            **_values(plan, snapshot),
        )
    )


class SqlDeckPlanStore(DeckPlanStore):
    def __init__(self, sessionmaker: async_sessionmaker[AsyncSession]) -> None:
        self._sessionmaker = sessionmaker

    def _key(self, session_id: str, instance_id: str):
        return (
            DeckPlanRow.session_id == session_id,
            DeckPlanRow.agent_instance_id == instance_id,
        )

    async def get(self, session_id: str, instance_id: str) -> Optional[str]:
        async with self._sessionmaker() as session:
            return (
                await session.execute(
                    select(DeckPlanRow.plan_json).where(
                        *self._key(session_id, instance_id)
                    )
                )
            ).scalar_one_or_none()

    async def snapshot(
        self, session_id: str, instance_id: str, *, required: bool = True
    ) -> CapabilityForkState | None:
        async with self._sessionmaker() as session:
            row = (
                await session.execute(
                    select(DeckPlanRow.plan_json, DeckPlanRow.fork_state_json).where(
                        *self._key(session_id, instance_id)
                    )
                )
            ).one_or_none()
        return None if row is None else _snapshot(row[0], row[1], required)

    async def put(
        self,
        session_id: str,
        instance_id: str,
        plan_json: str,
        snapshot: CapabilityForkState | None = None,
    ) -> None:
        values = _values(plan_json, snapshot)
        async with self._sessionmaker() as session:
            async with session.begin():
                await session.execute(
                    dialect_insert(self._sessionmaker.kw["bind"])(DeckPlanRow)
                    .values(
                        session_id=session_id, agent_instance_id=instance_id, **values
                    )
                    .on_conflict_do_update(
                        index_elements=["session_id", "agent_instance_id"],
                        set_=values,
                    )
                )


class MemoryDeckPlanStore(DeckPlanStore):
    """For the evaluation harness and tests: one process, no database."""

    def __init__(self) -> None:
        self.plans: Dict[Tuple[str, str], str] = {}
        self.snapshots: dict[tuple[str, str], str | None] = {}

    async def get(self, session_id: str, instance_id: str) -> Optional[str]:
        return self.plans.get((session_id, instance_id))

    async def snapshot(
        self, session_id: str, instance_id: str, *, required: bool = True
    ) -> CapabilityForkState | None:
        key = (session_id, instance_id)
        return (
            None
            if key not in self.plans
            else _snapshot(self.plans[key], self.snapshots.get(key), required)
        )

    async def put(
        self,
        session_id: str,
        instance_id: str,
        plan_json: str,
        snapshot: CapabilityForkState | None = None,
    ) -> None:
        self.plans[(session_id, instance_id)] = plan_json
        self.snapshots[(session_id, instance_id)] = _values(plan_json, snapshot)[
            "fork_state_json"
        ]


_provider: Callable[[], DeckPlanStore] | None = None


def get_deck_plan_store() -> DeckPlanStore:
    if _provider is not None:
        return _provider()
    return SqlDeckPlanStore(default_sessionmaker())


def set_deck_plan_store_provider(provider: Callable[[], DeckPlanStore]) -> None:
    global _provider
    _provider = provider


def clear_deck_plan_store_provider() -> None:
    global _provider
    _provider = None
