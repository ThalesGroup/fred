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

from types import SimpleNamespace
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
    groups,
)
from control_plane_backend.kpi.presets import (
    analytics_agents,
    analytics_platform_counts,
)
from control_plane_backend.kpi.presets.analytics_agents import query_analytics_agents
from fred_core.common import TeamId
from fred_core.kpi.kpi_reader_structures import KPIOrder, KPIRow, eq, exists, none_of


def _instance(team: str, *capabilities: str) -> Any:
    return SimpleNamespace(
        team_id=team, tuning=SimpleNamespace(selected_capability_ids=list(capabilities))
    )


class _Instances:
    def __init__(self) -> None:
        self.rows = [
            _instance("a", "web_research", "document_access"),
            _instance("a", "web_research", "web_research"),
            _instance("b", "document_access"),
            _instance("c", "spreadsheet"),
        ]
        self.calls: list[str] = []
        self.web_research = True

    async def list_all(self) -> list[Any]:
        self.calls.append("all")
        return self.rows

    async def list_by_team(self, team_id: str) -> list[Any]:
        self.calls.append(team_id)
        return [r for r in self.rows if r.team_id == team_id]

    async def count_published_created(
        self,
        windows: list[Any],
        team_ids: list[str],
        *,
        created_by: Any = None,
        excluded: Any = (),
    ) -> list[int]:
        self.published_args = (windows, team_ids)
        self.created_by = created_by
        return [3, 1]


@pytest.fixture
def instances(monkeypatch: pytest.MonkeyPatch) -> _Instances:
    store = _Instances()
    container = SimpleNamespace(get_agent_instance_store=lambda: store)
    for module in (analytics_agents, analytics_platform_counts):
        monkeypatch.setattr(module, "get_application_container", lambda _r: container)

    async def _names(_request: Any, team_ids: list[str]) -> dict[str, str]:
        return {t: f"Team {t}" for t in team_ids}

    monkeypatch.setattr(analytics_agents, "resolve_team_names", _names)
    store.web_research = True

    async def _web(_request: Any) -> bool:
        return store.web_research

    monkeypatch.setattr(analytics_agents, "web_research_enabled", _web)
    return store


_TOP = KPIRow(
    key={"dims.agent_instance_id": "agent-1"},
    count=40,
    values={"users": 12, "conversations": 9, "name": "Helper", "team": "a"},
)
_USAGE = [
    KPIRow(
        key={"dims.capability_id": "document_access"},
        count=10,
        values={"agents": 1, "users": 3, "failed": 1},
    ),
    KPIRow(
        key={"dims.capability_id": "retired_cap"},
        count=4,
        values={"agents": 1, "users": 1, "failed": 0},
    ),
]


def _period(agents: float, usage: list[KPIRow] | None = None) -> Shape:
    activity = {
        "agents_used": agents,
        "agents_created": 2,
        "documents_added": 30,
        "teams_feeding_corpus": 4,
        "corpus_searches": 99,
    }
    return {
        (): [KPIRow(count=0, values=activity)],
        ("dims.agent_instance_id",): [_TOP],
        ("dims.capability_id",): usage or [],
    }


async def _run(store: FakeKpiStore, **kwargs: Any):
    return await query_analytics_agents(
        cast(Any, store),
        user=USER,
        since=SINCE,
        until=UNTIL,
        request=cast(Any, None),
        **kwargs,
    )


@pytest.mark.asyncio
async def test_platform_scope(instances: _Instances) -> None:
    store = by_period(_period(8), _period(6))
    result = await _run(store)

    (top,) = [q for q in store.queries if groups(q) == ("dims.agent_instance_id",)]
    assert top.order_by == [KPIOrder(by="conversations"), KPIOrder(by="users")]
    assert result.agents_used.current == 8 and result.agents_used.previous == 6
    assert result.agents_created.current == 2
    assert result.agents_created_published.model_dump() == {
        "current": 3,
        "previous": 1,
    }
    assert instances.published_args == (
        [(SINCE, UNTIL), (PREVIOUS_SINCE, SINCE)],
        [],
    )
    assert result.documents_added.current == 30
    assert result.teams_feeding_corpus.current == 4
    assert result.corpus_searches is not None and result.corpus_searches.current == 99
    [agent] = result.top_agents
    assert (agent.label, agent.users, agent.conversations, agent.messages) == (
        "Helper - Team a",
        12,
        9,
        40,
    )
    # An agent selecting a capability twice counts once.
    assert [(c.capability_id, c.agents_equipped) for c in result.capabilities] == [
        ("document_access", 2),
        ("web_research", 2),
        ("spreadsheet", 1),
    ]
    assert instances.calls == ["all"]


@pytest.mark.asyncio
async def test_team_scope_drops_corpus_searches(instances: _Instances) -> None:
    store = by_period(_period(1), _period(1))
    result = await _run(store, team_ids=(TeamId("a"), TeamId("b")))

    assert all(TEAMS in filters(q.where) for q in store.queries)
    aliases = {a.alias for q in store.queries for a in q.select}
    assert "corpus_searches" not in aliases
    assert result.corpus_searches is None
    assert instances.published_args[1] == ["a", "b"]
    assert instances.calls == ["all"]
    assert {c.capability_id for c in result.capabilities} == {
        "web_research",
        "document_access",
    }


@pytest.mark.asyncio
async def test_capability_usage_joins_tool_calls_with_equipped_agents(
    instances: _Instances,
) -> None:
    store = by_period(_period(1, _USAGE), _period(1))
    result = await _run(store, team_ids=(TeamId("a"), TeamId("b")))

    rows = {c.capability_id: c for c in result.capabilities}
    doc = rows["document_access"]
    assert (doc.agents_equipped, doc.agents_used, doc.calls, doc.users) == (2, 1, 10, 3)
    assert doc.failed_calls == 1
    # Equipped but never called: zero usage. Called but equipped nowhere: still listed.
    assert rows["web_research"].calls == 0 and rows["web_research"].agents_equipped == 2
    assert rows["retired_cap"].agents_equipped == 0 and rows["retired_cap"].calls == 4
    assert [c.capability_id for c in result.capabilities][-1] == "retired_cap"

    (usage,) = [q for q in store.queries if groups(q) == ("dims.capability_id",)]
    where = list(filters(usage.where))
    assert eq("metric.name", "agent.tool_latency_ms") in where
    assert exists("dims.capability_id") in where
    assert TEAMS in where
    assert none_of(eq("dims.status", "awaiting_human")) in where


@pytest.mark.asyncio
async def test_web_research_row_is_dropped_when_the_capability_is_disabled(
    instances: _Instances,
) -> None:
    instances.web_research = False
    store = by_period(_period(1), _period(1))
    result = await _run(store)

    assert "web_research" not in {c.capability_id for c in result.capabilities}
    assert {c.capability_id for c in result.capabilities} == {
        "document_access",
        "spreadsheet",
    }
