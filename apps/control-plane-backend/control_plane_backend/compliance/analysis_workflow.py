# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

from dataclasses import dataclass
from datetime import datetime, timedelta

from temporalio import workflow
from temporalio.common import RetryPolicy

ANALYZE_COMPLIANCE_ACTIVITY = "analyze_compliance_inventory"


def analysis_queue(queue: str) -> str:
    return f"{queue}-compliance"


def analysis_workflow_id(queue: str, kind: str) -> str:
    return f"{analysis_queue(queue)}/{kind}"


@dataclass(frozen=True)
class AnalysisRequest:
    kind: str
    language: str
    actor_id: str


@dataclass(frozen=True)
class AnalysisWork:
    request: AnalysisRequest
    started_at: datetime


@workflow.defn
class ComplianceAnalysisWorkflow:
    @workflow.run
    async def run(self, request: AnalysisRequest) -> None:
        await workflow.execute_activity(
            ANALYZE_COMPLIANCE_ACTIVITY,
            AnalysisWork(request, workflow.now()),
            start_to_close_timeout=timedelta(minutes=90),
            heartbeat_timeout=timedelta(minutes=3),
            retry_policy=RetryPolicy(maximum_attempts=2),
        )
