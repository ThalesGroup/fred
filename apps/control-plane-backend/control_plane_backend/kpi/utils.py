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

from datetime import date, datetime, time, timedelta, timezone
from typing import Literal
from zoneinfo import ZoneInfo

from fred_core.kpi.kpi_reader_structures import TimeUnit


def resolve_interval(since: datetime, until: datetime) -> tuple[str, str]:
    """Return (fixed_interval, strftime_format) for the given range.

    Thresholds mirror the frontend getPrecisionForRange() in timeAxis.ts.
    """
    diff = until - since
    diff_hours = diff.total_seconds() / 3600
    diff_days = diff_hours / 24

    if diff.total_seconds() <= 10:
        return "1s", "%H:%M:%S"
    if diff_hours < 10:
        return "1m", "%H:%M"
    if diff_days <= 3:
        return "1h", "%Y-%m-%d %H:00"
    return "1d", "%Y-%m-%d"


# The calendar unit of each `resolve_interval` interval (UTC buckets).
INTERVAL_UNITS: dict[str, TimeUnit] = {
    "1s": "second",
    "1m": "minute",
    "1h": "hour",
    "1d": "day",
}
_CLOCK_STEPS: dict[str, timedelta] = {
    "second": timedelta(seconds=1),
    "minute": timedelta(minutes=1),
    "hour": timedelta(hours=1),
}


def _clock_floor(at: datetime, unit: TimeUnit) -> datetime:
    at = at.replace(microsecond=0)
    if unit != "second":
        at = at.replace(second=0)
    return at.replace(minute=0) if unit == "hour" else at


def _local_hour_starts(
    since: datetime, until: datetime, zone: ZoneInfo
) -> list[datetime]:
    local = since.astimezone(zone)
    first = local.astimezone(timezone.utc) - (local - _clock_floor(local, "hour"))
    # A fractional clock change can put the first truncation in the preceding hour.
    local = first.astimezone(zone)
    first -= local - _clock_floor(local, "hour")
    end = until.astimezone(timezone.utc)

    # UTC offsets are under a day, so this covers every possible wall-clock hour.
    wall = (first - timedelta(days=1)).replace(
        tzinfo=None, minute=0, second=0, microsecond=0
    )
    stop = (end + timedelta(days=1)).replace(tzinfo=None)
    starts: set[datetime] = set()
    while wall <= stop:
        for fold in (0, 1):
            candidate = wall.replace(tzinfo=zone, fold=fold).astimezone(timezone.utc)
            if (
                first <= candidate <= end
                and candidate.astimezone(zone).replace(tzinfo=None) == wall
            ):
                starts.add(candidate)
        wall += timedelta(hours=1)
    return [at.astimezone(zone) for at in sorted(starts)]


def _next_day(day: date, unit: TimeUnit) -> date:
    if unit == "month":
        return (day.replace(day=28) + timedelta(days=4)).replace(day=1)
    return day + timedelta(days=7 if unit == "week" else 1)


def bucket_starts(
    since: datetime, until: datetime, unit: TimeUnit, tz: str = "UTC"
) -> list[datetime]:
    """Start of every bucket touching [since, until] in `tz`, empty ones included:
    KPI stores return only the buckets holding events."""
    zone = ZoneInfo(tz)
    if unit == "hour" and tz != "UTC":
        return _local_hour_starts(since, until, zone)
    local = since.astimezone(zone)
    starts: list[datetime] = []
    if unit in _CLOCK_STEPS:
        # Step in UTC: a local clock repeats or skips an hour at a DST change.
        at = _clock_floor(local, unit).astimezone(timezone.utc)
        while at <= until:
            starts.append(at.astimezone(zone))
            at += _CLOCK_STEPS[unit]
        return starts
    day = local.date()
    if unit == "week":
        day -= timedelta(days=day.weekday())
    elif unit == "month":
        day = day.replace(day=1)
    while (start := datetime.combine(day, time(), zone)) <= until:
        starts.append(start)
        day = _next_day(day, unit)
    return starts


Bucket = Literal["auto", "hour", "day", "week", "month"]
CalendarBucket = Literal["hour", "day", "week", "month"]

# Upper bound on buckets per read.
MAX_CALENDAR_BUCKETS = 1000
_BUCKET_DAYS: dict[CalendarBucket, float] = {
    "hour": 1 / 24,
    "day": 1,
    "week": 7,
    "month": 28,
}


def resolve_bucket(bucket: Bucket, since: datetime, until: datetime) -> CalendarBucket:
    """`auto` picks the bucket the analytics page uses for a period of this length;
    an explicit bucket too fine for the period moves to the next coarser one."""
    days = (until - since).total_seconds() / 86400
    if bucket != "auto":
        order: list[CalendarBucket] = ["hour", "day", "week", "month"]
        for candidate in order[order.index(bucket) :]:
            if days / _BUCKET_DAYS[candidate] <= MAX_CALENDAR_BUCKETS:
                return candidate
        return "month"
    if days <= 2:
        return "hour"
    if days <= 31:
        return "day"
    if days <= 180:
        return "week"
    return "month"
