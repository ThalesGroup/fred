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

"""Guards for the home-dashboard "your activity" presets (#2298).

Same contract as the `user_token_usage_*` presets: these are personal metrics,
so each must be `self_scoped` (the router's authorization chokepoint then skips
OpenFGA — see `test_kpi_scope.py`) and must NOT be `team_scopable` (a
personal-activity preset that accepted a `team_id` would leak past the "my own
data" boundary). Also pins the delta contract: value = count in the window,
delta = count(window) - count(previous equal window), so a scripted
store answer yields a predictable scalar+delta the frontend can turn
into its ▲/▼ chip.
"""

from __future__ import annotations

from typing import Any, cast

import pytest
from _kpi_test_doubles import SINCE, UNTIL, USER, QueryStore
from control_plane_backend.kpi.presets.user_activity import (
    USER_AGENTS_USED_TOTAL_PRESET,
    USER_MESSAGES_TOTAL_PRESET,
    USER_SESSIONS_TOTAL_PRESET,
    query_user_agents_used_total,
    query_user_messages_total,
    query_user_sessions_total,
)
from fastapi import Request
from fred_core.kpi.base_kpi_store import BaseKPIStore
from fred_core.kpi.kpi_reader_structures import KPIAgg, KPIQuery, KPIRow, eq

_PRESETS = [
    USER_SESSIONS_TOTAL_PRESET,
    USER_MESSAGES_TOTAL_PRESET,
    USER_AGENTS_USED_TOTAL_PRESET,
]


def test_user_activity_presets_are_self_scoped() -> None:
    for preset in _PRESETS:
        assert preset.self_scoped is True, preset.name


def test_user_activity_presets_are_not_team_scopable() -> None:
    for preset in _PRESETS:
        assert preset.team_scopable is False, preset.name


def test_user_activity_preset_names_are_stable() -> None:
    # These names are the public route path (/kpi/presets/<name>) and the
    # generated frontend hook — renaming one silently breaks the home page.
    assert {p.name for p in _PRESETS} == {
        "user_sessions_total",
        "user_messages_total",
        "user_agents_used_total",
    }


def _window_counts(current: int, previous: int) -> QueryStore:
    """Answers `current` for the requested window, `previous` for the one before;
    the two run concurrently, so the answer depends on the query, not the order."""

    def answer(q: KPIQuery) -> list[KPIRow]:
        n = current if q.where.all[0].gte == SINCE else previous
        return [KPIRow(count=n, values={"agents": n})]

    return QueryStore(answer)


async def _run(handler: Any, store: QueryStore) -> Any:
    return await handler(
        cast(BaseKPIStore, store),
        user=USER,
        since=SINCE,
        until=UNTIL,
        request=cast(Request, None),
    )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "handler", [query_user_sessions_total, query_user_messages_total]
)
async def test_count_presets_return_value_and_absolute_delta(handler: Any) -> None:
    store = _window_counts(12, 5)
    result = await _run(handler, store)
    assert (result.value, result.delta) == (12, 7)

    # The previous window is the equal-length span ending at `since`.
    windows = sorted((q.where.all[0].gte, q.where.all[0].lte) for q in store.queries)
    assert windows == [(SINCE - (UNTIL - SINCE), SINCE), (SINCE, UNTIL)]
    for q in store.queries:
        assert eq("dims.user_id", USER.uid) in q.where.all
        assert q.select == []


@pytest.mark.asyncio
async def test_agents_used_preset_counts_distinct_agent_names() -> None:
    store = _window_counts(9, 4)
    result = await _run(query_user_agents_used_total, store)
    assert (result.value, result.delta) == (9, 5)
    assert store.queries[0].select == [
        KPIAgg(alias="agents", op="distinct", field="dims.agent_instance_name")
    ]
