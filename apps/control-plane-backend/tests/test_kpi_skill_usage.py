# Copyright Thales 2026. Licensed under the Apache License, Version 2.0.
from datetime import datetime, timezone
from threading import get_ident
from typing import Any, cast

import pytest
from _kpi_test_doubles import QueryStore, filters
from control_plane_backend.kpi.presets.skill_usage import (
    query_skill_usage,
    query_user_skill_usage,
)
from fastapi import HTTPException, Request
from fastapi.routing import APIRoute
from fred_core import KeycloakUser
from fred_core.common import TeamId
from fred_core.kpi.base_kpi_store import BaseKPIStore
from fred_core.kpi.kpi_reader_structures import (
    KPIOrder,
    KPIQuery,
    KPIRow,
    between,
    eq,
)

SINCE = datetime(2026, 10, 1, tzinfo=timezone.utc)
UNTIL = datetime(2026, 10, 7, tzinfo=timezone.utc)


def _skill(name: str, user: int, agent: int) -> KPIRow:
    return KPIRow(
        key={"dims.skill_name": name},
        count=user + agent,
        values={"user": user, "agent": agent},
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("team_ids", [(), (TeamId("team-1"), TeamId("team-2"))])
async def test_skill_usage_scope_counts_limit_and_thread_offload(team_ids):
    loop_thread = get_ident()
    cut = [_skill(f"z{i:03d}", 0, 1) for i in range(99)]

    def answer(q: KPIQuery) -> list[KPIRow]:
        assert get_ident() != loop_thread
        return [_skill("a", 4, 2), _skill("b", 0, 1), *cut]

    store = QueryStore(answer)
    result = await query_skill_usage(
        cast(BaseKPIStore, store),
        user=KeycloakUser(uid="u", username="u", roles=[]),
        since=SINCE,
        until=UNTIL,
        request=Request({"type": "http"}),
        team_ids=team_ids,
    )
    assert [row.model_dump() for row in result.rows[:2]] == [
        {"skill_name": "a", "user_count": 4, "model_count": 2, "total": 6},
        {"skill_name": "b", "user_count": 0, "model_count": 1, "total": 1},
    ]
    # 101 rows for a top 100: the list was cut.
    assert len(result.rows) == 100 and result.truncated
    assert result.since == SINCE and result.until == UNTIL
    (q,) = store.queries
    where = list(filters(q.where))
    assert eq("metric.name", "agent.skill_loaded_total") in where
    assert between(SINCE, lt=UNTIL) in where
    assert (eq("dims.team_id", "team-1", "team-2") in where) == bool(team_ids)
    assert q.group_by[0].field == "dims.skill_name" and q.limit == 101
    assert q.order_by == [KPIOrder(by="count"), KPIOrder(by="key", desc=False)]


@pytest.mark.asyncio
async def test_skill_usage_empty_and_router_authorization(monkeypatch):
    from unittest.mock import AsyncMock

    from control_plane_backend.kpi import api
    from control_plane_backend.kpi.scope import KpiScope
    from fred_core.security.models import AuthorizationError, Resource

    scope = AsyncMock(return_value=KpiScope(team_ids=(TeamId("team-1"),)))
    monkeypatch.setattr(api, "resolve_kpi_scope", scope)
    route = next(
        r
        for r in api.build_kpi_router().routes
        if isinstance(r, APIRoute) and r.path.endswith("/skill_usage")
    )
    store = QueryStore([])
    user = KeycloakUser(uid="u", username="u", roles=[])
    request = Request({"type": "http"})
    response = await route.endpoint(
        request=request,
        since=None,
        until=None,
        team_ids=[TeamId("team-1")],
        tz="Europe/Paris",
        exclude_weekends=False,
        exclude_holidays=False,
        user=user,
        store=store,
    )
    assert response.rows == [] and response.truncated is False
    scope.assert_awaited_once_with(
        request, user, [TeamId("team-1")], self_scoped=False, user_filter=None
    )
    scope.side_effect = AuthorizationError(
        "u", "can_observe_platform", Resource.ORGANIZATION
    )
    with pytest.raises(AuthorizationError):
        await route.endpoint(
            request=request,
            since=None,
            until=None,
            team_ids=[],
            user=user,
            store=store,
        )


@pytest.mark.asyncio
@pytest.mark.parametrize("uid", ["user-a", "user-b"])
async def test_personal_skill_query_filters_authenticated_user_and_both_origins(uid):
    store = QueryStore([])
    await query_user_skill_usage(
        cast(BaseKPIStore, store),
        user=KeycloakUser(uid=uid, username=uid, roles=[]),
        since=SINCE,
        until=UNTIL,
        request=Request({"type": "http"}),
    )
    where = list(filters(store.queries[0].where))
    assert eq("dims.user_id", uid) in where
    assert eq("dims.skill_origin", "user", "agent") in where
    assert not any(f.field == "dims.team_id" for f in where)
    assert between(SINCE, lt=UNTIL) in where


@pytest.mark.asyncio
async def test_personal_skill_route_is_self_scoped_and_rejects_team(monkeypatch):
    from unittest.mock import AsyncMock

    from control_plane_backend.kpi import api
    from control_plane_backend.kpi.scope import KpiScope

    scope = AsyncMock(return_value=KpiScope())
    monkeypatch.setattr(api, "resolve_kpi_scope", scope)
    route = next(
        r
        for r in api.build_kpi_router().routes
        if isinstance(r, APIRoute) and r.path.endswith("/user_skill_usage")
    )
    store: Any = QueryStore([])
    user = KeycloakUser(uid="authenticated-user", username="u", roles=[])
    request = Request({"type": "http"})
    await route.endpoint(
        request=request, since=None, until=None, team_ids=[], user=user, store=store
    )
    scope.assert_awaited_once_with(
        request, user, [], self_scoped=True, user_filter=None
    )
    assert eq("dims.user_id", user.uid) in filters(store.queries[0].where)
    with pytest.raises(HTTPException) as exc:
        await route.endpoint(
            request=request,
            since=None,
            until=None,
            team_ids=[TeamId("other-team")],
            user=user,
            store=store,
        )
    assert exc.value.status_code == 400
    assert len(store.queries) == 1
