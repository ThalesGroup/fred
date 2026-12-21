# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

"""Download governance inventories and retained usage for a selected period."""

import asyncio
import logging
from collections.abc import AsyncIterator
from datetime import date, datetime, time, timedelta
from decimal import ROUND_HALF_UP, Decimal
from itertools import batched
from typing import Annotated, Literal

import anyio
from fastapi import APIRouter, Depends, HTTPException, Query, Response
from fastapi.responses import StreamingResponse
from fred_core import ORGANIZATION_ID, KeycloakUser, OrganizationPermission, RebacEngine
from fred_core.common import TeamId, is_personal_team_ref
from fred_core.kpi.base_kpi_store import BaseKPIStore
from fred_core.kpi.kpi_reader_structures import (
    TIMESTAMP,
    GroupKey,
    KPIAgg,
    KPIQuery,
    KPIRow,
    TimeBucket,
    all_of,
    any_of,
    between,
    eq,
    exists,
    none_of,
)
from fred_core.logs.audit_log import emit_audit_log
from fred_core.security.oidc import require_own_credential
from pydantic.json_schema import SkipJsonSchema

from control_plane_backend.app.container import ControlPlaneContainer
from control_plane_backend.app.dependencies import get_application_container
from control_plane_backend.compliance.agent_tools import agent_tools_for_inventory
from control_plane_backend.compliance.workbook import (
    EXCEL_MAX_COLUMNS,
    MONTHLY_USAGE_COLUMNS,
    REPORT_ZONE,
    AgentUsage,
    WorkbookTooWideError,
    build_archive,
)
from control_plane_backend.kpi.export_texts import AgentLabels
from control_plane_backend.kpi.presets.analytics_agents import AGENT_TURNS, BY_AGENT_ID
from control_plane_backend.kpi.presets.common import TOKEN_SUMS
from control_plane_backend.kpi.utils import bucket_starts
from control_plane_backend.product.dependencies import (
    build_product_service_dependencies,
)
from control_plane_backend.teams.service import team_memberships_for_inventory
from control_plane_backend.users.dependencies import build_user_service_dependencies
from control_plane_backend.users.service import get_users_by_ids

router = APIRouter(tags=["Compliance"])
logger = logging.getLogger(__name__)
# Bound the work of generating a download in the request worker.
MAX_AGENT_MONTHS = 100_000
# Limit the size of each KPI terms filter for large inventories.
AGENT_IDS_PER_USAGE_QUERY = 10_000
_exports = anyio.CapacityLimiter(2)
_EXPORT_CHUNK_BYTES = 64 * 1024


def _archive_response(data: bytes, generated_on: date) -> StreamingResponse:
    async def chunks() -> AsyncIterator[bytes]:
        for offset in range(0, len(data), _EXPORT_CHUNK_BYTES):
            yield data[offset : offset + _EXPORT_CHUNK_BYTES]

    return StreamingResponse(
        chunks(),
        media_type="application/zip",
        headers={
            "Content-Disposition": f'attachment; filename="compliance_{generated_on}.zip"',
            "Content-Length": str(len(data)),
            "Cache-Control": "no-store",
        },
    )


def _usage_bounds(
    now: datetime,
    months: int | None,
    since: date | None,
    until: date | Literal["now"] | None,
) -> tuple[datetime, datetime]:
    if since is None and until is None:
        end = datetime(now.year, now.month, 1, tzinfo=REPORT_ZONE)
        year, month = divmod(now.year * 12 + now.month - 1 - (months or 12), 12)
        return datetime(year, month + 1, 1, tzinfo=REPORT_ZONE), end

    if months is not None or since is None or until is None:
        raise HTTPException(422, "compliance_export_invalid_period")
    today = now.date()
    last_day = today if until == "now" else until
    if not since <= last_day <= today:
        raise HTTPException(422, "compliance_export_invalid_period")
    start = datetime.combine(since, time.min, REPORT_ZONE)
    end = (
        now
        if last_day == today
        else datetime.combine(last_day + timedelta(days=1), time.min, REPORT_ZONE)
    )
    if start >= end:
        raise HTTPException(422, "compliance_export_invalid_period")
    return start, end


async def _usage_rows(
    store: BaseKPIStore | None,
    team_ids: list[TeamId],
    agent_ids: list[str],
    start: datetime,
    end: datetime,
    group_by: list[GroupKey],
) -> list[KPIRow] | None:
    if store is None:
        return None
    if not team_ids or not agent_ids:
        return []
    session_field = "dims.session_id"
    user_field = "dims.user_id"
    metrics = [
        *TOKEN_SUMS,
        KPIAgg(
            alias="conversations",
            op="distinct",
            field=session_field,
            where=none_of(eq(session_field, "", "unknown")),
        ),
        KPIAgg(
            alias="accounts",
            op="distinct",
            field=user_field,
            where=none_of(eq(user_field, "", "unknown")),
        ),
        KPIAgg(
            alias="turns_with_tokens",
            op="count",
            where=any_of(
                exists("quantities.input_tokens"), exists("quantities.output_tokens")
            ),
        ),
        KPIAgg(alias="duration_ms", op="sum", field="metric.value"),
        KPIAgg(alias="turns_with_duration", op="count", where=exists("metric.value")),
    ]
    rows = []
    try:
        for batch in batched(agent_ids, AGENT_IDS_PER_USAGE_QUERY):
            query = KPIQuery(
                where=all_of(
                    AGENT_TURNS,
                    eq("dims.team_id", *team_ids),
                    eq(BY_AGENT_ID.name, *batch),
                    between(start, lt=end),
                ),
                group_by=group_by,
                select=metrics,
            )
            result = await anyio.to_thread.run_sync(store.query, query)
            rows.extend(result.rows)
    except Exception as exc:
        logger.warning("Compliance usage query failed (%s)", type(exc).__name__)
        return None
    return rows


def _usage_values(row: KPIRow) -> AgentUsage:
    minutes = None
    if row.number("turns_with_duration"):
        duration = Decimal(str(row.number("duration_ms")))
        minutes = float(
            (duration / 60_000).quantize(Decimal("0.1"), rounding=ROUND_HALF_UP)
        )
    return AgentUsage(
        conversations=int(row.number("conversations")) or None,
        turns=row.count,
        accounts=int(row.number("accounts")) if "accounts" in row.values else None,
        tokens=int(row.number("input") + row.number("output"))
        if row.number("turns_with_tokens")
        else None,
        minutes=minutes,
    )


async def _period_usage(
    store: BaseKPIStore | None,
    team_ids: list[TeamId],
    agent_ids: list[str],
    start: datetime,
    end: datetime,
) -> dict[str, AgentUsage] | None:
    rows = await _usage_rows(store, team_ids, agent_ids, start, end, [BY_AGENT_ID])
    if rows is None:
        return None
    usage: dict[str, AgentUsage] = {}
    for row in rows:
        if agent_id := row.text(BY_AGENT_ID.name):
            usage[agent_id] = _usage_values(row)
    return usage


async def _monthly_usage(
    store: BaseKPIStore | None,
    team_ids: list[TeamId],
    agent_ids: list[str],
    start: datetime,
    end: datetime,
) -> dict[tuple[str, str], AgentUsage] | None:
    month_bucket = GroupKey(bucket=TimeBucket(unit="month", tz=REPORT_ZONE.key))
    rows = await _usage_rows(
        store, team_ids, agent_ids, start, end, [BY_AGENT_ID, month_bucket]
    )
    if rows is None:
        return None
    usage: dict[tuple[str, str], AgentUsage] = {}
    for row in rows:
        month = row.key.get(TIMESTAMP)
        agent_id = row.text(BY_AGENT_ID.name)
        if isinstance(month, datetime) and agent_id:
            month_label = month.astimezone(REPORT_ZONE).date().isoformat()[:7]
            usage[agent_id, month_label] = _usage_values(row)
    return usage


def _read_result[T](result: T | BaseException) -> T:
    """Propagate a dependency failure once the other export reads have settled."""
    if isinstance(result, BaseException):
        raise result
    return result


async def _reserve_export(
    container: Annotated[ControlPlaneContainer, Depends(get_application_container)],
    user: Annotated[KeycloakUser, Depends(require_own_credential)],
) -> AsyncIterator[KeycloakUser]:
    rebac = container.get_rebac_engine()
    if not rebac.enabled:
        raise HTTPException(403, "compliance_export_requires_rebac")
    await rebac.check_user_permission_or_raise(
        user,
        OrganizationPermission.CAN_EXPORT_COMPLIANCE,
        ORGANIZATION_ID,
        consistency_token=RebacEngine.HIGHER_CONSISTENCY,
    )
    try:
        _exports.acquire_nowait()
    except anyio.WouldBlock as exc:
        raise HTTPException(429, "compliance_export_busy") from exc
    try:
        yield user
    finally:
        _exports.release()


@router.get(
    "/admin/compliance/export",
    operation_id="export_compliance_inventory",
    summary="Export Compliance teams, agents and usage as three Excel workbooks in a ZIP",
    response_class=Response,
    responses={200: {"content": {"application/zip": {}}}},
)
async def export_compliance_inventory(
    container: Annotated[ControlPlaneContainer, Depends(get_application_container)],
    user: Annotated[KeycloakUser, Depends(_reserve_export, scope="request")],
    months: Annotated[
        int | SkipJsonSchema[None],
        Query(
            ge=1,
            le=12,
            description="Closed calendar months. Defaults to 12 when dates are omitted.",
        ),
    ] = None,
    since: Annotated[
        date | SkipJsonSchema[None],
        Query(description="First day of a custom period in Europe/Paris."),
    ] = None,
    until: Annotated[
        date | Literal["now"] | SkipJsonSchema[None],
        Query(
            description="Inclusive last day in Europe/Paris, or now for the current time."
        ),
    ] = None,
    lang: Literal["fr", "en"] = "fr",
    agents_nickname_singular: Annotated[
        str, Query(min_length=1, max_length=200)
    ] = "Agent",
    agents_nickname_plural: Annotated[
        str, Query(min_length=1, max_length=200)
    ] = "Agents",
) -> Response:
    """Authorize the caller before reading platform-wide identities and inventory."""
    rebac = container.get_rebac_engine()
    now = datetime.now(REPORT_ZONE)
    start, end = _usage_bounds(now, months, since, until)
    period = bucket_starts(
        start, end - timedelta(microseconds=1), "month", REPORT_ZONE.key
    )
    if len(period) * len(MONTHLY_USAGE_COLUMNS) >= EXCEL_MAX_COLUMNS:
        raise HTTPException(413, "compliance_export_too_large")
    try:
        teams = sorted(
            (
                team
                for team in await container.get_team_metadata_store().list_all()
                if not is_personal_team_ref(team.id)
            ),
            key=lambda team: (team.name.casefold(), team.id),
        )
        team_ids = [team.id for team in teams]
        agent_limit = MAX_AGENT_MONTHS // len(period)
        agents = await container.get_agent_instance_store().list_all(
            team_ids=team_ids, limit=agent_limit + 1
        )
        if len(agents) > agent_limit:
            raise HTTPException(413, "compliance_export_too_large")
        memberships = await team_memberships_for_inventory(rebac, team_ids)
        directory_ids = {
            uid
            for membership in memberships.values()
            for ids in (
                membership.admin_ids,
                membership.editor_ids,
                membership.other_member_ids,
            )
            for uid in ids
        }
        directory_ids.update(
            uid
            for agent in agents
            for uid in (agent.created_by, agent.updated_by)
            if uid
        )
        kpi_store = container.get_kpi_store()
        agent_ids = [agent.agent_instance_id for agent in agents]
        (
            users_result,
            tools_result,
            period_result,
            monthly_result,
        ) = await asyncio.gather(
            get_users_by_ids(directory_ids, build_user_service_dependencies(container)),
            agent_tools_for_inventory(
                agents, build_product_service_dependencies(container), lang
            ),
            _period_usage(kpi_store, team_ids, agent_ids, start, end),
            _monthly_usage(kpi_store, team_ids, agent_ids, start, end),
            return_exceptions=True,
        )
        users = _read_result(users_result)
        agent_tools = _read_result(tools_result)
        period_usage = _read_result(period_result)
        monthly_usage = _read_result(monthly_result)
        archive = await anyio.to_thread.run_sync(
            build_archive,
            teams,
            agents,
            memberships,
            users,
            agent_tools,
            period_usage,
            monthly_usage,
            period,
            start,
            end,
            lang,
            now,
            AgentLabels(agents_nickname_singular, agents_nickname_plural),
        )
        emit_audit_log(
            "compliance.inventory.exported",
            actor_uid=user.uid,
            team_count=len(teams),
            agent_count=len(agents),
            months=len(period),
            since=start.isoformat(),
            until=end.isoformat(),
        )
        return _archive_response(archive, now.date())
    except WorkbookTooWideError as exc:
        raise HTTPException(413, "compliance_export_too_large") from exc
