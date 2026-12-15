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

"""Platform-wide creation assistant token consumption and number of drafts.

`drafts` counts the calls the provider answered (usable or not); timeouts and
provider errors carry no tokens and are left to the latency/status analytics."""

from __future__ import annotations

from collections.abc import Sequence
from datetime import datetime

from fastapi import Request
from fred_core import KeycloakUser
from fred_core.kpi.base_kpi_store import BaseKPIStore
from fred_core.kpi.kpi_reader_structures import KPIQuery, all_of, between

from control_plane_backend.kpi.counted_days import ALL_DAYS, CountedDays
from control_plane_backend.kpi.presets.analytics_common import total
from control_plane_backend.kpi.presets.base import PresetDef
from control_plane_backend.kpi.presets.common import (
    CREATION_ASSISTANT_ANSWERED,
    TOKEN_SUMS,
    CreationAssistantUsageResponse,
    read,
    scope_where,
)


async def query_creation_assistant_usage(
    store: BaseKPIStore,
    *,
    user: KeycloakUser,
    since: datetime,
    until: datetime,
    request: Request,
    user_ids: Sequence[str] | None = None,
    days: CountedDays = ALL_DAYS,
) -> CreationAssistantUsageResponse:
    # Authorization already resolved by the router (kpi/api.py, KpiScope).
    del user, request

    result = await read(
        store,
        KPIQuery(
            where=all_of(
                between(since, lt=until),
                CREATION_ASSISTANT_ANSWERED,
                *scope_where((), user_ids),
                *days.where(since, until),
            ),
            select=TOKEN_SUMS,
        ),
    )
    row = total(result.rows)
    input_tokens, output_tokens = int(row.number("input")), int(row.number("output"))
    drafts = row.count

    return CreationAssistantUsageResponse(
        total_tokens=input_tokens + output_tokens,
        input_tokens=input_tokens,
        output_tokens=output_tokens,
        drafts=drafts,
        since=since,
        until=until,
    )


CREATION_ASSISTANT_USAGE_PRESET = PresetDef(
    name="creation_assistant_usage",
    response_model=CreationAssistantUsageResponse,
    handler=query_creation_assistant_usage,
    summary="Creation assistant token consumption and number of drafts, platform-wide",
    user_filterable=True,
    day_filterable=True,
)
