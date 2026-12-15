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
from collections.abc import Sequence
from dataclasses import replace
from datetime import datetime

from fastapi import Request
from fred_core import KeycloakUser
from fred_core.common import TeamId
from fred_core.kpi.base_kpi_store import BaseKPIStore
from fred_core.kpi.kpi_reader_structures import (
    TIMESTAMP,
    GroupKey,
    KPIAgg,
    KPIQuery,
    KPIRow,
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
TERMS_SIZE = 10_000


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


def mean_per_day(rows: Sequence[KPIRow], counted_days: int) -> float | None:
    return (
        total(rows).number("active_user_days") / counted_days if counted_days else None
    )


def weeks_of(days: CountedDays, counted: int) -> float:
    """Weeks of counted days: a week holds five of them when weekends are left out."""
    return max(1.0, counted / (5 if days.exclude_weekends else 7))


def days_per_week(user_days: Sequence[KPIRow], weeks: float) -> float | None:
    """Median, over users, of the local days they sent a message on, per week."""
    return median_of([row.number("days") / weeks for row in user_days])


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
    windows = Windows.of(since, until, days)
    scope = scope_where(team_ids, user_ids)
    turns, sessions = all_of(TURNS, *scope), all_of(SESSION_EVENTS, *scope)
    volumes, per_user, per_session, user_days = await asyncio.gather(
        read_periods(
            store,
            windows,
            KPIQuery(
                where=all_of(any_of(TURNS, SESSION_EVENTS), *scope),
                select=[
                    *(v for v in VOLUMES if v.alias in VOLUME_ALIASES),
                    KPIAgg(
                        alias="active_user_days",
                        op="sum_daily_distinct",
                        field=BY_USER.name,
                        local_day_tz=tz,
                        where=TURNS,
                    ),
                ],
            ),
        ),
        read_periods(
            store,
            windows,
            KPIQuery(where=sessions, group_by=[BY_USER], limit=TERMS_SIZE),
        ),
        read_periods(
            store,
            windows,
            KPIQuery(where=turns, group_by=[BY_SESSION], limit=TERMS_SIZE),
        ),
        read_periods(
            store,
            windows,
            KPIQuery(
                where=turns,
                group_by=[BY_USER],
                select=[
                    KPIAgg(
                        alias="days", op="distinct", field=TIMESTAMP, local_day_tz=tz
                    )
                ],
                limit=TERMS_SIZE,
            ),
        ),
    )
    counted = {p: len(days.days(*windows.bounds(p))) for p in PERIODS}

    def volume(alias: str) -> PeriodValue:
        return both(volumes, lambda rows: total(rows).number(alias))

    active_users = volume("active_users")
    per_workday = PeriodValue(
        current=mean_per_day(volumes[0], counted["current"]),
        previous=mean_per_day(volumes[1], counted["previous"]),
    )
    return AnalyticsUsageResponse(
        conversations=volume("conversations"),
        messages=volume("messages"),
        active_users=active_users,
        active_users_per_workday=per_workday,
        daily_usage_share=ratio(per_workday, active_users),
        days_per_week_median=PeriodValue(
            current=days_per_week(user_days[0], weeks_of(days, counted["current"])),
            previous=days_per_week(user_days[1], weeks_of(days, counted["previous"])),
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
