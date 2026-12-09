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

"""Presets rebuilt from agent lifecycle events: `agents_total` and the prompt
length distribution."""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any, cast

import pytest
from _kpi_test_doubles import SINCE, TEAMS, UNTIL, USER, FakeKpiStore, filters
from control_plane_backend.kpi.presets import agents_total
from control_plane_backend.kpi.presets.agent_prompt_length_distribution import (
    OVERFLOW_LABEL,
    query_agent_prompt_length_distribution,
)
from fred_core.common import TeamId
from fred_core.kpi.kpi_reader_structures import KPIFilter, KPIQuery, KPIRow


def _range(q: KPIQuery) -> KPIFilter:
    return next(f for f in filters(q.where) if f.is_range)


@pytest.fixture
def agents(monkeypatch: pytest.MonkeyPatch) -> None:
    store = SimpleNamespace()

    async def _count_all() -> int:
        return 10

    async def _by_team(team_id: str) -> list[Any]:
        return [object()] * 2

    store.count_all = _count_all
    store.list_by_team = _by_team
    container = SimpleNamespace(get_agent_instance_store=lambda: store)
    monkeypatch.setattr(
        agents_total, "get_application_container", lambda _request: container
    )


def _lifecycle(q: KPIQuery) -> list[KPIRow]:
    """Before the period: 1 created; in it: 4 created, 1 deleted; after: 2 created."""
    window = _range(q)
    if window.gte is None:
        counts = {"created": 1, "deleted": 0}
    elif window.gte == SINCE:
        counts = {"created": 4, "deleted": 1}
    else:
        counts = {"created": 2, "deleted": 0}
    return [KPIRow(count=sum(counts.values()), values=dict(counts))]


@pytest.mark.asyncio
async def test_agents_total_rebuilds_the_count_at_the_period_end(agents: None) -> None:
    store = FakeKpiStore(_lifecycle)
    result = await agents_total.query_agents_total(
        cast(Any, store),
        user=USER,
        since=SINCE,
        until=UNTIL,
        request=cast(Any, None),
        team_ids=(TeamId("a"), TeamId("b")),
    )
    # Two agents in each team today, two created since the period end.
    assert (result.value, result.delta, result.unavailable) == (2, 3, False)
    assert all(TEAMS in filters(q.where) for q in store.queries)


@pytest.mark.asyncio
async def test_agents_total_is_unavailable_without_earlier_lifecycle_events(
    agents: None,
) -> None:
    result = await agents_total.query_agents_total(
        cast(Any, FakeKpiStore()),
        user=USER,
        since=SINCE,
        until=UNTIL,
        request=cast(Any, None),
    )
    assert result.unavailable is True and result.value is None


def _agent(agent_id: str, chars: Any = None) -> KPIRow:
    return KPIRow(
        key={"dims.agent_instance_id": agent_id}, count=1, values={"chars": chars}
    )


def _prompts(q: KPIQuery) -> list[KPIRow]:
    metrics = next(f.values for f in filters(q.where) if f.field == "metric.name")
    if metrics == ["agent.deleted_total"]:
        return [_agent("gone")]
    if metrics == ["agent.created_total"]:
        return [_agent(a) for a in ("short", "long", "huge", "gone")]
    alive = next(
        f.values for f in filters(q.where) if f.field == "dims.agent_instance_id"
    )
    chars = {"short": "120", "long": 1700, "huge": 25000, "gone": 10}
    return [_agent(a, chars[a]) for a in alive or []]


@pytest.mark.asyncio
async def test_prompt_lengths_of_agents_alive_in_the_period() -> None:
    store = FakeKpiStore(_prompts)
    result = await query_agent_prompt_length_distribution(
        cast(Any, store), user=USER, since=SINCE, until=UNTIL, request=cast(Any, None)
    )
    rows = {r.label: r.value for r in result.rows}
    # Deleted before the period: left out. Every 500-char slot up to the longest.
    assert rows == {
        "0-500": 1,
        "500-1000": 0,
        "1000-1500": 0,
        "1500-2000": 1,
        OVERFLOW_LABEL: 1,
    }


@pytest.mark.asyncio
async def test_prompt_lengths_are_empty_without_agents() -> None:
    result = await query_agent_prompt_length_distribution(
        cast(Any, FakeKpiStore()),
        user=USER,
        since=SINCE,
        until=UNTIL,
        request=cast(Any, None),
    )
    assert result.rows == []
