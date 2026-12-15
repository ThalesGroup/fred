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

"""Agents and tools tab: agents used and created, top agents, capabilities, corpora.

Capability usage counts tool calls tagged with `dims.capability_id`; calls
recorded before tool KPIs carried it are not attributed.
"""

from __future__ import annotations

import asyncio
from collections import Counter
from collections.abc import Sequence
from datetime import datetime

from fastapi import Request
from fred_core import KeycloakUser
from fred_core.common import TeamId, is_personal_team_id
from fred_core.kpi.base_kpi_store import BaseKPIStore
from fred_core.kpi.kpi_reader_structures import (
    GroupKey,
    KPIAgg,
    KPIOrder,
    KPIQuery,
    KPIRow,
    all_of,
    any_of,
    eq,
    exists,
    none_of,
)
from pydantic import AwareDatetime, BaseModel

from control_plane_backend.app.dependencies import get_application_container
from control_plane_backend.kpi.counted_days import ALL_DAYS, CountedDays
from control_plane_backend.kpi.presets.analytics_common import (
    AGENT_CREATED_METRIC,
    DOCUMENT_CREATED_METRIC,
    RAG_SEARCH_METRIC,
    TEAM_SPACE_EVENTS,
    PeriodValue,
    Windows,
    both,
    read_periods,
    total,
    window,
)
from control_plane_backend.kpi.presets.analytics_platform_counts import (
    agents_created_published,
)
from control_plane_backend.kpi.presets.base import PresetDef
from control_plane_backend.kpi.presets.common import TURNS, read, scope_where
from control_plane_backend.kpi.presets.team_names import (
    build_agent_labels,
    resolve_team_names,
)
from control_plane_backend.kpi.presets.user_top import AGENT_NAME, AGENT_TEAM
from control_plane_backend.kpi.presets.web_research_summary import (
    WEB_RESEARCH_CAPABILITY_ID,
    web_research_enabled,
)

TOP_N = 10
TOOL_LATENCY_METRIC = "agent.tool_latency_ms"
MAX_CAPABILITIES = 500
BY_AGENT_ID = GroupKey(field="dims.agent_instance_id")
AGENT_TURNS = all_of(TURNS, exists(BY_AGENT_ID.name))
AGENTS_CREATED = eq("metric.name", AGENT_CREATED_METRIC)
DOCUMENTS = eq("metric.name", DOCUMENT_CREATED_METRIC)
SEARCHES = eq("metric.name", RAG_SEARCH_METRIC)


class AnalyticsAgentRow(BaseModel):
    agent_instance_id: str
    label: str
    users: int
    conversations: int
    messages: int


class AnalyticsCapabilityRow(BaseModel):
    """Agents equipped today; the other counts cover the current period only."""

    capability_id: str
    agents_equipped: int
    agents_used: int = 0
    calls: int = 0
    users: int = 0
    failed_calls: int = 0


class AnalyticsAgentsResponse(BaseModel):
    agents_used: PeriodValue
    agents_created: PeriodValue
    # Agents created in the period and published to the marketplace at least once.
    agents_created_published: PeriodValue
    documents_added: PeriodValue
    teams_feeding_corpus: PeriodValue
    # Platform only: corpus searches carry no team. Null under a team scope.
    corpus_searches: PeriodValue | None = None
    top_agents: list[AnalyticsAgentRow]
    capabilities: list[AnalyticsCapabilityRow]
    since: AwareDatetime
    until: AwareDatetime
    previous_since: AwareDatetime


def activity_query(
    team_ids: Sequence[str], user_ids: Sequence[str] | None = None
) -> KPIQuery:
    events = [AGENT_TURNS, AGENTS_CREATED, DOCUMENTS]
    select = [
        KPIAgg(
            alias="agents_used",
            op="distinct",
            field=BY_AGENT_ID.name,
            where=AGENT_TURNS,
        ),
        KPIAgg(alias="agents_created", op="count", where=AGENTS_CREATED),
        KPIAgg(alias="documents_added", op="count", where=DOCUMENTS),
        KPIAgg(
            alias="teams_feeding_corpus",
            op="distinct",
            field="dims.team_id",
            where=all_of(DOCUMENTS, TEAM_SPACE_EVENTS),
        ),
    ]
    if not team_ids:  # corpus searches carry no team
        events.append(SEARCHES)
        select.append(KPIAgg(alias="corpus_searches", op="count", where=SEARCHES))
    return KPIQuery(
        where=all_of(any_of(*events), *scope_where(team_ids, user_ids)), select=select
    )


def top_agents_query(
    windows: Windows, team_ids: Sequence[str], user_ids: Sequence[str] | None = None
) -> KPIQuery:
    return KPIQuery(
        where=all_of(
            window(windows, "current"), AGENT_TURNS, *scope_where(team_ids, user_ids)
        ),
        group_by=[BY_AGENT_ID],
        select=[
            KPIAgg(alias="users", op="distinct", field="dims.user_id"),
            KPIAgg(alias="conversations", op="distinct", field="dims.session_id"),
            AGENT_NAME,
            AGENT_TEAM,
        ],
        order_by=[KPIOrder(by="conversations"), KPIOrder(by="users")],
        limit=TOP_N,
    )


async def agent_labels(
    rows: Sequence[KPIRow], request: Request, team_ids: Sequence[str]
) -> dict[str, str]:
    """Instance id -> display label, from each row's latest name and team."""
    id_to_name: dict[str, str] = {}
    id_to_team: dict[str, str] = {}
    for row in rows:
        instance_id = row.text(BY_AGENT_ID.name) or ""
        id_to_name[instance_id] = row.text(AGENT_NAME.alias) or instance_id
        team_id = row.text(AGENT_TEAM.alias) or ""
        if team_id and not is_personal_team_id(team_id):
            id_to_team[instance_id] = team_id
    team_names = (
        {}
        if len(team_ids) == 1
        else await resolve_team_names(request, sorted(set(id_to_team.values())))
    )
    return build_agent_labels(id_to_name, id_to_team, team_names)


async def _top_agents(
    rows: Sequence[KPIRow], request: Request, team_ids: Sequence[str]
) -> list[AnalyticsAgentRow]:
    labels = await agent_labels(rows, request, team_ids)
    top = []
    for row in rows:
        instance_id = row.text(BY_AGENT_ID.name) or ""
        top.append(
            AnalyticsAgentRow(
                agent_instance_id=instance_id,
                label=labels.get(instance_id, instance_id),
                users=int(row.number("users")),
                conversations=int(row.number("conversations")),
                messages=row.count,
            )
        )
    return top


def capability_usage_query(
    windows: Windows, team_ids: Sequence[str], user_ids: Sequence[str] | None = None
) -> KPIQuery:
    """Tool calls per providing capability; a call paused for a human approval is
    timed again when it resumes, so only its final outcome counts."""
    return KPIQuery(
        where=all_of(
            window(windows, "current"),
            eq("metric.name", TOOL_LATENCY_METRIC),
            exists("dims.capability_id"),
            none_of(eq("dims.status", "awaiting_human")),
            *scope_where(team_ids, user_ids),
        ),
        group_by=[GroupKey(field="dims.capability_id")],
        select=[
            KPIAgg(alias="agents", op="distinct", field=BY_AGENT_ID.name),
            KPIAgg(alias="users", op="distinct", field="dims.user_id"),
            KPIAgg(alias="failed", op="count", where=eq("dims.status", "error")),
        ],
        limit=MAX_CAPABILITIES,
    )


def _capability_usage(rows: Sequence[KPIRow]) -> dict[str, AnalyticsCapabilityRow]:
    usage = {}
    for row in rows:
        capability_id = row.text("dims.capability_id") or ""
        usage[capability_id] = AnalyticsCapabilityRow(
            capability_id=capability_id,
            agents_equipped=0,
            agents_used=int(row.number("agents")),
            calls=row.count,
            users=int(row.number("users")),
            failed_calls=int(row.number("failed")),
        )
    return usage


def capability_rows(
    equipped: Sequence[AnalyticsCapabilityRow], usage: dict[str, AnalyticsCapabilityRow]
) -> list[AnalyticsCapabilityRow]:
    """Equipped capabilities with their usage, then capabilities used but equipped
    nowhere today (deselected since), most equipped then most called first."""
    rows = {row.capability_id: row for row in equipped}
    for capability_id, used in usage.items():
        rows[capability_id] = used.model_copy(
            update={
                "agents_equipped": rows[capability_id].agents_equipped
                if capability_id in rows
                else 0
            }
        )
    return sorted(
        rows.values(), key=lambda r: (-r.agents_equipped, -r.calls, r.capability_id)
    )


async def equipped_capabilities(
    request: Request, team_ids: Sequence[TeamId]
) -> list[AnalyticsCapabilityRow]:
    """Agents that have each capability selected today, from their stored tuning."""
    # One query whatever the number of selected teams.
    instances = (
        await get_application_container(request).get_agent_instance_store().list_all()
    )
    if team_ids:
        selected = {str(t) for t in team_ids}
        instances = [i for i in instances if str(i.team_id) in selected]
    counts = Counter(
        capability_id
        for instance in instances
        for capability_id in set(instance.tuning.selected_capability_ids or [])
    )
    return [
        AnalyticsCapabilityRow(capability_id=capability_id, agents_equipped=n)
        for capability_id, n in sorted(
            counts.items(), key=lambda item: (-item[1], item[0])
        )
    ]


async def query_analytics_agents(
    store: BaseKPIStore,
    *,
    user: KeycloakUser,
    since: datetime,
    until: datetime,
    request: Request,
    team_ids: Sequence[TeamId] = (),
    user_ids: Sequence[str] | None = None,
    days: CountedDays = ALL_DAYS,
) -> AnalyticsAgentsResponse:
    # Authorization already resolved by the router (kpi/api.py, KpiScope).
    del user
    windows = Windows.of(since, until, days)
    periods, top, usage, equipped, published, web = await asyncio.gather(
        read_periods(store, windows, activity_query(team_ids, user_ids)),
        read(store, top_agents_query(windows, team_ids, user_ids)),
        read(store, capability_usage_query(windows, team_ids, user_ids)),
        # Configuration, not activity: not narrowed by a user filter.
        equipped_capabilities(request, team_ids),
        agents_created_published(request, windows, team_ids, user_ids),
        web_research_enabled(request),
    )
    capabilities = [
        row
        for row in capability_rows(equipped, _capability_usage(usage.rows))
        if web or row.capability_id != WEB_RESEARCH_CAPABILITY_ID
    ]

    def activity(alias: str) -> PeriodValue:
        return both(periods, lambda rows: total(rows).number(alias))

    return AnalyticsAgentsResponse(
        agents_used=activity("agents_used"),
        agents_created=activity("agents_created"),
        agents_created_published=published,
        documents_added=activity("documents_added"),
        teams_feeding_corpus=activity("teams_feeding_corpus"),
        corpus_searches=None if team_ids else activity("corpus_searches"),
        top_agents=await _top_agents(top.rows, request, team_ids),
        capabilities=capabilities,
        since=since,
        until=until,
        previous_since=windows.previous_since,
    )


ANALYTICS_AGENTS_PRESET = PresetDef(
    name="analytics_agents",
    response_model=AnalyticsAgentsResponse,
    handler=query_analytics_agents,
    summary="Agents used, created and published, top agents by conversations, capability equipment and usage, and corpus activity",
    team_scopable=True,
    user_filterable=True,
    day_filterable=True,
)
