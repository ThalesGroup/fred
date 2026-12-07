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

import asyncio
from collections import defaultdict
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any

from fred_core.kpi.base_kpi_store import BaseKPIStore
from fred_core.kpi.kpi_reader_structures import (
    GroupKey,
    KeyValue,
    KPIAgg,
    KPIFilter,
    KPIQuery,
    KPIQueryResult,
    KPIRow,
    all_of,
    any_of,
    eq,
    exists,
)
from fred_core.kpi.model_impact_factors import estimate_green_cost, usd_to_eur
from pydantic import AwareDatetime, BaseModel

# Token-usage presets sum both metrics (same `quantities.*_tokens` names);
# turn, conversation and latency presets read `agent.turn_completed` only.
TURN_COMPLETED_METRIC = "agent.turn_completed"
CREATION_ASSISTANT_METRIC = "agent.creation_assistant_completed"
# Creation assistant events are emitted for every outcome; only those the
# provider answered carry tokens, so the others never open an empty bucket.
CREATION_ASSISTANT_ANSWERED_FILTER: dict[str, Any] = {
    "bool": {
        "filter": [
            {"term": {"metric.name": CREATION_ASSISTANT_METRIC}},
            {"exists": {"field": "quantities.input_tokens"}},
        ]
    }
}
TOKEN_USAGE_FILTER: dict[str, Any] = {
    "bool": {
        "should": [
            {"term": {"metric.name": TURN_COMPLETED_METRIC}},
            CREATION_ASSISTANT_ANSWERED_FILTER,
        ],
        "minimum_should_match": 1,
    }
}
# By-agent bucket of creation assistant calls, which have no agent; translated in the UI.
CREATION_ASSISTANT_LABEL = "__creation_assistant__"
BY_AGENT_SCOPE_FILTER: dict[str, Any] = {
    "bool": {
        "should": [
            {"exists": {"field": "dims.agent_instance_name"}},
            {"term": {"metric.name": CREATION_ASSISTANT_METRIC}},
        ],
        "minimum_should_match": 1,
    }
}


def team_filter(team_ids: Sequence[str]) -> list[dict[str, Any]]:
    """The `bool.filter` clause for a team scope; empty for the whole platform."""
    if not team_ids:
        return []
    return [{"terms": {"dims.team_id": [str(t) for t in team_ids]}}]


def user_filter(user_ids: Sequence[str] | None) -> list[dict[str, Any]]:
    """The `bool.filter` clause of a user filter; None = no filter, empty = nobody."""
    if user_ids is None:
        return []
    return [{"terms": {"dims.user_id": list(user_ids)}}]


def scope_filter(
    team_ids: Sequence[str], user_ids: Sequence[str] | None = None
) -> list[dict[str, Any]]:
    """Team and user clauses of a KPI query, in one call so neither is forgotten."""
    return [*team_filter(team_ids), *user_filter(user_ids)]


TURNS = eq("metric.name", TURN_COMPLETED_METRIC)
# Turns and the creation assistant calls the provider answered: the events
# carrying tokens.
TOKEN_USAGE = any_of(
    TURNS,
    all_of(
        eq("metric.name", CREATION_ASSISTANT_METRIC), exists("quantities.input_tokens")
    ),
)
# Events attributable to an agent; the creation assistant counts as one.
BY_AGENT_SCOPE = any_of(
    exists("dims.agent_instance_name"), eq("metric.name", CREATION_ASSISTANT_METRIC)
)
UNMODELED = "__unmodeled__"  # the model group of events without `model_name`
BY_MODEL = GroupKey(field="dims.model_name", missing=UNMODELED)
TOKEN_SUMS = [
    KPIAgg(alias="input", op="sum", field="quantities.input_tokens"),
    KPIAgg(alias="output", op="sum", field="quantities.output_tokens"),
]


@dataclass
class TokenUsage:
    """Tokens and their estimated footprint; estimates, not billing-grade."""

    tokens: float = 0.0
    co2e_grams: float = 0.0
    kwh: float = 0.0
    cost_usd: float = 0.0

    @property
    def cost_eur(self) -> float:
        return usd_to_eur(self.cost_usd)


def token_usage_by(rows: Sequence[KPIRow], key: str) -> dict[KeyValue, TokenUsage]:
    """`TOKEN_SUMS` rows grouped by `key` and `BY_MODEL`, summed per `key`; each
    model's tokens priced with that model's factors."""
    usage: dict[KeyValue, TokenUsage] = defaultdict(TokenUsage)
    for row in rows:
        model = row.text(BY_MODEL.name)
        input_tokens, output_tokens = row.number("input"), row.number("output")
        estimate = estimate_green_cost(
            None if model == UNMODELED else model,
            input_tokens=input_tokens,
            output_tokens=output_tokens,
        )
        total = usage[row.key[key]]
        total.tokens += input_tokens + output_tokens
        total.co2e_grams += estimate.co2e_grams
        total.kwh += estimate.kwh
        total.cost_usd += estimate.cost_usd
    return usage


def top_label_values(
    usage: dict[KeyValue, TokenUsage], n: int
) -> list[LabelValuePoint]:
    """The `n` largest token users, as label/value rows with their footprint."""
    ranked = sorted(usage.items(), key=lambda item: item[1].tokens, reverse=True)
    return [
        LabelValuePoint(
            label=str(label),
            value=int(total.tokens),
            co2e_grams=total.co2e_grams,
            kwh=total.kwh,
            cost_eur=total.cost_eur,
        )
        for label, total in ranked[:n]
    ]


def scope_where(
    team_ids: Sequence[str], user_ids: Sequence[str] | None = None
) -> list[KPIFilter]:
    """Team and user conditions of a KPI read: no teams = the whole platform,
    `user_ids=None` = no user filter, an empty `user_ids` = nobody."""
    where = [eq("dims.team_id", *map(str, team_ids))] if team_ids else []
    if user_ids is not None:
        where.append(eq("dims.user_id", *user_ids))
    return where


async def read(store: BaseKPIStore, query: KPIQuery) -> KPIQueryResult:
    """Store reads block: keep them off the event loop."""
    return await asyncio.to_thread(store.query, query)


class TimeSeriesPoint(BaseModel):
    date: str  # display-formatted label produced by strftime (e.g. "Jan 15")
    value: float
    # Populated only by the token-usage presets (KPI-ANALYTICS-RFC.md §2.7) —
    # every other preset leaves these None. Estimates, not billing-grade.
    co2e_grams: float | None = None
    kwh: float | None = None
    cost_eur: float | None = None


class TimeSeriesResponse(BaseModel):
    rows: list[TimeSeriesPoint]
    since: AwareDatetime
    until: AwareDatetime
    interval: str


class ScalarResponse(BaseModel):
    """Single integer metric for the requested time range."""

    value: int
    since: AwareDatetime
    until: AwareDatetime


class CreationAssistantUsageResponse(BaseModel):
    """Creation assistant token consumption and call count for the time range."""

    total_tokens: int
    input_tokens: int
    output_tokens: int
    drafts: int
    since: AwareDatetime
    until: AwareDatetime


class ScalarWithDeltaResponse(BaseModel):
    """Current scalar value plus net change over the requested time range.

    When `unavailable` is True, value and delta are absent: historical data
    cannot be reconstructed (e.g. KPI instrumentation was not yet deployed
    before `until`).
    """

    value: int | None = None
    delta: int | None = None
    unavailable: bool = False
    since: AwareDatetime
    until: AwareDatetime


class LabelValuePoint(BaseModel):
    label: str
    value: int
    # Populated only by the token-usage presets (KPI-ANALYTICS-RFC.md §2.7) —
    # every other preset leaves these None. Estimates, not billing-grade.
    co2e_grams: float | None = None
    kwh: float | None = None
    cost_eur: float | None = None


class LabelValueResponse(BaseModel):
    rows: list[LabelValuePoint]
    since: AwareDatetime
    until: AwareDatetime


class SkillUsageRow(BaseModel):
    skill_name: str
    user_count: int
    model_count: int
    total: int


class SkillUsageResponse(BaseModel):
    rows: list[SkillUsageRow]
    since: AwareDatetime
    until: AwareDatetime
    truncated: bool = False


class TeamStorageRow(BaseModel):
    team_id: str
    label: str
    used_bytes: int
    # None only when neither a per-team override nor a platform default is
    # configured — an unlimited team, not a data gap.
    quota_bytes: int | None = None


class TeamStorageResponse(BaseModel):
    """Current resource-storage usage vs. quota, per team (a state gauge, not
    a time-bucketed metric — `since`/`until` are echoed for API consistency
    with every other preset, not used to filter this query)."""

    rows: list[TeamStorageRow]
    since: AwareDatetime
    until: AwareDatetime
