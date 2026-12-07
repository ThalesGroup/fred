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
    GroupKey,
    KPIQuery,
    TimeBucket,
    all_of,
    between,
    eq,
)

from control_plane_backend.kpi.presets.base import PresetDef
from control_plane_backend.kpi.presets.common import (
    BY_MODEL,
    TOKEN_SUMS,
    TOKEN_USAGE,
    TimeSeriesPoint,
    TimeSeriesResponse,
    TokenUsage,
    read,
    token_usage_by,
)
from control_plane_backend.kpi.utils import (
    INTERVAL_UNITS,
    bucket_starts,
    resolve_interval,
)


async def query_user_token_usage_over_time(
    store: BaseKPIStore,
    *,
    user: KeycloakUser,
    since: datetime,
    until: datetime,
    request: Request,
) -> TimeSeriesResponse:
    interval, date_fmt = resolve_interval(since, until)
    unit = INTERVAL_UNITS[interval]
    result = await read(
        store,
        KPIQuery(
            where=all_of(
                between(since, lte=until),
                TOKEN_USAGE,
                eq("dims.user_id", user.uid),
            ),
            group_by=[GroupKey(bucket=TimeBucket(unit=unit)), BY_MODEL],
            select=TOKEN_SUMS,
        ),
    )
    usage = token_usage_by(result.rows, "@timestamp")
    rows = []
    for start in bucket_starts(since, until, unit):
        total = usage.get(start, TokenUsage())
        rows.append(
            TimeSeriesPoint(
                date=start.strftime(date_fmt),
                value=total.tokens,
                co2e_grams=total.co2e_grams,
                kwh=total.kwh,
                cost_eur=total.cost_eur,
            )
        )
    return TimeSeriesResponse(rows=rows, since=since, until=until, interval=interval)


USER_TOKEN_USAGE_OVER_TIME_PRESET = PresetDef(
    name="user_token_usage_over_time",
    response_model=TimeSeriesResponse,
    handler=query_user_token_usage_over_time,
    summary="The requesting user's own LLM token consumption over time (input + output)",
    self_scoped=True,
)
