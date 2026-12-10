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

from typing import Any, cast

import pytest
from _kpi_test_doubles import (
    SINCE,
    TEAMS,
    UNTIL,
    USER,
    FakeKpiStore,
    Shape,
    by_period,
    filters,
)
from control_plane_backend.kpi.presets import analytics_teams
from control_plane_backend.kpi.presets.analytics_common import TEAM_SPACE_EVENTS
from control_plane_backend.kpi.presets.analytics_teams import query_analytics_teams
from fred_core.common import TeamId
from fred_core.kpi.kpi_reader_structures import KPIRow


def _period(teams: list[tuple[str, int, int]], team: int, personal: int) -> Shape:
    return {
        ("dims.scope_type",): [
            KPIRow(key={"dims.scope_type": "team"}, count=team),
            KPIRow(key={"dims.scope_type": "personal"}, count=personal),
        ],
        ("dims.team_id",): [
            KPIRow(key={"dims.team_id": t}, count=messages, values={"users": users})
            for t, messages, users in teams
        ],
    }


@pytest.fixture(autouse=True)
def names(monkeypatch: pytest.MonkeyPatch) -> None:
    async def _names(_request: Any, team_ids: list[str]) -> dict[str, str]:
        return {t: t.upper() for t in team_ids}

    monkeypatch.setattr(analytics_teams, "resolve_team_names", _names)


def _store() -> FakeKpiStore:
    return by_period(
        _period([("a", 50, 5), ("b", 10, 2)], team=60, personal=40),
        _period([("a", 25, 4)], team=30, personal=70),
    )


@pytest.mark.asyncio
async def test_rows_compare_messages_with_the_previous_period() -> None:
    store = _store()
    result = await query_analytics_teams(
        cast(Any, store), user=USER, since=SINCE, until=UNTIL, request=cast(Any, None)
    )
    team_turns = [q for q in store.queries if q.group_by[0].field == "dims.team_id"]
    assert all(TEAM_SPACE_EVENTS in filters(q.where) for q in team_turns)
    assert [
        (r.team_id, r.name, r.active_members, r.messages, r.messages_previous)
        for r in result.rows
    ] == [
        ("a", "A", 5, 50, 25),
        ("b", "B", 2, 10, 0),
    ]
    assert result.active_teams.current == 2 and result.active_teams.previous == 1
    assert result.team_share is not None
    assert result.team_share.current == pytest.approx(0.6)
    assert result.team_share.previous == pytest.approx(0.3)


@pytest.mark.asyncio
async def test_team_scope_has_no_collective_split() -> None:
    store = _store()
    result = await query_analytics_teams(
        cast(Any, store),
        user=USER,
        since=SINCE,
        until=UNTIL,
        request=cast(Any, None),
        team_ids=(TeamId("a"), TeamId("b")),
    )
    assert all(TEAMS in filters(q.where) for q in store.queries)
    assert result.team_share is None and result.personal_conversations is None
    assert len(result.rows) == 2
