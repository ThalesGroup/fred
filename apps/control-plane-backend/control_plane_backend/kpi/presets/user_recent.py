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

"""Self-scoped "recently used agents" for the home dashboard (#2298).

`user_recent_agents` is the agents the requesting user interacted with most
recently, ordered by their last turn — not by count (that's `user_top_agents`).
Same source and self-scoping as the other `user_*` presets, so the router skips
OpenFGA; the only difference from `user_top_agents` is the ranking: agents are
ordered by their latest event instead of their count, and each row carries
that timestamp as `last_used`.

Reads `agent.turn_completed`, which carries `dims.agent_instance_id`,
`dims.agent_instance_name`, `dims.team_id` and (via the actor) `dims.user_id` —
a pure read, no emitter change.

Returns up to `RECENT_AGENTS_N` rows so the frontend can drop the ones no longer
usable (deleted / disabled / access lost) and still backfill its 5 tiles. The
section is period-independent on the frontend, which passes a wide window.
"""

from __future__ import annotations

from datetime import datetime

from fastapi import Request
from fred_core import KeycloakUser
from fred_core.kpi.base_kpi_store import BaseKPIStore
from fred_core.kpi.kpi_reader_structures import GroupKey, KPIAgg, KPIOrder, KPIQuery
from pydantic import AwareDatetime, BaseModel

from control_plane_backend.kpi.presets.base import PresetDef
from control_plane_backend.kpi.presets.common import read
from control_plane_backend.kpi.presets.user_top import (
    AGENT_NAME,
    AGENT_TEAM,
    user_turns,
)

RECENT_AGENTS_N = 10
LAST_USED = KPIAgg(alias="last_used", op="max", field="@timestamp")


class UserRecentAgentRow(BaseModel):
    agent_instance_id: str
    agent_name: str
    team_id: str | None = None
    last_used: AwareDatetime


class UserRecentAgentsResponse(BaseModel):
    rows: list[UserRecentAgentRow]
    since: AwareDatetime
    until: AwareDatetime


async def query_user_recent_agents(
    store: BaseKPIStore,
    *,
    user: KeycloakUser,
    since: datetime,
    until: datetime,
    request: Request,
) -> UserRecentAgentsResponse:
    result = await read(
        store,
        KPIQuery(
            where=user_turns(since, until, user.uid, "dims.agent_instance_id"),
            group_by=[GroupKey(field="dims.agent_instance_id")],
            select=[LAST_USED, AGENT_NAME, AGENT_TEAM],
            order_by=[KPIOrder(by=LAST_USED.alias)],
            limit=RECENT_AGENTS_N,
        ),
    )
    rows = []
    for row in result.rows:
        last_used = row.values.get(LAST_USED.alias)
        if not isinstance(last_used, datetime):
            continue
        instance_id = row.text("dims.agent_instance_id") or ""
        rows.append(
            UserRecentAgentRow(
                agent_instance_id=instance_id,
                agent_name=row.text(AGENT_NAME.alias) or instance_id,
                team_id=row.text(AGENT_TEAM.alias),
                last_used=last_used,
            )
        )
    return UserRecentAgentsResponse(rows=rows, since=since, until=until)


USER_RECENT_AGENTS_PRESET = PresetDef(
    name="user_recent_agents",
    response_model=UserRecentAgentsResponse,
    handler=query_user_recent_agents,
    summary=f"The requesting user's {RECENT_AGENTS_N} most recently used agents, newest first, with origin team",
    self_scoped=True,
)
