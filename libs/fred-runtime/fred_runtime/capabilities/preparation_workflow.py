# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Deterministic Temporal orchestration for capability preparation."""

import asyncio
from datetime import timedelta

from temporalio import workflow
from temporalio.common import RetryPolicy
from temporalio.exceptions import ApplicationError


@workflow.defn(name="CapabilityPreparationWorkflow")
class CapabilityPreparationWorkflow:
    @workflow.run
    async def run(self, preparation_id: str, worker_token: str) -> None:
        parallel, asset_count, max_attempts = await workflow.execute_activity(
            "plan_capability_preparation",
            args=[preparation_id, worker_token],
            start_to_close_timeout=timedelta(seconds=30),
        )
        if asset_count == 0:
            return
        if parallel:
            await self._prepare_assets(
                preparation_id, worker_token, asset_count, max_attempts
            )
            return
        await workflow.execute_activity(
            "prepare_capability",
            args=[preparation_id, worker_token],
            start_to_close_timeout=timedelta(hours=2),
            heartbeat_timeout=timedelta(minutes=2),
            retry_policy=RetryPolicy(maximum_attempts=10),
        )

    async def _prepare_assets(
        self,
        preparation_id: str,
        worker_token: str,
        asset_count: int,
        max_attempts: int,
    ) -> None:
        attempt = 1
        ready = await workflow.execute_activity(
            "begin_parallel_preparation",
            args=[preparation_id, attempt, worker_token],
            start_to_close_timeout=timedelta(seconds=30),
        )
        if not ready:
            return
        # Histories predating this patch cancelled siblings on the first failure.
        collect_all = workflow.patched("collect-all-template-blocks")
        results = []
        try:
            for offset in range(0, asset_count, 4):
                tasks = [
                    asyncio.ensure_future(
                        workflow.execute_activity(
                            "prepare_capability_asset",
                            args=[preparation_id, attempt, index, worker_token],
                            start_to_close_timeout=timedelta(hours=1),
                            heartbeat_timeout=timedelta(minutes=2),
                            cancellation_type=workflow.ActivityCancellationType.WAIT_CANCELLATION_COMPLETED,
                            retry_policy=RetryPolicy(maximum_attempts=max_attempts),
                        )
                    )
                    for index in range(offset, min(offset + 4, asset_count))
                ]
                try:
                    results.extend(
                        await asyncio.gather(*tasks, return_exceptions=collect_all)
                    )
                except Exception:
                    for task in tasks:
                        task.cancel()
                    await asyncio.gather(*tasks, return_exceptions=True)
                    raise
        except Exception as exc:
            results.append(exc)

        failures = [result for result in results if isinstance(result, BaseException)]
        if failures:
            blocked = []
            for failure in failures:
                cause = failure.__cause__
                if (
                    isinstance(cause, ApplicationError)
                    and cause.type == "content_policy_blocked"
                    and cause.details
                    and isinstance(cause.details[0], str)
                ):
                    blocked.append(cause.details[0])
            failure_args: list[str | int | list[str]] = [
                preparation_id,
                attempt,
                worker_token,
            ]
            if blocked:
                failure_args.append(blocked[0] if len(blocked) == 1 else blocked)
            await workflow.execute_activity(
                "cleanup_parallel_preparation",
                args=[preparation_id, attempt],
                start_to_close_timeout=timedelta(minutes=2),
            )
            await workflow.execute_activity(
                "fail_parallel_preparation",
                args=failure_args,
                start_to_close_timeout=timedelta(seconds=30),
            )
        else:
            await workflow.execute_activity(
                "complete_parallel_preparation",
                args=[preparation_id, attempt, results, worker_token],
                start_to_close_timeout=timedelta(minutes=2),
                retry_policy=RetryPolicy(maximum_attempts=3),
            )
