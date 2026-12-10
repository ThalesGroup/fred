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

"""`web_research_summary` classification; the KPI store is faked."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from typing import Any, cast

import pytest
from _kpi_test_doubles import TEAMS, QueryStore, filters
from control_plane_backend.capabilities import enablement
from control_plane_backend.kpi.presets import web_research_summary as module
from control_plane_backend.kpi.presets.web_research_summary import (
    WEB_RESEARCH_SUMMARY_PRESET,
    query_web_research_summary,
    web_research_enabled,
)
from fred_core import ORGANIZATION_ID, RebacDisabledResult, RelationType
from fred_core.common import TeamId
from fred_core.kpi.kpi_reader_structures import KPIQuery, KPIRow
from fred_core.security.models import Resource
from fred_core.security.rebac.rebac_engine import RebacReference, Relation

SINCE = datetime(2026, 10, 1, tzinfo=timezone.utc)
UNTIL = SINCE + timedelta(days=7)


def _answer(q: KPIQuery) -> list[KPIRow]:
    summary = {
        "users": 9,
        "p95": 1834.6,
        "billable": 100,
        "usd": 0.5,
        "errors": 12,
        "searches": 100,
        "fetches": 20,
        "reason_unsafe_destination": 4,
        "reason_response_too_large": 1,
        "reason_busy": 3,
        "reason_provider_failed": 4,
    }
    return [
        KPIRow(
            count=120, values={agg.alias: summary.get(agg.alias, 0) for agg in q.select}
        )
    ]


@pytest.fixture
def enabled(monkeypatch: pytest.MonkeyPatch) -> dict[str, bool]:
    state = {"on": True}

    async def _enabled(_request: Any) -> bool:
        return state["on"]

    monkeypatch.setattr(module, "web_research_enabled", _enabled)
    return state


@pytest.mark.asyncio
async def test_summary_splits_blocked_saturated_and_failed_and_scopes_team(
    enabled: dict[str, bool],
) -> None:
    store = QueryStore(_answer)
    result = await query_web_research_summary(
        cast(Any, store),
        user=cast(Any, None),
        since=SINCE,
        until=UNTIL,
        request=cast(Any, None),
        team_ids=(TeamId("team-a"), TeamId("team-b")),
    )
    assert (result.tool_calls, result.searches, result.fetches) == (120, 100, 20)
    assert result.billable_searches == 100
    # 0.5 USD at the shipped rate (1 EUR = 1.12 USD).
    assert result.available is True
    assert result.estimated_cost_eur == pytest.approx(0.4464, abs=1e-4)
    assert (result.blocked, result.saturated, result.failed) == (5, 3, 4)
    assert (result.unique_users, result.p95_ms) == (9, 1835)
    assert [(reason.label, reason.value) for reason in result.by_reason] == [
        ("provider_failed", 4),
        ("unsafe_destination", 4),
        ("busy", 3),
        ("response_too_large", 1),
    ]
    teams = TEAMS.model_copy(update={"values": ["team-a", "team-b"]})
    assert len(store.queries) == 1
    assert teams in filters(store.queries[0].where)
    # Observers see the Technical tab: no admin-only flag is left.
    assert not hasattr(WEB_RESEARCH_SUMMARY_PRESET, "platform_admin_only")


@pytest.mark.asyncio
async def test_summary_is_empty_and_unavailable_when_disabled(
    enabled: dict[str, bool],
) -> None:
    enabled["on"] = False
    store = QueryStore(_answer)
    result = await query_web_research_summary(
        cast(Any, store),
        user=cast(Any, None),
        since=SINCE,
        until=UNTIL,
        request=cast(Any, None),
    )
    assert result.available is False
    assert (result.tool_calls, result.estimated_cost_eur, result.by_reason) == (
        0,
        0.0,
        [],
    )
    assert store.queries == []  # no KPI query at all


def _relation(relation: RelationType, subject: RebacReference) -> Relation:
    return Relation(
        subject=subject,
        relation=relation,
        resource=RebacReference(Resource.CAPABILITY, "web_research"),
    )


ORG = RebacReference(Resource.ORGANIZATION, ORGANIZATION_ID)
TEAM = RebacReference(Resource.TEAM, "team-a")


@pytest.mark.parametrize(
    ("relations", "expected"),
    [
        ([], False),
        ([_relation(RelationType.ORGANIZATION, ORG)], False),
        ([_relation(RelationType.DISABLED, TEAM)], False),
        ([_relation(RelationType.ENABLED, TEAM)], True),
        ([_relation(RelationType.DEFAULT_ON, ORG)], True),
        ([_relation(RelationType.PERSONAL_ON, ORG)], True),
        (RebacDisabledResult(), True),
    ],
)
@pytest.mark.asyncio
async def test_enabled_when_usable_by_a_team_or_personal_spaces(
    monkeypatch: pytest.MonkeyPatch, relations: Any, expected: bool
) -> None:
    async def _cached(_rebac: Any, capability_id: str) -> Any:
        assert capability_id == "web_research"
        return relations

    monkeypatch.setattr(enablement, "get_capability_relations_cached", _cached)
    monkeypatch.setattr(
        module,
        "get_application_container",
        lambda _r: SimpleNamespace(get_rebac_engine=object),
    )
    assert await web_research_enabled(cast(Any, None)) is expected
