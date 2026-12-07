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

"""Fake KPI stores and helpers for the KPI preset tests."""

from __future__ import annotations

from collections.abc import Callable, Iterator
from datetime import datetime, timezone
from typing import Any

from control_plane_backend.kpi.presets import (
    analytics_adoption,
    analytics_agents,
    analytics_quality_cost,
    analytics_teams,
    web_research_summary,
)
from control_plane_backend.kpi.presets.analytics_common import PeriodValue
from fred_core import KeycloakUser
from fred_core.kpi.kpi_reader_structures import (
    KPIFilter,
    KPIQuery,
    KPIQueryResult,
    KPIRow,
    eq,
)

SINCE = datetime(2026, 10, 1, tzinfo=timezone.utc)
UNTIL = datetime(2026, 10, 8, tzinfo=timezone.utc)
PREVIOUS_SINCE = datetime(2026, 9, 24, tzinfo=timezone.utc)
USER = KeycloakUser(uid="alice", username="alice", roles=[], email=None)
TEAM_TERMS = {"terms": {"dims.team_id": ["a", "b"]}}
TEAMS = eq("dims.team_id", "a", "b")
Shape = dict[tuple[str, ...], list[KPIRow]]


class QueryStore:
    """A store answering the neutral contract: records each query and answers it
    with `answer(query)`, or always the same rows."""

    def __init__(self, answer: Callable[[KPIQuery], list[KPIRow]] | list[KPIRow]):
        self.queries: list[KPIQuery] = []
        self._answer = answer

    def query(self, q: KPIQuery) -> KPIQueryResult:
        self.queries.append(q)
        rows = self._answer(q) if callable(self._answer) else self._answer
        return KPIQueryResult(rows=rows)


def filters(f: KPIFilter) -> Iterator[KPIFilter]:
    """`f` and every filter nested in it."""
    yield f
    for child in (*f.all, *f.any, *f.none):
        yield from filters(child)


def period(q: KPIQuery) -> str:
    """The period a `read_periods` query covers, by its first time range."""
    first = next(f for f in filters(q.where) if f.is_range)
    return "current" if first.gte == SINCE else "previous"


def groups(q: KPIQuery) -> tuple[str, ...]:
    return tuple(g.name for g in q.group_by)


def by_period(current: Shape, previous: Shape | None = None) -> FakeKpiStore:
    """Answers each period's queries by their group keys; nothing when unlisted."""

    def answer(q: KPIQuery) -> list[KPIRow]:
        shapes = current if period(q) == "current" else previous or {}
        return shapes.get(groups(q), [])

    return FakeKpiStore(answer)


class FakeKpiStore(QueryStore):
    """Answers neutral queries like `QueryStore`, and records every OpenSearch
    body, answered by its top-level agg name (right when a preset runs its
    searches concurrently); else `{}`."""

    index = "kpi"

    def __init__(
        self,
        answer: Callable[[KPIQuery], list[KPIRow]] | list[KPIRow] | None = None,
        **responses: dict[str, Any],
    ) -> None:
        super().__init__(answer if answer is not None else [])
        self.bodies: list[dict[str, Any]] = []
        self._responses = responses
        self.client = self

    def search(self, *, index: str, body: dict[str, Any]) -> dict[str, Any]:
        del index
        self.bodies.append(body)
        return self._responses.get(next(iter(body.get("aggs", {})), ""), {})

    def body(self, agg: str = "periods") -> dict[str, Any]:
        return next(b for b in self.bodies if agg in b.get("aggs", {}))

    def filters(self, agg: str = "periods") -> list[dict[str, Any]]:
        return self.body(agg)["query"]["bool"]["filter"]


def periods(current: dict[str, Any], previous: dict[str, Any]) -> dict[str, Any]:
    """A response of a two-period body."""
    return {
        "aggregations": {
            "periods": {"buckets": {"current": current, "previous": previous}}
        }
    }


def value(v: float) -> dict[str, Any]:
    return {"value": v}


def model(
    name: str, input_tokens: float, output_tokens: float, **extra: Any
) -> dict[str, Any]:
    return {
        "key": name,
        "input": value(input_tokens),
        "output": value(output_tokens),
        "cached": value(0),
        **extra,
    }


def stub_side_reads(monkeypatch: Any) -> None:
    """Section presets' reads outside OpenSearch, answered empty."""

    async def _people(*args: Any) -> int:
        return 0

    async def _names(_request: Any, team_ids: list[str]) -> dict[str, str]:
        return {}

    async def _labels(*args: Any) -> dict[str, str]:
        return {}

    async def _equipped(*args: Any) -> list[Any]:
        return []

    async def _published(*args: Any) -> PeriodValue:
        return PeriodValue(current=0, previous=0)

    async def _enabled(_request: Any) -> bool:
        return True

    monkeypatch.setattr(analytics_adoption, "people_with_access", _people)
    monkeypatch.setattr(analytics_teams, "resolve_team_names", _names)
    monkeypatch.setattr(analytics_quality_cost, "agent_labels", _labels)
    monkeypatch.setattr(analytics_agents, "agent_labels", _labels)
    monkeypatch.setattr(analytics_agents, "equipped_capabilities", _equipped)
    monkeypatch.setattr(analytics_agents, "agents_created_published", _published)
    monkeypatch.setattr(analytics_agents, "web_research_enabled", _enabled)
    monkeypatch.setattr(web_research_summary, "web_research_enabled", _enabled)
