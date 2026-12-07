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

"""Self-scoped "your activity" presets for the home dashboard (#2298).

Three scalar-with-delta metrics, each filtered to the requesting user's own
events (`dims.user_id`) — no team scoping, no OpenFGA check (the router's
`self_scoped` path handles authorization, same contract as the
`user_token_usage_*` presets):

  - user_sessions_total     — conversations the user created in the window
  - user_messages_total     — turns the user sent in the window
  - user_agents_used_total  — distinct agents the user talked to in the window

`value` is the count over the requested window [since, until]; `delta` is the
absolute change vs the immediately preceding equal-length window
[since - (until - since), since]. The frontend turns that into the ▲/▼ % chip
(prev = value - delta), which keeps every ScalarWithDeltaResponse preset on the
same "value + absolute net change" contract as agents_total.

Both underlying events already carry `dims.user_id` (the KPI writer folds the
actor in — see kpi_writer.py), so these are pure reads: no emitter change, no
backfill. Caveat: right after KPI instrumentation is first deployed the
previous window can be empty for reasons other than genuine inactivity, briefly
inflating the delta — acceptable for a brand-new dashboard, revisit if it
misleads.
"""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from datetime import datetime

from fastapi import Request
from fred_core import KeycloakUser
from fred_core.kpi.base_kpi_store import BaseKPIStore
from fred_core.kpi.kpi_reader_structures import KPIAgg, KPIQuery, all_of, between, eq

from control_plane_backend.kpi.presets.base import PresetDef
from control_plane_backend.kpi.presets.common import (
    TURN_COMPLETED_METRIC,
    ScalarWithDeltaResponse,
    read,
)

_SESSION_CREATED = "session.created_total"
_AGENTS = KPIAgg(alias="agents", op="distinct", field="dims.agent_instance_name")


def _user_window(
    metric_name: str, since: datetime, until: datetime, user_id: str
) -> KPIQuery:
    return KPIQuery(
        where=all_of(
            between(since, lte=until),
            eq("metric.name", metric_name),
            eq("dims.user_id", user_id),
        )
    )


async def _count_user_events(
    store: BaseKPIStore, metric_name: str, since: datetime, until: datetime, uid: str
) -> int:
    result = await read(store, _user_window(metric_name, since, until, uid))
    return result.rows[0].count


async def _distinct_user_agents(
    store: BaseKPIStore, metric_name: str, since: datetime, until: datetime, uid: str
) -> int:
    query = _user_window(metric_name, since, until, uid)
    query.select = [_AGENTS]
    result = await read(store, query)
    return int(result.rows[0].number(_AGENTS.alias))


async def _with_delta(
    count: Callable[[BaseKPIStore, str, datetime, datetime, str], Awaitable[int]],
    store: BaseKPIStore,
    metric_name: str,
    since: datetime,
    until: datetime,
    uid: str,
) -> ScalarWithDeltaResponse:
    """The window's value and its change vs the preceding window of equal length."""
    previous_since = since - (until - since)
    current, previous = await asyncio.gather(
        count(store, metric_name, since, until, uid),
        count(store, metric_name, previous_since, since, uid),
    )
    return ScalarWithDeltaResponse(
        value=current, delta=current - previous, since=since, until=until
    )


async def query_user_sessions_total(
    store: BaseKPIStore,
    *,
    user: KeycloakUser,
    since: datetime,
    until: datetime,
    request: Request,
) -> ScalarWithDeltaResponse:
    return await _with_delta(
        _count_user_events, store, _SESSION_CREATED, since, until, user.uid
    )


async def query_user_messages_total(
    store: BaseKPIStore,
    *,
    user: KeycloakUser,
    since: datetime,
    until: datetime,
    request: Request,
) -> ScalarWithDeltaResponse:
    return await _with_delta(
        _count_user_events, store, TURN_COMPLETED_METRIC, since, until, user.uid
    )


async def query_user_agents_used_total(
    store: BaseKPIStore,
    *,
    user: KeycloakUser,
    since: datetime,
    until: datetime,
    request: Request,
) -> ScalarWithDeltaResponse:
    return await _with_delta(
        _distinct_user_agents, store, TURN_COMPLETED_METRIC, since, until, user.uid
    )


USER_SESSIONS_TOTAL_PRESET = PresetDef(
    name="user_sessions_total",
    response_model=ScalarWithDeltaResponse,
    handler=query_user_sessions_total,
    summary="Conversations the requesting user created in the range, and change vs the previous equal window",
    self_scoped=True,
)

USER_MESSAGES_TOTAL_PRESET = PresetDef(
    name="user_messages_total",
    response_model=ScalarWithDeltaResponse,
    handler=query_user_messages_total,
    summary="Messages the requesting user sent in the range, and change vs the previous equal window",
    self_scoped=True,
)

USER_AGENTS_USED_TOTAL_PRESET = PresetDef(
    name="user_agents_used_total",
    response_model=ScalarWithDeltaResponse,
    handler=query_user_agents_used_total,
    summary="Distinct agents the requesting user used in the range, and change vs the previous equal window",
    self_scoped=True,
)
