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

"""Usage tab: volumes, habit (frequency medians, daily use) and how conversations are spread."""

from __future__ import annotations

import asyncio
from collections import Counter
from collections.abc import Sequence
from dataclasses import replace
from datetime import date, datetime
from zoneinfo import ZoneInfo

from fastapi import Request
from fred_core import KeycloakUser
from fred_core.common import TeamId
from fred_core.kpi.base_kpi_store import BaseKPIStore
from fred_core.kpi.kpi_reader_structures import (
    TIMESTAMP,
    GroupKey,
    KPIQuery,
    KPIRow,
    TimeBucket,
    all_of,
    any_of,
)
from pydantic import AwareDatetime, BaseModel

from control_plane_backend.kpi.counted_days import ALL_DAYS, CountedDays
from control_plane_backend.kpi.presets.analytics_common import (
    PERIODS,
    SESSION_EVENTS,
    PeriodValue,
    Windows,
    both,
    ratio,
    read_periods,
    total,
)
from control_plane_backend.kpi.presets.analytics_overview import VOLUMES
from control_plane_backend.kpi.presets.base import PresetDef
from control_plane_backend.kpi.presets.common import (
    TURNS,
    LabelValuePoint,
    scope_where,
)
from control_plane_backend.kpi.presets.distribution_utils import (
    CONVERSATION_BUCKETS,
    bucket_counts,
    median_of,
    top_decile_share,
)

BY_USER = GroupKey(field="dims.user_id")
BY_SESSION = GroupKey(field="dims.session_id")
VOLUME_ALIASES = ("conversations", "messages", "active_users")


class AnalyticsUsageResponse(BaseModel):
    conversations: PeriodValue
    messages: PeriodValue
    active_users: PeriodValue
    active_users_per_workday: PeriodValue
    daily_usage_share: PeriodValue
    days_per_week_median: PeriodValue
    conversations_per_user_median: PeriodValue
    messages_per_conversation_median: PeriodValue
    single_exchange_share: PeriodValue
    top_decile_conversation_share: PeriodValue
    # Active users by number of conversations opened, current period.
    conversation_distribution: list[LabelValuePoint]
    since: AwareDatetime
    until: AwareDatetime
    previous_since: AwareDatetime


def counts(rows: Sequence[KPIRow]) -> list[int]:
    return [row.count for row in rows]


def mean_per_day(
    user_days: Sequence[KPIRow], days: list[date], zone: ZoneInfo
) -> float | None:
    """Mean daily active users over the counted days; rows are (user, local day)."""
    if not days:
        return None
    wanted = set(days)
    active = sum(1 for row in user_days if _local_day(row, zone) in wanted)
    return active / len(days)


def _local_day(row: KPIRow, zone: ZoneInfo) -> date | None:
    start = row.key.get(TIMESTAMP)
    return start.astimezone(zone).date() if isinstance(start, datetime) else None


def weeks_of(days: CountedDays, counted: int) -> float:
    """Weeks of counted days: a week holds five of them when weekends are left out."""
    return max(1.0, counted / (5 if days.exclude_weekends else 7))


def days_per_week(user_days: Sequence[KPIRow], weeks: float) -> float | None:
    """Median, over users, of the local days they sent a message on, per week."""
    per_user = Counter(row.text(BY_USER.name) for row in user_days)
    return median_of([n / weeks for n in per_user.values()])


def single_exchange(per_session: list[int]) -> float | None:
    return (
        sum(1 for c in per_session if c == 1) / len(per_session)
        if per_session
        else None
    )


async def query_analytics_usage(
    store: BaseKPIStore,
    *,
    user: KeycloakUser,
    since: datetime,
    until: datetime,
    request: Request,
    team_ids: Sequence[TeamId] = (),
    user_ids: Sequence[str] | None = None,
    tz: str = "Europe/Paris",
    days: CountedDays = ALL_DAYS,
) -> AnalyticsUsageResponse:
    # Authorization already resolved by the router (kpi/api.py, KpiScope).
    del user, request
    days = replace(days, tz=tz)
    zone = ZoneInfo(tz)
    windows = Windows.of(since, until, days)
    scope = scope_where(team_ids, user_ids)
    turns, sessions = all_of(TURNS, *scope), all_of(SESSION_EVENTS, *scope)
    volumes, per_user, per_session, user_days = await asyncio.gather(
        read_periods(
            store,
            windows,
            KPIQuery(
                where=all_of(any_of(TURNS, SESSION_EVENTS), *scope),
                select=[v for v in VOLUMES if v.alias in VOLUME_ALIASES],
            ),
        ),
        read_periods(store, windows, KPIQuery(where=sessions, group_by=[BY_USER])),
        read_periods(store, windows, KPIQuery(where=turns, group_by=[BY_SESSION])),
        read_periods(
            store,
            windows,
            KPIQuery(
                where=turns,
                group_by=[BY_USER, GroupKey(bucket=TimeBucket(unit="day", tz=tz))],
            ),
        ),
    )
    counted = {p: days.days(*windows.bounds(p)) for p in PERIODS}

    def volume(alias: str) -> PeriodValue:
        return both(volumes, lambda rows: total(rows).number(alias))

    active_users = volume("active_users")
    per_workday = PeriodValue(
        current=mean_per_day(user_days[0], counted["current"], zone),
        previous=mean_per_day(user_days[1], counted["previous"], zone),
    )
    return AnalyticsUsageResponse(
        conversations=volume("conversations"),
        messages=volume("messages"),
        active_users=active_users,
        active_users_per_workday=per_workday,
        daily_usage_share=ratio(per_workday, active_users),
        days_per_week_median=PeriodValue(
            current=days_per_week(
                user_days[0], weeks_of(days, len(counted["current"]))
            ),
            previous=days_per_week(
                user_days[1], weeks_of(days, len(counted["previous"]))
            ),
        ),
        conversations_per_user_median=both(
            per_user, lambda rows: median_of(counts(rows))
        ),
        messages_per_conversation_median=both(
            per_session, lambda rows: median_of(counts(rows))
        ),
        single_exchange_share=both(
            per_session, lambda rows: single_exchange(counts(rows))
        ),
        top_decile_conversation_share=both(
            per_user, lambda rows: top_decile_share(counts(rows))
        ),
        conversation_distribution=bucket_counts(
            counts(per_user[0]), CONVERSATION_BUCKETS
        ),
        since=since,
        until=until,
        previous_since=windows.previous_since,
    )


ANALYTICS_USAGE_PRESET = PresetDef(
    name="analytics_usage",
    response_model=AnalyticsUsageResponse,
    handler=query_analytics_usage,
    summary="Usage volumes, frequency medians, daily use and conversation spread, with the previous period",
    team_scopable=True,
    user_filterable=True,
    zoned=True,
    day_filterable=True,
)
