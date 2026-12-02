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
import contextlib
import logging
from typing import Literal
from uuid import uuid4

from fastapi import APIRouter, Depends, FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fred_core import (
    ORGANIZATION_ID,
    KeycloakUser,
    OrganizationPermission,
    build_log_store,
    enforce_account_status,
    get_config,
    get_current_user,
    initialize_user_security,
    log_setup,
)
from fred_core.common import read_env_bool
from fred_core.common.fastapi_handlers import (
    register_exception_handlers as register_authorization_handlers,
)
from fred_core.diagnostics import install_gc_diagnostics
from fred_core.kpi import KPIMiddleware
from fred_core.logs.http import REFERENCE_HEADERS, RequestLoggingFastAPI
from fred_core.scheduler import SchedulerBackend
from pydantic import BaseModel

from control_plane_backend.agent_marketplace.api import (
    router as agent_marketplace_router,
)
from control_plane_backend.announcements.api import router as announcements_router
from control_plane_backend.app.container import (
    build_application_container,
    initialize_shared_stores,
)
from control_plane_backend.app.dependencies import (
    attach_application_container,
    get_application_configuration,
)
from control_plane_backend.applications.api import router as applications_router
from control_plane_backend.bootstrap.api import (
    register_exception_handlers as register_bootstrap_exception_handlers,
)
from control_plane_backend.bootstrap.api import router as bootstrap_router
from control_plane_backend.capabilities.api import router as capabilities_router
from control_plane_backend.capability_preparations.api import (
    router as capability_preparations_router,
)
from control_plane_backend.config.loader import (
    get_loaded_config_file_path,
    get_loaded_env_file_path,
    load_configuration,
)
from control_plane_backend.config.models import AppState
from control_plane_backend.conversation_traces.api import (
    router as conversation_traces_router,
)
from control_plane_backend.evaluations.api import build_evaluations_router
from control_plane_backend.import_export.api import build_import_export_router
from control_plane_backend.knowledge_bases.api import (
    router as knowledge_bases_router,
)
from control_plane_backend.kpi.api import build_kpi_router
from control_plane_backend.marketplace_settings.api import (
    router as marketplace_settings_router,
)
from control_plane_backend.model_discovery.api import router as model_discovery_router
from control_plane_backend.platform_prompt.api import router as platform_prompt_router
from control_plane_backend.platform_skills.api import router as platform_skills_router
from control_plane_backend.platform_ui_settings.api import (
    router as platform_ui_settings_router,
)
from control_plane_backend.product.api import router as product_router
from control_plane_backend.routing_policy.api import (
    register_exception_handlers as register_routing_policy_exception_handlers,
)
from control_plane_backend.routing_policy.api import router as routing_policy_router
from control_plane_backend.scheduler.dependencies import (
    build_lifecycle_action_dependencies,
)
from control_plane_backend.scheduler.memory import run_lifecycle_manager_once_in_memory
from control_plane_backend.scheduler.policies.policy_engine import (
    evaluate_policy_for_request,
)
from control_plane_backend.scheduler.policies.policy_models import (
    PolicyEvaluationResult,
    PolicyResolutionRequest,
)
from control_plane_backend.scheduler.temporal.structures import (
    LifecycleManagerInput,
    LifecycleManagerResult,
)
from control_plane_backend.tasks.api import build_tasks_router
from control_plane_backend.team_wiki.api import (
    register_exception_handlers as register_team_wiki_exception_handlers,
)
from control_plane_backend.team_wiki.api import router as team_wiki_router
from control_plane_backend.teams.api import (
    register_exception_handlers as register_team_exception_handlers,
)
from control_plane_backend.teams.api import router as teams_router
from control_plane_backend.teams.dependencies import build_team_service_dependencies
from control_plane_backend.teams.service import reconcile_team_admin_charter_roles
from control_plane_backend.users.api import (
    register_exception_handlers as register_user_exception_handlers,
)
from control_plane_backend.users.api import router as users_router

logger = logging.getLogger(__name__)


class PolicySummaryResponse(PolicyEvaluationResult):
    default_rule_count: int
    catalog_path: str


class HealthResponse(BaseModel):
    status: Literal["ok"] = "ok"
    service: Literal["control-plane"] = "control-plane"


class ReadyResponse(BaseModel):
    status: Literal["ready"] = "ready"
    service: Literal["control-plane"] = "control-plane"
    scheduler_enabled: bool
    loaded_config_file: str | None = None
    loaded_env_file: str | None = None


class WorkflowStartResponse(BaseModel):
    status: Literal["queued", "completed"] = "queued"
    backend: SchedulerBackend
    workflow_id: str | None = None
    run_id: str | None = None
    result: LifecycleManagerResult | None = None


def _norm_origin(origin: object) -> str:
    return str(origin).rstrip("/")


# Stable advisory-lock key (#2065): serializes concurrent replicas' startup
# reconciliation of the `organization -> team` structural edge so they don't
# all issue the same bulk read+write on the same rollout.
_TEAM_ORGANIZATION_RECONCILE_LOCK_KEY = "team_organization_relations_reconcile"


async def _reconcile_team_organization_relations(container) -> None:
    """Cold-path repair of the `organization -> team` structural edge for
    every pre-existing collaborative team (#2065), run once per process
    before the app starts serving requests.

    Per-request paths (`_list_teams`, `require_team_access`, `get_team_by_id`,
    and the shared `check_user_team_permission(s)_or_raise` helpers) no
    longer read or repair this edge at all — `teams.service.create_team`
    establishes it directly for every new team, so the only teams that can
    still be missing it are ones that existed before that invariant was
    introduced. This pass closes that gap once, here, instead of leaving it
    to a per-request self-heal.

    Held under `TeamMetadataStore.advisory_lock` (a Postgres transaction-scoped
    lock, keyed by `_TEAM_ORGANIZATION_RECONCILE_LOCK_KEY`) so multiple
    replicas starting at once don't all issue the same bulk OpenFGA read+write
    — the registry is re-read after acquiring the lock, so a replica that
    loses the race sees the edges the winner just wrote and reconciles
    nothing.

    Unlike `_seed_capability_registration_defaults` below (best-effort,
    catches and logs), this is fail-closed: a ReBAC/OpenFGA outage during
    startup must stop the pod from ever serving requests against teams this
    invariant hasn't covered, rather than silently starting anyway. The
    exception is logged with a team count only — never tuple contents or user
    identities — and re-raised so the ASGI lifespan aborts startup.
    """
    rebac = container.get_rebac_engine()
    if not rebac.enabled:
        logger.info(
            "[team-org-reconcile] ReBAC disabled — skipping (contractually a "
            "no-op invariant when relationship authorization is off)."
        )
        return

    store = container.get_team_metadata_store()
    async with store.advisory_lock(_TEAM_ORGANIZATION_RECONCILE_LOCK_KEY):
        team_ids = [str(metadata.id) for metadata in await store.list_all()]
        if not team_ids:
            logger.info("[team-org-reconcile] team registry is empty — nothing to do.")
            return
        try:
            await rebac.ensure_team_organization_relations(team_ids)
        except Exception:
            logger.exception(
                "[team-org-reconcile] failed to reconcile the organization "
                "structural relation for %d team(s) — refusing to start "
                "(ReBAC is enabled; serving requests now would run against "
                "teams this invariant may not cover).",
                len(team_ids),
            )
            raise
    logger.info(
        "[team-org-reconcile] reconciled the organization structural relation "
        "for %d team(s).",
        len(team_ids),
    )


async def _seed_capability_registration_defaults(container) -> None:
    """First-registration default-on seeding at startup (CAPAB-01 / #1980,
    RFC §8.3). Best-effort: an unreachable pod or ReBAC hiccup is logged and
    never blocks startup; seeding is idempotent and first-registration-only."""

    from control_plane_backend.capabilities.catalog import (
        aggregate_capability_catalog,
    )
    from control_plane_backend.capabilities.seeding import seed_registration_defaults
    from control_plane_backend.product.dependencies import (
        build_product_service_dependencies,
    )

    try:
        deps = build_product_service_dependencies(container)
        catalog = await aggregate_capability_catalog(deps)
        if not catalog:
            return
        seeded = await seed_registration_defaults(
            rebac=container.get_rebac_engine(),
            catalog=catalog.values(),
            default_policy=container.configuration.platform.capabilities.default_policy,
        )
        if seeded:
            logger.info("[capability-seeding] seeded default-on: count=%d", len(seeded))
    except Exception:  # noqa: BLE001 — seeding must never block startup
        logger.exception("[capability-seeding] registration seeding failed")


async def _reconcile_team_admin_charter_roles(container) -> None:
    """Re-align team admin relations when the configured charter version changed.

    Fail-closed like the organization edge repair: starting anyway would let
    admins who have not accepted a new version keep their rights.
    """
    try:
        moved = await reconcile_team_admin_charter_roles(
            build_team_service_dependencies(container)
        )
    except Exception:
        logger.exception(
            "[team-admin-charter] failed to reconcile team admin relations with "
            "the configured charter version - refusing to start."
        )
        raise
    if moved:
        logger.info(
            "[team-admin-charter] moved %d team admin relation(s) to match the "
            "configured charter version.",
            moved,
        )


def create_app() -> FastAPI:
    configuration = load_configuration()
    log_setup(
        service_name="control-plane",
        log_level=configuration.app.log_level,
        log_format=configuration.app.log_format,
        service_role="api",
        store=build_log_store(
            log_store_config=configuration.storage.log_store,
            opensearch_config=configuration.storage.opensearch,
        ),
    )
    logger.info("Application configuration ready")

    docs_enabled = read_env_bool("PRODUCTION_FASTAPI_DOCS_ENABLED", default=True)
    container = build_application_container(configuration)
    initialize_shared_stores(container)
    container.start_metrics_exporter()

    @contextlib.asynccontextmanager
    async def lifespan(app: FastAPI):
        # SIGUSR1/SIGUSR2 manual triggers + optional periodic gc.collect()+
        # malloc_trim() mitigation (fred_core.diagnostics, ISSUE-010) — same
        # protection every fred-runtime agent pod gets automatically.
        gc_diagnostics = install_gc_diagnostics()
        container.start_kpi_tasks()
        await enforce_account_status(container.get_rebac_engine())
        from fred_core.security.platform_access.access_control import (
            initialize_platform_access,
            platform_access_available,
        )

        if platform_access_available(configuration.security):
            await initialize_platform_access(
                configuration.security,
                container.get_pg_async_engine(),
                container.get_rebac_engine(),
                authority=True,
            )
        await _reconcile_team_organization_relations(container)
        await _reconcile_team_admin_charter_roles(container)
        await _seed_capability_registration_defaults(container)
        fork_worker = None
        if configuration.security.m2m.enabled:
            from control_plane_backend.product.dependencies import (
                build_product_service_dependencies,
            )
            from control_plane_backend.sessions.fork_preparation import run_fork_worker

            fork_worker = asyncio.create_task(
                run_fork_worker(
                    build_product_service_dependencies(container),
                    container.get_service_bearer,
                )
            )
        try:
            yield
        finally:
            if fork_worker is not None:
                fork_worker.cancel()
                with contextlib.suppress(asyncio.CancelledError):
                    await fork_worker
            await gc_diagnostics.stop()
            await container.shutdown()
            logger.info("[MAIN] Lifespan exit: orderly shutdown.")

    app = RequestLoggingFastAPI(
        docs_url=f"{configuration.app.base_url}/docs" if docs_enabled else None,
        redoc_url=f"{configuration.app.base_url}/redoc" if docs_enabled else None,
        openapi_url=f"{configuration.app.base_url}/openapi.json"
        if docs_enabled
        else None,
        lifespan=lifespan,
    )
    attach_application_container(app, container)
    initialize_user_security(configuration.security.user)
    # Enforce the hardened security profile (C3) at startup — fails closed (RUNTIME-07 P3).
    from fred_core.security.oidc import apply_security_profile

    apply_security_profile(configuration.security)
    allowed_origins = list(
        {_norm_origin(origin) for origin in configuration.security.authorized_origins}
    )
    logger.info("[CORS] allow_origins=%s", allowed_origins)

    app.dependency_overrides[get_config] = get_application_configuration

    app.add_request_middleware(
        CORSMiddleware,
        allow_origins=allowed_origins,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=["Content-Type", "Authorization"],
        expose_headers=REFERENCE_HEADERS,
    )
    app.add_request_middleware(KPIMiddleware, kpi=container.get_kpi_writer)

    router = APIRouter(prefix=configuration.app.base_url)

    @router.get("/healthz", summary="Liveness probe", response_model=HealthResponse)
    async def healthz() -> HealthResponse:
        return HealthResponse()

    @router.get("/ready", summary="Readiness probe", response_model=ReadyResponse)
    async def ready() -> ReadyResponse:
        state = AppState(
            loaded_config_file=get_loaded_config_file_path(),
            loaded_env_file=get_loaded_env_file_path(),
        )
        return ReadyResponse(
            scheduler_enabled=configuration.scheduler.enabled,
            loaded_config_file=state.loaded_config_file,
            loaded_env_file=state.loaded_env_file,
        )

    @router.get("/policies/purge", response_model=PolicySummaryResponse)
    async def get_purge_policy_summary(
        user: KeycloakUser = Depends(get_current_user),
    ) -> PolicySummaryResponse:
        await container.get_rebac_engine().check_user_permission_or_raise(
            user, OrganizationPermission.CAN_MANAGE_PLATFORM, ORGANIZATION_ID
        )
        catalog = container.get_policy_catalog()
        policy = catalog.conversation_policies.purge
        resolved = evaluate_policy_for_request(PolicyResolutionRequest(), catalog)
        return PolicySummaryResponse(
            **resolved.model_dump(),
            default_rule_count=len(policy.rules),
            catalog_path=str(container.get_policy_catalog_path()),
        )

    @router.post("/policies/purge/resolve", response_model=PolicyEvaluationResult)
    async def resolve_purge(
        request: PolicyResolutionRequest,
        user: KeycloakUser = Depends(get_current_user),
    ) -> PolicyEvaluationResult:
        await container.get_rebac_engine().check_user_permission_or_raise(
            user, OrganizationPermission.CAN_MANAGE_PLATFORM, ORGANIZATION_ID
        )
        catalog = container.get_policy_catalog()
        return evaluate_policy_for_request(request, catalog)

    @router.post(
        "/lifecycle/run-once",
        summary="Trigger one LifecycleManager workflow",
        response_model=WorkflowStartResponse,
    )
    async def trigger_lifecycle_run_once(
        payload: LifecycleManagerInput,
        user: KeycloakUser = Depends(get_current_user),
    ) -> WorkflowStartResponse:
        await container.get_rebac_engine().check_user_permission_or_raise(
            user, OrganizationPermission.CAN_MANAGE_PLATFORM, ORGANIZATION_ID
        )
        if not configuration.scheduler.enabled:
            raise HTTPException(
                status_code=400,
                detail="Scheduler is disabled. Enable configuration.scheduler.enabled.",
            )

        backend = container.get_scheduler_backend()
        if backend == SchedulerBackend.MEMORY:
            result = await run_lifecycle_manager_once_in_memory(
                payload,
                deps=build_lifecycle_action_dependencies(container),
            )
            return WorkflowStartResponse(
                status="completed",
                backend=SchedulerBackend.MEMORY,
                result=result,
            )

        provider = container.get_temporal_client_provider()
        client = await provider.get_client()
        workflow_id = (
            f"{configuration.scheduler.temporal.workflow_id_prefix}-manual-{uuid4()}"
        )
        handle = await client.start_workflow(
            "LifecycleManagerWorkflow",
            payload,
            id=workflow_id,
            task_queue=configuration.scheduler.temporal.task_queue,
        )
        if handle.run_id is None:
            raise HTTPException(
                status_code=500,
                detail="Temporal returned no run_id for started workflow.",
            )
        return WorkflowStartResponse(
            status="queued",
            backend=SchedulerBackend.TEMPORAL,
            workflow_id=handle.id,
            run_id=handle.run_id,
        )

    from control_plane_backend.platform_access.api import (
        router as platform_access_router,
    )

    router.include_router(platform_access_router)
    router.include_router(users_router)
    router.include_router(teams_router)
    router.include_router(applications_router)
    router.include_router(product_router)
    router.include_router(capability_preparations_router)
    router.include_router(bootstrap_router)
    router.include_router(capabilities_router)
    router.include_router(model_discovery_router)
    router.include_router(knowledge_bases_router)
    router.include_router(routing_policy_router)
    router.include_router(team_wiki_router)
    router.include_router(platform_prompt_router)
    router.include_router(platform_skills_router)
    router.include_router(platform_ui_settings_router)
    router.include_router(conversation_traces_router)
    router.include_router(marketplace_settings_router)
    router.include_router(agent_marketplace_router)
    router.include_router(announcements_router)
    router.include_router(build_tasks_router())
    router.include_router(build_kpi_router())
    router.include_router(build_evaluations_router())
    router.include_router(build_import_export_router())

    register_user_exception_handlers(app)
    register_team_exception_handlers(app)
    register_authorization_handlers(app)
    register_bootstrap_exception_handlers(app)
    register_routing_policy_exception_handlers(app)
    register_team_wiki_exception_handlers(app)
    app.include_router(router)
    return app
