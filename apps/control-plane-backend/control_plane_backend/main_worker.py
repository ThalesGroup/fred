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

from fred_core import build_log_store, log_setup
from fred_core.diagnostics import install_gc_diagnostics
from fred_core.scheduler import SchedulerBackend
from fred_core.sql import make_session_factory

from control_plane_backend.app.container import (
    build_application_container,
    initialize_shared_stores,
)
from control_plane_backend.config.loader import load_configuration
from control_plane_backend.product.dependencies import (
    build_product_service_dependencies,
)
from control_plane_backend.scheduler.dependencies import (
    build_lifecycle_action_dependencies,
)
from control_plane_backend.scheduler.temporal.worker import run_worker
from control_plane_backend.compliance.analysis_service import (
    ComplianceAnalysisActivities,
)

logger = logging.getLogger(__name__)


async def main() -> None:
    """
    Bootstrap and run the control-plane Temporal worker process.

    Why this function exists:
    - the worker needs one explicit startup path that loads configuration,
      initializes shared stores, and then dispatches to the scheduler backend

    How to use it:
    - call from the module `__main__` block or a process runner
    - rely on configuration to decide whether a Temporal worker is needed

    Example:
    - `asyncio.run(main())`
    """
    configuration = load_configuration()
    log_setup(
        service_name="control-plane",
        service_role="worker",
        log_level=configuration.app.log_level,
        log_format=configuration.app.log_format,
        store=build_log_store(
            log_store_config=configuration.storage.log_store,
            opensearch_config=configuration.storage.opensearch,
        ),
        use_rich=False,  # Temporal workflow sandbox disallows Rich imports.
    )

    container = build_application_container(configuration)
    initialize_shared_stores(container)
    # SIGUSR1/SIGUSR2 manual triggers + optional periodic gc.collect()+
    # malloc_trim() mitigation (fred_core.diagnostics, ISSUE-010).
    gc_diagnostics = install_gc_diagnostics()
    try:
        if not configuration.scheduler.enabled:
            logger.warning(
                "Scheduler disabled via configuration.scheduler.enabled=false"
            )
            return

        scheduler_backend = container.get_scheduler_backend()
        if scheduler_backend == SchedulerBackend.MEMORY:
            logger.info(
                "Scheduler backend is 'memory'; no Temporal worker is required."
            )
            return

        await run_worker(
            configuration.scheduler.temporal,
            build_lifecycle_action_dependencies(container),
            make_session_factory(container.get_pg_async_engine()),
            fork_deps=build_product_service_dependencies(container)
            if configuration.security.m2m.enabled
            else None,
            compliance_activities=ComplianceAnalysisActivities(container)
            if configuration.security.m2m.enabled
            else None,
        )
    finally:
        await gc_diagnostics.stop()
        await container.shutdown()


if __name__ == "__main__":
    asyncio.run(main())
