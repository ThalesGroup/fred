# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

from types import SimpleNamespace
from typing import cast
from unittest.mock import AsyncMock

import pytest
from control_plane_backend.capabilities import service
from control_plane_backend.capabilities.agent_defaults import (
    advertised_agent_defaults,
    allowed_agent_defaults,
    list_agent_defaults,
)
from control_plane_backend.capabilities.enablement import CapabilitySettingsInvalid
from control_plane_backend.models.capability_settings_models import (
    CapabilityAgentDefaultRow,
)
from control_plane_backend.product.dependencies import ProductServiceDependencies
from fred_core import KeycloakUser
from fred_core.common import TeamId, personal_team_id
from fred_core.sql import make_session_factory
from fred_sdk.contracts.capability import CapabilityCatalogEntry
from sqlalchemy import Table
from sqlalchemy.ext.asyncio import create_async_engine


@pytest.mark.asyncio
async def test_admin_default_applies_to_eligible_agents_with_space_access(monkeypatch):
    engine = create_async_engine("sqlite+aiosqlite://")
    allowed = AsyncMock(return_value=True)
    sessions = make_session_factory(engine)
    deps = cast(
        ProductServiceDependencies,
        SimpleNamespace(
            get_sql_session_factory=lambda: sessions,
            team_dependencies=SimpleNamespace(
                rebac=SimpleNamespace(has_permission=allowed)
            ),
        ),
    )
    diagram = CapabilityCatalogEntry(
        id="technical_diagram",
        version="1",
        name="Diagram",
        description="Diagram",
        icon="schema",
        supports_default_activation=True,
    )
    slides = CapabilityCatalogEntry(
        id="ppt_filler",
        version="1",
        name="Slides",
        description="Slides",
        icon="slide_library",
    )
    check_manager = AsyncMock()
    monkeypatch.setattr(service, "_require_can_manage", check_manager)
    monkeypatch.setattr(
        service,
        "aggregate_capability_catalog",
        AsyncMock(
            return_value={
                diagram.id: diagram,
                slides.id: slides,
            }
        ),
    )
    user = KeycloakUser(uid="manager", username="manager", roles=[], email=None)
    try:
        async with engine.begin() as conn:
            await conn.run_sync(cast(Table, CapabilityAgentDefaultRow.__table__).create)
        assert await list_agent_defaults(deps) == set()
        with pytest.raises(CapabilitySettingsInvalid):
            await service.set_agent_default(
                user=user, capability_id=slides.id, enabled=True, deps=deps
            )
        await service.set_agent_default(
            user=user, capability_id=diagram.id, enabled=True, deps=deps
        )
        await service.set_agent_default(
            user=user, capability_id=diagram.id, enabled=True, deps=deps
        )
        assert check_manager.await_count == 3
        defaults = await list_agent_defaults(deps)
        assert defaults == {diagram.id}
        assert advertised_agent_defaults(
            [diagram, slides], defaults, execution_model="deep"
        ) == [diagram.id]
        assert (
            await allowed_agent_defaults(deps, personal_team_id("person"), defaults, ())
            == defaults
        )
        assert (
            await allowed_agent_defaults(deps, TeamId("team"), defaults, [diagram.id])
            == set()
        )
        allowed.return_value = False
        assert await allowed_agent_defaults(deps, TeamId("team"), defaults, ()) == set()
        await service.set_agent_default(
            user=user, capability_id=diagram.id, enabled=False, deps=deps
        )
        assert await list_agent_defaults(deps) == set()
    finally:
        await engine.dispose()
