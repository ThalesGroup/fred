# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Committed preparation dispatch, concurrent replay and interrupted delivery."""

import asyncio
from datetime import timedelta
from types import SimpleNamespace
from typing import Any
from uuid import uuid4

import httpx
import pytest
from control_plane_backend.capability_preparations.delivery import (
    expire_interrupted,
    schedule_preparations,
)
from control_plane_backend.capability_preparations.schemas import (
    WorkerPreparationResult,
)
from control_plane_backend.capability_preparations.service import (
    begin_worker_attempt,
    publish_worker_result,
    retry_agent_preparation,
)
from control_plane_backend.models.base import utcnow
from control_plane_backend.models.capability_preparation_models import (
    CapabilityAssetRow,
    CapabilityPreparationAssetRow,
)
from control_plane_backend.models.capability_preparation_models import (
    CapabilityPreparationRow as Preparation,
)
from fastapi import BackgroundTasks
from fred_core.sql import make_session_factory
from sqlalchemy import Table, update
from sqlalchemy.ext.asyncio import create_async_engine


def test_temporal_and_disabled_schedulers_never_call_the_runtime() -> None:
    for enabled, backend in [(False, "memory"), (True, "temporal")]:
        deps: Any = SimpleNamespace(
            configuration=SimpleNamespace(
                scheduler=SimpleNamespace(enabled=enabled, backend=backend)
            ),
            background_tasks=BackgroundTasks(),
        )
        schedule_preparations(deps, ["job"])
        assert not deps.background_tasks.tasks


@pytest.mark.asyncio
async def test_memory_claim_retry_and_lost_response(tmp_path) -> None:
    url = f"sqlite+aiosqlite:///{tmp_path / 'fred.sqlite3'}"
    engine = create_async_engine(url)
    other = create_async_engine(url)
    sessions = make_session_factory(engine)
    second = make_session_factory(other)
    async with engine.begin() as conn:
        for model in (CapabilityAssetRow, Preparation, CapabilityPreparationAssetRow):
            table = model.__table__
            assert isinstance(table, Table)
            await conn.run_sync(table.create)
    job = str(uuid4())
    async with sessions.begin() as session:
        session.add(
            Preparation(
                id=job,
                owner_kind="agent",
                owner_id="agent",
                team_id="team",
                runtime_id="fred-agents",
                capability_id="ppt_builder",
                input_revision="rev",
                rules_version="1",
                config_json={},
                is_current=True,
                state="pending",
                deadline_at=utcnow() + timedelta(minutes=5),
                task_queue="queue",
                workflow_id=job,
            )
        )
    deliveries = []

    async def handler(request: httpx.Request) -> httpx.Response:
        preparation_id = request.url.path.split("/")[-2]
        deliveries.append(preparation_id)
        async with second.begin() as session:
            row = await session.get(Preparation, preparation_id)
            assert row and row.worker_token == request.headers["X-Preparation-Token"]
            assert row.state == "running"
            work = await begin_worker_attempt(
                session, preparation_id=preparation_id, attempt=1
            )
            assert work is not None
            duplicate = await begin_worker_attempt(
                session, preparation_id=preparation_id, attempt=1
            )
            assert duplicate is None
            if preparation_id != job:
                published = await publish_worker_result(
                    session,
                    preparation_id=preparation_id,
                    completion=WorkerPreparationResult.model_validate(
                        {
                            "input_revision": work.input_revision,
                            "attempt": 1,
                            "state": "succeeded",
                            "result": {
                                "reference": f"capability-results/{preparation_id}/1/inventory.json"
                            },
                        }
                    ),
                )
                assert published
        raise httpx.ReadError("lost reply")

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        source = SimpleNamespace(
            runtime_id="fred-agents",
            base_url="http://localhost:8000",
            enabled=True,
            preparation_enabled=True,
            preparation_client_id="local-dev",
        )
        config = SimpleNamespace(
            scheduler=SimpleNamespace(enabled=True, backend="memory"),
            platform=SimpleNamespace(runtime_catalog_sources=[source]),
        )

        def dependencies(factory: Any) -> Any:
            return SimpleNamespace(
                configuration=config,
                get_sql_session_factory=lambda: factory,
                get_runtime_http_client=lambda: client,
                background_tasks=BackgroundTasks(),
                preparation_ids=None,
            )

        first, replay = dependencies(sessions), dependencies(second)
        for deps in (first, replay):
            schedule_preparations(deps, [job])
        assert deliveries == []
        await asyncio.gather(first.background_tasks(), replay.background_tasks())
        assert deliveries == [job]
        async with sessions.begin() as session:
            failed = await session.get(Preparation, job)
            assert failed and failed.state == "failed" and failed.attempts == 1
            retry = await retry_agent_preparation(
                session,
                agent_instance_id="agent",
                team_id="team",
                capability_id="ppt_builder",
            )
            assert retry and retry.preparation_id != job
        fresh = dependencies(second)
        schedule_preparations(fresh, [retry.preparation_id])
        await fresh.background_tasks()
        async with sessions.begin() as session:
            ready = await session.get(Preparation, retry.preparation_id)
            assert ready and ready.state == "succeeded"
            # Simulate a process shutdown during a later run.
            await session.execute(
                update(Preparation)
                .where(Preparation.id == ready.id)
                .values(state="running", deadline_at=utcnow() - timedelta(seconds=1))
            )
        await expire_interrupted(first, agent=("other", "agent"))
        async with sessions() as session:
            current = await session.get(Preparation, retry.preparation_id)
            assert current and current.state == "running"
        await expire_interrupted(first, agent=("team", "agent"))
        async with sessions() as session:
            expired = await session.get(Preparation, retry.preparation_id)
            assert (
                expired
                and expired.state == "failed"
                and expired.error_code == "preparation_deadline_exceeded"
            )
    await other.dispose()
    await engine.dispose()


@pytest.mark.asyncio
async def test_multiple_destinations_share_one_bounded_background_task(
    monkeypatch,
) -> None:
    from control_plane_backend.capability_preparations import delivery

    deps: Any = SimpleNamespace(
        configuration=SimpleNamespace(
            scheduler=SimpleNamespace(enabled=True, backend="memory")
        ),
        background_tasks=BackgroundTasks(),
        preparation_ids=None,
    )
    active = peak = 0
    started = []
    fifth_started = asyncio.Event()

    async def deliver(_deps, job):
        nonlocal active, peak
        started.append(job)
        active += 1
        peak = max(active, peak)
        if job == "0":
            # A slow job must not hold back the next destination when a slot is free.
            await fifth_started.wait()
        if job == "4":
            fifth_started.set()
        await asyncio.sleep(0)
        active -= 1
        if job == "0":
            raise RuntimeError("claim failed")

    monkeypatch.setattr(delivery, "_deliver", deliver)
    jobs = [str(i) for i in range(10)]
    for i in range(0, len(jobs), 2):
        schedule_preparations(deps, jobs[i : i + 2])
    assert len(deps.background_tasks.tasks) == 1
    assert not started
    async with asyncio.timeout(2):
        await deps.background_tasks()
    assert sorted(started) == jobs
    assert 1 < peak <= 4
