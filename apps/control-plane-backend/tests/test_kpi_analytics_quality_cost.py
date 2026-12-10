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
    SINCE,
    TEAMS,
    UNTIL,
    USER,
    FakeKpiStore,
    Shape,
    by_period,
    filters,
)
from control_plane_backend.kpi.presets import analytics_agents
from control_plane_backend.kpi.presets.analytics_quality_cost import (
    TURN_ERRORS,
    query_analytics_quality_cost,
)
from control_plane_backend.kpi.presets.common import CREATION_ASSISTANT_LABEL
from fred_core.common import TeamId
from fred_core.kpi.kpi_reader_structures import AggValue, KPIRow
from fred_core.kpi.model_impact_factors import ModelImpactFactors

AGENT, MODEL = "dims.agent_instance_id", "dims.model_name"


@pytest.fixture(autouse=True)
def priced(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        "fred_core.kpi.model_impact_factors.load_model_impact_factors",
        lambda: {
            "big": ModelImpactFactors(
                cost_per_1k_input_tokens=1.12, co2e_grams_per_1k_tokens=1
            ),
            "small": ModelImpactFactors(),
            "default": ModelImpactFactors(),
        },
    )
    monkeypatch.setattr(
        "fred_core.kpi.model_impact_factors.load_usd_per_eur", lambda: 1.12
    )


def _tokens(
    model: str, input_tokens: float, output_tokens: float, **key: str
) -> KPIRow:
    values: dict[str, AggValue] = {
        "input": input_tokens,
        "output": output_tokens,
        "cached": 0,
    }
    return KPIRow(key={MODEL: model, **key}, count=1, values=values)


def _agent(agent_id: str, users: int, name: str | None = None, team: str | None = None):
    return KPIRow(
        key={AGENT: agent_id},
        count=1,
        values={"users": users, "name": name, "team": team},
    )


def _period(errors: int, turns: int, agents: Shape | None = None) -> Shape:
    big, small = _tokens("big", 10_000, 0), _tokens("small", 40_000, 10_000)
    big.values["turns"], small.values["turns"] = 30, 70
    return {
        (): [KPIRow(count=0, values={"errors": errors, "turns": turns, "users": 5})],
        (MODEL,): [big, small],
        **(agents or {}),
    }


_AGENTS: Shape = {
    (AGENT, MODEL): [
        _tokens("small", 900, 100, **{AGENT: "Cheap"}),
        _tokens("big", 1000, 0, **{AGENT: CREATION_ASSISTANT_LABEL}),
    ],
    (AGENT,): [_agent("Cheap", 10), _agent(CREATION_ASSISTANT_LABEL, 0)],
}


@pytest.mark.asyncio
async def test_quality_cost() -> None:
    store = by_period(_period(3, 100, _AGENTS), _period(1, 50))
    result = await query_analytics_quality_cost(
        cast(Any, store), user=USER, since=SINCE, until=UNTIL, request=cast(Any, None)
    )

    assert any(a.where == TURN_ERRORS for q in store.queries for a in q.select)
    assert result.failed_turn_rate.current == pytest.approx(0.03)
    assert result.failed_turn_rate.previous == pytest.approx(0.02)
    assert result.cost_eur.current == pytest.approx(10)
    assert result.cost_eur_per_active_user.current == pytest.approx(2)
    assert (
        result.input_tokens.current == 50_000 and result.output_tokens.current == 10_000
    )
    assert result.co2e_grams.current == pytest.approx(10)
    assert [(m.model, m.message_share) for m in result.models] == [
        ("small", 0.7),
        ("big", 0.3),
    ]
    assert result.models[1].cost_eur == pytest.approx(10)
    # Ranked by cost; no users means no per-user cost.
    assert [a.label for a in result.agents] == [CREATION_ASSISTANT_LABEL, "Cheap"]
    assert result.agents[0].cost_eur_per_user is None
    assert result.agents[1].cost_eur_per_user == 0


@pytest.mark.asyncio
async def test_quality_cost_filters_selected_teams() -> None:
    store = FakeKpiStore()
    result = await query_analytics_quality_cost(
        cast(Any, store),
        user=USER,
        since=SINCE,
        until=UNTIL,
        request=cast(Any, None),
        team_ids=(TeamId("a"), TeamId("b")),
    )
    assert all(TEAMS in filters(q.where) for q in store.queries)
    assert result.failed_turn_rate.current is None and result.models == []


@pytest.mark.asyncio
async def test_agents_sharing_a_name_stay_apart(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def _names(_request: Any, team_ids: list[str]) -> dict[str, str]:
        return {t: f"Team {t}" for t in team_ids}

    monkeypatch.setattr(analytics_agents, "resolve_team_names", _names)
    agents: Shape = {
        (AGENT, MODEL): [
            _tokens("small", 900, 100, **{AGENT: "id-a"}),
            _tokens("small", 900, 100, **{AGENT: "id-b"}),
        ],
        (AGENT,): [
            _agent("id-a", 3, "Assistant", "a"),
            _agent("id-b", 5, "Assistant", "b"),
        ],
    }
    store = by_period(_period(1, 10, agents), _period(1, 10))
    result = await query_analytics_quality_cost(
        cast(Any, store), user=USER, since=SINCE, until=UNTIL, request=cast(Any, None)
    )
    assert sorted((a.label, a.users) for a in result.agents) == [
        ("Assistant - Team a", 3),
        ("Assistant - Team b", 5),
    ]
