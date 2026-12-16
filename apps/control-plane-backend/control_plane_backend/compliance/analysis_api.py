# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

import asyncio
from datetime import timedelta
from typing import Annotated, Literal

from fastapi import APIRouter, Body, Depends, HTTPException, Response
from fred_core import KeycloakUser
from fred_core.common import TeamId
from fred_core.logs.audit_log import emit_audit_log
from fred_core.scheduler.backend import SchedulerBackend
from fred_core.security.oidc import require_own_credential
from fred_sdk.contracts.compliance_analysis import ComplianceAnalysisKind
from temporalio.client import WorkflowExecutionStatus
from temporalio.common import WorkflowIDReusePolicy
from temporalio.exceptions import WorkflowAlreadyStartedError
from temporalio.service import RPCError, RPCStatusCode

from control_plane_backend.app.container import ControlPlaneContainer
from control_plane_backend.app.dependencies import get_application_container
from control_plane_backend.compliance.access import (
    person_name,
    require_compliance_access,
)
from control_plane_backend.compliance.analysis_schemas import (
    ComplianceAdminContact,
    ComplianceAnalysisState,
    CompliancePrompt,
    ComplianceReport,
    UpdateCompliancePrompt,
)
from control_plane_backend.compliance.analysis_store import ComplianceAnalysisStore
from control_plane_backend.compliance.analysis_workflow import (
    AnalysisRequest,
    ComplianceAnalysisWorkflow,
    analysis_queue,
    analysis_workflow_id,
)
from control_plane_backend.teams.service import team_admins_and_member_counts
from control_plane_backend.users.dependencies import build_user_service_dependencies
from control_plane_backend.users.service import get_users_by_ids

router = APIRouter(prefix="/admin/compliance", tags=["Compliance"])
_RPC_TIMEOUT = timedelta(seconds=5)
_Container = Annotated[ControlPlaneContainer, Depends(get_application_container)]


async def _authorized_user(
    container: _Container,
    user: Annotated[KeycloakUser, Depends(require_own_credential)],
) -> KeycloakUser:
    await require_compliance_access(container.get_rebac_engine(), user)
    return user


_User = Annotated[KeycloakUser, Depends(_authorized_user)]


def _available(container: ControlPlaneContainer) -> bool:
    return (
        container.get_scheduler_backend() == SchedulerBackend.TEMPORAL
        and container.configuration.security.m2m.enabled
        and any(
            source.enabled
            for source in container.configuration.platform.runtime_catalog_sources
        )
    )


async def _contacts(
    container: ControlPlaneContainer, report: ComplianceReport | None
) -> dict[str, list[ComplianceAdminContact]]:
    team_ids = (
        sorted({TeamId(row.team_id) for row in report.findings}) if report else []
    )
    if not team_ids:
        return {}
    memberships = await team_admins_and_member_counts(
        container.get_rebac_engine(), team_ids
    )
    users = await get_users_by_ids(
        {uid for ids, _ in memberships.values() for uid in ids},
        build_user_service_dependencies(container),
    )
    contacts = {}
    for team_id, (ids, _) in memberships.items():
        entries = []
        for uid in sorted(ids):
            user = users.get(uid)
            entries.append(
                ComplianceAdminContact(
                    name=person_name(user) if user else None,
                    email=user.email if user else None,
                )
            )
        contacts[str(team_id)] = sorted(
            entries, key=lambda contact: (contact.name or "").casefold()
        )
    return contacts


@router.get("/analysis-prompt", operation_id="get_compliance_analysis_prompt")
async def get_analysis_prompt(
    container: _Container, _: _User, response: Response
) -> CompliancePrompt:
    response.headers["Cache-Control"] = "no-store"
    return await ComplianceAnalysisStore(container.get_pg_async_engine()).prompt()


@router.put("/analysis-prompt", operation_id="update_compliance_analysis_prompt")
async def update_analysis_prompt(
    container: _Container, user: _User, body: UpdateCompliancePrompt, response: Response
) -> CompliancePrompt:
    response.headers["Cache-Control"] = "no-store"
    result = await ComplianceAnalysisStore(
        container.get_pg_async_engine()
    ).update_prompt(body.text, body.version, user.uid)
    if result is None:
        raise HTTPException(409, "compliance_prompt_changed")
    emit_audit_log(
        "compliance.prompt.updated", actor_uid=user.uid, version=result.version
    )
    return result


async def _analysis_status(
    container: ControlPlaneContainer, kind: ComplianceAnalysisKind
) -> Literal["idle", "running", "failed", "unavailable"]:
    if not _available(container):
        return "unavailable"
    try:
        async with asyncio.timeout(10):
            client = await container.get_temporal_client_provider().get_client()
            queue = container.configuration.scheduler.temporal.task_queue
            handle = client.get_workflow_handle(analysis_workflow_id(queue, kind.value))
            result = await handle.describe(rpc_timeout=_RPC_TIMEOUT)
    except RPCError as exc:
        return "idle" if exc.status == RPCStatusCode.NOT_FOUND else "unavailable"
    except (TimeoutError, RuntimeError):
        return "unavailable"
    if result.status == WorkflowExecutionStatus.RUNNING:
        return "running"
    return "idle" if result.status == WorkflowExecutionStatus.COMPLETED else "failed"


@router.get("/analyses/{kind}", operation_id="get_compliance_analysis")
async def get_analysis(
    kind: ComplianceAnalysisKind, container: _Container, _: _User, response: Response
) -> ComplianceAnalysisState:
    response.headers["Cache-Control"] = "no-store"
    status = await _analysis_status(container, kind)
    report = await ComplianceAnalysisStore(container.get_pg_async_engine()).latest(kind)
    return ComplianceAnalysisState(
        status=status, report=report, contacts=await _contacts(container, report)
    )


@router.post(
    "/analyses/{kind}", operation_id="start_compliance_analysis", status_code=202
)
async def start_analysis(
    kind: ComplianceAnalysisKind,
    container: _Container,
    user: _User,
    language: Annotated[Literal["en", "fr"], Body(embed=True)] = "fr",
) -> ComplianceAnalysisState:
    if not _available(container):
        raise HTTPException(503, "compliance_analysis_unavailable")
    try:
        async with asyncio.timeout(10):
            client = await container.get_temporal_client_provider().get_client()
            queue = container.configuration.scheduler.temporal.task_queue
            await client.start_workflow(
                ComplianceAnalysisWorkflow.run,
                AnalysisRequest(kind.value, language, user.uid),
                id=analysis_workflow_id(queue, kind.value),
                task_queue=analysis_queue(queue),
                id_reuse_policy=WorkflowIDReusePolicy.ALLOW_DUPLICATE,
                execution_timeout=timedelta(hours=2),
                rpc_timeout=_RPC_TIMEOUT,
            )
    except WorkflowAlreadyStartedError:
        pass
    except (RPCError, TimeoutError, RuntimeError):
        raise HTTPException(503, "compliance_analysis_unavailable") from None
    else:
        emit_audit_log(
            "compliance.analysis.requested", actor_uid=user.uid, kind=kind.value
        )
    return ComplianceAnalysisState(status="running")
