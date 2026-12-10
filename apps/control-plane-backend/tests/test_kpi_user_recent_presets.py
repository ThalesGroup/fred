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

"""Guards for the home-dashboard "recently used agents" preset (#2298).

`user_recent_agents` is a personal ranking, so it must be `self_scoped` (router
skips OpenFGA) and never `team_scopable`. The query test pins what the frontend
relies on: rows are ordered by most-recent turn (a `max(@timestamp)` aggregate, not by
count), each row resolves name/team from the latest event (falling back to the id) and carries that timestamp as
`last_used`, and the whole thing is filtered to the requesting user.
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import cast

import pytest
from _kpi_test_doubles import SINCE, UNTIL, USER, QueryStore
from control_plane_backend.kpi.presets.user_recent import (
    RECENT_AGENTS_N,
    USER_RECENT_AGENTS_PRESET,
    query_user_recent_agents,
)
from fastapi import Request
from fred_core.kpi.base_kpi_store import BaseKPIStore
from fred_core.kpi.kpi_reader_structures import KPIAgg, KPIOrder, KPIRow, eq


def test_user_recent_preset_is_self_scoped() -> None:
    assert USER_RECENT_AGENTS_PRESET.self_scoped is True


def test_user_recent_preset_is_not_team_scopable() -> None:
    assert USER_RECENT_AGENTS_PRESET.team_scopable is False


def test_user_recent_preset_name_is_stable() -> None:
    assert USER_RECENT_AGENTS_PRESET.name == "user_recent_agents"


def _agent(
    instance_id: str, last_used: datetime | None, name: str | None, team: str | None
) -> KPIRow:
    return KPIRow(
        key={"dims.agent_instance_id": instance_id},
        count=1,
        values={"last_used": last_used, "name": name, "team": team},
    )


async def _recent(store: QueryStore):
    return await query_user_recent_agents(
        cast(BaseKPIStore, store),
        user=USER,
        since=SINCE,
        until=UNTIL,
        request=cast(Request, None),
    )


@pytest.mark.asyncio
async def test_recent_agents_orders_by_last_used_and_resolves_name_team() -> None:
    newer = datetime(2026, 8, 20, 10, tzinfo=timezone.utc)
    older = datetime(2026, 8, 2, 9, tzinfo=timezone.utc)
    store = QueryStore(
        [
            _agent("a1", newer, "Rédacteur AO", "team-bid"),
            _agent("a2", older, None, None),  # legacy event: falls back to the id
        ]
    )
    result = await _recent(store)
    assert [
        (r.agent_instance_id, r.agent_name, r.team_id, r.last_used) for r in result.rows
    ] == [
        ("a1", "Rédacteur AO", "team-bid", newer),
        ("a2", "a2", None, older),
    ]
    # Filtered to the requesting user, ordered by the latest turn, and fetched
    # wider than the frontend's 5 tiles for backfill.
    (q,) = store.queries
    assert eq("dims.user_id", USER.uid) in q.where.all
    assert KPIAgg(alias="last_used", op="max", field="@timestamp") in q.select
    assert (q.order_by, q.limit) == ([KPIOrder(by="last_used")], RECENT_AGENTS_N)


@pytest.mark.asyncio
async def test_recent_agents_skips_rows_without_timestamp() -> None:
    result = await _recent(QueryStore([_agent("a1", None, None, None)]))
    assert result.rows == []
