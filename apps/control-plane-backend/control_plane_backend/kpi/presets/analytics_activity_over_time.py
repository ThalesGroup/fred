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

"""Activity per calendar bucket: visitors, active users, conversations, messages, tokens, cost, footprint."""

from __future__ import annotations

import asyncio
from collections.abc import Sequence
from dataclasses import replace
from datetime import date, datetime, timezone

from fastapi import Request
from fred_core import KeycloakUser
from fred_core.common import TeamId
from fred_core.kpi.base_kpi_store import BaseKPIStore
from fred_core.kpi.kpi_reader_structures import (
    GroupKey,
    KPIQuery,
    KPIRow,
    TimeBucket,
    all_of,
    any_of,
    between,
)
from pydantic import AwareDatetime, BaseModel

from control_plane_backend.kpi.counted_days import ALL_DAYS, CountedDays
from control_plane_backend.kpi.presets.analytics_common import (
    ANALYTICS_TOKEN_SUMS,
    SESSION_EVENTS,
    VISIT_EVENTS,
    BucketPoint,
    TokenTotals,
    rows_totals,
)
from control_plane_backend.kpi.presets.analytics_overview import VOLUMES
from control_plane_backend.kpi.presets.base import PresetDef
from control_plane_backend.kpi.presets.common import (
    BY_MODEL,
    TOKEN_USAGE,
    TURNS,
    read,
    scope_where,
)
from control_plane_backend.kpi.utils import (
    Bucket,
    CalendarBucket,
    bucket_starts,
    resolve_bucket,
)

SERIES = (
    "visitors",
    "active_users",
    "conversations",
    "messages",
    "input_tokens",
    "output_tokens",
    "cost_eur",
    "co2e_grams",
    "kwh",
)


class AnalyticsActivityResponse(BaseModel):
    bucket: CalendarBucket
    series: list[str]
    points: list[BucketPoint]
    since: AwareDatetime
    until: AwareDatetime


def point(
    start: datetime, bucket: CalendarBucket, volumes: KPIRow, tokens: TokenTotals
) -> BucketPoint:
    return BucketPoint(
        start=start.strftime("%Y-%m-%dT%H:%M" if bucket == "hour" else "%Y-%m-%d"),
        values={
            "visitors": volumes.number("visitors"),
            "active_users": volumes.number("active_users"),
            "conversations": volumes.number("conversations"),
            "messages": volumes.number("messages"),
            "input_tokens": tokens.input_tokens,
            "output_tokens": tokens.output_tokens,
            "cost_eur": tokens.cost_eur,
            "co2e_grams": tokens.co2e_grams,
            "kwh": tokens.kwh,
        },
    )


def _bucket_key(start: datetime, bucket: CalendarBucket) -> date | datetime:
    # A repeated hour has two instants. A repeated midnight still starts one day.
    return start.astimezone(timezone.utc) if bucket == "hour" else start.date()


async def query_analytics_activity_over_time(
    store: BaseKPIStore,
    *,
    user: KeycloakUser,
    since: datetime,
    until: datetime,
    request: Request,
    team_ids: Sequence[TeamId] = (),
    user_ids: Sequence[str] | None = None,
    bucket: Bucket = "auto",
    tz: str = "Europe/Paris",
    days: CountedDays = ALL_DAYS,
) -> AnalyticsActivityResponse:
    # Authorization already resolved by the router (kpi/api.py, KpiScope).
    del user, request
    resolved = resolve_bucket(bucket, since, until)
    days = replace(days, tz=tz)
    by_time = GroupKey(bucket=TimeBucket(unit=resolved, tz=tz))
    scope = [between(since, lt=until), *scope_where(team_ids, user_ids)]
    scope += days.where(since, until)
    volumes, tokens = await asyncio.gather(
        read(
            store,
            KPIQuery(
                where=all_of(any_of(TURNS, VISIT_EVENTS, SESSION_EVENTS), *scope),
                group_by=[by_time],
                select=[v for v in VOLUMES if v.alias != "active_teams"],
            ),
        ),
        read(
            store,
            KPIQuery(
                where=all_of(TOKEN_USAGE, *scope),
                group_by=[by_time, BY_MODEL],
                select=ANALYTICS_TOKEN_SUMS,
            ),
        ),
    )
    volumes_at = {
        _bucket_key(start, resolved): row
        for row in volumes.rows
        if isinstance(start := row.key[by_time.name], datetime)
    }
    tokens_at: dict[date | datetime, list[KPIRow]] = {}
    for row in tokens.rows:
        start = row.key[by_time.name]
        if isinstance(start, datetime):
            tokens_at.setdefault(_bucket_key(start, resolved), []).append(row)
    starts = bucket_starts(since, until, resolved, tz)
    if days.active and resolved in ("hour", "day"):
        # An excluded day is not a zero: its buckets leave the series.
        starts = [s for s in starts if days.counts(s.date())]
    return AnalyticsActivityResponse(
        bucket=resolved,
        series=list(SERIES),
        points=[
            point(
                s,
                resolved,
                volumes_at.get(_bucket_key(s, resolved), KPIRow(count=0)),
                rows_totals(tokens_at.get(_bucket_key(s, resolved), [])),
            )
            for s in starts
        ],
        since=since,
        until=until,
    )


ANALYTICS_ACTIVITY_OVER_TIME_PRESET = PresetDef(
    name="analytics_activity_over_time",
    response_model=AnalyticsActivityResponse,
    handler=query_analytics_activity_over_time,
    summary="Visitors, active users, conversations, messages, tokens, cost (EUR) and footprint (gCO2e, kWh) per calendar bucket",
    team_scopable=True,
    user_filterable=True,
    bucketable=True,
    day_filterable=True,
)
