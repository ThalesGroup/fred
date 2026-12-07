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
from fred_core.kpi.kpi_reader_structures import (
    KPIQuery,
    all_of,
    between,
    eq,
    exists,
)

from control_plane_backend.kpi.presets.base import PresetDef
from control_plane_backend.kpi.presets.common import (
    BY_MODEL,
    TOKEN_SUMS,
    TOKEN_USAGE,
    LabelValueResponse,
    read,
    token_usage_by,
    top_label_values,
)

TOP_N = 10


async def query_user_token_usage_by_model(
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
                exists("dims.model_name"),
            ),
            group_by=[BY_MODEL],
            select=TOKEN_SUMS,
        ),
    )
    usage = token_usage_by(result.rows, BY_MODEL.name)
    return LabelValueResponse(
        rows=top_label_values(usage, TOP_N), since=since, until=until
    )


USER_TOKEN_USAGE_BY_MODEL_PRESET = PresetDef(
    name="user_token_usage_by_model",
    response_model=LabelValueResponse,
    handler=query_user_token_usage_by_model,
    summary=f"The requesting user's own token consumption broken down by the top {TOP_N} models",
    self_scoped=True,
)
