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
Web research volume, estimated provider cost and refusals, from the
content-free `web_research.request` event emitted by Fred Agents. Nothing is
returned while the capability is enabled for no team and no personal space.
"""

from __future__ import annotations

import asyncio
from collections.abc import Sequence
from datetime import datetime

from fastapi import Request
from fred_core import KeycloakUser, RebacDisabledResult
from fred_core.common import TeamId
from fred_core.kpi import usd_to_eur
from fred_core.kpi.base_kpi_store import BaseKPIStore
from fred_core.kpi.kpi_reader_structures import (
    GroupKey,
    KPIAgg,
    KPIQuery,
    all_of,
    between,
    eq,
    exists,
)
from fred_core.security.rebac.capability_authz import CapabilityEnablementFacts
from pydantic import AwareDatetime, BaseModel

from control_plane_backend.app.dependencies import get_application_container
from control_plane_backend.kpi.counted_days import ALL_DAYS, CountedDays
from control_plane_backend.kpi.presets.analytics_common import total
from control_plane_backend.kpi.presets.base import PresetDef
from control_plane_backend.kpi.presets.common import (
    LabelValuePoint,
    read,
    scope_where,
)

# Policy refusals: Fred decided not to read the destination.
BLOCKED_CODES = frozenset(
    {
        "unsafe_destination",
        "proxy_refused",
        "too_many_redirects",
        "unsupported_content",
        "response_too_large",
    }
)


WEB_RESEARCH_CAPABILITY_ID = "web_research"


async def web_research_enabled(request: Request) -> bool:
    """Usable somewhere: a default-on or personal-space marker, or a team grant.
    Read from the capability's ReBAC tuples through the dashboard's 45 s cache."""
    from control_plane_backend.capabilities.enablement import (
        get_capability_relations_cached,
    )

    rebac = get_application_container(request).get_rebac_engine()
    relations = await get_capability_relations_cached(rebac, WEB_RESEARCH_CAPABILITY_ID)
    if isinstance(relations, RebacDisabledResult):
        return True  # no ReBAC: every capability is usable
    facts = CapabilityEnablementFacts.from_relations(relations)
    return facts.default_on or facts.personal_on or bool(facts.enabled)


class WebResearchSummaryResponse(BaseModel):
    # False when the capability is enabled nowhere: every figure is zero and
    # nothing about web research is to be shown.
    available: bool = True
    tool_calls: int
    searches: int
    fetches: int
    billable_searches: int
    estimated_cost_eur: float
    blocked: int
    saturated: int
    failed: int
    unique_users: int
    p95_ms: float | None
    by_reason: list[LabelValuePoint]
    since: AwareDatetime
    until: AwareDatetime


async def query_web_research_summary(
    store: BaseKPIStore,
    *,
    user: KeycloakUser,
    since: datetime,
    until: datetime,
    request: Request,
    team_ids: Sequence[TeamId] = (),
    user_ids: Sequence[str] | None = None,
    days: CountedDays = ALL_DAYS,
) -> WebResearchSummaryResponse:
    # Authorization already resolved by the router (kpi/api.py, KpiScope).
    del user
    if not await web_research_enabled(request):
        return WebResearchSummaryResponse(
            available=False,
            tool_calls=0,
            searches=0,
            fetches=0,
            billable_searches=0,
            estimated_cost_eur=0.0,
            blocked=0,
            saturated=0,
            failed=0,
            unique_users=0,
            p95_ms=None,
            by_reason=[],
            since=since,
            until=until,
        )

    where = all_of(
        between(since, lt=until),
        eq("metric.name", "web_research.request"),
        *scope_where(team_ids, user_ids),
        *days.where(since, until),
    )
    billable = exists("cost.usd")
    summary, reasons_result, tools_result = await asyncio.gather(
        read(
            store,
            KPIQuery(
                where=where,
                select=[
                    KPIAgg(alias="users", op="distinct", field="dims.user_id"),
                    KPIAgg(alias="p95", op="p95", field="metric.value"),
                    KPIAgg(alias="billable", op="count", where=billable),
                    KPIAgg(alias="usd", op="sum", field="cost.usd", where=billable),
                    KPIAgg(
                        alias="errors", op="count", where=eq("dims.status", "error")
                    ),
                ],
            ),
        ),
        read(
            store,
            KPIQuery(
                where=where, group_by=[GroupKey(field="dims.error_code")], limit=20
            ),
        ),
        read(
            store,
            KPIQuery(where=where, group_by=[GroupKey(field="dims.tool_name")], limit=5),
        ),
    )
    row = total(summary.rows)
    reasons = [
        LabelValuePoint(label=r.text("dims.error_code") or "", value=r.count)
        for r in reasons_result.rows
    ]
    blocked = sum(r.value for r in reasons if r.label in BLOCKED_CODES)
    saturated = sum(r.value for r in reasons if r.label == "busy")
    p95 = row.values.get("p95")
    by_tool = {r.text("dims.tool_name"): r.count for r in tools_result.rows}
    return WebResearchSummaryResponse(
        tool_calls=row.count,
        searches=by_tool.get("web_search", 0),
        fetches=by_tool.get("fetch_url", 0),
        billable_searches=int(row.number("billable")),
        estimated_cost_eur=round(usd_to_eur(row.number("usd")), 4),
        blocked=blocked,
        saturated=saturated,
        failed=int(row.number("errors")) - blocked - saturated,
        unique_users=int(row.number("users")),
        p95_ms=round(p95) if isinstance(p95, float | int) else None,
        by_reason=reasons,
        since=since,
        until=until,
    )


WEB_RESEARCH_SUMMARY_PRESET = PresetDef(
    name="web_research_summary",
    response_model=WebResearchSummaryResponse,
    handler=query_web_research_summary,
    summary="Web research volume, estimated provider cost, refusals and latency",
    team_scopable=True,
    user_filterable=True,
    day_filterable=True,
)
