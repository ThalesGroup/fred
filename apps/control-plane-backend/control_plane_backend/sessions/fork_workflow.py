# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

from dataclasses import dataclass
from datetime import timedelta

from temporalio import workflow
from temporalio.common import RetryPolicy
from temporalio.exceptions import ActivityError

PREPARE_FORK_ACTIVITY = "prepare_conversation_fork"
FAIL_FORK_ACTIVITY = "fail_conversation_fork"
_RETRY = RetryPolicy(maximum_attempts=3)


@dataclass(frozen=True)
class ForkWork:
    session_id: str
    generation: int


@dataclass(frozen=True)
class ForkFailure:
    work: ForkWork
    error: str
    retryable: bool


@workflow.defn
class ConversationForkWorkflow:
    @workflow.run
    async def run(self, work: ForkWork) -> None:
        retryable = False
        try:
            error = await workflow.execute_activity(
                PREPARE_FORK_ACTIVITY,
                work,
                result_type=str | None,
                start_to_close_timeout=timedelta(seconds=30),
                retry_policy=_RETRY,
            )
        except ActivityError:
            error = "fork_runtime_unavailable"
            retryable = True
        if error is not None:
            await workflow.execute_activity(
                FAIL_FORK_ACTIVITY,
                ForkFailure(work, error, retryable),
                start_to_close_timeout=timedelta(seconds=10),
                retry_policy=_RETRY,
            )
