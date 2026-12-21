# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Generic Temporal worker for installed capability preparation hooks."""

from __future__ import annotations

import asyncio
import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

import httpx
from fred_core.model.policy_decision import BlockedAsset
from fred_core.security.backend_to_backend_auth import (
    M2MAuthConfig,
    M2MBearerAuth,
    M2MTokenProvider,
)
from fred_pod.security.oidc_endpoints import resolve_endpoints
from temporalio import activity
from temporalio.client import Client
from temporalio.contrib.pydantic import pydantic_data_converter
from temporalio.exceptions import ApplicationError
from temporalio.worker import Worker
from temporalio.worker.workflow_sandbox import (
    SandboxedWorkflowRunner,
    SandboxRestrictions,
)

from fred_runtime.app.config import AgentPodConfig
from fred_runtime.app.filesystem_factory import build_runtime_filesystem
from fred_runtime.capabilities.preparation_service import (
    AssetPolicyBlocked,
    PreparationService,
    RetryablePreparationError,
)
from fred_runtime.capabilities.preparation_workflow import CapabilityPreparationWorkflow
from fred_runtime.capabilities.registry import boot_capability_registry
from fred_runtime.capabilities.text_client import KnowledgeFlowTextClient
from fred_runtime.capabilities.vision_client import KnowledgeFlowVisionClient

logger = logging.getLogger(__name__)


def build_workflow_runner() -> SandboxedWorkflowRunner:
    # The package initializer imports HTTP clients, which Temporal cannot reload in its sandbox.
    return SandboxedWorkflowRunner(
        restrictions=SandboxRestrictions.default.with_passthrough_modules(
            "fred_runtime"
        )
    )


@asynccontextmanager
async def _heartbeats() -> AsyncIterator[None]:
    async def pulse() -> None:
        while True:
            activity.heartbeat()
            await asyncio.sleep(30)

    task = asyncio.create_task(pulse())
    try:
        yield
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)


class CapabilityPreparationActivities:
    """Keep the activity wire signatures and Temporal context in this adapter."""

    def __init__(self, service: PreparationService) -> None:
        self._service = service

    @activity.defn(name="plan_capability_preparation")
    async def plan_capability_preparation(
        self, preparation_id: str, worker_token: str
    ) -> tuple[bool, int, int]:
        return await self._service.plan_capability_preparation(
            preparation_id, worker_token
        )

    @activity.defn(name="begin_parallel_preparation")
    async def begin_parallel_preparation(
        self, preparation_id: str, attempt: int, worker_token: str
    ) -> bool:
        return await self._service.begin_parallel_preparation(
            preparation_id, attempt, worker_token
        )

    @activity.defn(name="prepare_capability_asset")
    async def prepare_capability_asset(
        self, preparation_id: str, attempt: int, index: int, worker_token: str
    ) -> str:
        async with _heartbeats():
            try:
                return await self._service.prepare_capability_asset(
                    preparation_id, attempt, index, worker_token
                )
            except AssetPolicyBlocked as exc:
                raise ApplicationError(
                    "Asset analysis blocked",
                    exc.blocked.model_dump_json(),
                    type=exc.blocked.notice.code,
                    non_retryable=True,
                ) from None

    @activity.defn(name="complete_parallel_preparation")
    async def complete_parallel_preparation(
        self,
        preparation_id: str,
        attempt: int,
        references: list[str],
        worker_token: str,
    ) -> None:
        await self._service.complete_parallel_preparation(
            preparation_id, attempt, references, worker_token
        )

    @activity.defn(name="cleanup_parallel_preparation")
    async def cleanup_parallel_preparation(
        self, preparation_id: str, attempt: int
    ) -> None:
        await self._service.cleanup_parallel_preparation(preparation_id, attempt)

    @activity.defn(name="fail_parallel_preparation")
    async def fail_parallel_preparation(
        self,
        preparation_id: str,
        attempt: int,
        worker_token: str,
        blocked: str | list[str] | None = None,
    ) -> None:
        # Single-file histories carry the decision directly.
        decisions = [blocked] if isinstance(blocked, str) else blocked
        await self._service.fail_parallel_preparation(
            preparation_id,
            attempt,
            worker_token,
            [BlockedAsset.model_validate_json(item) for item in decisions]
            if decisions
            else None,
        )

    @activity.defn(name="prepare_capability")
    async def prepare_capability(self, preparation_id: str, worker_token: str) -> None:
        async with _heartbeats():
            try:
                await self._service.prepare_once(
                    preparation_id, activity.info().attempt, worker_token
                )
            except RetryablePreparationError as exc:
                raise ApplicationError(str(exc)) from exc.__cause__


async def run_preparation_worker(config: AgentPodConfig) -> None:
    if config.platform.control_plane_url is None:
        raise ValueError("Preparation worker needs platform.control_plane_url")
    registry = boot_capability_registry()
    filesystem = await build_runtime_filesystem(config.storage.object_store)
    auth = None
    m2m = config.security.m2m
    if m2m.enabled:
        token_endpoint = resolve_endpoints(
            provider=m2m.provider,
            realm_url=str(m2m.realm_url).rstrip("/"),
            token_url=str(m2m.token_url) if m2m.token_url else None,
        ).token_endpoint
        auth = M2MBearerAuth(
            M2MTokenProvider(
                M2MAuthConfig(
                    keycloak_realm_url=str(m2m.realm_url).rstrip("/"),
                    client_id=m2m.client_id,
                    secret_env=m2m.secret_env_var,
                    scope=m2m.scope,
                    token_url_override=token_endpoint,
                )
            )
        )
    temporal = config.scheduler.temporal
    temporal_client = await Client.connect(
        target_host=temporal.host,
        namespace=temporal.namespace,
        data_converter=pydantic_data_converter,
    )
    async with (
        httpx.AsyncClient(
            base_url=config.platform.control_plane_url.rstrip("/"),
            auth=auth,
            timeout=httpx.Timeout(60.0, connect=5.0),
        ) as http_client,
        httpx.AsyncClient(
            base_url=config.ai.knowledge_flow_url.rstrip("/"),
            auth=auth,
            timeout=httpx.Timeout(70.0, connect=5.0),
        ) as vision_http_client,
    ):
        service = PreparationService(
            registry,
            http_client,
            filesystem,
            config,
            KnowledgeFlowVisionClient(vision_http_client),
            KnowledgeFlowTextClient(vision_http_client),
        )
        activities = CapabilityPreparationActivities(service)
        worker = Worker(
            client=temporal_client,
            task_queue=f"capability-preparation-{config.app.runtime_id}",
            workflows=[CapabilityPreparationWorkflow],
            activities=[
                activities.plan_capability_preparation,
                activities.begin_parallel_preparation,
                activities.prepare_capability_asset,
                activities.complete_parallel_preparation,
                activities.cleanup_parallel_preparation,
                activities.fail_parallel_preparation,
                activities.prepare_capability,
            ],
            max_concurrent_activities=config.preparation.max_concurrent_jobs,
            workflow_runner=build_workflow_runner(),
        )
        logger.info(
            "Capability preparation worker ready: runtime=%s concurrency=%s",
            config.app.runtime_id,
            config.preparation.max_concurrent_jobs,
        )

        async def cleanup_loop() -> None:
            while True:
                try:
                    await service.cleanup_once()
                except Exception:
                    logger.exception("Capability preparation cleanup pass failed")
                await asyncio.sleep(60)

        cleanup_task = asyncio.create_task(cleanup_loop())
        try:
            await worker.run()
        finally:
            cleanup_task.cancel()
            await asyncio.gather(cleanup_task, return_exceptions=True)
