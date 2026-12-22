# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Preparation operations shared by executors of installed capability hooks."""

from __future__ import annotations

import asyncio
import hashlib
import logging
from uuid import UUID

import httpx
from fred_core.filesystem.structures import BaseFilesystem
from fred_core.model.policy_decision import BlockedAsset, blocked_asset_detail
from fred_sdk.contracts.capability.preparation import (
    PreparationAsset,
    PreparationContext,
    PreparationResult,
    PreparationWork,
)

from fred_runtime.app.config import AgentPodConfig
from fred_runtime.capabilities.registry import CapabilityRegistry
from fred_runtime.capabilities.text_client import (
    KnowledgeFlowTextClient,
    TextPolicyBlocked,
)
from fred_runtime.capabilities.vision_client import KnowledgeFlowVisionClient

logger = logging.getLogger(__name__)


class AssetPolicyBlocked(Exception):
    """Keep the exact asset identity when parallel tasks finish out of order."""

    def __init__(self, blocked: BlockedAsset) -> None:
        super().__init__(blocked.notice.code)
        self.blocked = blocked


class RetryablePreparationError(Exception):
    """The failed attempt was cleaned up and the input revision can be retried."""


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


class PreparationService:
    """Validate work, run capability hooks and publish revision-scoped artifacts.

    Callers own scheduling and decide whether a failed attempt may be retried.
    One instance shares the per-capability concurrency limits across jobs.
    """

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

    async def get_work(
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

    def resolve_capability(self, work: PreparationWork):
        if (
            work.runtime_id != self._runtime_id
            or work.capability_id not in self._registry
        ):
            raise ValueError("Preparation capability is unavailable")
        capability = self._registry.capability(work.capability_id)
        spec = capability.manifest.preparation
        if spec is None or not spec.accepts_rules_version(work.rules_version):
            raise ValueError("Preparation rules are unavailable")
        return capability, spec

    async def plan_capability_preparation(
        self, preparation_id: str, worker_token: str
    ) -> tuple[bool, int, int]:
        work = await self.get_work(preparation_id, worker_token)
        if work is None:
            return False, 0, 0
        try:
            _, spec = self.resolve_capability(work)
        except ValueError:
            return False, len(work.assets) or 1, work.max_attempts
        return spec.parallel_assets, len(work.assets) or 1, work.max_attempts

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
        _, spec = self.resolve_capability(work)
        if not spec.parallel_assets or not work.assets:
            raise ValueError("Parallel preparation has no assets")
        return True

    async def prepare_capability_asset(
        self, preparation_id: str, attempt: int, index: int, worker_token: str
    ) -> str:
        work = await self.get_work(preparation_id, worker_token)
        if work is None or work.attempt != attempt or index >= len(work.assets):
            raise ValueError("Parallel preparation is no longer current")
        capability, spec = self.resolve_capability(work)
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
        except TextPolicyBlocked as exc:
            # Both executors clean the entire failed attempt once sibling analyses finish.
            raise AssetPolicyBlocked(
                BlockedAsset(
                    asset_id=asset.asset_id,
                    notice=exc.decision.notice,
                    reason=exc.decision.reason,
                )
            ) from None
        except Exception:
            await artifacts.cleanup_failed_attempt()
            raise

    async def complete_parallel_preparation(
        self,
        preparation_id: str,
        attempt: int,
        references: list[str],
        worker_token: str,
    ) -> None:
        work = await self.get_work(preparation_id, worker_token)
        if (
            work is None
            or work.attempt != attempt
            or len(references) != len(work.assets)
        ):
            return
        capability, spec = self.resolve_capability(work)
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
            json=self._prepared_completion(work, attempt, result),
            headers={"X-Preparation-Token": worker_token},
        )
        response.raise_for_status()
        logger.info(
            "Capability preparation completed: capability=%s preparation=%s attempt=%s assets=%s",
            work.capability_id,
            preparation_id,
            attempt,
            len(references),
        )

    async def cleanup_parallel_preparation(
        self, preparation_id: str, attempt: int
    ) -> None:
        await self._filesystem.delete(f"capability-results/{preparation_id}/{attempt}")

    async def fail_parallel_preparation(
        self,
        preparation_id: str,
        attempt: int,
        worker_token: str,
        blocked: list[BlockedAsset] | None = None,
    ) -> httpx.Response | None:
        """Return the publication receipt, or None for a stale attempt."""
        work = await self.get_work(preparation_id, worker_token)
        if work is None or work.attempt != attempt:
            return None
        response = await self._client.post(
            f"/internal/capability-preparations/{preparation_id}/result",
            json={
                "input_revision": work.input_revision,
                "attempt": attempt,
                "state": "failed",
                "error_code": blocked[0].notice.code
                if blocked
                else "preparation_failed",
                "error_detail": blocked_asset_detail(blocked) if blocked else None,
            },
            headers={"X-Preparation-Token": worker_token},
        )
        response.raise_for_status()
        logger.warning(
            "Parallel preparation failed: capability=%s preparation=%s attempt=%s",
            work.capability_id,
            preparation_id,
            attempt,
        )
        return response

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
        if spec is None or not spec.accepts_rules_version(work.rules_version):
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
            completion = self._prepared_completion(work, attempt, result)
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
                raise RetryablePreparationError("Preparation attempt failed") from exc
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

    @staticmethod
    def _prepared_completion(
        work: PreparationWork, attempt: int, result: PreparationResult
    ) -> dict[str, object]:
        completion: dict[str, object] = {
            "input_revision": work.input_revision,
            "attempt": attempt,
            "state": "succeeded",
            "result": result.model_dump(mode="json", exclude={"failure_detail"}),
        }
        if result.failure_detail is not None:
            completion.update(
                state="failed",
                error_code="preparation_input_rejected",
                error_detail=result.failure_detail,
            )
        return completion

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
