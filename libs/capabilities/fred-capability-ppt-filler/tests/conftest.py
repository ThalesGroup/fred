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

"""The real SQL analysis store on an in-memory SQLite database, shared by every
"replica" a test builds."""

from __future__ import annotations

from collections.abc import AsyncIterator, Awaitable, Callable, Iterator
from pathlib import Path

import pytest
import pytest_asyncio
from fred_capability_ppt_filler.builder import analysis_job, deck_plans
from fred_capability_ppt_filler.builder.analysis_job import (
    PptBuilderBase,
    SqlAnalysisStore,
)
from sqlalchemy.ext.asyncio import (
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)


class MemoryObjects:
    """The pod's scoped object store, in memory; a test may hold or fail its writes."""

    def __init__(self) -> None:
        self.files: dict[str, bytes] = {}
        self.written: list[str] = []
        self.before_write: Callable[[str], Awaitable[None]] | None = None
        self.unreachable = False

    def conversation(self, session_id: str) -> MemoryNamespace:
        return MemoryNamespace(self, f"conversations/{session_id}/ppt_builder/")

    async def check(self) -> None:
        if self.unreachable:
            raise ConnectionError("store down")

    async def read(self, path: str) -> bytes:
        if path not in self.files:
            raise FileNotFoundError(path)
        return self.files[path]

    async def write(self, path: str, data: bytes) -> None:
        if self.before_write is not None:
            await self.before_write(path)
        self.written.append(path)
        self.files[path] = data

    async def delete(self, path: str) -> None:
        for key in [k for k in self.files if k == path or k.startswith(f"{path}/")]:
            del self.files[key]


class MemoryNamespace:
    def __init__(self, objects: MemoryObjects, prefix: str) -> None:
        self.objects, self.prefix = objects, prefix

    async def exists(self, path: str) -> bool:
        return self.prefix + path in self.objects.files

    async def read_bytes(self, path: str) -> bytes:
        return await self.objects.read(self.prefix + path)

    async def write_bytes(self, path: str, content: bytes) -> None:
        await self.objects.write(self.prefix + path, content)


@pytest.fixture(autouse=True)
def objects(monkeypatch: pytest.MonkeyPatch) -> MemoryObjects:
    store = MemoryObjects()
    monkeypatch.setattr(analysis_job, "_objects", store)
    return store


@pytest.fixture(autouse=True)
def deck_plan_store() -> Iterator[deck_plans.MemoryDeckPlanStore]:
    """Base plans in memory: a build never reaches the pod's Postgres in tests."""
    store = deck_plans.MemoryDeckPlanStore()
    deck_plans.set_deck_plan_store_provider(lambda: store)
    yield store
    deck_plans.clear_deck_plan_store_provider()


@pytest_asyncio.fixture
async def analysis_db(
    tmp_path: Path,
) -> AsyncIterator[async_sessionmaker[AsyncSession]]:
    # A file, one connection per session: sessions sharing one connection
    # (StaticPool) undo each other's commits when they interleave.
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'analysis.db'}")
    async with engine.begin() as connection:
        await connection.run_sync(PptBuilderBase.metadata.create_all)
    maker = async_sessionmaker(engine, expire_on_commit=False)
    analysis_job.set_store_provider(lambda: SqlAnalysisStore(maker))
    analysis_job.clear_caches()
    yield maker
    analysis_job.clear_store_provider()
    analysis_job.clear_caches()
    await engine.dispose()
