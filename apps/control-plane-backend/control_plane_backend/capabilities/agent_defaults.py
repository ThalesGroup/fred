# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

from __future__ import annotations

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
    exclusions: Iterable[str],
) -> set[str]:
    candidates = defaults.difference(exclusions)
    if not candidates:
        return candidates
    rebac = deps.team_dependencies.rebac
    if len(candidates) == 1:
        (capability_id,) = candidates
        return (
            candidates
            if await can_team_use_capability(
                rebac, team_id, capability_id=capability_id
            )
            else set()
        )
    usable = await usable_capability_ids(rebac, team_id)
    return candidates if usable is None else candidates.intersection(usable)
