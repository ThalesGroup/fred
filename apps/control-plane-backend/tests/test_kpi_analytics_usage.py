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

from datetime import datetime, timezone
from typing import Any, cast

import pytest
from _kpi_test_doubles import (
    SINCE,
    TEAMS,
    UNTIL,
    USER,
    FakeKpiStore,
    Shape,
    by_period,
    filters,
    period,
)
from control_plane_backend.kpi.counted_days import CountedDays
from control_plane_backend.kpi.presets.analytics_usage import (
    ANALYTICS_USAGE_PRESET,
    query_analytics_usage,
)
from fred_core.common import TeamId
from fred_core.kpi.kpi_reader_structures import AggValue, KPIRow, TimeBucket


def _counts(field: str, *counts: int) -> list[KPIRow]:
    return [KPIRow(key={field: f"k{i}"}, count=c) for i, c in enumerate(counts)]


# Local days of October each user sent a message on: Saturday 3 Oct included.
ACTIVE_DAYS = {"u1": (1, 2), "u2": (1, 3, 5, 6)}


def _period(active: dict[str, tuple[int, ...]], *, scale: int = 1) -> Shape:
    volumes: dict[str, AggValue] = {
        "conversations": 6 * scale,
        "messages": 10 * scale,
        "active_users": 4,
    }
    return {
        (): [KPIRow(count=0, values=volumes)],
        ("dims.user_id",): _counts("dims.user_id", 1, 2, 3),
        ("dims.session_id",): _counts("dims.session_id", 1, 1, 3, 5),
        ("dims.user_id", "@timestamp"): [
            KPIRow(
                key={
                    "dims.user_id": user,
                    "@timestamp": datetime(2026, 10, day, tzinfo=timezone.utc),
                },
                count=1,
            )
            for user, days in active.items()
            for day in days
        ],
    }


WEEKDAYS = CountedDays(exclude_weekends=True)


def test_counted_days_skip_weekends_in_the_zone() -> None:
    # Thu 1 Oct 00:00 UTC -> Thu 8 Oct 00:00 UTC (exclusive): Thu, Fri, Mon-Wed.
    days = CountedDays(exclude_weekends=True, tz="UTC").days(SINCE, UNTIL)
    assert [d.isoformat() for d in days] == [
        "2026-10-01",
        "2026-10-02",
        "2026-10-05",
        "2026-10-06",
        "2026-10-07",
    ]


@pytest.mark.asyncio
async def test_usage_reads_both_periods() -> None:
    store = by_period(_period(ACTIVE_DAYS), _period({}, scale=2))
    result = await query_analytics_usage(
        cast(Any, store),
        user=USER,
        since=SINCE,
        until=UNTIL,
        request=cast(Any, None),
        team_ids=(TeamId("a"), TeamId("b")),
        tz="UTC",
        days=WEEKDAYS,
    )
    assert all(TEAMS in filters(q.where) for q in store.queries)
    assert (
        sorted(period(q) for q in store.queries) == ["current"] * 4 + ["previous"] * 4
    )
    day = TimeBucket(unit="day", tz="UTC")
    assert any(g.bucket == day for q in store.queries for g in q.group_by)
    assert result.messages.current == 10 and result.messages.previous == 20
    assert result.conversations.current == 6
    # Saturday 3 Oct is skipped: (2 + 1 + 1 + 1) active users over 5 working days.
    assert result.active_users_per_workday.current == pytest.approx(1)
    assert result.daily_usage_share.current == pytest.approx(0.25)
    assert result.active_users_per_workday.previous == 0
    # One week: per-user distinct days 2 and 4.
    assert result.days_per_week_median.current == 3
    assert result.conversations_per_user_median.current == 2
    assert result.messages_per_conversation_median.current == 2
    assert result.single_exchange_share.current == pytest.approx(0.5)
    assert [(p.label, p.value) for p in result.conversation_distribution] == [
        ("1", 1),
        ("2-3", 2),
        ("4-10", 0),
        ("11-30", 0),
        ("31+", 0),
    ]
    assert ANALYTICS_USAGE_PRESET.zoned and ANALYTICS_USAGE_PRESET.team_scopable
    assert ANALYTICS_USAGE_PRESET.day_filterable


@pytest.mark.asyncio
async def test_per_day_denominators_follow_the_counted_days() -> None:
    store = by_period(_period(ACTIVE_DAYS), _period({}))

    async def read(days: CountedDays) -> Any:
        return await query_analytics_usage(
            cast(Any, store),
            user=USER,
            since=SINCE,
            until=UNTIL,
            request=cast(Any, None),
            tz="UTC",
            days=days,
        )

    every_day = await read(CountedDays())
    # Saturday counts: 6 active user-days over 7 days, one 7-day week.
    assert every_day.active_users_per_workday.current == pytest.approx(6 / 7)
    assert every_day.days_per_week_median.current == 3
    weekdays = await read(WEEKDAYS)
    assert weekdays.active_users_per_workday.current == pytest.approx(1)
    # Five counted weekdays make one week, so a daily user scores 5, not 3.6.
    assert weekdays.days_per_week_median.current == 3


@pytest.mark.asyncio
async def test_usage_without_data_has_no_medians() -> None:
    store = FakeKpiStore()
    result = await query_analytics_usage(
        cast(Any, store),
        user=USER,
        since=SINCE,
        until=UNTIL,
        request=cast(Any, None),
        tz="UTC",
    )
    assert result.conversations_per_user_median.current is None
    assert result.single_exchange_share.current is None
    assert result.daily_usage_share.current is None
