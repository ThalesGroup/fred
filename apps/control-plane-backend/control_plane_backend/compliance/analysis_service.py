# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

import asyncio
import logging
from dataclasses import dataclass
from itertools import batched
from typing import Literal

import httpx
from fred_core import KeycloakUser
from fred_core.common import is_personal_team_ref
from fred_core.logs.audit_log import emit_audit_log
from fred_sdk.contracts.compliance_analysis import (
    MAX_COMPLIANCE_BATCH,
    MAX_COMPLIANCE_DESCRIPTION,
    ComplianceAnalysisKind,
    ComplianceBatchRequest,
    ComplianceBatchResult,
    ComplianceEntry,
    ComplianceFindingStatus,
)
from temporalio import activity
from temporalio.exceptions import ApplicationError

from control_plane_backend.app.container import ControlPlaneContainer
from control_plane_backend.compliance.access import require_compliance_access
from control_plane_backend.compliance.analysis_schemas import (
    ComplianceFinding,
    ComplianceReport,
)
from control_plane_backend.compliance.analysis_store import ComplianceAnalysisStore
from control_plane_backend.compliance.analysis_workflow import (
    ANALYZE_COMPLIANCE_ACTIVITY,
    AnalysisWork,
)
from control_plane_backend.models.base import utcnow

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class _Subject:
    team_id: str
    team_name: str
    agent_name: str
    team_description: str
    agent_description: str


def _finding(
    subject: _Subject,
    status: ComplianceFindingStatus,
    reason: str,
    legal_basis: str | None = None,
) -> ComplianceFinding:
    return ComplianceFinding(
        team_id=subject.team_id,
        team_name=subject.team_name,
        agent_name=subject.agent_name,
        status=status,
        reason=reason,
        legal_basis=legal_basis,
    )


async def _check_actor(container: ControlPlaneContainer, actor_id: str) -> None:
    await require_compliance_access(
        container.get_rebac_engine(),
        KeycloakUser(uid=actor_id, username=actor_id, roles=[]),
    )


class ComplianceAnalysisActivities:
    def __init__(self, container: ControlPlaneContainer) -> None:
        self._container = container

    async def _review_batch(
        self, url: str, body: ComplianceBatchRequest, subjects: tuple[_Subject, ...]
    ) -> tuple[list[ComplianceFinding], str]:
        headers = {"Authorization": await self._container.get_service_bearer()}
        async with asyncio.timeout(50):
            response = await self._container.get_runtime_http_client().post(
                url,
                headers=headers,
                json=body.model_dump(mode="json"),
                follow_redirects=False,
                timeout=httpx.Timeout(48, connect=5, pool=5),
            )
        response.raise_for_status()
        result = ComplianceBatchResult.model_validate_json(response.content)
        if sorted(row.index for row in result.decisions) != list(range(len(subjects))):
            raise ValueError("Invalid review coverage")
        return [
            _finding(subjects[row.index], row.status, row.reason, row.legal_basis)
            for row in result.decisions
            if row.status is not ComplianceFindingStatus.CLEAR
        ], result.model

    @activity.defn(name=ANALYZE_COMPLIANCE_ACTIVITY)
    async def analyze(self, work: AnalysisWork) -> None:
        try:
            await self._analyze(work)
        except Exception as exc:
            # Temporal failure messages must not preserve HTTP bodies or model output.
            logger.warning("Compliance analysis failed (%s)", type(exc).__name__)
            raise ApplicationError(
                "compliance_analysis_failed", non_retryable=True
            ) from None

    async def _analyze(self, work: AnalysisWork) -> None:
        container = self._container
        kind = ComplianceAnalysisKind(work.request.kind)
        language: Literal["en", "fr"] = "fr" if work.request.language == "fr" else "en"
        await _check_actor(container, work.request.actor_id)
        store = ComplianceAnalysisStore(container.get_pg_async_engine())
        prompt = await store.prompt()
        teams = {
            team.id: team
            for team in await container.get_team_metadata_store().list_all()
            if not is_personal_team_ref(team.id)
        }
        agents = (
            await container.get_agent_instance_store().list_all(team_ids=list(teams))
            if teams
            else []
        )
        subjects: list[_Subject] = []
        findings: list[ComplianceFinding] = []
        missing_description = (
            "La description déclarée ne permet pas de réaliser cette analyse."
            if language == "fr"
            else "The declared description is insufficient for this review."
        )
        for agent in agents:
            team = teams[agent.team_id]
            subject = _Subject(
                team_id=str(team.id),
                team_name=team.name,
                agent_name=agent.display_name,
                team_description=(team.description or "").strip()[
                    :MAX_COMPLIANCE_DESCRIPTION
                ],
                agent_description=(agent.description or "").strip()[
                    :MAX_COMPLIANCE_DESCRIPTION
                ],
            )
            if not subject.agent_description or (
                kind is ComplianceAnalysisKind.ALIGNMENT
                and not subject.team_description
            ):
                findings.append(
                    _finding(
                        subject,
                        ComplianceFindingStatus.NEEDS_REVIEW,
                        missing_description,
                    )
                )
            else:
                subjects.append(subject)

        models: set[str] = set()
        if subjects:
            source = next(
                (
                    source
                    for source in container.configuration.platform.runtime_catalog_sources
                    if source.enabled
                ),
                None,
            )
            if source is None:
                raise ApplicationError(
                    "compliance_runtime_unavailable", non_retryable=True
                )
            url = f"{source.base_url.rstrip('/')}/agents/internal/compliance-analysis"
            for offset, batch in enumerate(batched(subjects, MAX_COMPLIANCE_BATCH)):
                activity.heartbeat(offset)
                reviewed, actual_model = await self._review_batch(
                    url,
                    ComplianceBatchRequest(
                        kind=kind,
                        language=language,
                        prompt=prompt.text,
                        entries=[
                            ComplianceEntry(
                                index=index,
                                team_description=subject.team_description,
                                agent_description=subject.agent_description,
                            )
                            for index, subject in enumerate(batch)
                        ],
                    ),
                    batch,
                )
                models.add(actual_model)
                findings.extend(reviewed)

        await _check_actor(container, work.request.actor_id)
        await store.save(
            ComplianceReport(
                kind=kind,
                language=language,
                generated_at=utcnow(),
                prompt_version=prompt.version,
                total_agents=len(agents),
                models=sorted(models),
                findings=findings,
            ),
            work.started_at,
        )
        emit_audit_log(
            "compliance.analysis.completed",
            actor_uid=work.request.actor_id,
            kind=kind.value,
            agent_count=len(agents),
            findings_count=len(findings),
            prompt_version=prompt.version,
        )
