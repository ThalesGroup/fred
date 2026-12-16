# Copyright Thales 2026
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

from __future__ import annotations

import asyncio
import logging
from datetime import timedelta
from typing import TYPE_CHECKING

from fred_core.common import TemporalSchedulerConfig
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from temporalio.client import Client
from temporalio.contrib.pydantic import pydantic_data_converter
from temporalio.worker import Worker

from control_plane_backend.capability_preparations.dispatcher import run_dispatcher
from control_plane_backend.compliance.analysis_workflow import (
    ComplianceAnalysisWorkflow,
    analysis_queue,
)
from control_plane_backend.product.service import purge_released_attachment
from control_plane_backend.scheduler.dependencies import LifecycleActionDependencies
from control_plane_backend.scheduler.temporal.activities import (
    LifecycleActivities,
)
from control_plane_backend.scheduler.temporal.schedule_manager import (
    ensure_lifecycle_schedule,
)
from control_plane_backend.scheduler.temporal.structures import LifecycleManagerInput
from control_plane_backend.scheduler.temporal.workflow import LifecycleManagerWorkflow
from control_plane_backend.sessions.fork_dispatcher import run_fork_dispatcher
from control_plane_backend.sessions.fork_preparation import ForkActivities
from control_plane_backend.sessions.fork_workflow import ConversationForkWorkflow

if TYPE_CHECKING:
    from control_plane_backend.compliance.analysis_service import (
        ComplianceAnalysisActivities,
    )
    from control_plane_backend.product.dependencies import ProductServiceDependencies

logger = logging.getLogger(__name__)


async def run_worker(
    config: TemporalSchedulerConfig,
    lifecycle_deps: LifecycleActionDependencies,
    preparation_sessions: async_sessionmaker[AsyncSession] | None = None,
    *,
    fork_deps: ProductServiceDependencies | None = None,
    compliance_activities: ComplianceAnalysisActivities | None = None,
) -> None:
    """
    Connect to Temporal and run the control-plane lifecycle worker.

    Why this function exists:
    - the Temporal worker needs one bootstrap path that binds workflows and
      activities to explicit lifecycle dependencies

    How to use it:
    - call from `main_worker.py` after building the shared container
    - pass the worker-scoped lifecycle dependency bundle built from that container

    Example:
    - `await run_worker(configuration.scheduler.temporal, lifecycle_deps)`
    """
    logger.info(
        "[TEMPORAL] Connecting to Temporal at %s (namespace=%s)",
        config.host,
        config.namespace,
    )
    client = await Client.connect(
        target_host=config.host,
        namespace=config.namespace,
        data_converter=pydantic_data_converter,
    )

    scheduled_input = LifecycleManagerInput(
        dry_run=False,
        batch_size=100,
    )
    schedule_id = await ensure_lifecycle_schedule(client, config, scheduled_input)
    logger.info("[TEMPORAL] Lifecycle schedule ready: %s", schedule_id)

    logger.info(
        "[TEMPORAL] Connected. Registering worker on queue '%s'",
        config.task_queue,
    )
    activities = LifecycleActivities(lifecycle_deps)
    worker = Worker(
        client=client,
        task_queue=config.task_queue,
        workflows=[LifecycleManagerWorkflow],
        activities=[
            activities.list_conversation_candidates,
            activities.delete_conversation,
            activities.list_wiki_proposal_candidates,
            activities.reject_wiki_proposal,
        ],
    )

    logger.info("[TEMPORAL] Control-plane Temporal worker running.")
    stop = asyncio.Event()
    async with asyncio.TaskGroup() as tasks:
        workload_tasks: list[asyncio.Task[None]] = []
        if preparation_sessions is not None:
            tasks.create_task(run_dispatcher(client, preparation_sessions, stop))
        if fork_deps is not None and fork_deps.get_sql_session_factory is not None:
            queue = f"{config.task_queue}-forks"
            forks = ForkActivities(fork_deps)
            fork_worker = Worker(
                client=client,
                task_queue=queue,
                workflows=[ConversationForkWorkflow],
                activities=[forks.prepare, forks.fail],
                max_concurrent_activities=2,
                graceful_shutdown_timeout=timedelta(seconds=30),
            )
            logger.info(
                "[TEMPORAL] Registering conversation fork worker on queue '%s'", queue
            )
            workload_tasks.extend(
                [
                    tasks.create_task(fork_worker.run()),
                    tasks.create_task(
                        run_fork_dispatcher(
                            client, fork_deps.get_sql_session_factory(), queue
                        )
                    ),
                    tasks.create_task(_retry_attachment_releases(fork_deps)),
                ]
            )
        if compliance_activities is not None:
            compliance_worker = Worker(
                client=client,
                task_queue=analysis_queue(config.task_queue),
                workflows=[ComplianceAnalysisWorkflow],
                activities=[compliance_activities.analyze],
                max_concurrent_activities=2,
                graceful_shutdown_timeout=timedelta(seconds=30),
            )
            workload_tasks.append(tasks.create_task(compliance_worker.run()))
        try:
            await worker.run()
        finally:
            stop.set()
            for task in workload_tasks:
                task.cancel()


async def _retry_attachment_releases(deps: ProductServiceDependencies) -> None:
    if deps.get_service_bearer is None:
        return
    while True:
        try:
            store = deps.get_session_attachment_store()
            pending = await store.pending_releases()
            if pending:
                bearer = await deps.get_service_bearer()
                for attachment in pending:
                    try:
                        await purge_released_attachment(deps, attachment, bearer)
                    except Exception:
                        await store.defer_release(attachment)
                        logger.warning(
                            "Conversation attachment cleanup will be retried",
                            exc_info=True,
                        )
        except Exception:
            logger.exception("Conversation attachment cleanup pass failed")
        await asyncio.sleep(15)
