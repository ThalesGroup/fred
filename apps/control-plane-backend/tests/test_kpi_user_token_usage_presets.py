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

"""
Regression guard for the §2.4 "Personal presets (Page 3)" gate: the three
`user_token_usage_*` presets must be `self_scoped` (so `resolve_kpi_scope`
skips OpenFGA — see `test_kpi_scope.py`) and never `team_scopable` (a
personal-usage preset accepting a `team_id` would defeat its own "my own
data" contract). Before this fix, none of the three declared `self_scoped`,
so the router's authorization chokepoint required `can_observe_platform` —
403ing any user who wasn't a platform admin/observer out of their own token
usage.
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import cast

import pytest
from _kpi_test_doubles import USER, QueryStore
from control_plane_backend.kpi.presets.common import CREATION_ASSISTANT_LABEL
from control_plane_backend.kpi.presets.user_token_usage_by_agent import (
    USER_TOKEN_USAGE_BY_AGENT_PRESET,
    query_user_token_usage_by_agent,
)
from control_plane_backend.kpi.presets.user_token_usage_by_model import (
    USER_TOKEN_USAGE_BY_MODEL_PRESET,
)
from control_plane_backend.kpi.presets.user_token_usage_over_time import (
    USER_TOKEN_USAGE_OVER_TIME_PRESET,
    query_user_token_usage_over_time,
)
from fastapi import Request
from fred_core.kpi.base_kpi_store import BaseKPIStore
from fred_core.kpi.kpi_reader_structures import KPIRow, eq
from fred_core.kpi.model_impact_factors import ModelImpactFactors

_PRESETS = [
    USER_TOKEN_USAGE_OVER_TIME_PRESET,
    USER_TOKEN_USAGE_BY_AGENT_PRESET,
    USER_TOKEN_USAGE_BY_MODEL_PRESET,
]


def test_user_token_usage_presets_are_self_scoped() -> None:
    for preset in _PRESETS:
        assert preset.self_scoped is True, preset.name


def test_user_token_usage_presets_are_not_team_scopable() -> None:
    for preset in _PRESETS:
        assert preset.team_scopable is False, preset.name


@pytest.mark.asyncio
async def test_personal_token_cost_is_in_euros(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        "fred_core.kpi.model_impact_factors.load_model_impact_factors",
        lambda: {
            "m": ModelImpactFactors(cost_per_1k_input_tokens=1.12),
            "default": ModelImpactFactors(),
        },
    )
    day = datetime(2026, 10, 1, tzinfo=timezone.utc)
    store = QueryStore(
        [
            KPIRow(
                key={"@timestamp": day, "dims.model_name": "m"},
                count=1,
                values={"input": 1000.0, "output": 0.0},
            )
        ]
    )
    result = await query_user_token_usage_over_time(
        cast(BaseKPIStore, store),
        user=USER,
        since=day,
        until=datetime(2026, 10, 2, tzinfo=timezone.utc),
        request=cast(Request, None),
    )
    # 1.12 USD at the default rate of 1.12 USD per euro.
    assert result.rows[0].cost_eur == pytest.approx(1.0)


def _usage(agent: str, model: str, input_tokens: float, output_tokens: float) -> KPIRow:
    return KPIRow(
        key={"dims.agent_instance_name": agent, "dims.model_name": model},
        count=1,
        values={"input": input_tokens, "output": output_tokens},
    )


@pytest.mark.asyncio
async def test_token_usage_by_agent_sums_models_and_ranks_by_tokens() -> None:
    store = QueryStore(
        [
            _usage("A", "m1", 100, 50),
            _usage("A", "__unmodeled__", 10, 0),
            _usage(CREATION_ASSISTANT_LABEL, "m1", 300, 0),
        ]
    )
    result = await query_user_token_usage_by_agent(
        cast(BaseKPIStore, store),
        user=USER,
        since=datetime(2026, 10, 1, tzinfo=timezone.utc),
        until=datetime(2026, 10, 2, tzinfo=timezone.utc),
        request=cast(Request, None),
    )
    assert [(r.label, r.value) for r in result.rows] == [
        (CREATION_ASSISTANT_LABEL, 300),
        ("A", 160),
    ]
    (q,) = store.queries
    assert eq("dims.user_id", USER.uid) in q.where.all
