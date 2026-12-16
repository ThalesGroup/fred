# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from typing import cast
from unittest.mock import AsyncMock, Mock

import httpx
import pytest
from fastapi import FastAPI, HTTPException
from fred_core import KeycloakUser, OrganizationPermission
from fred_core.common import TeamId
from fred_core.scheduler.backend import SchedulerBackend
from fred_core.teams.metadata_store import TeamMetadata
from fred_sdk.contracts.compliance_analysis import ComplianceAnalysisKind

from control_plane_backend.app.container import ControlPlaneContainer
from control_plane_backend.app.dependencies import get_application_container
from control_plane_backend.compliance import analysis_api
from control_plane_backend.compliance.analysis_service import (
    ComplianceAnalysisActivities,
)
from control_plane_backend.compliance.analysis_store import ComplianceAnalysisStore
from control_plane_backend.compliance.analysis_workflow import (
    AnalysisRequest,
    AnalysisWork,
)


def _rebac():
    async def authorize(user, permission, *args, **kwargs):
        assert permission is OrganizationPermission.CAN_EXPORT_COMPLIANCE
        if user.uid != "officer":
            raise HTTPException(403)

    return SimpleNamespace(
        enabled=True, check_user_permission_or_raise=AsyncMock(side_effect=authorize)
    )


@pytest.mark.asyncio
async def test_compliance_launch_and_prompt_require_authority_and_current_revision(
    control_plane_sql_engine,
):
    client = SimpleNamespace(start_workflow=AsyncMock())
    runtime = SimpleNamespace(enabled=True, base_url="http://runtime")
    rebac = _rebac()
    container = SimpleNamespace(
        configuration=SimpleNamespace(
            security=SimpleNamespace(m2m=SimpleNamespace(enabled=True)),
            platform=SimpleNamespace(runtime_catalog_sources=[runtime]),
            scheduler=SimpleNamespace(
                temporal=SimpleNamespace(task_queue="control-plane")
            ),
        ),
        get_pg_async_engine=lambda: control_plane_sql_engine,
        get_rebac_engine=lambda: rebac,
        get_scheduler_backend=lambda: SchedulerBackend.TEMPORAL,
        get_temporal_client_provider=lambda: SimpleNamespace(
            get_client=AsyncMock(return_value=client)
        ),
    )
    app = FastAPI()
    app.include_router(analysis_api.router)
    app.dependency_overrides[get_application_container] = lambda: container
    caller = "visitor"
    app.dependency_overrides[analysis_api.require_own_credential] = lambda: (
        KeycloakUser(uid=caller, username=caller, roles=[])
    )
    base = "/admin/compliance"
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as browser:
        forbidden = await browser.post(
            f"{base}/analyses/ai_act", json={"language": "fr"}
        )
        assert forbidden.status_code == 403
        assert (await browser.get(f"{base}/analysis-prompt")).status_code == 403
        assert (await browser.get(f"{base}/analyses/ai_act")).status_code == 403
        client.start_workflow.assert_not_awaited()

        caller = "officer"
        original = (await browser.get(f"{base}/analysis-prompt")).json()
        assert "Annex III.4(a)" in original["text"]
        custom = {
            "text": "Check recruitment use cases.",
            "version": original["version"],
        }
        revised = await browser.put(f"{base}/analysis-prompt", json=custom)
        assert (
            revised.status_code == 200
            and revised.json()["version"] != original["version"]
        )
        assert (
            await browser.put(f"{base}/analysis-prompt", json=custom)
        ).status_code == 409
        launched = await browser.post(
            f"{base}/analyses/ai_act", json={"language": "fr"}
        )
        assert launched.status_code == 202 and launched.json()["status"] == "running"
    assert (
        client.start_workflow.await_args.kwargs["id"]
        == "control-plane-compliance/ai_act"
    )


@pytest.mark.asyncio
async def test_compliance_sends_descriptions_only_and_keeps_latest_report(
    control_plane_sql_engine, monkeypatch
):
    team = TeamMetadata(
        id=TeamId("north"), name="North team", description="Human resources"
    )
    hidden = TeamMetadata(
        id=TeamId("personal-other"), name="Personal", description="Personal"
    )
    agents = [
        SimpleNamespace(
            team_id=team.id,
            display_name="Candidate reviewer",
            description="Ranks job applications",
        ),
        SimpleNamespace(team_id=team.id, display_name="Unknown Lumi", description=None),
    ]
    runtime = Mock()
    runtime.post = AsyncMock(
        return_value=httpx.Response(
            200,
            json={
                "model": "model-test",
                "decisions": [
                    {
                        "index": 0,
                        "status": "flagged",
                        "reason": "Ranks candidates",
                        "legal_basis": "Annex III.4(a)",
                    }
                ],
            },
            request=httpx.Request("POST", "http://runtime"),
        )
    )
    container = cast(
        ControlPlaneContainer,
        SimpleNamespace(
            configuration=SimpleNamespace(
                platform=SimpleNamespace(
                    runtime_catalog_sources=[
                        SimpleNamespace(enabled=True, base_url="http://runtime")
                    ]
                )
            ),
            get_pg_async_engine=lambda: control_plane_sql_engine,
            get_rebac_engine=_rebac,
            get_team_metadata_store=lambda: SimpleNamespace(
                list_all=AsyncMock(return_value=[team, hidden])
            ),
            get_agent_instance_store=lambda: SimpleNamespace(
                list_all=AsyncMock(return_value=agents)
            ),
            get_runtime_http_client=lambda: runtime,
            get_service_bearer=AsyncMock(return_value="Bearer test"),
        ),
    )
    monkeypatch.setattr(
        "control_plane_backend.compliance.analysis_service.activity.heartbeat",
        lambda _: None,
    )
    at = datetime(2026, 12, 16, tzinfo=timezone.utc)
    activities = ComplianceAnalysisActivities(container)
    await activities.analyze(
        AnalysisWork(AnalysisRequest("ai_act", "fr", "officer"), at)
    )
    sent = runtime.post.await_args.kwargs["json"]
    assert sent["entries"] == [
        {
            "index": 0,
            "team_description": "Human resources",
            "agent_description": "Ranks job applications",
        }
    ]
    assert "Candidate reviewer" not in str(sent)
    store = ComplianceAnalysisStore(control_plane_sql_engine)
    report = await store.latest(ComplianceAnalysisKind.AI_ACT)
    assert report is not None and report.total_agents == 2
    assert [str(row.status) for row in report.findings] == ["needs_review", "flagged"]
    assert report.findings[1].team_name == "North team"
    assert report.findings[1].legal_basis == "Annex III.4(a)"
    await store.save(
        report.model_copy(update={"findings": []}), at - timedelta(seconds=1)
    )
    assert await store.latest(ComplianceAnalysisKind.AI_ACT) == report
    assert await store.latest(ComplianceAnalysisKind.ALIGNMENT) is None
