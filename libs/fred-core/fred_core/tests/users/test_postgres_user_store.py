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

import asyncio
import os
from uuid import uuid4

import pytest
import pytest_asyncio
from fred_core.users.store.postgres_user_store import PostgresUserStore
from fred_core.users.user_models import UserRow
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import create_async_engine


@pytest_asyncio.fixture(
    params=[
        "sqlite",
        pytest.param(
            "postgresql",
            marks=[pytest.mark.integration, pytest.mark.integration_postgres],
        ),
    ]
)
async def store(tmp_path, request):
    url = f"sqlite+aiosqlite:///{tmp_path / 'users.db'}"
    if request.param == "postgresql":
        url = os.environ.get("FRED_GCU_TEST_POSTGRES_URL")
        if not url:
            pytest.skip("Set FRED_GCU_TEST_POSTGRES_URL to an isolated test database")
        assert (make_url(url).database or "").startswith("fred_gcu_test_")
    engine = create_async_engine(url)
    async with engine.begin() as conn:
        await conn.run_sync(
            lambda sync: UserRow.metadata.create_all(
                sync,
                tables=[
                    UserRow.metadata.tables[UserRow.__tablename__],
                ],
            )
        )
    yield PostgresUserStore(engine)
    await engine.dispose()


@pytest.mark.asyncio
async def test_new_versions_replace_acceptance_without_changing_storage(store):
    uid = uuid4()
    await store.increment_current_storage_size(uid, 42)
    await store.upsert_identity(uid, "alice", "alice@example.test", "Alice", "Tester")
    unaccepted = await store.find_user_by_id(uid)
    assert unaccepted.gcuVersionAccepted is None
    assert unaccepted.gcuAcceptedAt is None
    await store.update_gcu_version(uid, "v1")
    first = await store.find_user_by_id(uid)
    assert first.gcuVersionAccepted == "v1"
    for version in ["v2", "2026-10", "v1"]:
        await store.update_gcu_version(uid, version)
        updated = await store.find_user_by_id(uid)
        assert updated.gcuVersionAccepted == version
        assert updated.gcuAcceptedAt > first.gcuAcceptedAt
        assert updated.current_resources_storage_size == 42
        assert updated.username == "alice"
        assert updated.email == "alice@example.test"
        assert updated.first_name == "Alice"
        assert updated.last_name == "Tester"
        first = updated
    await store.update_gcu_version(uid, "v1")
    repeated = await store.find_user_by_id(uid)
    assert repeated.gcuVersionAccepted == "v1"
    assert repeated.gcuAcceptedAt > first.gcuAcceptedAt


@pytest.mark.asyncio
async def test_concurrent_first_acceptance_persists_one_complete_user(store):
    uid = uuid4()
    versions = ["v1", "v2", "v2", "2026-10"]
    first_acceptance = await asyncio.gather(
        *(store.update_gcu_version(uid, version) for version in versions)
    )
    assert first_acceptance.count(True) == 1
    user = await store.find_user_by_id(uid)
    assert user is not None
    assert user.gcuVersionAccepted in versions
    assert user.gcuAcceptedAt is not None
    assert user.current_resources_storage_size == 0
