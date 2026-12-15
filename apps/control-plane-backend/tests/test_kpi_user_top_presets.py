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

"""Guards for the home-dashboard leaderboard presets (#2298).

`user_top_agents` / `user_top_teams` are personal rankings, so both must be
`self_scoped` (router skips OpenFGA) and never `team_scopable`. The query tests
pin the two things the frontend relies on: top_agents resolves the display name
and origin team from the latest event (falling back to the id), and
both rank by turn count filtered to the requesting user.
"""

from __future__ import annotations

from typing import cast

import pytest
from _kpi_test_doubles import SINCE, UNTIL, USER, QueryStore
from control_plane_backend.kpi.presets.user_top import (
    TOP_AGENTS_N,
    TOP_TEAMS_N,
    USER_TOP_AGENTS_PRESET,
    USER_TOP_TEAMS_PRESET,
    query_user_top_agents,
    query_user_top_teams,
)
from fastapi import Request
from fred_core.kpi.base_kpi_store import BaseKPIStore
from fred_core.kpi.kpi_reader_structures import GroupKey, KPIRow, eq

_PRESETS = [USER_TOP_AGENTS_PRESET, USER_TOP_TEAMS_PRESET]


def test_user_top_presets_are_self_scoped() -> None:
    for preset in _PRESETS:
        assert preset.self_scoped is True, preset.name


def test_user_top_presets_are_not_team_scopable() -> None:
    for preset in _PRESETS:
        assert preset.team_scopable is False, preset.name


def test_user_top_preset_names_are_stable() -> None:
    assert {p.name for p in _PRESETS} == {"user_top_agents", "user_top_teams"}


def _agent(instance_id: str, count: int, name: str | None, team: str | None) -> KPIRow:
    return KPIRow(
        key={"dims.agent_instance_id": instance_id},
        count=count,
        values={"name": name, "team": team},
    )


def _args() -> dict:
    return {
        "user": USER,
        "since": SINCE,
        "until": UNTIL,
        "request": cast(Request, None),
    }


@pytest.mark.asyncio
async def test_top_agents_resolves_name_and_team_from_latest_event() -> None:
    store = QueryStore(
        [
            _agent("a1", 12, "Rédacteur AO", "team-bid"),
            _agent("a2", 4, None, None),  # legacy event: falls back to the id
        ]
    )
    result = await query_user_top_agents(cast(BaseKPIStore, store), **_args())
    assert [
        (r.agent_instance_id, r.agent_name, r.team_id, r.value) for r in result.rows
    ] == [
        ("a1", "Rédacteur AO", "team-bid", 12),
        ("a2", "a2", None, 4),
    ]
    # Ranked by turn count (the default order), filtered to the requesting user.
    (q,) = store.queries
    assert eq("dims.user_id", USER.uid) in q.where.all
    assert q.group_by == [GroupKey(field="dims.agent_instance_id")]
    assert (q.order_by, q.limit) == ([], TOP_AGENTS_N)


@pytest.mark.asyncio
async def test_top_teams_returns_team_id_to_count() -> None:
    store = QueryStore(
        [
            KPIRow(key={"dims.team_id": "team-bid"}, count=30),
            KPIRow(key={"dims.team_id": "team-mkt"}, count=11),
        ]
    )
    result = await query_user_top_teams(cast(BaseKPIStore, store), **_args())
    assert [(r.label, r.value) for r in result.rows] == [
        ("team-bid", 30),
        ("team-mkt", 11),
    ]
    (q,) = store.queries
    assert eq("dims.user_id", USER.uid) in q.where.all
    assert (q.group_by[0].field, q.limit) == ("dims.team_id", TOP_TEAMS_N)
