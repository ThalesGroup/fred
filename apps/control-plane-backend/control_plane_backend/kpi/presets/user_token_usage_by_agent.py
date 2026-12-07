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

from datetime import datetime

from fastapi import Request
from fred_core import KeycloakUser
from fred_core.kpi.base_kpi_store import BaseKPIStore
from fred_core.kpi.kpi_reader_structures import GroupKey, KPIQuery, all_of, between, eq

from control_plane_backend.kpi.presets.base import PresetDef
from control_plane_backend.kpi.presets.common import (
    BY_AGENT_SCOPE,
    BY_MODEL,
    CREATION_ASSISTANT_LABEL,
    TOKEN_SUMS,
    TOKEN_USAGE,
    LabelValueResponse,
    read,
    token_usage_by,
    top_label_values,
)

TOP_N = 10
# The creation assistant carries no agent name: it gets its own label.
BY_AGENT = GroupKey(field="dims.agent_instance_name", missing=CREATION_ASSISTANT_LABEL)


async def query_user_token_usage_by_agent(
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
            where=all_of(
                between(since, lte=until),
                TOKEN_USAGE,
                eq("dims.user_id", user.uid),
                BY_AGENT_SCOPE,
            ),
            group_by=[BY_AGENT, BY_MODEL],
            select=TOKEN_SUMS,
        ),
    )
    usage = token_usage_by(result.rows, BY_AGENT.name)
    return LabelValueResponse(
        rows=top_label_values(usage, TOP_N), since=since, until=until
    )


USER_TOKEN_USAGE_BY_AGENT_PRESET = PresetDef(
    name="user_token_usage_by_agent",
    response_model=LabelValueResponse,
    handler=query_user_token_usage_by_agent,
    summary=f"The requesting user's own token consumption broken down by the top {TOP_N} agents",
    self_scoped=True,
)
