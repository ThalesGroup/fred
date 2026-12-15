# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Deliver committed work through the API in memory mode only."""

from __future__ import annotations

import asyncio
import logging
from typing import TYPE_CHECKING

from fred_core.scheduler import SchedulerBackend, resolve_scheduler_backend
from fred_core.security.fork_workload import loopback_service
from fred_core.security.structure import LOCAL_DEV_CLIENT_ID
from sqlalchemy import select, update

from control_plane_backend.models.base import as_utc, utcnow
from control_plane_backend.models.capability_preparation_models import (
    CapabilityPlatformSelectionRow,
)
from control_plane_backend.models.capability_preparation_models import (
    CapabilityPreparationRow as Preparation,
)

if TYPE_CHECKING:
    from sqlalchemy.sql import ColumnElement

    from control_plane_backend.product.dependencies import ProductServiceDependencies

logger = logging.getLogger(__name__)


def _in_process(deps: ProductServiceDependencies) -> bool:
    scheduler = deps.configuration.scheduler
    return (
        scheduler.enabled
        and resolve_scheduler_backend(scheduler.backend) == SchedulerBackend.MEMORY
    )


def schedule_preparations(deps: ProductServiceDependencies, ids: list[str]) -> None:
    """Called after commit. Temporal's dispatcher already reads pending rows."""
    if not ids or not _in_process(deps):
        return
    if deps.background_tasks is None:
        raise RuntimeError("In-process preparation requires a request background task")
    # All destinations of an agent copy share this request. Starlette runs
    # callbacks serially, so register a single callback for the committed IDs.
    if deps.preparation_ids is None:
        deps.preparation_ids = []
        deps.background_tasks.add_task(_deliver_batch, deps, deps.preparation_ids)
    deps.preparation_ids.extend(ids)


async def _deliver_batch(deps: ProductServiceDependencies, ids: list[str]) -> None:
    # Only this response's committed IDs are shared. Each free slot can
    # immediately start the next delivery without waiting for a slow sibling.
    pending = iter(ids)

    async def deliver_next() -> None:
        for preparation_id in pending:
            try:
                await _deliver(deps, preparation_id)
            except Exception as exc:
                # A failed SQL claim must not prevent unrelated deliveries.
                logger.warning(
                    "Preparation interrupted: %s (%s)",
                    preparation_id,
                    type(exc).__name__,
                )

    await asyncio.gather(*(deliver_next() for _ in range(min(4, len(ids)))))


async def _deliver(deps: ProductServiceDependencies, preparation_id: str) -> None:
    # Each retry creates a new preparation ID. Duplicate callbacks must never
    # run the same revision twice, even on different API instances.
    assert deps.get_sql_session_factory is not None
    sessions = deps.get_sql_session_factory()
    async with sessions.begin() as session:
        claimed = (
            await session.execute(
                update(Preparation)
                .where(
                    Preparation.id == preparation_id,
                    Preparation.is_current.is_(True),
                    Preparation.state == "pending",
                    Preparation.deadline_at > utcnow(),
                )
                .values(state="running", run_id="memory", dispatch_attempts=1)
                .returning(
                    Preparation.runtime_id,
                    Preparation.worker_token,
                    Preparation.deadline_at,
                )
            )
        ).one_or_none()
    if claimed is None:
        return
    runtime_id, token, deadline = claimed
    error = "worker_result_missing"
    try:
        source = next(
            item
            for item in deps.configuration.platform.runtime_catalog_sources
            if item.runtime_id == runtime_id
            and item.enabled
            and item.preparation_enabled
        )
        if source.preparation_client_id != LOCAL_DEV_CLIENT_ID or not loopback_service(
            source.base_url
        ):
            raise ValueError("In-process preparation requires a local runtime")
        # No SQL session is held during the call. The Runtime publishes the
        # result through the same authenticated callbacks as the worker.
        remaining = as_utc(deadline) - utcnow()
        async with asyncio.timeout(remaining.total_seconds()):
            response = await deps.get_runtime_http_client().post(
                f"{source.base_url.rstrip('/')}/internal/capability-preparations/{preparation_id}/run",
                headers={"X-Preparation-Token": token},
                timeout=remaining.total_seconds(),
            )
            response.raise_for_status()
    except Exception as exc:
        error = "preparation_runtime_unavailable"
        logger.warning(
            "Preparation delivery failed: %s (%s)", preparation_id, type(exc).__name__
        )
    # A lost response after a successful publication must not undo the result.
    async with sessions.begin() as session:
        await session.execute(
            update(Preparation)
            .where(
                Preparation.id == preparation_id,
                Preparation.is_current.is_(True),
                Preparation.state == "running",
            )
            .values(state="failed", completed_at=utcnow(), error_code=error)
        )


async def expire_interrupted(
    deps: ProductServiceDependencies,
    *,
    agent: tuple[str, str] | None = None,
    platform: tuple[str, str, str] | None = None,
) -> None:
    """Recover an interrupted request at status/retry time without a timer."""
    if not _in_process(deps):
        return
    scope: tuple[ColumnElement[bool], ...]
    if agent is not None:
        team, owner = agent
        scope = (
            Preparation.owner_kind == "agent",
            Preparation.team_id == team,
            Preparation.owner_id == owner,
        )
    else:
        assert platform is not None
        runtime, capability, slot = platform
        selection = CapabilityPlatformSelectionRow
        scope = (
            Preparation.id
            == select(selection.candidate_preparation_id)
            .where(
                selection.runtime_id == runtime,
                selection.capability_id == capability,
                selection.slot_key == slot,
            )
            .scalar_subquery(),
        )
    now = utcnow()
    expired = (
        *scope,
        Preparation.is_current.is_(True),
        Preparation.state.in_(("pending", "running")),
        Preparation.deadline_at <= now,
    )
    assert deps.get_sql_session_factory is not None
    async with deps.get_sql_session_factory().begin() as session:
        # Keep normal status polling read-only on SQLite.
        if await session.scalar(select(Preparation.id).where(*expired).limit(1)):
            await session.execute(
                update(Preparation)
                .where(*expired)
                .values(
                    state="failed",
                    error_code="preparation_deadline_exceeded",
                    completed_at=now,
                )
            )
