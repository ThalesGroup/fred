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

"""Quality and cost tab: failed answers, cost in euros, tokens, footprint, by model and by agent.

An error turn also emits `agent.turn_completed`, so the failure rate divides by turns only.
"""

from __future__ import annotations

import asyncio
from collections.abc import Sequence
from datetime import datetime

from fastapi import Request
from fred_core import KeycloakUser
from fred_core.common import TeamId
from fred_core.kpi.base_kpi_store import BaseKPIStore
from fred_core.kpi.kpi_reader_structures import (
    GroupKey,
    KPIAgg,
    KPIQuery,
    KPIRow,
    all_of,
    any_of,
    eq,
)
from pydantic import AwareDatetime, BaseModel

from control_plane_backend.kpi.counted_days import ALL_DAYS, CountedDays
from control_plane_backend.kpi.presets.analytics_agents import agent_labels
from control_plane_backend.kpi.presets.analytics_common import (
    ANALYTICS_TOKEN_SUMS,
    TURN_ERROR_METRIC,
    PeriodValue,
    Windows,
    both,
    ratio,
    read_periods,
    rows_totals,
    total,
    window,
)
from control_plane_backend.kpi.presets.base import PresetDef
from control_plane_backend.kpi.presets.common import (
    BY_AGENT_SCOPE,
    BY_MODEL,
    CREATION_ASSISTANT_LABEL,
    TOKEN_USAGE,
    TURNS,
    UNMODELED,
    read,
    scope_where,
)
from control_plane_backend.kpi.presets.user_top import AGENT_NAME, AGENT_TEAM

TOP_N = 10
TURN_ERRORS = eq("metric.name", TURN_ERROR_METRIC)
# By id: names are unique per team only. Creation assistant events carry no agent.
BY_AGENT = GroupKey(field="dims.agent_instance_id", missing=CREATION_ASSISTANT_LABEL)
TURN_COUNT = KPIAgg(alias="turns", op="count", where=TURNS)


class AnalyticsModelRow(BaseModel):
    model: str
    message_share: float | None = None
    input_tokens: int
    output_tokens: int
    cost_eur: float
    co2e_grams: float


class AnalyticsAgentCostRow(BaseModel):
    # Agent name, or the creation assistant label translated by the page.
    label: str
    tokens: int
    cost_eur: float
    users: int
    cost_eur_per_user: float | None = None


class AnalyticsQualityCostResponse(BaseModel):
    failed_turn_rate: PeriodValue
    cost_eur: PeriodValue
    cost_eur_per_active_user: PeriodValue
    input_tokens: PeriodValue
    output_tokens: PeriodValue
    cached_input_tokens: PeriodValue
    co2e_grams: PeriodValue
    kwh: PeriodValue
    models: list[AnalyticsModelRow]
    agents: list[AnalyticsAgentCostRow]
    since: AwareDatetime
    until: AwareDatetime
    previous_since: AwareDatetime


def _models(rows: Sequence[KPIRow]) -> list[AnalyticsModelRow]:
    turns = sum(row.number(TURN_COUNT.alias) for row in rows)
    models = []
    for row in rows:
        totals = rows_totals([row])
        model = row.text(BY_MODEL.name)
        models.append(
            AnalyticsModelRow(
                model="" if model == UNMODELED else model or "",
                message_share=row.number(TURN_COUNT.alias) / turns if turns else None,
                input_tokens=int(totals.input_tokens),
                output_tokens=int(totals.output_tokens),
                cost_eur=totals.cost_eur,
                co2e_grams=totals.co2e_grams,
            )
        )
    models.sort(key=lambda r: r.input_tokens + r.output_tokens, reverse=True)
    return models


async def _agents(
    by_model: Sequence[KPIRow],
    agents: Sequence[KPIRow],
    request: Request,
    team_ids: Sequence[str],
) -> list[AnalyticsAgentCostRow]:
    """Every agent priced model by model, the `TOP_N` most expensive kept."""
    labels = await agent_labels(
        [r for r in agents if r.text(BY_AGENT.name) != CREATION_ASSISTANT_LABEL],
        request,
        team_ids,
    )
    priced: dict[str, list[KPIRow]] = {}
    for row in by_model:
        priced.setdefault(row.text(BY_AGENT.name) or "", []).append(row)
    rows = []
    for agent in agents:
        agent_id = agent.text(BY_AGENT.name) or ""
        totals = rows_totals(priced.get(agent_id, []))
        users = int(agent.number("users"))
        rows.append(
            AnalyticsAgentCostRow(
                label=labels.get(agent_id, CREATION_ASSISTANT_LABEL),
                tokens=int(totals.input_tokens + totals.output_tokens),
                cost_eur=totals.cost_eur,
                users=users,
                cost_eur_per_user=totals.cost_eur / users if users else None,
            )
        )
    rows.sort(key=lambda r: (r.cost_eur, r.tokens), reverse=True)
    return rows[:TOP_N]


async def query_analytics_quality_cost(
    store: BaseKPIStore,
    *,
    user: KeycloakUser,
    since: datetime,
    until: datetime,
    request: Request,
    team_ids: Sequence[TeamId] = (),
    user_ids: Sequence[str] | None = None,
    days: CountedDays = ALL_DAYS,
) -> AnalyticsQualityCostResponse:
    # Authorization already resolved by the router (kpi/api.py, KpiScope).
    del user
    windows = Windows.of(since, until, days)
    scope = scope_where(team_ids, user_ids)
    agent_tokens = all_of(
        window(windows, "current"), TOKEN_USAGE, BY_AGENT_SCOPE, *scope
    )
    turns, tokens, agent_models, agents = await asyncio.gather(
        read_periods(
            store,
            windows,
            KPIQuery(
                where=all_of(any_of(TURNS, TURN_ERRORS), *scope),
                select=[
                    KPIAgg(alias="errors", op="count", where=TURN_ERRORS),
                    TURN_COUNT,
                    KPIAgg(
                        alias="users", op="distinct", field="dims.user_id", where=TURNS
                    ),
                ],
            ),
        ),
        read_periods(
            store,
            windows,
            KPIQuery(
                where=all_of(TOKEN_USAGE, *scope),
                group_by=[BY_MODEL],
                select=[*ANALYTICS_TOKEN_SUMS, TURN_COUNT],
            ),
        ),
        read(
            store,
            KPIQuery(
                where=agent_tokens,
                group_by=[BY_AGENT, BY_MODEL],
                select=ANALYTICS_TOKEN_SUMS,
            ),
        ),
        read(
            store,
            KPIQuery(
                where=agent_tokens,
                group_by=[BY_AGENT],
                select=[
                    KPIAgg(alias="users", op="distinct", field="dims.user_id"),
                    AGENT_NAME,
                    AGENT_TEAM,
                ],
            ),
        ),
    )

    def counted(alias: str) -> PeriodValue:
        return both(turns, lambda rows: total(rows).number(alias))

    def totals(field: str) -> PeriodValue:
        return both(tokens, lambda rows: getattr(rows_totals(rows), field))

    cost = totals("cost_eur")
    return AnalyticsQualityCostResponse(
        failed_turn_rate=ratio(counted("errors"), counted("turns")),
        cost_eur=cost,
        cost_eur_per_active_user=ratio(cost, counted("users")),
        input_tokens=totals("input_tokens"),
        output_tokens=totals("output_tokens"),
        cached_input_tokens=totals("cached_input_tokens"),
        co2e_grams=totals("co2e_grams"),
        kwh=totals("kwh"),
        models=_models(tokens[0]),
        agents=await _agents(agent_models.rows, agents.rows, request, team_ids),
        since=since,
        until=until,
        previous_since=windows.previous_since,
    )


ANALYTICS_QUALITY_COST_PRESET = PresetDef(
    name="analytics_quality_cost",
    response_model=AnalyticsQualityCostResponse,
    handler=query_analytics_quality_cost,
    summary="Failed answers, cost in EUR, tokens and footprint, by model and by agent, with the previous period",
    team_scopable=True,
    user_filterable=True,
    day_filterable=True,
)
