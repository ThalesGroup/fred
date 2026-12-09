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

"""Teams tab: team vs personal conversations, and activity per team space.

Member counts come from `analytics_teams_catalog`; the page joins them in.
"""

from __future__ import annotations

import asyncio
from collections.abc import Sequence
from datetime import datetime

from fastapi import Request
from fred_core import KeycloakUser
from fred_core.common import TeamId
from fred_core.kpi.base_kpi_store import BaseKPIStore
from fred_core.kpi.kpi_reader_structures import (
    GroupKey,
    KPIAgg,
    KPIQuery,
    KPIRow,
    all_of,
)
from pydantic import AwareDatetime, BaseModel

from control_plane_backend.kpi.counted_days import ALL_DAYS, CountedDays
from control_plane_backend.kpi.presets.analytics_common import (
    SESSION_EVENTS,
    TEAM_SPACE_EVENTS,
    PeriodValue,
    Windows,
    ratio,
    read_periods,
)
from control_plane_backend.kpi.presets.base import PresetDef
from control_plane_backend.kpi.presets.common import TURNS, scope_where
from control_plane_backend.kpi.presets.team_names import resolve_team_names

TEAMS_SIZE = 1000
BY_SCOPE = GroupKey(field="dims.scope_type")
BY_TEAM = GroupKey(field="dims.team_id")


class AnalyticsTeamUsageRow(BaseModel):
    team_id: str
    name: str
    active_members: int
    messages: int
    messages_previous: int


class AnalyticsTeamsResponse(BaseModel):
    # Null under a team scope: every conversation of a team scope is a team one.
    team_conversations: PeriodValue | None = None
    personal_conversations: PeriodValue | None = None
    team_share: PeriodValue | None = None
    active_teams: PeriodValue
    rows: list[AnalyticsTeamUsageRow]
    since: AwareDatetime
    until: AwareDatetime
    previous_since: AwareDatetime


def _scope_counts(rows: Sequence[KPIRow]) -> tuple[float, float]:
    counts = {row.text(BY_SCOPE.name): float(row.count) for row in rows}
    return counts.get("team", 0.0), counts.get("personal", 0.0)


async def query_analytics_teams(
    store: BaseKPIStore,
    *,
    user: KeycloakUser,
    since: datetime,
    until: datetime,
    request: Request,
    team_ids: Sequence[TeamId] = (),
    user_ids: Sequence[str] | None = None,
    days: CountedDays = ALL_DAYS,
) -> AnalyticsTeamsResponse:
    # Authorization already resolved by the router (kpi/api.py, KpiScope).
    del user
    windows = Windows.of(since, until, days)
    scope = scope_where(team_ids, user_ids)
    (current, previous), (scopes_now, scopes_before) = await asyncio.gather(
        read_periods(
            store,
            windows,
            KPIQuery(
                where=all_of(TURNS, TEAM_SPACE_EVENTS, *scope),
                group_by=[BY_TEAM],
                select=[KPIAgg(alias="users", op="distinct", field="dims.user_id")],
                limit=TEAMS_SIZE,
            ),
        ),
        read_periods(
            store,
            windows,
            KPIQuery(where=all_of(SESSION_EVENTS, *scope), group_by=[BY_SCOPE]),
        ),
    )
    previous_messages = {row.text(BY_TEAM.name) or "": row.count for row in previous}
    names = await resolve_team_names(
        request, [row.text(BY_TEAM.name) or "" for row in current]
    )
    rows = []
    for row in current:
        team_id = row.text(BY_TEAM.name) or ""
        rows.append(
            AnalyticsTeamUsageRow(
                team_id=team_id,
                name=names.get(team_id, team_id),
                active_members=int(row.number("users")),
                messages=row.count,
                messages_previous=previous_messages.get(team_id, 0),
            )
        )
    active_teams = PeriodValue(
        current=float(len(current)), previous=float(len(previous_messages))
    )

    if team_ids:
        return AnalyticsTeamsResponse(
            active_teams=active_teams,
            rows=rows,
            since=since,
            until=until,
            previous_since=windows.previous_since,
        )
    team_now, personal_now = _scope_counts(scopes_now)
    team_before, personal_before = _scope_counts(scopes_before)
    team = PeriodValue(current=team_now, previous=team_before)
    personal = PeriodValue(current=personal_now, previous=personal_before)
    total = PeriodValue(
        current=team_now + personal_now, previous=team_before + personal_before
    )
    return AnalyticsTeamsResponse(
        team_conversations=team,
        personal_conversations=personal,
        team_share=ratio(team, total),
        active_teams=active_teams,
        rows=rows,
        since=since,
        until=until,
        previous_since=windows.previous_since,
    )


ANALYTICS_TEAMS_PRESET = PresetDef(
    name="analytics_teams",
    response_model=AnalyticsTeamsResponse,
    handler=query_analytics_teams,
    summary="Team vs personal conversations and activity per team space, with the previous period",
    team_scopable=True,
    user_filterable=True,
    day_filterable=True,
)
