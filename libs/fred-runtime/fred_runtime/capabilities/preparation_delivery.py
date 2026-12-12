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
from fred_core.scheduler import SchedulerBackend, resolve_scheduler_backend
from fred_core.security.fork_workload import loopback_service

from fred_runtime.app.config import AgentPodConfig
from fred_runtime.app.dependencies import get_pod_container_from_app
from fred_runtime.capabilities.registry import CapabilityRegistry
from fred_runtime.capabilities.text_client import KnowledgeFlowTextClient
from fred_runtime.capabilities.vision_client import KnowledgeFlowVisionClient

logger = logging.getLogger(__name__)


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

    from fred_runtime.capabilities.preparation_worker import (
        CapabilityPreparationActivities,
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
            app.state.preparation_operations = CapabilityPreparationActivities(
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
        operations: CapabilityPreparationActivities = (
            request.app.state.preparation_operations
        )
        # The Control Plane background task awaits this private request. Its
        # per-job token is validated by /work before any file or model access.
        async with slots:
            if not await operations.run_in_process(
                str(preparation_id), str(token), enabled
            ):
                raise HTTPException(404, "preparation_unavailable")
            try:
                await operations.cleanup_once()
            except Exception:
                logger.warning("Preparation cleanup deferred", exc_info=True)
        return Response(status_code=204)

    router.include_router(internal)
