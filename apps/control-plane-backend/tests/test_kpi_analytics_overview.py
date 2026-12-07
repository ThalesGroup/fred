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

from typing import Any, cast

import pytest
from _kpi_test_doubles import (
    PREVIOUS_SINCE,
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
from control_plane_backend.kpi.presets.analytics_overview import (
    ANALYTICS_OVERVIEW_PRESET,
    VOLUMES,
    query_analytics_overview,
)
from fred_core.common import TeamId
from fred_core.kpi.kpi_reader_structures import KPIRow
from fred_core.kpi.model_impact_factors import ModelImpactFactors


@pytest.fixture
def priced(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        "fred_core.kpi.model_impact_factors.load_model_impact_factors",
        lambda: {
            "m": ModelImpactFactors(cost_per_1k_input_tokens=1.12),
            "default": ModelImpactFactors(),
        },
    )
    monkeypatch.setattr(
        "fred_core.kpi.model_impact_factors.load_usd_per_eur", lambda: 1.12
    )


def _period(*, users: float, messages: int, cost_input_k: float) -> Shape:
    volumes = {
        "visitors": users * 2,
        "active_users": users,
        "active_teams": 3,
        "conversations": 7,
        "messages": messages,
    }
    tokens = {"input": cost_input_k * 1000, "output": 0, "cached": 0}
    return {
        (): [KPIRow(count=messages, values=volumes)],
        ("dims.model_name",): [
            KPIRow(key={"dims.model_name": "m"}, count=1, values=tokens)
        ],
    }


async def _run(store: FakeKpiStore, **kwargs: Any):
    return await query_analytics_overview(
        cast(Any, store),
        user=USER,
        since=SINCE,
        until=UNTIL,
        request=cast(Any, None),
        **kwargs,
    )


@pytest.mark.asyncio
async def test_overview_reads_both_periods(priced: None) -> None:
    store = by_period(
        _period(users=10, messages=40, cost_input_k=20),
        _period(users=5, messages=10, cost_input_k=5),
    )
    result = await _run(store)

    # Volumes and tokens, each over the period and the previous one.
    assert (
        sorted(period(q) for q in store.queries) == ["current"] * 2 + ["previous"] * 2
    )
    ranges = {
        (f.gte, f.lt) for q in store.queries for f in filters(q.where) if f.is_range
    }
    assert ranges == {(SINCE, UNTIL), (PREVIOUS_SINCE, SINCE)}
    assert any(q.select == VOLUMES for q in store.queries)
    assert result.active_users.current == 10 and result.active_users.previous == 5
    assert result.visitors.current == 20
    assert result.messages.current == 40 and result.conversations.current == 7
    assert result.active_teams.current == 3
    # 20k input tokens at 1.12 USD per 1k = 22.40 USD = 20 EUR.
    assert result.cost_eur.current == pytest.approx(20)
    assert result.cost_eur_per_active_user.current == pytest.approx(2)
    assert result.previous_since == PREVIOUS_SINCE


@pytest.mark.asyncio
async def test_overview_filters_selected_teams() -> None:
    store = FakeKpiStore()
    result = await _run(store, team_ids=(TeamId("a"), TeamId("b")))
    assert all(TEAMS in filters(q.where) for q in store.queries)
    assert ANALYTICS_OVERVIEW_PRESET.team_scopable
    assert result.active_users.current == 0


@pytest.mark.asyncio
async def test_overview_per_user_cost_is_null_without_active_users(
    priced: None,
) -> None:
    store = by_period(
        _period(users=0, messages=0, cost_input_k=1),
        _period(users=0, messages=0, cost_input_k=0),
    )
    result = await _run(store)
    assert result.cost_eur_per_active_user.current is None
