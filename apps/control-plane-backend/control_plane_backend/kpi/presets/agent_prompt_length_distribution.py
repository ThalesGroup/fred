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
import logging
from datetime import datetime

from fastapi import Request
from fred_core import KeycloakUser
from fred_core.kpi.base_kpi_store import BaseKPIStore
from fred_core.kpi.kpi_reader_structures import (
    KPIAgg,
    KPIQuery,
    all_of,
    between,
    eq,
    exists,
)

from control_plane_backend.kpi.presets.agents_total import CREATED, DELETED
from control_plane_backend.kpi.presets.analytics_agents import BY_AGENT_ID
from control_plane_backend.kpi.presets.base import PresetDef
from control_plane_backend.kpi.presets.common import (
    LabelValuePoint,
    LabelValueResponse,
    read,
)

logger = logging.getLogger(__name__)

BUCKET_SIZE = 500
OVERFLOW_THRESHOLD = 20_000
OVERFLOW_LABEL = "20000+"
PROMPT_FIELD = "dims.system_prompt_chars"
PROMPT_CHARS = KPIAgg(alias="chars", op="latest", field=PROMPT_FIELD)


def _agents(metric: str, *, before: datetime) -> KPIQuery:
    return KPIQuery(
        where=all_of(
            between(lt=before), eq("metric.name", metric), exists(BY_AGENT_ID.name)
        ),
        group_by=[BY_AGENT_ID],
    )


async def query_agent_prompt_length_distribution(
    store: BaseKPIStore,
    *,
    user: KeycloakUser,
    since: datetime,
    until: datetime,
    request: Request,
) -> LabelValueResponse:
    # Authorization already resolved by the router (kpi/api.py, KpiScope).
    # Not team_scopable yet: agent.created_total does carry dims.team_id (same
    # pattern as agents_total), but this preset's alive-agent reconciliation
    # spans three separate queries — team-scoping it correctly needs its own
    # careful pass, not a rushed one under this ticket's first slice. Tracked
    # as a follow-up (KPI-ANALYTICS-RFC.md v3 §2.3).
    del user, request

    # Agents created before `until`, less those deleted before `since`.
    created, deleted = await asyncio.gather(
        read(store, _agents(CREATED, before=until)),
        read(store, _agents(DELETED, before=since)),
    )
    alive_ids = {r.text(BY_AGENT_ID.name) or "" for r in created.rows} - {
        r.text(BY_AGENT_ID.name) or "" for r in deleted.rows
    }
    if not alive_ids:
        return LabelValueResponse(rows=[], since=since, until=until)

    # Each alive agent's prompt length, from its latest lifecycle event before `until`.
    latest = await read(
        store,
        KPIQuery(
            where=all_of(
                between(lt=until),
                eq("metric.name", CREATED, "agent.updated"),
                eq(BY_AGENT_ID.name, *sorted(alive_ids)),
                exists(PROMPT_FIELD),
            ),
            group_by=[BY_AGENT_ID],
            select=[PROMPT_CHARS],
        ),
    )

    # Keyed by lower bound (-1 = overflow) for easy gap-filling.
    bucket_counts: dict[int, int] = {}
    for row in latest.rows:
        try:
            chars = int(float(row.text(PROMPT_CHARS.alias) or 0))
        except ValueError:
            chars = 0
        if chars >= OVERFLOW_THRESHOLD:
            bucket_counts[-1] = bucket_counts.get(-1, 0) + 1
        else:
            low = (chars // BUCKET_SIZE) * BUCKET_SIZE
            bucket_counts[low] = bucket_counts.get(low, 0) + 1

    if not bucket_counts:
        return LabelValueResponse(rows=[], since=since, until=until)

    # Fill every empty 500-char slot from 0 up to OVERFLOW_THRESHOLD,
    # then append the overflow bucket so the chart has no gaps.
    regular_max = max((k for k in bucket_counts if k >= 0), default=-1)
    cap = min(regular_max, OVERFLOW_THRESHOLD - BUCKET_SIZE)
    rows = [
        LabelValuePoint(
            label=f"{low}-{low + BUCKET_SIZE}", value=bucket_counts.get(low, 0)
        )
        for low in range(0, cap + BUCKET_SIZE, BUCKET_SIZE)
    ]
    rows.append(LabelValuePoint(label=OVERFLOW_LABEL, value=bucket_counts.get(-1, 0)))

    return LabelValueResponse(rows=rows, since=since, until=until)


AGENT_PROMPT_LENGTH_DISTRIBUTION_PRESET = PresetDef(
    name="agent_prompt_length_distribution",
    response_model=LabelValueResponse,
    handler=query_agent_prompt_length_distribution,
    summary="Distribution of agent system prompt lengths (chars) bucketed in 500-char ranges",
)
