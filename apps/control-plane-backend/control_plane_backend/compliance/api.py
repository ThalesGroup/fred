# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

"""Download a point-in-time governance inventory and retained usage figures."""

import asyncio
import logging
from datetime import datetime
from typing import Annotated, Literal

import anyio
from fastapi import APIRouter, Depends, HTTPException, Query, Response
from fred_core import ORGANIZATION_ID, KeycloakUser, OrganizationPermission, RebacEngine
from fred_core.common import TeamId, is_personal_team_ref
from fred_core.kpi.base_kpi_store import BaseKPIStore
from fred_core.kpi.kpi_reader_structures import (
    TIMESTAMP,
    GroupKey,
    KPIAgg,
    KPIQuery,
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

from control_plane_backend.app.container import ControlPlaneContainer
from control_plane_backend.app.dependencies import get_application_container
from control_plane_backend.compliance.workbook import REPORT_ZONE, build_archive
from control_plane_backend.kpi.export_texts import AgentLabels
from control_plane_backend.kpi.presets.analytics_agents import AGENT_TURNS, BY_AGENT_ID
from control_plane_backend.kpi.presets.common import TOKEN_SUMS
from control_plane_backend.product.dependencies import (
    build_product_service_dependencies,
)
from control_plane_backend.product.service import (
    assigned_capabilities_for_inventory,
    runtime_templates_for_inventory,
)
from control_plane_backend.teams.service import team_admins_and_member_counts
from control_plane_backend.users.dependencies import build_user_service_dependencies
from control_plane_backend.users.service import get_users_by_ids

router = APIRouter(tags=["Compliance"])
logger = logging.getLogger(__name__)
# Per-replica admission keeps repeated downloads from monopolizing shared pools.
_exports = anyio.Semaphore(2)


def _closed_months(end: datetime, months: int) -> list[datetime]:
    """Return each local month boundary preceding the current month."""
    current = end.year * 12 + end.month - 1
    return [
        datetime(index // 12, index % 12 + 1, 1, tzinfo=REPORT_ZONE)
        for index in range(current - months, current)
    ]


async def _monthly_usage(
    store: BaseKPIStore | None,
    team_ids: list[TeamId],
    start: datetime,
    end: datetime,
) -> dict[tuple[str, str], tuple[int, int, int | None]] | None:
    """Read retained turns by instance and month; None denotes an unavailable source."""
    if store is None:
        return None
    if not team_ids:
        return {}
    user_field = "dims.user_id"
    query = KPIQuery(
        where=all_of(
            AGENT_TURNS, eq("dims.team_id", *team_ids), between(start, lt=end)
        ),
        group_by=[
            BY_AGENT_ID,
            GroupKey(bucket=TimeBucket(unit="month", tz=REPORT_ZONE.key)),
        ],
        select=[
            *TOKEN_SUMS,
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
                    *(
                        exists(field)
                        for field in (
                            "quantities.input_tokens",
                            "quantities.output_tokens",
                        )
                    )
                ),
            ),
        ],
    )
    try:
        result = await anyio.to_thread.run_sync(store.query, query)
    except Exception as exc:
        logger.warning("Compliance usage query failed (%s)", type(exc).__name__)
        return None
    usage: dict[tuple[str, str], tuple[int, int, int | None]] = {}
    for row in result.rows:
        month = row.key.get(TIMESTAMP)
        agent_id = row.text(BY_AGENT_ID.name)
        if isinstance(month, datetime) and agent_id:
            usage[agent_id, month.astimezone(REPORT_ZONE).strftime("%Y-%m")] = (
                row.count,
                int(row.number("accounts")),
                int(row.number("input") + row.number("output"))
                if row.number("turns_with_tokens")
                else None,
            )
    return usage


def _read_result[T](result: T | BaseException) -> T:
    """Propagate a dependency failure once the other export reads have settled."""
    if isinstance(result, BaseException):
        raise result
    return result


@router.get(
    "/admin/compliance/export",
    operation_id="export_compliance_inventory",
    summary="Export the platform compliance inventory as two Excel workbooks in a ZIP",
    response_class=Response,
    responses={200: {"content": {"application/zip": {}}}},
)
async def export_compliance_inventory(
    container: Annotated[ControlPlaneContainer, Depends(get_application_container)],
    user: Annotated[KeycloakUser, Depends(require_own_credential)],
    months: Annotated[
        int, Query(ge=1, le=12, description="Number of closed calendar months.")
    ] = 12,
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
        now = datetime.now(REPORT_ZONE)
        end = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
        period = _closed_months(end, months)
        teams = sorted(
            (
                team
                for team in await container.get_team_metadata_store().list_all()
                if not is_personal_team_ref(team.id)
            ),
            key=lambda team: (team.name.casefold(), team.id),
        )
        team_ids = [team.id for team in teams]
        agents_result, memberships_result, usage_result = await asyncio.gather(
            container.get_agent_instance_store().list_all(team_ids=team_ids),
            team_admins_and_member_counts(rebac, team_ids),
            _monthly_usage(container.get_kpi_store(), team_ids, period[0], end),
            return_exceptions=True,
        )
        agents = _read_result(agents_result)
        memberships = _read_result(memberships_result)
        usage = _read_result(usage_result)
        admin_ids = {uid for ids, _ in memberships.values() for uid in ids}
        creator_ids = {agent.created_by for agent in agents if agent.created_by}
        deps = build_product_service_dependencies(container)
        users_result, templates_result = await asyncio.gather(
            get_users_by_ids(
                admin_ids | creator_ids, build_user_service_dependencies(container)
            ),
            runtime_templates_for_inventory(
                deps, {agent.source_runtime_id for agent in agents}
            ),
            return_exceptions=True,
        )
        users = _read_result(users_result)
        templates = _read_result(templates_result)
        assigned = await assigned_capabilities_for_inventory(deps, agents, templates)
        archive = await anyio.to_thread.run_sync(
            build_archive,
            teams,
            agents,
            memberships,
            users,
            templates,
            assigned,
            usage,
            period,
            lang,
            now,
            AgentLabels(agents_nickname_singular, agents_nickname_plural),
        )
        emit_audit_log(
            "compliance.inventory.exported",
            actor_uid=user.uid,
            team_count=len(teams),
            agent_count=len(agents),
            months=months,
        )
        return Response(
            archive,
            media_type="application/zip",
            headers={
                "Content-Disposition": f'attachment; filename="compliance_{now.date()}.zip"',
                "Cache-Control": "no-store",
            },
        )
    finally:
        _exports.release()
