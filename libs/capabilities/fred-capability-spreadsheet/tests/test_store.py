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

"""Workbook spec store: SQL (in-memory SQLite) and memory implementations."""

from __future__ import annotations

import asyncio

import pytest
from fred_capability_spreadsheet.store import (
    MemoryWorkbookSpecStore,
    SpreadsheetBase,
    SqlWorkbookSpecStore,
    StoredWorkbook,
    WorkbookSpecRow,
    WorkbookSpecStore,
    retain_workbook_specs,
)
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import StaticPool


async def _sql_sessions() -> async_sessionmaker[AsyncSession]:
    """Create the capability tables on an isolated SQLite engine."""
    engine = create_async_engine(
        "sqlite+aiosqlite://",
        poolclass=StaticPool,
        connect_args={"check_same_thread": False},
    )
    async with engine.begin() as connection:
        await connection.run_sync(SpreadsheetBase.metadata.create_all)
    return async_sessionmaker(engine, expire_on_commit=False)


async def _exercise(store: WorkbookSpecStore) -> None:
    assert await store.get("s", "a") is None
    first = StoredWorkbook("w1", 1, "Budget", '{"sheets": []}')
    await store.put("s", "a", first)
    assert await store.get("s", "a") == first
    second = StoredWorkbook("w1", 2, "Budget", '{"sheets": [1]}')
    await store.put("s", "a", second)
    assert await store.get("s", "a") == second
    # Keyed by conversation and agent: another agent has its own base.
    assert await store.get("s", "b") is None
    await store.clear("s", "a")
    assert await store.get("s", "a") is None


@pytest.mark.parametrize("kind", ["sql", "memory"])
def test_store_round_trip(kind):
    async def run() -> None:
        store = (
            SqlWorkbookSpecStore(await _sql_sessions())
            if kind == "sql"
            else MemoryWorkbookSpecStore()
        )
        await _exercise(store)

    asyncio.run(run())


@pytest.mark.asyncio
async def test_spec_lifetime_follows_live_and_captured_references() -> None:
    """Deduplicate shared content and prune specs with no live or captured use."""
    sessions = await _sql_sessions()
    store = SqlWorkbookSpecStore(sessions)
    original = StoredWorkbook("w1", 1, "Budget", '{"sheets": ["é"]}')
    unpublished = StoredWorkbook("w1", 3, "Budget", '{"sheets": ["draft"]}')

    await store.put("source", "a", original)
    await store.put("source", "b", StoredWorkbook("w2", 2, "Other", original.spec_json))
    async with sessions.begin() as session:
        rows = (await session.scalars(select(WorkbookSpecRow))).all()
        assert [(row.spec_json, row.size) for row in rows] == [
            (original.spec_json, len(original.spec_json.encode()))
        ]
        await retain_workbook_specs(await session.connection(), "source")

    await store.put("source", "a", unpublished)
    await store.put("source", "a", original)
    assert await store.get("source", "a") == original
    await store.clear("source", "a")
    await store.clear("source", "b")
    async with sessions.begin() as session:
        rows = (await session.scalars(select(WorkbookSpecRow))).all()
        assert [(row.spec_json, row.retained) for row in rows] == [
            (original.spec_json, True)
        ]
