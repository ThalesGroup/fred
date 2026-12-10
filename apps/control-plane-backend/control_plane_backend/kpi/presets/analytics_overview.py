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

"""Overview tab headline: reach, volumes and cost, each against the previous period."""

from __future__ import annotations

import asyncio
from collections.abc import Sequence
from datetime import datetime

from fastapi import Request
from fred_core import KeycloakUser
from fred_core.common import TeamId
from fred_core.kpi.base_kpi_store import BaseKPIStore
from fred_core.kpi.kpi_reader_structures import KPIAgg, KPIQuery, all_of, any_of
from pydantic import AwareDatetime, BaseModel

from control_plane_backend.kpi.counted_days import ALL_DAYS, CountedDays
from control_plane_backend.kpi.presets.analytics_common import (
    ANALYTICS_TOKEN_SUMS,
    SESSION_EVENTS,
    TEAM_SPACE_EVENTS,
    VISIT_EVENTS,
    PeriodValue,
    Windows,
    both,
    ratio,
    read_periods,
    rows_totals,
    total,
)
from control_plane_backend.kpi.presets.base import PresetDef
from control_plane_backend.kpi.presets.common import (
    BY_MODEL,
    TOKEN_USAGE,
    TURNS,
    scope_where,
)

VOLUMES = [
    KPIAgg(alias="visitors", op="distinct", field="dims.user_id", where=VISIT_EVENTS),
    KPIAgg(alias="active_users", op="distinct", field="dims.user_id", where=TURNS),
    KPIAgg(
        alias="active_teams",
        op="distinct",
        field="dims.team_id",
        where=all_of(TURNS, TEAM_SPACE_EVENTS),
    ),
    KPIAgg(alias="conversations", op="count", where=SESSION_EVENTS),
    KPIAgg(alias="messages", op="count", where=TURNS),
]


class AnalyticsOverviewResponse(BaseModel):
    visitors: PeriodValue
    active_users: PeriodValue
    active_teams: PeriodValue
    conversations: PeriodValue
    messages: PeriodValue
    cost_eur: PeriodValue
    cost_eur_per_active_user: PeriodValue
    since: AwareDatetime
    until: AwareDatetime
    previous_since: AwareDatetime


async def query_analytics_overview(
    store: BaseKPIStore,
    *,
    user: KeycloakUser,
    since: datetime,
    until: datetime,
    request: Request,
    team_ids: Sequence[TeamId] = (),
    user_ids: Sequence[str] | None = None,
    days: CountedDays = ALL_DAYS,
) -> AnalyticsOverviewResponse:
    # Authorization already resolved by the router (kpi/api.py, KpiScope).
    del user, request
    windows = Windows.of(since, until, days)
    scope = scope_where(team_ids, user_ids)
    volumes, tokens = await asyncio.gather(
        read_periods(
            store,
            windows,
            KPIQuery(
                where=all_of(any_of(TURNS, VISIT_EVENTS, SESSION_EVENTS), *scope),
                select=VOLUMES,
            ),
        ),
        read_periods(
            store,
            windows,
            KPIQuery(
                where=all_of(TOKEN_USAGE, *scope),
                group_by=[BY_MODEL],
                select=ANALYTICS_TOKEN_SUMS,
            ),
        ),
    )

    def volume(alias: str) -> PeriodValue:
        return both(volumes, lambda rows: total(rows).number(alias))

    active_users = volume("active_users")
    cost = both(tokens, lambda rows: rows_totals(rows).cost_eur)
    return AnalyticsOverviewResponse(
        visitors=volume("visitors"),
        active_users=active_users,
        active_teams=volume("active_teams"),
        conversations=volume("conversations"),
        messages=volume("messages"),
        cost_eur=cost,
        cost_eur_per_active_user=ratio(cost, active_users),
        since=since,
        until=until,
        previous_since=windows.previous_since,
    )


ANALYTICS_OVERVIEW_PRESET = PresetDef(
    name="analytics_overview",
    response_model=AnalyticsOverviewResponse,
    handler=query_analytics_overview,
    summary="Overview headline (visitors, active users, active teams, volumes, cost in EUR) for the period and the previous one",
    team_scopable=True,
    user_filterable=True,
    day_filterable=True,
)
