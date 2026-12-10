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

"""New users, activation and cohorts from per-user first events."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any, cast
from zoneinfo import ZoneInfo

import pytest
from _kpi_test_doubles import QueryStore, filters, groups
from control_plane_backend.kpi.presets import user_lifecycle as lifecycle
from control_plane_backend.kpi.presets.analytics_common import Windows
from fred_core.kpi.kpi_reader_structures import KPIQuery, KPIRow, TimeBucket, eq

UTC = timezone.utc
PARIS = ZoneInfo("Europe/Paris")
# October 2026, against September.
WINDOWS = Windows.of(
    datetime(2026, 10, 1, tzinfo=UTC), datetime(2026, 10, 31, tzinfo=UTC)
)


class User:
    """One user's rows: first events, periods seen in the scope, months."""

    def __init__(
        self,
        user: str,
        first_seen: datetime,
        *,
        first_turn: datetime | None = None,
        current: int = 1,
        previous: int = 0,
        months: tuple[str, ...] = (),
        turn_months: tuple[str, ...] = (),
    ) -> None:
        self.id = user
        self.first = KPIRow(
            key={"dims.user_id": user},
            count=1,
            values={
                "first_seen": first_seen,
                "first_turn": first_turn,
                "current": current,
                "previous": previous,
            },
        )
        self.months = [
            KPIRow(
                key={"dims.user_id": user, "@timestamp": _month(m)},
                count=1,
                values={"turns": int(m in turn_months)},
            )
            for m in sorted({*months, *turn_months})
        ]


def _ids(q: KPIQuery) -> list[str]:
    return next(
        f.values
        for f in filters(q.where)
        if f.field == "dims.user_id" and f.values is not None
    )


def _month(month: str) -> datetime:
    year, number = (int(p) for p in month.split("-"))
    return datetime(year, number, 1, tzinfo=UTC)


class ScanStore(QueryStore):
    """Answers the scan, the earliest-event probe and the prior batches."""

    def __init__(
        self,
        users: list[User],
        *,
        earliest: datetime | None = None,
        prior: frozenset[str] = frozenset(),
    ) -> None:
        super().__init__(self._answer)
        self.users, self.earliest, self.prior = users, earliest, prior

    def _answer(self, q: KPIQuery) -> list[KPIRow]:
        if groups(q) == ("dims.user_id", "@timestamp"):
            return [row for u in self.users for row in u.months]
        if groups(q) == ():
            return [KPIRow(count=1, values={"first_seen": self.earliest})]
        if any(f.lt is not None and f.gte is None for f in filters(q.where)):
            return [
                KPIRow(key={"dims.user_id": i}, count=1)
                for i in _ids(q)
                if i in self.prior
            ]
        return [u.first for u in self.users]

    def prior_queries(self) -> list[KPIQuery]:
        return [q for q in self.queries if groups(q) == ("dims.user_id",)][1:]


async def run(store: ScanStore, team_ids: tuple[str, ...] = (), tz: str = "UTC"):
    return await lifecycle.user_lifecycle(cast(Any, store), WINDOWS, team_ids, tz)


def oct_(day: int, hour: int = 9) -> datetime:
    return datetime(2026, 10, day, hour, tzinfo=UTC)


def test_cohort_months_follow_the_period_end_in_the_time_zone() -> None:
    assert lifecycle.cohort_months(WINDOWS.until, PARIS) == [
        "2026-06",
        "2026-07",
        "2026-08",
        "2026-09",
        "2026-10",
    ]
    # 23:30 UTC on 31 December is already January in Paris.
    end = datetime(2026, 12, 31, 23, 30, tzinfo=UTC)
    assert lifecycle.cohort_months(end, PARIS)[-1] == "2027-01"
    assert lifecycle.cohort_months(end, ZoneInfo("UTC"))[-1] == "2026-12"
    assert lifecycle.shift_month("2026-11", 3) == "2027-02"


@pytest.mark.asyncio
async def test_no_data() -> None:
    result = await run(ScanStore([]))
    assert result.new_users.current == 0 and result.new_users.previous == 0
    assert result.first_message_within_7_days_rate.current is None
    assert result.median_days_to_first_message.current is None
    assert result.next_month_return.current is None
    assert [row.size for row in result.cohorts] == [0, 0, 0, 0, 0]
    assert all(r is None for row in result.cohorts for r in row.returns)


@pytest.mark.asyncio
async def test_single_new_user_activation() -> None:
    store = ScanStore([User("u1", oct_(2), first_turn=oct_(3, 21))])
    result = await run(store)

    assert result.new_users.current == 1
    assert result.first_message_within_7_days_rate.current == 1.0
    assert result.median_days_to_first_message.current == pytest.approx(1.5)
    # Nothing predates the window: no prior check needed.
    assert store.prior_queries() == []


@pytest.mark.asyncio
async def test_marks_users_seen_before_in_batches() -> None:
    users = [User(f"u{i:04d}", oct_(5), first_turn=oct_(20)) for i in range(1000)]
    store = ScanStore(
        [*users, User("late", oct_(30))],
        earliest=datetime(2025, 1, 1, tzinfo=UTC),
        prior=frozenset({"u0000"}),
    )
    result = await run(store)

    # u0000 came before the window: not new.
    assert result.new_users.current == 1000
    # 999 wrote after 15 days, "late" never did.
    assert result.first_message_within_7_days_rate.current == 0
    assert result.median_days_to_first_message.current == pytest.approx(15)
    assert sorted(len(_ids(q)) for q in store.prior_queries()) == [
        1,
        lifecycle.PRIOR_BATCH,
    ]


@pytest.mark.asyncio
async def test_period_boundaries() -> None:
    store = ScanStore(
        [
            User("at-start", WINDOWS.since),
            User("at-end", WINDOWS.until),
            User("previous", WINDOWS.since - timedelta(seconds=1)),
        ]
    )
    result = await run(store)
    assert result.new_users.current == 2
    assert result.new_users.previous == 1


@pytest.mark.asyncio
async def test_cohorts_returns_and_next_month() -> None:
    store = ScanStore(
        [
            # August cohort: one back in September and October, one never.
            User(
                "a1",
                datetime(2026, 8, 3, tzinfo=UTC),
                turn_months=("2026-08", "2026-09", "2026-10"),
            ),
            User("a2", datetime(2026, 8, 9, tzinfo=UTC)),
            # September cohort: both back in October.
            User("s1", datetime(2026, 9, 2, tzinfo=UTC), turn_months=("2026-10",)),
            User("s2", datetime(2026, 9, 9, tzinfo=UTC), turn_months=("2026-10",)),
        ]
    )
    result = await run(store)
    rows = {row.month: row for row in result.cohorts}

    assert rows["2026-08"].size == 2
    assert rows["2026-08"].returns == [0.5, 0.5, None]
    assert rows["2026-09"].returns == [1.0, None, None]
    assert rows["2026-10"].returns == [None, None, None]
    assert rows["2026-06"].size == 0
    assert result.next_month_return.current == 1.0
    assert result.next_month_return.previous == 0.5


@pytest.mark.asyncio
async def test_team_scope_needs_an_event_in_the_selected_teams() -> None:
    store = ScanStore(
        [
            User("in", oct_(2), current=3, months=("2026-10",)),
            User("out", oct_(2), current=0),
        ]
    )
    result = await run(store, team_ids=("a", "b"))

    assert result.new_users.current == 1
    assert result.cohorts[-1].size == 1
    teams = eq("dims.team_id", "a", "b")
    (scan,) = [q for q in store.queries if groups(q) == ("dims.user_id",)]
    assert teams not in filters(scan.where)  # the team scopes periods, not users
    counts = [a.where for a in scan.select if a.op == "count"]
    assert all(w is not None and teams in filters(w) for w in counts)
    (months,) = [q for q in store.queries if len(q.group_by) == 2]
    assert teams in filters(months.where)


@pytest.mark.asyncio
async def test_query_shape() -> None:
    store = ScanStore([])
    await run(store, tz="Europe/Paris")
    (scan,) = [q for q in store.queries if groups(q) == ("dims.user_id",)]
    assert eq("dims.actor_type", "human") in filters(scan.where)
    window = next(f for f in filters(scan.where) if f.is_range)
    # Five cohort months back from October: the window opens on 1 June in Paris.
    assert window.gte == datetime(2026, 6, 1, tzinfo=PARIS)
    (months,) = [q for q in store.queries if len(q.group_by) == 2]
    assert months.group_by[1].bucket == TimeBucket(unit="month", tz="Europe/Paris")


@pytest.mark.asyncio
async def test_arrival_month_follows_the_time_zone() -> None:
    late_september_utc = datetime(2026, 9, 30, 22, 30, tzinfo=UTC)
    store = ScanStore([User("u1", late_september_utc)])
    paris = {
        row.month: row.size for row in (await run(store, tz="Europe/Paris")).cohorts
    }
    utc = {row.month: row.size for row in (await run(store)).cohorts}
    assert paris["2026-10"] == 1 and paris["2026-09"] == 0
    assert utc["2026-09"] == 1 and utc["2026-10"] == 0
