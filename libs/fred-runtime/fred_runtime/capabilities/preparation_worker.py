# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Shared capability preparation operations and their Temporal worker."""

from __future__ import annotations

import asyncio
import hashlib
import logging
from collections.abc import Mapping
from uuid import UUID

import httpx
from fred_core.filesystem.structures import BaseFilesystem
from fred_core.security.backend_to_backend_auth import (
    M2MAuthConfig,
    M2MBearerAuth,
    M2MTokenProvider,
)
from fred_pod.security.oidc_endpoints import resolve_endpoints
from fred_sdk.contracts.capability.preparation import (
    PreparationAsset,
    PreparationContext,
    PreparationResult,
    PreparationWork,
)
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
from fred_runtime.capabilities.preparation_workflow import CapabilityPreparationWorkflow
from fred_runtime.capabilities.registry import (
    CapabilityRegistry,
    boot_capability_registry,
)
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


class WorkerAssetReader:
    def __init__(
        self, client: httpx.AsyncClient, work: PreparationWork, worker_token: str
    ) -> None:
        self._client = client
        self._preparation_id = work.preparation_id
        self._assets = {asset.asset_id: asset for asset in work.assets}
        self._headers = {"X-Preparation-Token": worker_token}

    async def read(self, asset_id: UUID) -> bytes:
        asset: PreparationAsset | None = self._assets.get(asset_id)
        if asset is None:
            raise ValueError("Asset is outside the preparation")
        response = await self._client.get(
            f"/internal/capability-preparations/{self._preparation_id}/assets/{asset_id}",
            headers=self._headers,
        )
        response.raise_for_status()
        content = response.content
        if (
            len(content) != asset.size
            or hashlib.sha256(content).hexdigest() != asset.sha256
        ):
            raise ValueError("Preparation asset integrity check failed")
        return content


class WorkerArtifactStore:
    def __init__(
        self, filesystem: BaseFilesystem, preparation_id: UUID, attempt: int
    ) -> None:
        self._filesystem = filesystem
        self.prefix = f"capability-results/{preparation_id}/{attempt}/"
        self._writes = 0
        self._bytes = 0
        self._written_paths: set[str] = set()
        self._directory_ready = False

    def _require_path(self, path: str) -> None:
        if not path.startswith(self.prefix) or ".." in path.split("/"):
            raise ValueError("Artifact path is outside the preparation attempt")

    async def write(self, path: str, content: bytes) -> None:
        self._require_path(path)
        if (
            len(content) > 64 * 1024 * 1024
            or self._writes >= 128
            or self._bytes + len(content) > 256 * 1024 * 1024
        ):
            raise ValueError("Preparation artifacts exceed the bounded output budget")
        self._writes += 1
        self._bytes += len(content)
        self._written_paths.add(path)
        if not self._directory_ready:
            await self._filesystem.mkdir(self.prefix.rstrip("/"))
            self._directory_ready = True
        await self._filesystem.write(path, content)

    async def read(self, path: str) -> bytes:
        self._require_path(path)
        return await self._filesystem.read(path)

    async def delete(self, path: str) -> None:
        self._require_path(path)
        await self._filesystem.delete(path)

    async def exists(self, path: str) -> bool:
        self._require_path(path)
        return await self._filesystem.exists(path)

    async def cleanup_failed_attempt(self) -> None:
        for path in sorted(self._written_paths):
            await self._filesystem.delete(path)


class CapabilityPreparationActivities:
    def __init__(
        self,
        registry: CapabilityRegistry,
        client: httpx.AsyncClient,
        filesystem: BaseFilesystem,
        config: AgentPodConfig,
        vision_client: KnowledgeFlowVisionClient | None = None,
        text_client: KnowledgeFlowTextClient | None = None,
    ) -> None:
        self._registry = registry
        self._client = client
        self._filesystem = filesystem
        self._runtime_id = config.app.runtime_id
        self._vision_client = vision_client
        self._text_client = text_client
        self._semaphores = {
            capability_id: asyncio.Semaphore(
                config.preparation.per_capability_concurrency.get(capability_id, 1)
            )
            for capability_id in registry.ids()
        }

    async def _work(
        self, preparation_id: str, worker_token: str
    ) -> PreparationWork | None:
        response = await self._client.get(
            f"/internal/capability-preparations/{preparation_id}/work",
            headers={"X-Preparation-Token": worker_token},
        )
        if response.status_code == 404:
            return None
        response.raise_for_status()
        return PreparationWork.model_validate(response.json())

    def _capability(self, work: PreparationWork):
        if (
            work.runtime_id != self._runtime_id
            or work.capability_id not in self._registry
        ):
            raise ValueError("Preparation capability is unavailable")
        capability = self._registry.capability(work.capability_id)
        spec = capability.manifest.preparation
        if spec is None or spec.rules_version != work.rules_version:
            raise ValueError("Preparation rules are unavailable")
        return capability, spec

    @activity.defn(name="plan_capability_preparation")
    async def plan_capability_preparation(
        self, preparation_id: str, worker_token: str
    ) -> tuple[bool, int, int]:
        work = await self._work(preparation_id, worker_token)
        if work is None:
            return False, 0, 0
        try:
            _, spec = self._capability(work)
        except ValueError:
            return False, len(work.assets) or 1, work.max_attempts
        return spec.parallel_assets, len(work.assets) or 1, work.max_attempts

    @activity.defn(name="begin_parallel_preparation")
    async def begin_parallel_preparation(
        self, preparation_id: str, attempt: int, worker_token: str
    ) -> bool:
        response = await self._client.post(
            f"/internal/capability-preparations/{preparation_id}/attempts/{attempt}",
            headers={"X-Preparation-Token": worker_token},
        )
        response.raise_for_status()
        data = response.json().get("work")
        if data is None:
            return False
        work = PreparationWork.model_validate(data)
        _, spec = self._capability(work)
        if not spec.parallel_assets or not work.assets:
            raise ValueError("Parallel preparation has no assets")
        return True

    @activity.defn(name="prepare_capability_asset")
    async def prepare_capability_asset(
        self, preparation_id: str, attempt: int, index: int, worker_token: str
    ) -> str:
        work = await self._work(preparation_id, worker_token)
        if work is None or work.attempt != attempt or index >= len(work.assets):
            raise ValueError("Parallel preparation is no longer current")
        capability, spec = self._capability(work)
        if not spec.parallel_assets or spec.asset_sha256_field is None:
            raise ValueError("Parallel preparation is undeclared")
        asset = work.assets[index]
        config = dict(work.config)
        config[spec.asset_sha256_field] = [asset.sha256]
        single = work.model_copy(update={"assets": (asset,), "config": config})
        artifacts = WorkerArtifactStore(self._filesystem, work.preparation_id, attempt)
        context = PreparationContext(
            work=single,
            assets=WorkerAssetReader(self._client, work, worker_token),
            artifacts=artifacts,
            vision=self._vision_client,
            text=self._text_client,
        )
        logger.info(
            "Capability asset preparation started: capability=%s preparation=%s attempt=%s asset=%s",
            work.capability_id,
            preparation_id,
            attempt,
            index,
        )

        async def heartbeat_loop() -> None:
            while True:
                activity.heartbeat()
                await asyncio.sleep(30)

        heartbeat_task = (
            asyncio.create_task(heartbeat_loop()) if activity.in_activity() else None
        )
        try:
            async with self._semaphores[work.capability_id]:
                result = await asyncio.wait_for(
                    capability.prepare(context), timeout=spec.timeout_seconds
                )
            if not await artifacts.exists(result.reference):
                raise ValueError("Preparation result artifact is missing")
            logger.info(
                "Capability asset preparation completed: capability=%s preparation=%s attempt=%s asset=%s",
                work.capability_id,
                preparation_id,
                attempt,
                index,
            )
            return result.reference
        except Exception:
            await artifacts.cleanup_failed_attempt()
            raise
        finally:
            if heartbeat_task is not None:
                heartbeat_task.cancel()
                await asyncio.gather(heartbeat_task, return_exceptions=True)

    @activity.defn(name="complete_parallel_preparation")
    async def complete_parallel_preparation(
        self,
        preparation_id: str,
        attempt: int,
        references: list[str],
        worker_token: str,
    ) -> None:
        work = await self._work(preparation_id, worker_token)
        if (
            work is None
            or work.attempt != attempt
            or len(references) != len(work.assets)
        ):
            return
        capability, spec = self._capability(work)
        if not spec.parallel_assets:
            raise ValueError("Parallel preparation is undeclared")
        artifacts = WorkerArtifactStore(self._filesystem, work.preparation_id, attempt)
        context = PreparationContext(
            work=work,
            assets=WorkerAssetReader(self._client, work, worker_token),
            artifacts=artifacts,
            vision=self._vision_client,
            text=self._text_client,
        )
        results = [PreparationResult(reference=reference) for reference in references]
        result = await capability.combine_preparations(context, results)
        if not await artifacts.exists(result.reference):
            raise ValueError("Preparation result artifact is missing")
        response = await self._client.post(
            f"/internal/capability-preparations/{preparation_id}/result",
            json={
                "input_revision": work.input_revision,
                "attempt": attempt,
                "state": "succeeded",
                "result": result.model_dump(mode="json"),
            },
            headers={"X-Preparation-Token": worker_token},
        )
        response.raise_for_status()
        logger.info(
            "Capability preparation completed: capability=%s preparation=%s attempt=%s state=succeeded assets=%s",
            work.capability_id,
            preparation_id,
            attempt,
            len(references),
        )

    @activity.defn(name="cleanup_parallel_preparation")
    async def cleanup_parallel_preparation(
        self, preparation_id: str, attempt: int
    ) -> None:
        await self._filesystem.delete(f"capability-results/{preparation_id}/{attempt}")

    @activity.defn(name="fail_parallel_preparation")
    async def fail_parallel_preparation(
        self, preparation_id: str, attempt: int, worker_token: str
    ) -> None:
        work = await self._work(preparation_id, worker_token)
        if work is None or work.attempt != attempt:
            return
        await self._publish_parallel_failure(work, attempt, worker_token)

    async def _publish_parallel_failure(
        self, work: PreparationWork, attempt: int, worker_token: str
    ) -> httpx.Response:
        preparation_id = str(work.preparation_id)
        response = await self._client.post(
            f"/internal/capability-preparations/{preparation_id}/result",
            json={
                "input_revision": work.input_revision,
                "attempt": attempt,
                "state": "failed",
                "error_code": "preparation_failed",
            },
            headers={"X-Preparation-Token": worker_token},
        )
        response.raise_for_status()
        logger.warning(
            "Parallel preparation failure reported: capability=%s preparation=%s attempt=%s",
            work.capability_id,
            preparation_id,
            attempt,
        )
        return response

    async def run_in_process(
        self, preparation_id: str, worker_token: str, enabled: tuple[str, ...]
    ) -> bool:
        """Run one user-requested attempt. Only Temporal retries automatically."""
        work = await self._work(preparation_id, worker_token)
        if work is None or work.attempt or work.capability_id not in enabled:
            return False
        _, spec = self._capability(work)
        async with asyncio.timeout(spec.timeout_seconds):
            if not spec.parallel_assets:
                await self.prepare_once(
                    preparation_id, 1, worker_token, retry_on_failure=False
                )
            elif await self.begin_parallel_preparation(preparation_id, 1, worker_token):
                # TaskGroup waits for sibling cancellation before cleanup. Keep
                # input order when combining the individual Word analyses.
                try:
                    async with asyncio.TaskGroup() as group:
                        tasks = [
                            group.create_task(
                                self.prepare_capability_asset(
                                    preparation_id, 1, index, worker_token
                                )
                            )
                            for index in range(len(work.assets))
                        ]
                    await self.complete_parallel_preparation(
                        preparation_id,
                        1,
                        [task.result() for task in tasks],
                        worker_token,
                    )
                except Exception:
                    # An interrupted acknowledgement can hide a committed
                    # success. Never delete a published library.
                    failure = await self._publish_parallel_failure(
                        work, 1, worker_token
                    )
                    if failure.json()["accepted"] is True:
                        await self.cleanup_parallel_preparation(preparation_id, 1)
        return True

    async def prepare_once(
        self,
        preparation_id: str,
        attempt: int,
        worker_token: str,
        *,
        retry_on_failure: bool = True,
    ) -> None:
        headers = {"X-Preparation-Token": worker_token}
        response = await self._client.post(
            f"/internal/capability-preparations/{preparation_id}/attempts/{attempt}",
            headers=headers,
        )
        response.raise_for_status()
        work_data = response.json().get("work")
        if work_data is None:
            return
        work = PreparationWork.model_validate(work_data)
        if work.runtime_id != self._runtime_id:
            await self._report_unavailable(preparation_id, work, attempt, headers)
            return
        if work.capability_id not in self._registry:
            await self._report_unavailable(preparation_id, work, attempt, headers)
            return
        capability = self._registry.capability(work.capability_id)
        spec = capability.manifest.preparation
        if spec is None or spec.rules_version != work.rules_version:
            await self._report_unavailable(preparation_id, work, attempt, headers)
            return
        logger.info(
            "Capability preparation started: capability=%s preparation=%s attempt=%s",
            work.capability_id,
            preparation_id,
            attempt,
        )
        artifacts = WorkerArtifactStore(self._filesystem, work.preparation_id, attempt)
        context = PreparationContext(
            work=work,
            assets=WorkerAssetReader(self._client, work, worker_token),
            artifacts=artifacts,
            vision=self._vision_client,
            text=self._text_client,
        )
        try:
            async with self._semaphores[work.capability_id]:
                result: PreparationResult = await asyncio.wait_for(
                    capability.prepare(context), timeout=spec.timeout_seconds
                )
            if not await artifacts.exists(result.reference):
                raise ValueError("Preparation result artifact is missing")
            completion: Mapping[str, object] = {
                "input_revision": work.input_revision,
                "attempt": attempt,
                "state": "succeeded",
                "result": result.model_dump(mode="json"),
            }
        except Exception as exc:
            await artifacts.cleanup_failed_attempt()
            if retry_on_failure and attempt < work.max_attempts:
                logger.warning(
                    "Capability preparation attempt failed: capability=%s preparation=%s attempt=%s error_type=%s",
                    work.capability_id,
                    preparation_id,
                    attempt,
                    type(exc).__name__,
                )
                raise ApplicationError("Preparation attempt failed") from exc
            logger.warning(
                "Preparation failed: capability=%s error_type=%s",
                work.capability_id,
                type(exc).__name__,
            )
            completion = {
                "input_revision": work.input_revision,
                "attempt": attempt,
                "state": "failed",
                "error_code": "preparation_failed",
                "error_detail": type(exc).__name__,
            }
        result_response = await self._client.post(
            f"/internal/capability-preparations/{preparation_id}/result",
            json=completion,
            headers=headers,
        )
        result_response.raise_for_status()
        logger.info(
            "Capability preparation completed: capability=%s preparation=%s attempt=%s state=%s",
            work.capability_id,
            preparation_id,
            attempt,
            completion["state"],
        )

    async def _report_unavailable(
        self,
        preparation_id: str,
        work: PreparationWork,
        attempt: int,
        headers: dict[str, str],
    ) -> None:
        response = await self._client.post(
            f"/internal/capability-preparations/{preparation_id}/result",
            json={
                "input_revision": work.input_revision,
                "attempt": attempt,
                "state": "failed",
                "error_code": "preparation_rules_unavailable",
            },
            headers=headers,
        )
        response.raise_for_status()

    async def cleanup_once(self) -> int:
        response = await self._client.post(
            "/internal/capability-preparations/cleanup/claim",
            params={"runtime_id": self._runtime_id, "limit": 8},
        )
        response.raise_for_status()
        items = response.json().get("items", [])
        for item in items:
            preparation_id = str(UUID(item["preparation_id"]))
            await self._filesystem.delete(f"capability-results/{preparation_id}")
            completion = await self._client.post(
                f"/internal/capability-preparations/{preparation_id}/cleanup/complete",
                json={"claim_id": item["claim_id"]},
            )
            completion.raise_for_status()
        return len(items)

    @activity.defn(name="prepare_capability")
    async def prepare_capability(self, preparation_id: str, worker_token: str) -> None:
        async def heartbeat_loop() -> None:
            while True:
                activity.heartbeat()
                await asyncio.sleep(30)

        heartbeat_task = asyncio.create_task(heartbeat_loop())
        try:
            await self.prepare_once(
                preparation_id, activity.info().attempt, worker_token
            )
        finally:
            heartbeat_task.cancel()
            await asyncio.gather(heartbeat_task, return_exceptions=True)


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
        activities = CapabilityPreparationActivities(
            registry,
            http_client,
            filesystem,
            config,
            KnowledgeFlowVisionClient(vision_http_client),
            KnowledgeFlowTextClient(vision_http_client),
        )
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
                    await activities.cleanup_once()
                except Exception:
                    logger.exception("Capability preparation cleanup pass failed")
                await asyncio.sleep(60)

        cleanup_task = asyncio.create_task(cleanup_loop())
        try:
            await worker.run()
        finally:
            cleanup_task.cancel()
            await asyncio.gather(cleanup_task, return_exceptions=True)
