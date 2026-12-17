# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

from __future__ import annotations

import asyncio
import logging
from collections.abc import Iterable
from typing import TYPE_CHECKING

from fred_core.common import TeamId
from fred_sdk.contracts.capability.manifest import CapabilityCatalogEntry
from sqlalchemy import delete, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.ext.asyncio import AsyncSession

from control_plane_backend.capabilities.authz import (
    can_team_use_capability,
    usable_capability_ids,
)
from control_plane_backend.models.capability_settings_models import (
    CapabilityAgentDefaultRow,
)

if TYPE_CHECKING:
    from control_plane_backend.product.dependencies import ProductServiceDependencies

logger = logging.getLogger(__name__)


async def list_agent_defaults(
    deps: ProductServiceDependencies, *, session: AsyncSession | None = None
) -> set[str]:
    statement = select(CapabilityAgentDefaultRow.capability_id)
    if session is not None:
        return set(await session.scalars(statement))
    factory = getattr(deps, "get_sql_session_factory", None)
    if factory is None:
        return set()
    async with factory()() as owned_session:
        return set(await owned_session.scalars(statement))


async def save_agent_default(
    deps: ProductServiceDependencies, capability_id: str, enabled: bool
) -> None:
    factory = deps.get_sql_session_factory
    if factory is None:
        raise RuntimeError("Capability agent defaults require a database session.")
    async with factory()() as session, session.begin():
        if enabled:
            insert = (
                pg_insert
                if session.get_bind().dialect.name == "postgresql"
                else sqlite_insert
            )
            await session.execute(
                insert(CapabilityAgentDefaultRow)
                .values(capability_id=capability_id)
                .on_conflict_do_nothing()
            )
        else:
            await session.execute(
                delete(CapabilityAgentDefaultRow).where(
                    CapabilityAgentDefaultRow.capability_id == capability_id
                )
            )


def advertised_agent_defaults(
    capabilities: Iterable[CapabilityCatalogEntry],
    defaults: set[str],
    *,
    execution_model: str,
) -> list[str]:
    model = "graph" if execution_model == "graph" else "react"
    return [
        entry.id
        for entry in capabilities
        if entry.supports_default_activation
        and entry.id in defaults
        and model in entry.execution_models
    ]


async def allowed_agent_defaults(
    deps: ProductServiceDependencies,
    team_id: TeamId,
    defaults: set[str],
) -> set[str]:
    if not defaults:
        return defaults
    rebac = deps.team_dependencies.rebac
    if len(defaults) == 1:
        (capability_id,) = defaults
        return (
            defaults
            if await can_team_use_capability(
                rebac, team_id, capability_id=capability_id
            )
            else set()
        )
    usable = await usable_capability_ids(rebac, team_id)
    return defaults if usable is None else defaults.intersection(usable)


async def allowed_capability_candidates_by_team(
    deps: ProductServiceDependencies, candidates: dict[TeamId, set[str]]
) -> dict[TeamId, set[str] | None]:
    """Check only the candidate tools because ListObjects can truncate its response."""
    rebac = deps.team_dependencies.rebac
    slots = asyncio.Semaphore(12)

    async def resolve(team_id: TeamId, ids: set[str]) -> tuple[TeamId, set[str] | None]:
        async with slots:
            try:
                allowed: set[str] = set()
                for capability_id in ids:
                    if await can_team_use_capability(
                        rebac, team_id, capability_id=capability_id
                    ):
                        allowed.add(capability_id)
                return team_id, allowed
            except Exception:
                logger.warning("Capability grants unavailable for team %s", team_id)
                return team_id, None

    async with asyncio.TaskGroup() as group:
        tasks = [
            group.create_task(resolve(team_id, ids))
            for team_id, ids in candidates.items()
            if ids
        ]
    return dict(task.result() for task in tasks)
