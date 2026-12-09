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

"""`sessions_over_time` reads through the neutral KPI query and fills empty buckets."""

from __future__ import annotations

from datetime import datetime, timezone
from threading import get_ident
from typing import Any, cast

import pytest
from control_plane_backend.kpi.presets.sessions_over_time import (
    query_sessions_over_time,
)
from fastapi import Request
from fred_core import KeycloakUser
from fred_core.common import TeamId
from fred_core.kpi.base_kpi_store import BaseKPIStore
from fred_core.kpi.kpi_reader_structures import KPIQuery, KPIQueryResult, KPIRow

USER = KeycloakUser(uid="alice", username="alice", roles=[], email=None)
SINCE = datetime(2026, 10, 1, tzinfo=timezone.utc)
UNTIL = datetime(2026, 10, 5, tzinfo=timezone.utc)  # > 3 days: daily buckets


class _Store:
    def __init__(self, rows: list[KPIRow]) -> None:
        self.rows = rows
        self.queries: list[KPIQuery] = []
        self.loop_thread = get_ident()

    def query(self, q: KPIQuery) -> KPIQueryResult:
        assert get_ident() != self.loop_thread  # kept off the event loop
        self.queries.append(q)
        return KPIQueryResult(rows=self.rows)


async def _run(store: _Store, **kwargs: Any):
    return await query_sessions_over_time(
        cast(BaseKPIStore, store),
        user=USER,
        since=SINCE,
        until=UNTIL,
        request=cast(Request, None),
        **kwargs,
    )


@pytest.mark.asyncio
async def test_counts_per_day_with_empty_days_filled() -> None:
    store = _Store(
        [
            KPIRow(key={"@timestamp": SINCE}, count=3),
            KPIRow(
                key={"@timestamp": datetime(2026, 10, 3, tzinfo=timezone.utc)}, count=1
            ),
        ]
    )

    response = await _run(store)

    assert response.interval == "1d"
    assert [(p.date, p.value) for p in response.rows] == [
        ("2026-10-01", 3),
        ("2026-10-02", 0),
        ("2026-10-03", 1),
        ("2026-10-04", 0),
        ("2026-10-05", 0),
    ]
    q = store.queries[0]
    assert q.group_by[0].bucket is not None and q.group_by[0].bucket.unit == "day"
    range_, metric = q.where.all
    assert (range_.gte, range_.lte, range_.lt) == (SINCE, UNTIL, None)
    assert metric.values == ["session.created_total"]


@pytest.mark.asyncio
async def test_team_scope_becomes_a_team_filter() -> None:
    store = _Store([])

    await _run(store, team_ids=(TeamId("t1"), TeamId("t2")))

    team = store.queries[0].where.all[-1]
    assert (team.field, team.values) == ("dims.team_id", ["t1", "t2"])


@pytest.mark.asyncio
async def test_platform_scope_adds_no_team_filter() -> None:
    store = _Store([])

    await _run(store)

    assert [f.field for f in store.queries[0].where.all] == [
        "@timestamp",
        "metric.name",
    ]
