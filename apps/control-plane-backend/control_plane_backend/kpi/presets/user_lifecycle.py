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

"""Per-user first visit and first message, for new users, activation and cohorts.

A new user is one whose first-ever human KPI event falls in a range. The scan
reads the requested window grouped by user, then one bounded pass over older
events tells which of those users came before.
"""

from __future__ import annotations

import asyncio
import statistics
from collections.abc import Sequence
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

from fred_core.kpi.base_kpi_store import BaseKPIStore
from fred_core.kpi.kpi_reader_structures import (
    TIMESTAMP,
    GroupKey,
    KPIAgg,
    KPIQuery,
    TimeBucket,
    all_of,
    between,
    eq,
    exists,
)

from control_plane_backend.kpi.presets.analytics_common import (
    PeriodValue,
    Windows,
    total,
)
from control_plane_backend.kpi.presets.common import TURNS, read, scope_where

PRIOR_BATCH = 1000
PRIOR_CONCURRENCY = 4
COHORT_MONTHS = 5
RETURN_MONTHS = 3
ACTIVATION_DELAY = timedelta(days=7)

HUMAN_EVENTS = all_of(eq("dims.actor_type", "human"), exists("dims.user_id"))
BY_USER = GroupKey(field="dims.user_id")
FIRST_SEEN = KPIAgg(alias="first_seen", op="min", field=TIMESTAMP)


@dataclass
class UserLifecycle:
    first_seen: datetime
    first_turn: datetime | None = None
    # Seen before the scanned window: new in none of its ranges.
    prior: bool = False
    # Events attributed to the scope (every event for the whole platform).
    scoped_current: bool = False
    scoped_previous: bool = False
    scoped_months: set[str] = field(default_factory=set)
    turn_months: set[str] = field(default_factory=set)


@dataclass(frozen=True)
class CohortRow:
    month: str
    size: int
    returns: list[float | None]


def month_key(moment: datetime, zone: ZoneInfo) -> str:
    return moment.astimezone(zone).strftime("%Y-%m")


def shift_month(month: str, delta: int) -> str:
    year, number = (int(part) for part in month.split("-"))
    index = year * 12 + number - 1 + delta
    return f"{index // 12:04d}-{index % 12 + 1:02d}"


def month_start(month: str, zone: ZoneInfo) -> datetime:
    year, number = (int(part) for part in month.split("-"))
    return datetime(year, number, 1, tzinfo=zone)


def cohort_months(until: datetime, zone: ZoneInfo) -> list[str]:
    """The last calendar months up to the one holding the period end, oldest first."""
    last = month_key(until - timedelta(microseconds=1), zone)
    return [shift_month(last, -k) for k in range(COHORT_MONTHS - 1, -1, -1)]


async def scan_users(
    store: BaseKPIStore,
    windows: Windows,
    window_start: datetime,
    cohort_start: datetime,
    team_ids: Sequence[str],
    tz: str,
    user_ids: Sequence[str] | None = None,
) -> dict[str, UserLifecycle]:
    """Every user seen in `[window_start, until)`, flagged when seen before it too."""
    # The team scopes the periods and months; the user filter scopes who is scanned.
    team = scope_where(team_ids)
    seen = all_of(
        HUMAN_EVENTS,
        between(window_start, lt=windows.until),
        *scope_where((), user_ids),
        *windows.days.where(window_start, windows.until),
    )
    firsts, months = await asyncio.gather(
        read(
            store,
            KPIQuery(
                where=seen,
                group_by=[BY_USER],
                select=[
                    FIRST_SEEN,
                    KPIAgg(alias="first_turn", op="min", field=TIMESTAMP, where=TURNS),
                    *(
                        KPIAgg(
                            alias=period,
                            op="count",
                            where=all_of(*team, between(start, lt=end)),
                        )
                        for period, (start, end) in (
                            ("current", windows.bounds("current")),
                            ("previous", windows.bounds("previous")),
                        )
                    ),
                ],
            ),
        ),
        read(
            store,
            KPIQuery(
                where=all_of(seen, *team, between(cohort_start, lt=windows.until)),
                group_by=[BY_USER, GroupKey(bucket=TimeBucket(unit="month", tz=tz))],
                select=[KPIAgg(alias="turns", op="count", where=TURNS)],
            ),
        ),
    )
    users: dict[str, UserLifecycle] = {}
    for row in firsts.rows:
        first_seen, first_turn = (
            row.values.get("first_seen"),
            row.values.get("first_turn"),
        )
        if isinstance(first_seen, datetime):
            users[row.text(BY_USER.name) or ""] = UserLifecycle(
                first_seen=first_seen,
                first_turn=first_turn if isinstance(first_turn, datetime) else None,
                scoped_current=row.number("current") > 0,
                scoped_previous=row.number("previous") > 0,
            )
    zone = ZoneInfo(tz)
    for row in months.rows:
        user, month = users.get(row.text(BY_USER.name) or ""), row.key.get(TIMESTAMP)
        if user is not None and isinstance(month, datetime):
            user.scoped_months.add(month_key(month, zone))
            if row.number("turns"):
                user.turn_months.add(month_key(month, zone))

    if users and await _seen_before(store, window_start):
        await _mark_prior(store, users, window_start)
    return users


async def _seen_before(store: BaseKPIStore, moment: datetime) -> bool:
    """Whether any human event predates `moment`."""
    earliest = await read(store, KPIQuery(where=HUMAN_EVENTS, select=[FIRST_SEEN]))
    first = total(earliest.rows).values.get(FIRST_SEEN.alias)
    return isinstance(first, datetime) and first < moment


async def _mark_prior(
    store: BaseKPIStore, users: dict[str, UserLifecycle], before: datetime
) -> None:
    ids = sorted(users)
    slots = asyncio.Semaphore(PRIOR_CONCURRENCY)

    async def prior(batch: list[str]) -> list[str]:
        query = KPIQuery(
            where=all_of(HUMAN_EVENTS, eq(BY_USER.name, *batch), between(lt=before)),
            group_by=[BY_USER],
        )
        async with slots:
            result = await read(store, query)
        return [row.text(BY_USER.name) or "" for row in result.rows]

    batches = [ids[i : i + PRIOR_BATCH] for i in range(0, len(ids), PRIOR_BATCH)]
    for seen in await asyncio.gather(*(prior(batch) for batch in batches)):
        for user_id in seen:
            if user_id in users:
                users[user_id].prior = True


@dataclass(frozen=True)
class Lifecycle:
    new_users: PeriodValue
    first_message_within_7_days_rate: PeriodValue
    median_days_to_first_message: PeriodValue
    next_month_return: PeriodValue
    cohorts: list[CohortRow]


def _new_in(
    users: dict[str, UserLifecycle],
    start: datetime,
    end: datetime,
    *,
    inclusive_end: bool,
    scoped: str | None,
) -> list[UserLifecycle]:
    def within(moment: datetime) -> bool:
        return start <= moment and (moment <= end if inclusive_end else moment < end)

    return [
        u
        for u in users.values()
        if not u.prior
        and within(u.first_seen)
        and (scoped is None or getattr(u, scoped))
    ]


def _activation(new: list[UserLifecycle]) -> tuple[float | None, float | None]:
    delays = [
        (u.first_turn - u.first_seen).total_seconds() / 86400
        for u in new
        if u.first_turn is not None
    ]
    within = sum(delay <= ACTIVATION_DELAY.total_seconds() / 86400 for delay in delays)
    rate = within / len(new) if new else None
    return rate, (statistics.median(delays) if delays else None)


def summarize(
    users: dict[str, UserLifecycle],
    windows: Windows,
    months: list[str],
    zone: ZoneInfo,
    *,
    team_scoped: bool,
) -> Lifecycle:
    current = _new_in(
        users,
        windows.since,
        windows.until,
        inclusive_end=True,
        scoped="scoped_current" if team_scoped else None,
    )
    previous = _new_in(
        users,
        windows.previous_since,
        windows.since,
        inclusive_end=False,
        scoped="scoped_previous" if team_scoped else None,
    )
    rate, median = _activation(current)
    previous_rate, previous_median = _activation(previous)

    last = months[-1]
    by_month: dict[str, list[UserLifecycle]] = {month: [] for month in months}
    for user in users.values():
        month = month_key(user.first_seen, zone)
        if (
            not user.prior
            and month in by_month
            and (not team_scoped or month in user.scoped_months)
        ):
            by_month[month].append(user)
    cohorts = [
        CohortRow(
            month=month,
            size=len(members),
            returns=[
                None
                if not members or shift_month(month, k) > last
                else sum(shift_month(month, k) in u.turn_months for u in members)
                / len(members)
                for k in range(1, RETURN_MONTHS + 1)
            ],
        )
        for month, members in by_month.items()
    ]
    by_key = {row.month: row for row in cohorts}
    return Lifecycle(
        new_users=PeriodValue(
            current=float(len(current)), previous=float(len(previous))
        ),
        first_message_within_7_days_rate=PeriodValue(
            current=rate, previous=previous_rate
        ),
        median_days_to_first_message=PeriodValue(
            current=median, previous=previous_median
        ),
        next_month_return=PeriodValue(
            current=by_key[shift_month(last, -1)].returns[0],
            previous=by_key[shift_month(last, -2)].returns[0],
        ),
        cohorts=cohorts,
    )


async def user_lifecycle(
    store: BaseKPIStore,
    windows: Windows,
    team_ids: Sequence[str],
    tz: str,
    user_ids: Sequence[str] | None = None,
) -> Lifecycle:
    zone = ZoneInfo(tz)
    months = cohort_months(windows.until, zone)
    cohort_start = month_start(months[0], zone)
    window_start = min(windows.previous_since, cohort_start)
    users = await scan_users(
        store, windows, window_start, cohort_start, team_ids, tz, user_ids
    )
    return summarize(users, windows, months, zone, team_scoped=bool(team_ids))
