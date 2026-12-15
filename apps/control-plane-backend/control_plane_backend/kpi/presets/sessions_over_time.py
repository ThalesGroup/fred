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

from collections.abc import Sequence
from datetime import datetime

from fastapi import Request
from fred_core import KeycloakUser
from fred_core.common import TeamId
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
    TimeSeriesPoint,
    TimeSeriesResponse,
    read,
    scope_where,
)
from control_plane_backend.kpi.utils import (
    INTERVAL_UNITS,
    bucket_starts,
    resolve_interval,
)


async def query_sessions_over_time(
    store: BaseKPIStore,
    *,
    user: KeycloakUser,
    since: datetime,
    until: datetime,
    request: Request,
    team_ids: Sequence[TeamId] = (),
) -> TimeSeriesResponse:
    # Authorization already resolved by the router (kpi/api.py, KpiScope) —
    # this handler only ever reads `team_ids` to decide the query filter.
    del user, request

    interval, date_fmt = resolve_interval(since, until)
    unit = INTERVAL_UNITS[interval]
    result = await read(
        store,
        KPIQuery(
            where=all_of(
                between(since, lte=until),
                eq("metric.name", "session.created_total"),
                *scope_where(team_ids),
            ),
            group_by=[GroupKey(bucket=TimeBucket(unit=unit))],
        ),
    )
    counts = {row.key["@timestamp"]: row.count for row in result.rows}
    rows = [
        TimeSeriesPoint(date=start.strftime(date_fmt), value=counts.get(start, 0))
        for start in bucket_starts(since, until, unit)
    ]
    return TimeSeriesResponse(rows=rows, since=since, until=until, interval=interval)


SESSIONS_OVER_TIME_PRESET = PresetDef(
    name="sessions_over_time",
    response_model=TimeSeriesResponse,
    handler=query_sessions_over_time,
    summary="New sessions (conversations) over time, bucketed by auto-selected interval",
    team_scopable=True,  # session.created_total carries dims.team_id
)
