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

from datetime import datetime, timedelta, timezone
from typing import Any, cast
from unittest.mock import AsyncMock
from zoneinfo import ZoneInfo

import pytest
from _kpi_test_doubles import SINCE, TEAMS, UNTIL, USER, FakeKpiStore, filters, groups
from control_plane_backend.kpi import api
from control_plane_backend.kpi.presets.analytics_activity_over_time import (
    ANALYTICS_ACTIVITY_OVER_TIME_PRESET,
    query_analytics_activity_over_time,
)
from control_plane_backend.kpi.presets.analytics_common import rows_totals
from control_plane_backend.kpi.scope import KpiScope
from control_plane_backend.kpi.utils import resolve_bucket
from fastapi import HTTPException, Request
from fastapi.routing import APIRoute
from fred_core.common import TeamId
from fred_core.kpi.kpi_reader_structures import AggValue, KPIQuery, KPIRow, TimeBucket

_DAY = timedelta(days=1)


@pytest.mark.parametrize(
    ("days", "expected"),
    [
        (1, "hour"),
        (2, "hour"),
        (7, "day"),
        (31, "day"),
        (92, "week"),
        (180, "week"),
        (365, "month"),
    ],
)
def test_auto_bucket_follows_the_period_length(days: int, expected: str) -> None:
    assert resolve_bucket("auto", SINCE, SINCE + days * _DAY) == expected


def test_explicit_bucket_wins() -> None:
    assert resolve_bucket("month", SINCE, SINCE + _DAY) == "month"


def test_explicit_bucket_too_fine_for_the_period_gets_coarser() -> None:
    # 365 days in hours would pass the bucket limit of a read.
    assert resolve_bucket("hour", SINCE, SINCE + 365 * _DAY) == "day"
    assert resolve_bucket("day", SINCE, SINCE + 3650 * _DAY) == "week"
    assert resolve_bucket("hour", SINCE, SINCE + 30 * _DAY) == "hour"


_OCT_1 = datetime(2026, 10, 1, tzinfo=timezone.utc)
_TOKENS = KPIRow(
    key={"@timestamp": _OCT_1, "dims.model_name": "m"},
    count=1,
    values={"input": 100, "output": 20, "cached": 0},
)


def _answer(q: KPIQuery) -> list[KPIRow]:
    if groups(q) == ("@timestamp",):
        volumes: dict[str, AggValue] = {
            "active_users": 4,
            "visitors": 6,
            "messages": 12,
            "conversations": 3,
        }
        return [KPIRow(key={"@timestamp": _OCT_1}, count=15, values=volumes)]
    return [_TOKENS]


@pytest.mark.asyncio
async def test_points_carry_every_series_per_bucket_with_empty_ones_filled() -> None:
    store = FakeKpiStore(_answer)
    result = await query_analytics_activity_over_time(
        cast(Any, store),
        user=USER,
        since=SINCE,
        until=UNTIL,
        request=cast(Any, None),
        team_ids=(TeamId("a"), TeamId("b")),
        bucket="day",
        tz="UTC",
    )
    assert all(TEAMS in filters(q.where) for q in store.queries)
    day = TimeBucket(unit="day", tz="UTC")
    assert all(q.group_by[0].bucket == day for q in store.queries)
    assert result.bucket == "day"
    assert [p.start for p in result.points] == [f"2026-10-0{d}" for d in range(1, 9)]
    point = result.points[0]
    assert point.values["active_users"] == 4 and point.values["visitors"] == 6
    assert point.values["messages"] == 12 and point.values["conversations"] == 3
    assert point.values["input_tokens"] == 100 and point.values["output_tokens"] == 20
    footprint = rows_totals([_TOKENS])
    assert point.values["co2e_grams"] == footprint.co2e_grams
    assert point.values["kwh"] == footprint.kwh
    assert set(point.values) == set(result.series)
    assert set(result.points[1].values.values()) == {0}


@pytest.mark.asyncio
async def test_repeated_local_hour_keeps_each_instants_values() -> None:
    zone = ZoneInfo("Europe/Paris")
    since = datetime(2026, 10, 25, tzinfo=timezone.utc)

    def answer(q: KPIQuery) -> list[KPIRow]:
        rows = []
        for hour, messages in enumerate((1, 3)):
            start = (since + timedelta(hours=hour)).astimezone(zone)
            if groups(q) == ("@timestamp",):
                rows.append(
                    KPIRow(
                        key={"@timestamp": start},
                        count=messages,
                        values={"messages": messages},
                    )
                )
            else:
                rows.append(
                    KPIRow(
                        key={"@timestamp": start, "dims.model_name": "m"},
                        count=messages,
                        values={"input": messages * 10},
                    )
                )
        return rows

    result = await query_analytics_activity_over_time(
        cast(Any, FakeKpiStore(answer)),
        user=USER,
        since=since,
        until=since + timedelta(hours=2),
        request=cast(Any, None),
        bucket="hour",
        tz="Europe/Paris",
    )
    assert [point.start for point in result.points[:2]] == ["2026-10-25T02:00"] * 2
    assert [point.values["messages"] for point in result.points] == [1, 3, 0]
    assert [point.values["input_tokens"] for point in result.points] == [10, 30, 0]


@pytest.mark.asyncio
async def test_daily_point_matches_a_bucket_starting_at_the_second_midnight() -> None:
    zone = ZoneInfo("America/Havana")
    since = datetime(2026, 11, 1, 4, tzinfo=timezone.utc)
    later_midnight = (since + timedelta(hours=1)).astimezone(zone)

    def answer(q: KPIQuery) -> list[KPIRow]:
        if groups(q) == ("@timestamp",):
            return [
                KPIRow(
                    key={"@timestamp": later_midnight}, count=2, values={"messages": 2}
                )
            ]
        return []

    result = await query_analytics_activity_over_time(
        cast(Any, FakeKpiStore(answer)),
        user=USER,
        since=since,
        until=since + timedelta(hours=2),
        request=cast(Any, None),
        bucket="day",
        tz="America/Havana",
    )
    assert [point.start for point in result.points] == ["2026-11-01"]
    assert result.points[0].values["messages"] == 2


def _route(name: str) -> APIRoute:
    return next(
        r
        for r in api.build_kpi_router().routes
        if isinstance(r, APIRoute) and r.path.endswith(f"/{name}")
    )


@pytest.mark.asyncio
async def test_router_passes_bucket_and_tz_and_rejects_unknown_zones(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(api, "resolve_kpi_scope", AsyncMock(return_value=KpiScope()))
    store = FakeKpiStore()
    call = dict(
        request=Request({"type": "http"}),
        since=datetime(2026, 10, 1, tzinfo=timezone.utc),
        until=datetime(2026, 10, 8, tzinfo=timezone.utc),
        team_ids=[],
        user=USER,
        store=store,
    )
    route = _route("analytics_activity_over_time")
    response = await route.endpoint(bucket="week", tz="America/New_York", **call)
    assert response.bucket == "week"
    assert store.queries[0].group_by[0].bucket == TimeBucket(
        unit="week", tz="America/New_York"
    )
    assert ANALYTICS_ACTIVITY_OVER_TIME_PRESET.bucketable

    with pytest.raises(HTTPException) as exc:
        await route.endpoint(bucket="auto", tz="Mars/Olympus", **call)
    assert exc.value.status_code == 400
