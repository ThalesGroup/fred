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

from __future__ import annotations

import asyncio
import logging
from collections.abc import Sequence
from datetime import datetime, timezone

from fastapi import Request
from fred_core import KeycloakUser
from fred_core.common import TeamId
from fred_core.kpi.base_kpi_store import BaseKPIStore
from fred_core.kpi.kpi_reader_structures import (
    KPIAgg,
    KPIFilter,
    KPIQuery,
    all_of,
    between,
    eq,
)

from control_plane_backend.app.dependencies import get_application_container
from control_plane_backend.kpi.presets.analytics_common import total
from control_plane_backend.kpi.presets.base import PresetDef
from control_plane_backend.kpi.presets.common import (
    ScalarWithDeltaResponse,
    read,
    scope_where,
)

logger = logging.getLogger(__name__)

CREATED, DELETED = "agent.created_total", "agent.deleted_total"


async def _count_all_agents(request: Request, team_ids: Sequence[TeamId]) -> int:
    store = get_application_container(request).get_agent_instance_store()
    if not team_ids:
        return await store.count_all()
    # list_by_team is the existing team-scoped lookup; per-team counts are small.
    per_team = await asyncio.gather(*(store.list_by_team(t) for t in team_ids))
    return sum(len(agents) for agents in per_team)


async def _count_events(
    store: BaseKPIStore, when: KPIFilter, team_ids: Sequence[TeamId]
) -> tuple[int, int]:
    """Agents created and deleted among the events matching `when`."""
    result = await read(
        store,
        KPIQuery(
            where=all_of(
                when, eq("metric.name", CREATED, DELETED), *scope_where(team_ids)
            ),
            select=[
                KPIAgg(alias="created", op="count", where=eq("metric.name", CREATED)),
                KPIAgg(alias="deleted", op="count", where=eq("metric.name", DELETED)),
            ],
        ),
    )
    row = total(result.rows)
    return int(row.number("created")), int(row.number("deleted"))


async def query_agents_total(
    store: BaseKPIStore,
    *,
    user: KeycloakUser,
    since: datetime,
    until: datetime,
    request: Request,
    team_ids: Sequence[TeamId] = (),
) -> ScalarWithDeltaResponse:
    # Authorization already resolved by the router (kpi/api.py, KpiScope).
    del user

    now = datetime.now(tz=timezone.utc)

    # No agent lifecycle event before `until`: instrumentation was not deployed
    # yet for this period (or the team has no agent), the count cannot be rebuilt.
    before, in_range, after = await asyncio.gather(
        _count_events(store, between(lt=until), team_ids),
        _count_events(store, between(since, lte=until), team_ids),
        _count_events(store, between(until, lte=now), team_ids),
    )
    if not any(before):
        return ScalarWithDeltaResponse(unavailable=True, since=since, until=until)

    current_count = await _count_all_agents(request, team_ids)
    created_in_range, deleted_in_range = in_range
    created_after, deleted_after = after
    count_at_until = current_count - created_after + deleted_after

    return ScalarWithDeltaResponse(
        value=count_at_until,
        delta=created_in_range - deleted_in_range,
        since=since,
        until=until,
    )


AGENTS_TOTAL_PRESET = PresetDef(
    name="agents_total",
    response_model=ScalarWithDeltaResponse,
    handler=query_agents_total,
    summary="Current total number of enrolled agents and net change over the selected time range",
    team_scopable=True,  # agent.created_total/agent.deleted_total carry dims.team_id
)
