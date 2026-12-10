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

"""Self-scoped "top lists" for the home dashboard leaderboard (#2298).

Two personal rankings over the selected window, each filtered to the requesting
user's own turns (`dims.user_id`) — self_scoped, so the router skips OpenFGA
(same contract as the other `user_*` presets):

  - user_top_agents — the agents the user used most (ranked by turn count, the
    same proxy the `analytics_agents` preset uses). Each row
    carries the agent's display name and origin team, both read from its latest
    matching event (deleted-instance safety net — the name/team were persisted
    at emit time), so no agent-store lookup is needed.

  - user_top_teams — the teams the user has been most active in (ranked by turn
    count), returned as team_id → count. The frontend already has the team
    display data (name, avatar, roles) from bootstrap, so it maps team_id back
    itself and filters out the personal space.

Both read `agent.turn_completed`, which carries `dims.agent_instance_id`,
`dims.agent_instance_name`, `dims.team_id` and (via the actor) `dims.user_id` —
so these are pure reads, no emitter change.
"""

from __future__ import annotations

from datetime import datetime

from fastapi import Request
from fred_core import KeycloakUser
from fred_core.kpi.base_kpi_store import BaseKPIStore
from fred_core.kpi.kpi_reader_structures import (
    GroupKey,
    KPIAgg,
    KPIFilter,
    KPIQuery,
    all_of,
    between,
    eq,
    exists,
)
from pydantic import AwareDatetime, BaseModel

from control_plane_backend.kpi.presets.base import PresetDef
from control_plane_backend.kpi.presets.common import (
    TURNS,
    LabelValuePoint,
    LabelValueResponse,
    read,
)

TOP_AGENTS_N = 5
TOP_TEAMS_N = 50  # small per-user cardinality; the frontend filters + slices to 5
AGENT_NAME = KPIAgg(alias="name", op="latest", field="dims.agent_instance_name")
AGENT_TEAM = KPIAgg(alias="team", op="latest", field="dims.team_id")


class UserTopAgentRow(BaseModel):
    agent_instance_id: str
    agent_name: str
    team_id: str | None = None
    value: int


class UserTopAgentsResponse(BaseModel):
    rows: list[UserTopAgentRow]
    since: AwareDatetime
    until: AwareDatetime


def user_turns(since: datetime, until: datetime, user_id: str, field: str) -> KPIFilter:
    """The user's turns in the window that carry `field`."""
    return all_of(
        between(since, lte=until), TURNS, eq("dims.user_id", user_id), exists(field)
    )


async def query_user_top_agents(
    store: BaseKPIStore,
    *,
    user: KeycloakUser,
    since: datetime,
    until: datetime,
    request: Request,
) -> UserTopAgentsResponse:
    result = await read(
        store,
        KPIQuery(
            where=user_turns(since, until, user.uid, "dims.agent_instance_id"),
            group_by=[GroupKey(field="dims.agent_instance_id")],
            select=[AGENT_NAME, AGENT_TEAM],
            limit=TOP_AGENTS_N,
        ),
    )
    rows = []
    for row in result.rows:
        instance_id = row.text("dims.agent_instance_id") or ""
        rows.append(
            UserTopAgentRow(
                agent_instance_id=instance_id,
                agent_name=row.text(AGENT_NAME.alias) or instance_id,
                team_id=row.text(AGENT_TEAM.alias),
                value=row.count,
            )
        )
    return UserTopAgentsResponse(rows=rows, since=since, until=until)


async def query_user_top_teams(
    store: BaseKPIStore,
    *,
    user: KeycloakUser,
    since: datetime,
    until: datetime,
    request: Request,
) -> LabelValueResponse:
    result = await read(
        store,
        KPIQuery(
            where=user_turns(since, until, user.uid, "dims.team_id"),
            group_by=[GroupKey(field="dims.team_id")],
            limit=TOP_TEAMS_N,
        ),
    )
    rows = [
        LabelValuePoint(label=row.text("dims.team_id") or "", value=row.count)
        for row in result.rows
    ]
    return LabelValueResponse(rows=rows, since=since, until=until)


USER_TOP_AGENTS_PRESET = PresetDef(
    name="user_top_agents",
    response_model=UserTopAgentsResponse,
    handler=query_user_top_agents,
    summary=f"The requesting user's top {TOP_AGENTS_N} agents by turn count, with origin team",
    self_scoped=True,
)

USER_TOP_TEAMS_PRESET = PresetDef(
    name="user_top_teams",
    response_model=LabelValueResponse,
    handler=query_user_top_teams,
    summary="Teams the requesting user has been most active in, by turn count (team_id → count)",
    self_scoped=True,
)
