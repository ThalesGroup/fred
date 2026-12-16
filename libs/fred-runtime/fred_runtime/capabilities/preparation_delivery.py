# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Private in-process execution for the single-user development API."""

from __future__ import annotations

import asyncio
import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Annotated
from uuid import UUID

import httpx
from fastapi import APIRouter, FastAPI, Header, HTTPException, Request, Response
from fred_core.conversation_trace import is_local_trace_request
from fred_core.model.diagnostics import exception_chain
from fred_core.scheduler import SchedulerBackend, resolve_scheduler_backend
from fred_core.security.fork_workload import loopback_service

from fred_runtime.app.config import AgentPodConfig
from fred_runtime.app.dependencies import get_pod_container_from_app
from fred_runtime.capabilities.preparation_service import (
    AssetPolicyBlocked,
    PreparationService,
)
from fred_runtime.capabilities.registry import CapabilityRegistry
from fred_runtime.capabilities.text_client import KnowledgeFlowTextClient
from fred_runtime.capabilities.vision_client import KnowledgeFlowVisionClient

logger = logging.getLogger(__name__)


async def run_in_process(
    service: PreparationService,
    preparation_id: str,
    worker_token: str,
    enabled: tuple[str, ...],
) -> bool:
    """Execute one local attempt. A manual retry gets a new preparation ID."""
    work = await service.get_work(preparation_id, worker_token)
    if work is None or work.attempt or work.capability_id not in enabled:
        return False
    _, spec = service.resolve_capability(work)
    attempt = 1
    async with asyncio.timeout(spec.timeout_seconds):
        if not spec.parallel_assets:
            await service.prepare_once(
                preparation_id, attempt, worker_token, retry_on_failure=False
            )
            return True
        if not await service.begin_parallel_preparation(
            preparation_id, attempt, worker_token
        ):
            return False

        # The input contract bounds the number of assets. Wait for sibling
        # cancellation before cleanup and preserve input order on success.
        try:
            async with asyncio.TaskGroup() as group:
                tasks = [
                    group.create_task(
                        service.prepare_capability_asset(
                            preparation_id, attempt, index, worker_token
                        )
                    )
                    for index in range(len(work.assets))
                ]
            await service.complete_parallel_preparation(
                preparation_id, attempt, [task.result() for task in tasks], worker_token
            )
        except Exception as exc:
            chain, _ = exception_chain(exc)
            blocked = next(
                (
                    error.blocked
                    for error in chain
                    if isinstance(error, AssetPolicyBlocked)
                ),
                None,
            )
            # Publication may have committed even if the response was lost.
            # Only an accepted failure proves the files are safe to remove.
            failure = await service.fail_parallel_preparation(
                preparation_id, attempt, worker_token, blocked
            )
            if failure is not None and failure.json()["accepted"] is True:
                await service.cleanup_parallel_preparation(preparation_id, attempt)
    return True


def mount_preparation_delivery(
    router: APIRouter, config: AgentPodConfig, registry: CapabilityRegistry
) -> None:
    enabled = config.preparation.enabled_capabilities
    if (
        not enabled
        or not config.scheduler.enabled
        or resolve_scheduler_backend(config.scheduler.backend)
        != SchedulerBackend.MEMORY
    ):
        return
    security = config.security
    control = config.platform.control_plane_url or ""
    knowledge = config.ai.knowledge_flow_url
    if (
        security.profile
        or security.user.enabled
        or security.m2m.enabled
        or (security.rebac and security.rebac.enabled)
        or not loopback_service(control)
        or not loopback_service(knowledge)
    ):
        raise ValueError(
            "In-process template preparation requires the single-user loopback stack"
        )

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        # Share the pod filesystem and one pool per service across jobs. Keep
        # worker tokens off environment proxies and out of the browser.
        async with (
            httpx.AsyncClient(
                base_url=control, trust_env=False, timeout=httpx.Timeout(60, connect=5)
            ) as client,
            httpx.AsyncClient(
                base_url=knowledge,
                trust_env=False,
                timeout=httpx.Timeout(70, connect=5),
            ) as models,
        ):
            app.state.preparation_service = PreparationService(
                registry,
                client,
                get_pod_container_from_app(app).get_filesystem(),
                config,
                vision_client=KnowledgeFlowVisionClient(models),
                text_client=KnowledgeFlowTextClient(models),
            )
            yield

    internal = APIRouter(lifespan=lifespan, include_in_schema=False)
    slots = asyncio.Semaphore(config.preparation.max_concurrent_jobs)

    @internal.post("/internal/capability-preparations/{preparation_id}/run")
    async def run(
        request: Request,
        preparation_id: UUID,
        token: Annotated[UUID, Header(alias="X-Preparation-Token")],
    ) -> Response:
        if not request.client or not is_local_trace_request(
            request.client.host, request.url.hostname
        ):
            raise HTTPException(403, "local_preparation_requires_loopback")
        service: PreparationService = request.app.state.preparation_service
        # The Control Plane background task awaits this private request. Its
        # per-job token is validated by /work before any file or model access.
        async with slots:
            if not await run_in_process(
                service, str(preparation_id), str(token), enabled
            ):
                raise HTTPException(404, "preparation_unavailable")
            try:
                await service.cleanup_once()
            except Exception:
                logger.warning("Preparation cleanup deferred", exc_info=True)
        return Response(status_code=204)

    router.include_router(internal)
