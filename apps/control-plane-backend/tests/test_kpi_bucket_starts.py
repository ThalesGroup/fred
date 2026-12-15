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

"""`bucket_starts` lists the buckets a KPI store leaves out when they are empty."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from control_plane_backend.kpi.utils import bucket_starts

PARIS = ZoneInfo("Europe/Paris")


def test_utc_days_include_the_bucket_holding_until() -> None:
    since = datetime(2026, 10, 1, 9, 30, tzinfo=timezone.utc)
    until = datetime(2026, 10, 3, tzinfo=timezone.utc)
    assert bucket_starts(since, until, "day") == [
        datetime(2026, 10, d, tzinfo=timezone.utc) for d in (1, 2, 3)
    ]


def test_clock_units_truncate_since() -> None:
    since = datetime(2026, 10, 1, 9, 30, 15, 500, tzinfo=timezone.utc)
    assert bucket_starts(since, since + timedelta(seconds=2), "second") == [
        since.replace(microsecond=0) + timedelta(seconds=s) for s in range(3)
    ]
    assert bucket_starts(since, since + timedelta(minutes=1), "minute")[0] == (
        since.replace(second=0, microsecond=0)
    )


def test_local_hours_across_the_autumn_dst_change() -> None:
    # 2026-10-25 03:00 CEST becomes 02:00 CET: the local 02:00 hour happens twice.
    since = datetime(2026, 10, 25, 0, 0, tzinfo=timezone.utc)
    until = datetime(2026, 10, 25, 2, 0, tzinfo=timezone.utc)
    starts = bucket_starts(since, until, "hour", "Europe/Paris")
    assert [s.astimezone(timezone.utc).hour for s in starts] == [0, 1, 2]
    assert [s.strftime("%H:%M%z") for s in starts] == [
        "02:00+0200",
        "02:00+0100",
        "03:00+0100",
    ]


def test_local_hours_across_fractional_dst_changes() -> None:
    zone = "Australia/Lord_Howe"
    winter = datetime(2026, 4, 4, 14, tzinfo=timezone.utc)
    spring = datetime(2026, 10, 3, 14, tzinfo=timezone.utc)
    assert [
        start.strftime("%H:%M%z")
        for start in bucket_starts(winter, winter + timedelta(hours=3), "hour", zone)
    ] == ["01:00+1100", "02:00+1030", "03:00+1030"]
    assert [
        start.strftime("%H:%M%z")
        for start in bucket_starts(spring, spring + timedelta(hours=3), "hour", zone)
    ] == ["00:00+1030", "01:00+1030", "03:00+1100", "04:00+1100"]


def test_local_days_last_23_hours_on_spring_dst_change() -> None:
    since = datetime(2026, 3, 28, 12, tzinfo=PARIS)
    until = datetime(2026, 3, 30, tzinfo=PARIS)
    starts = bucket_starts(since, until, "day", "Europe/Paris")
    assert starts == [datetime(2026, 3, d, tzinfo=PARIS) for d in (28, 29, 30)]
    utc = [s.astimezone(timezone.utc) for s in starts]
    assert utc[2] - utc[1] == timedelta(hours=23)


def test_weeks_start_on_monday_and_months_on_the_first() -> None:
    thursday = datetime(2026, 10, 1, 12, tzinfo=PARIS)
    assert bucket_starts(thursday, thursday, "week", "Europe/Paris") == [
        datetime(2026, 9, 28, tzinfo=PARIS)
    ]
    assert bucket_starts(
        thursday, datetime(2027, 1, 15, tzinfo=PARIS), "month", "Europe/Paris"
    ) == [
        datetime(2026, 10, 1, tzinfo=PARIS),
        datetime(2026, 11, 1, tzinfo=PARIS),
        datetime(2026, 12, 1, tzinfo=PARIS),
        datetime(2027, 1, 1, tzinfo=PARIS),
    ]


def test_buckets_are_keyed_by_instant_whatever_the_zone() -> None:
    since = datetime(2026, 10, 1, tzinfo=timezone.utc)
    paris = bucket_starts(since, since, "day", "UTC")[0].astimezone(PARIS)
    assert {paris: 1}.get(since) == 1
