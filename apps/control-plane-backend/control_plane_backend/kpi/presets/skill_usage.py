# Copyright Thales 2026. Licensed under the Apache License, Version 2.0.
"""Successful skill loads by name and trusted invocation origin."""

from __future__ import annotations

from collections.abc import Sequence
from datetime import datetime

from fastapi import Request
from fred_core import KeycloakUser
from fred_core.common import TeamId
from fred_core.kpi.base_kpi_store import BaseKPIStore
from fred_core.kpi.kpi_reader_structures import (
    GroupKey,
    KPIAgg,
    KPIFilter,
    KPIOrder,
    KPIQuery,
    all_of,
    between,
    eq,
)

from control_plane_backend.kpi.counted_days import ALL_DAYS, CountedDays
from control_plane_backend.kpi.presets.base import PresetDef
from control_plane_backend.kpi.presets.common import (
    SkillUsageResponse,
    SkillUsageRow,
    read,
    scope_where,
)

TOP_SKILLS = 100
ORIGIN = "dims.skill_origin"


async def query_skill_usage(
    store: BaseKPIStore,
    *,
    user: KeycloakUser,
    since: datetime,
    until: datetime,
    request: Request,
    team_ids: Sequence[TeamId] = (),
    user_ids: Sequence[str] | None = None,
    days: CountedDays = ALL_DAYS,
) -> SkillUsageResponse:
    # The preset router owns authorization for both team and platform scope.
    del user, request
    return await _query_skill_usage(
        store,
        since=since,
        until=until,
        scope=[*scope_where(team_ids, user_ids), *days.where(since, until)],
    )


async def query_user_skill_usage(
    store: BaseKPIStore,
    *,
    user: KeycloakUser,
    since: datetime,
    until: datetime,
    request: Request,
) -> SkillUsageResponse:
    del request
    return await _query_skill_usage(
        store,
        since=since,
        until=until,
        scope=[eq("dims.user_id", user.uid)],
    )


async def _query_skill_usage(
    store: BaseKPIStore,
    *,
    since: datetime,
    until: datetime,
    scope: list[KPIFilter],
) -> SkillUsageResponse:
    # One row past the top tells whether the list was cut.
    result = await read(
        store,
        KPIQuery(
            where=all_of(
                eq("metric.name", "agent.skill_loaded_total"),
                eq(ORIGIN, "user", "agent"),
                between(since, lt=until),
                *scope,
            ),
            group_by=[GroupKey(field="dims.skill_name")],
            select=[
                KPIAgg(alias="user", op="count", where=eq(ORIGIN, "user")),
                KPIAgg(alias="agent", op="count", where=eq(ORIGIN, "agent")),
            ],
            order_by=[KPIOrder(by="count"), KPIOrder(by="key", desc=False)],
            limit=TOP_SKILLS + 1,
        ),
    )
    rows = []
    for row in result.rows[:TOP_SKILLS]:
        user_count, model_count = int(row.number("user")), int(row.number("agent"))
        rows.append(
            SkillUsageRow(
                skill_name=row.text("dims.skill_name") or "",
                user_count=user_count,
                model_count=model_count,
                total=user_count + model_count,
            )
        )
    return SkillUsageResponse(
        rows=rows,
        since=since,
        until=until,
        truncated=len(result.rows) > TOP_SKILLS,
    )


SKILL_USAGE_PRESET = PresetDef(
    name="skill_usage",
    response_model=SkillUsageResponse,
    handler=query_skill_usage,
    summary="Successful skill loads by user or model over the selected time range",
    team_scopable=True,
    user_filterable=True,
    day_filterable=True,
)


USER_SKILL_USAGE_PRESET = PresetDef(
    name="user_skill_usage",
    response_model=SkillUsageResponse,
    handler=query_user_skill_usage,
    summary="The requesting user's successful skill loads by user or model",
    self_scoped=True,
)
