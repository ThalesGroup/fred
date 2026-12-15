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
import contextvars
import hashlib
import json
import logging
import secrets
import time
from collections import OrderedDict
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from typing import Any, Literal, Mapping, Sequence
from uuid import uuid4

import httpx
from fred_core import (
    ORGANIZATION_ID,
    AssertedUser,
    KeycloakUser,
    OrganizationPermission,
    Principal,
    RebacEngine,
    holds_caller_role,
    is_service_agent,
)
from fred_core.common import TeamId, personal_team_id
from fred_core.common.team_id import is_personal_team_id
from fred_core.kpi.kpi_writer import to_kpi_actor
from fred_core.kpi.kpi_writer_structures import KPIActor
from fred_core.logs.audit_log import emit_audit_log
from fred_core.logs.context import bind_operation_context
from fred_core.security.backend_to_backend_auth import (
    M2MBearerAuth,
    RefreshableTokenProvider,
)
from fred_core.security.models import Resource
from fred_core.security.platform_access.access_control import platform_access_available
from fred_core.security.rebac.application_authz import (
    APPLICATION_CATALOG_NAMESPACE_PREFIX,
)
from fred_core.security.rebac.rebac_engine import RebacReference, Relation, RelationType
from fred_core.tasks import ErasureReason
from fred_sdk.contracts.capability import (
    CapabilityCatalogEntry,
    ChatControlDescriptor,
    ChatControlItem,
    ChatControlsRequest,
    ChatControlsRequestItem,
    ChatControlsResponse,
    StoredCapabilityConfig,
)
from fred_sdk.contracts.capability.manifest import (
    REASONING_EFFORT_LEVELS,
    ReasoningEffortLevel,
)
from fred_sdk.contracts.execution import is_managed_fork_session_id
from fred_sdk.contracts.models import TeamScopePolicy
from fred_sdk.contracts.prompt_utils import find_reserved_prompt_tag
from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from control_plane_backend.agent_instances.names import normalize_agent_name
from control_plane_backend.agent_instances.store import (
    AgentInstanceRecord,
    AgentNameAlreadyExistsError,
)
from control_plane_backend.agent_instances.suspension import (
    ReadinessVerdict,
    SliceInvalid,
    SuspensionReason,
    aggregate_readiness,
    reconcile_instance_config_health,
    reconcile_instance_readiness,
    reconcile_instance_suspension,
    settle_readiness_after_save,
)
from control_plane_backend.capabilities.agent_defaults import (
    advertised_agent_defaults,
    allowed_agent_defaults,
    allowed_capability_candidates_by_team,
    list_agent_defaults,
)
from control_plane_backend.capabilities.authz import (
    can_team_use_capability,
    filter_entries_by_usable,
    usable_capability_ids,
)
from control_plane_backend.capability_preparations.admission import (
    cleanup_staged_assets,
    persist_agent_preparations,
    stage_assets,
)
from control_plane_backend.capability_preparations.delivery import schedule_preparations
from control_plane_backend.capability_preparations.readiness import (
    PreparationStatus,
    agent_preparation_readiness,
    current_agent_preparations,
    preparation_snapshot,
)
from control_plane_backend.capability_preparations.service import (
    current_agent_results,
    current_platform_results,
    retire_agent_preparations,
)
from control_plane_backend.common.field_values import validate_field_values
from control_plane_backend.config.models import (
    ManagedAgentFieldSpec,
    ManagedAgentTuning,
    RuntimeCatalogSourceConfig,
)
from control_plane_backend.conversation_traces.capacity import capture_eligible
from control_plane_backend.models.agent_instance_models import AgentInstanceRow
from control_plane_backend.platform_prompt.service import resolve_platform_prompt_text
from control_plane_backend.product.dependencies import ProductServiceDependencies
from control_plane_backend.product.schemas import (
    COMMAND_MAX_LENGTH,
    AgentTemplateSummary,
    BulkDeleteSessionRef,
    BulkDeleteSessionsResponse,
    ContextPromptSummary,
    CreateAgentInstanceRequest,
    CreatePromptCategoryRequest,
    CreatePromptRequest,
    CreateSessionAttachmentRequest,
    CreateSessionRequest,
    ExecutionPreparation,
    FrontendBootstrap,
    FrontendConfig,
    FrontendUiThemes,
    FrontendUserAuthConfig,
    InactiveSessionItem,
    InactiveSessionsResponse,
    ManagedAgentInstanceSummary,
    ManagedAgentRuntimeBinding,
    MarketplacePromptDetail,
    MarketplacePromptSummary,
    PermissionSummary,
    PromptCategorySummary,
    PromptCommandSummary,
    PromptDetail,
    PromptPromoteRequest,
    PromptScoreUpdateRequest,
    PromptSummary,
    RuntimeAgentExecutionPreparation,
    SessionAttachmentSummary,
    SessionListItem,
    UpdateAgentInstanceRequest,
    UpdatePromptCategoryRequest,
    UpdatePromptRequest,
    UpdateSessionRequest,
)
from control_plane_backend.prompts.category_store import (
    PromptCategoryAlreadyExistsError,
    PromptCategoryRecord,
)
from control_plane_backend.prompts.store import (
    PromptAlreadyExistsError,
    PromptCommandAlreadyExistsError,
    PromptRecord,
    PromptStore,
)
from control_plane_backend.routing_policy.service import (
    resolve_execution_routing_snapshot,
    resolve_platform_chat_model_binding,
)
from control_plane_backend.scheduler.policies.policy_models import (
    duration_to_seconds,
)
from control_plane_backend.scheduler.policies.retention_resolver import (
    resolve_team_retention_view,
)
from control_plane_backend.sessions.attachment_store import (
    AttachmentRegistrationError,
    SessionAttachmentRecord,
)
from control_plane_backend.sessions.erasure_tasks import (
    find_active_erasure_task_id,
    schedule_erasure_task,
)
from control_plane_backend.sessions.store import (
    SessionMetadataAgentMissingError,
    SessionMetadataAlreadyExistsError,
    SessionMetadataRecord,
)
from control_plane_backend.teams.service import (
    get_team_by_id as get_team_by_id_from_service,
)
from control_plane_backend.teams.service import list_teams as list_teams_from_service
from control_plane_backend.users.schemas import PlatformRoleRelation, UserSummary

logger = logging.getLogger(__name__)

# Non-empty while the platform UI settings store is failing (see build_frontend_config).
_ui_settings_failure_logged: set[bool] = set()

# Chat-controls cache (#1976, RFC §3.7): computed chat controls are NEVER
# persisted. Control-plane may cache the pod's per-capability evaluation
# cache-aside only, keyed `(capability_id, manifest.version, config_hash)`. A
# pod deploy bumps `manifest.version` → old entries miss and recompute; a config
# edit changes `config_hash` → same. In-process bounded LRU per replica: a miss
# is one pod call, never a migration. No TTL — the key already captures every
# axis that invalidates an entry, as long as prep reads the pod's current
# version at lookup (it does, via the catalog fetch below).
_CHAT_CONTROLS_CACHE_MAXSIZE = 512
_chat_controls_cache: "OrderedDict[tuple[str, str, str], list[ChatControlItem]]" = (
    OrderedDict()
)


def _capability_config_hash(envelope: Mapping[str, Any] | None) -> str:
    """Stable hash of one stored `capability_config` envelope (schema+config)."""

    return hashlib.sha256(
        json.dumps(
            dict(envelope) if envelope else {},
            sort_keys=True,
            separators=(",", ":"),
        ).encode("utf-8")
    ).hexdigest()


def _chat_controls_cache_get(
    key: tuple[str, str, str],
) -> list[ChatControlItem] | None:
    cached = _chat_controls_cache.get(key)
    if cached is not None:
        _chat_controls_cache.move_to_end(key)
    return cached


def _chat_controls_cache_put(
    key: tuple[str, str, str], controls: list[ChatControlItem]
) -> None:
    _chat_controls_cache[key] = controls
    _chat_controls_cache.move_to_end(key)
    while len(_chat_controls_cache) > _CHAT_CONTROLS_CACHE_MAXSIZE:
        _chat_controls_cache.popitem(last=False)


class _RuntimeTemplatePayload:
    """Runtime `/agents/templates` payload consumed by control-plane aggregation."""

    def __init__(
        self,
        *,
        template_agent_id: str,
        title: str,
        description: str,
        description_by_lang: dict[str, str] | None = None,
        kind: str,
        default_tuning: ManagedAgentTuning | None = None,
        declared_tool_refs: list[str] | None = None,
        available_capabilities: list[CapabilityCatalogEntry] | None = None,
        supports_capabilities: bool = True,
        default_capability_ids: list[str] | None = None,
        max_chat_input_chars: int | None = None,
    ) -> None:
        self.template_agent_id = template_agent_id
        self.title = title
        self.description = description
        self.description_by_lang = description_by_lang
        self.kind = kind
        self.default_tuning = default_tuning or ManagedAgentTuning(
            role=title,
            description=description,
        )
        self.declared_tool_refs = declared_tool_refs
        self.available_capabilities = available_capabilities or []
        self.supports_capabilities = supports_capabilities
        # The capability ids activated when an instance's `selected_capability_ids`
        # is None (CAPAB-01 / #1980, RFC §8.1 amendment): the plain catalog ids of
        # `definition.default_mcp_servers`, mirrored on the wire as
        # `available_mcp_servers` (`agent_app.py` `_AgentTemplateSummary`). Needed
        # so `_apply_capability_selection` can ReBAC-check the None case instead of
        # skipping it.
        self.default_capability_ids = default_capability_ids or []
        self.max_chat_input_chars = max_chat_input_chars

    @classmethod
    def model_validate(cls, data: dict) -> "_RuntimeTemplatePayload":
        """
        Build one control-plane template payload from the runtime response shape.

        Why this function exists:
        - control-plane keeps its own typed managed-agent models, so runtime
          template payloads need one normalization step before aggregation
        - MCP servers surface as ordinary capabilities keyed by their plain
          catalog server id in `available_capabilities` (#1988), so no
          MCP-specific enrichment happens here anymore

        How to use it:
        - call with one raw `/agents/templates` item returned by a runtime pod
        - the method returns a `_RuntimeTemplatePayload` ready for
          `AgentTemplateSummary` projection

        Example:
        - `template = _RuntimeTemplatePayload.model_validate(raw_template)`
        """
        tuning = ManagedAgentTuning.model_validate(
            data.get("default_tuning")
            or {
                "role": data["title"],
                "description": data["description"],
            }
        )
        raw_max_chat_input_chars = data.get("max_chat_input_chars")
        max_chat_input_chars = (
            raw_max_chat_input_chars
            if isinstance(raw_max_chat_input_chars, int)
            and not isinstance(raw_max_chat_input_chars, bool)
            and raw_max_chat_input_chars > 0
            else None
        )
        parsed_capabilities = [
            CapabilityCatalogEntry.model_validate(entry)
            for entry in data.get("available_capabilities", [])
            if isinstance(entry, dict)
        ]
        quarantined_capability_ids = {
            entry.id
            for entry in parsed_capabilities
            if entry.kind == "app"
            or entry.id.startswith(APPLICATION_CATALOG_NAMESPACE_PREFIX)
        }
        if quarantined_capability_ids:
            logger.warning(
                "Ignoring product-application entries advertised by an agent runtime: %s",
                sorted(quarantined_capability_ids),
            )
        available_capabilities = [
            entry
            for entry in parsed_capabilities
            if entry.id not in quarantined_capability_ids
        ]
        return cls(
            template_agent_id=data["template_agent_id"],
            title=data["title"],
            description=data["description"],
            description_by_lang=data.get("description_by_lang") or None,
            kind=data["kind"],
            default_tuning=tuning,
            declared_tool_refs=(
                [ref for ref in tool_refs if isinstance(ref, str) and ref]
                if isinstance(tool_refs := data.get("declared_tool_refs"), list)
                else None
            ),
            # Pod-installed capabilities (#1974) — the same SDK wire model the
            # pod serializes, never a hand-declared parallel copy.
            available_capabilities=available_capabilities,
            # Unfiltered by team can_use, unlike available_capabilities above —
            # the only way to tell "team has zero usable capabilities" apart
            # from "template doesn't support selection" once that's narrowed.
            supports_capabilities=bool(data.get("supports_capabilities", True)),
            # Ids of `definition.default_mcp_servers` (the servers activated when
            # `selected_capability_ids is None`) — MCP-derived and native ids
            # alike (RFC §2), read verbatim off the pod's own wire field rather
            # than derived from `available_mcp_servers`, which is MCP-only and
            # silently omits native capability ids.
            default_capability_ids=[
                cid
                for cid in data.get("default_capability_ids", [])
                if isinstance(cid, str)
                and cid
                and cid not in quarantined_capability_ids
                and not cid.startswith(APPLICATION_CATALOG_NAMESPACE_PREFIX)
            ],
            # Optional during rolling upgrades: older runtime pods do not
            # advertise this deployment policy yet.
            max_chat_input_chars=max_chat_input_chars,
        )


# One OpenFGA check per platform role. `platform_admin` goes through
# `can_manage_platform`; delegated roles check their raw relation so the
# bootstrap summary reports membership in each role's OpenFGA union.
_PLATFORM_ROLE_CHECKS: dict[PlatformRoleRelation, OrganizationPermission] = {
    PlatformRoleRelation.PLATFORM_ADMIN: OrganizationPermission.CAN_MANAGE_PLATFORM,
    PlatformRoleRelation.PLATFORM_OBSERVER: OrganizationPermission.IS_PLATFORM_OBSERVER,
    PlatformRoleRelation.TEAM_MANAGER: OrganizationPermission.IS_TEAM_MANAGER,
    PlatformRoleRelation.PLATFORM_ACCESS_MANAGER: OrganizationPermission.IS_PLATFORM_ACCESS_MANAGER,
    PlatformRoleRelation.FEATURE_MANAGER: OrganizationPermission.IS_FEATURE_MANAGER,
    PlatformRoleRelation.PROMPT_EDITOR: OrganizationPermission.IS_PROMPT_EDITOR,
    PlatformRoleRelation.TRACE_READER: OrganizationPermission.CAN_MANAGE_CONVERSATION_TRACES,
    PlatformRoleRelation.COMPLIANCE_OFFICER: OrganizationPermission.CAN_EXPORT_COMPLIANCE,
}


async def _build_permission_summary(
    user: KeycloakUser, rebac: RebacEngine
) -> PermissionSummary:
    """Build the frontend permission projection.

    Roles are derived from OpenFGA via the same `has_user_permission` used to
    gate the platform-level endpoints themselves, so the frontend never
    re-derives admin access from Keycloak roles independently (AUTHZ-05 review
    item 4). Checks run concurrently: this is on the bootstrap path, and one
    round trip per role would put five in series.

    Team-scoped gating (agents, resources, MCP servers, feedback, sessions...)
    does not belong here at all — it goes through
    `TeamWithPermissions.permissions` (`_get_team_permissions_for_user`), which
    is already OpenFGA-derived per team. This function used to also carry a
    Keycloak-role-derived `items` list plus six always-empty `can_*` booleans
    computed from it; both were removed in review item 11 once Keycloak app
    roles disappeared platform-wide and left them permanently unpopulated.
    """
    held = await asyncio.gather(
        *(
            rebac.has_user_permission(user, permission, ORGANIZATION_ID)
            for permission in _PLATFORM_ROLE_CHECKS.values()
        )
    )
    return PermissionSummary(
        platform_roles=[
            role
            for role, is_held in zip(_PLATFORM_ROLE_CHECKS, held, strict=True)
            if is_held
        ],
    )


async def build_frontend_bootstrap(
    user: KeycloakUser,
    deps: ProductServiceDependencies,
) -> FrontendBootstrap:
    """Build the frontend bootstrap from the shared selectable-team services.

    Why this function exists:
    - bootstrap should consume the same team resolution contract as `/teams` and
      `/teams/{team_id}` so `personal` is not shaped differently per endpoint

    How to use it:
    - call from the frontend bootstrap controller after authentication

    Example:
    - `payload = await build_frontend_bootstrap(user, deps)`
    """
    active_team, available_teams, permissions, current_user = await asyncio.gather(
        get_team_by_id_from_service(
            user,
            personal_team_id(user.uid),
            deps.team_dependencies,
        ),
        list_teams_from_service(user, deps.team_dependencies),
        _build_permission_summary(user, deps.team_dependencies.rebac),
        deps.team_dependencies.attach_avatar_urls(
            {user.uid: UserSummary.from_keycloak_user(user)}
        ),
    )
    return FrontendBootstrap(
        current_user=current_user[user.uid],
        active_team=active_team,
        available_teams=available_teams,
        gcu_version=deps.configuration.app.gcu_version,
        team_admin_charter_enabled=(
            deps.configuration.app.team_admin_charter_version is not None
        ),
        kpi_analytics_available=deps.get_kpi_store() is not None,
        compliance_export_available=deps.team_dependencies.rebac.enabled,
        feature_flags=deps.configuration.platform.frontend.feature_flags,
        permissions=permissions,
        upload_warning=deps.configuration.platform.frontend.upload_warning,
    )


async def build_frontend_config(deps: ProductServiceDependencies) -> FrontendConfig:
    """Build the public pre-auth frontend config from `security.user`.

    Why this function exists:
    - the frontend must decide whether to initialize Keycloak before any login,
      so the auth flag is derived from the backend `security.user` config rather
      than a hand-edited `config.json`

    How to use it:
    - call from the public `/frontend/config` endpoint at Stage 0 of startup

    Example:
    - `config = await build_frontend_config(deps)`
    """
    user_security = deps.configuration.security.user
    # Mirror the enforcement predicate in `fred_core` `get_current_user`: CGU
    # gating is effectively off when user auth is disabled, regardless of any
    # configured `app.gcu_version`. Reporting the effective value here keeps the
    # frontend guard from showing an acceptance screen the backend never
    # enforces (e.g. standalone / dev deployments without Keycloak).
    gcu_version = deps.configuration.app.gcu_version if user_security.enabled else None
    root_bootstrap_completed = await deps.get_platform_bootstrap_store().is_completed()
    # Mirrors the refusal predicate `POST /bootstrap/platform-admin` enforces
    # (auth disabled or ReBAC disabled -> 503): `root_bootstrap_completed`
    # alone is not "must show BootstrapGuard" on those deployments, since the
    # durable marker stays False forever there while the endpoint can never
    # succeed. `root_bootstrap_completed` itself stays untouched and truthful.
    root_bootstrap_required = (
        user_security.enabled
        and deps.team_dependencies.rebac.enabled
        and not root_bootstrap_completed
    )
    user_auth = (
        FrontendUserAuthConfig(
            enabled=True,
            realm_url=str(user_security.realm_url),
            client_id=user_security.client_id,
            provider=user_security.provider,
            scope=user_security.scope,
            user_directory=deps.configuration.security.user_directory,
            uid_claim=user_security.claims.uid,
            roles_claim=user_security.roles_claim,
        )
        if user_security.enabled
        else FrontendUserAuthConfig(enabled=False)
    )
    try:
        ui_settings = await deps.get_platform_ui_settings_store().get()
        _ui_settings_failure_logged.clear()
    except Exception as exc:
        # A cosmetic setting must never block login: an unmigrated database
        # degrades to "no platform theme settings" instead of a failing config.
        # Logged once per outage: this public endpoint runs on every page load.
        if not _ui_settings_failure_logged:
            _ui_settings_failure_logged.add(True)
            logger.warning(
                "[frontend-config] platform UI settings unavailable: %s: %s",
                type(exc).__name__,
                exc,
            )
        ui_settings = None
    ui_themes = (
        FrontendUiThemes(
            default_theme=ui_settings.default_theme,
            hidden_themes=ui_settings.hidden_themes,
        )
        if ui_settings is not None
        else None
    )
    return FrontendConfig(
        platform_access_enabled=platform_access_available(deps.configuration.security),
        user_auth=user_auth,
        gcu_version=gcu_version,
        root_bootstrap_completed=root_bootstrap_completed,
        root_bootstrap_required=root_bootstrap_required,
        ui_themes=ui_themes,
        onboarding_tour_enabled=(
            ui_settings.onboarding_tour_enabled if ui_settings is not None else False
        ),
    )


# Request-scoped memoization for `_fetch_runtime_templates` (#2089) and
# `_model_capabilities_for_source` (2026-08-04, MDL-2 review follow-up).
# Several independent read paths inside one call — `aggregate_capability_catalog`'s
# tool/agent/model fetches, `compute_capability_impact`'s
# `_available_capability_ids_by_source`, and (since MDL-2)
# `routing_policy.service`'s `aggregate_capability_catalog` +
# `universally_available_chat_model_profile_ids` pair — each fetch the SAME pod's
# `/agents/templates` or `/agents/models-catalog` with the same arguments — a
# real, uncached HTTP round-trip every time. A `ContextVar` per fetch kind
# (not a parameter threaded through every function in the chain — that would
# ripple the signature into `aggregate_capability_catalog`,
# `compute_capability_impact`, `_available_capabilities_for_source`,
# `_agent_capabilities_for_source`, `_model_capabilities_for_source`, and
# `_available_capability_ids_by_source`, breaking every test double that
# monkeypatches one of those with a fixed signature) lets a caller opt one
# request into de-duplication via `_pod_catalog_fetch_scope()` without
# changing any signature in the chain; callers that never enter the scope
# (every other caller, and any test that mocks a fetch function wholesale)
# are unaffected — `.get()` returns the default `None` and every fetch
# behaves exactly as before.
_template_fetch_cache_var: contextvars.ContextVar[
    "dict[tuple[str, bool], asyncio.Future[list[_RuntimeTemplatePayload]]] | None"
] = contextvars.ContextVar("_template_fetch_cache_var", default=None)
_model_catalog_fetch_cache_var: contextvars.ContextVar[
    "dict[str, asyncio.Future[PodModelCatalog | None]] | None"
] = contextvars.ContextVar("_model_catalog_fetch_cache_var", default=None)


@contextlib.contextmanager
def _pod_catalog_fetch_scope():
    """De-duplicate `_fetch_runtime_templates`/`_model_capabilities_for_source`
    calls made inside this scope (#2089, MDL-2 follow-up).

    Storing the in-flight `Future` (not the eventual result) closes the race
    where two concurrent callers both miss the cache and both fetch — the
    second awaits the first's future instead of starting its own request.
    """

    template_token = _template_fetch_cache_var.set({})
    model_token = _model_catalog_fetch_cache_var.set({})
    try:
        yield
    finally:
        _template_fetch_cache_var.reset(template_token)
        _model_catalog_fetch_cache_var.reset(model_token)


async def _fetch_runtime_templates(
    base_url: str, include_non_public: bool = False
) -> list[_RuntimeTemplatePayload]:
    cache = _template_fetch_cache_var.get()
    if cache is not None:
        key = (base_url, include_non_public)
        future = cache.get(key)
        if future is None:
            future = asyncio.ensure_future(
                _fetch_runtime_templates_uncached(base_url, include_non_public)
            )
            cache[key] = future
        return await future
    return await _fetch_runtime_templates_uncached(base_url, include_non_public)


async def _fetch_runtime_templates_uncached(
    base_url: str, include_non_public: bool = False
) -> list[_RuntimeTemplatePayload]:
    url = f"{base_url.rstrip('/')}/agents/templates"
    params = {"include_non_public": "true"} if include_non_public else None
    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            response = await client.get(url, params=params)
        response.raise_for_status()
    except httpx.HTTPStatusError as exc:
        raise EnrollmentError(
            f"Agent runtime service at {base_url} returned "
            f"{exc.response.status_code} while listing templates. "
            "The runtime may be misconfigured or unavailable.",
            http_status=502,
        ) from exc
    except httpx.RequestError as exc:
        raise EnrollmentError(
            f"Agent runtime service at {base_url} is not reachable. "
            "Start the corresponding agent runtime, or check its configured "
            "base_url, then try again.",
            http_status=503,
        ) from exc
    payload = response.json()
    return [_RuntimeTemplatePayload.model_validate(item) for item in payload]


async def runtime_templates_for_inventory(
    deps: ProductServiceDependencies,
    runtime_ids: set[str],
) -> dict[tuple[str, str], _RuntimeTemplatePayload]:
    """Fetch each used runtime once for an inventory that includes internal templates."""
    sources = [
        source
        for source in deps.configuration.platform.runtime_catalog_sources
        if source.enabled and source.runtime_id in runtime_ids
    ]
    catalogs = await asyncio.gather(
        *(
            _fetch_runtime_templates(source.base_url, include_non_public=True)
            for source in sources
        ),
        return_exceptions=True,
    )
    result: dict[tuple[str, str], _RuntimeTemplatePayload] = {}
    for source, catalog in zip(sources, catalogs, strict=True):
        if isinstance(catalog, BaseException):
            logger.warning(
                "Runtime template inventory unavailable for runtime %s",
                source.runtime_id,
            )
            continue
        result.update(
            ((source.runtime_id, template.template_agent_id), template)
            for template in catalog
        )
    return result


async def assigned_capabilities_for_inventory(
    deps: ProductServiceDependencies,
    agents: list[AgentInstanceRecord],
    templates: dict[tuple[str, str], _RuntimeTemplatePayload],
) -> dict[str, list[str] | None]:
    """Report selections and granted defaults without guessing missing template metadata."""
    defaults = await list_agent_defaults(deps)
    candidates = {agent.team_id: set(defaults) for agent in agents}
    for agent in agents:
        template = templates.get((agent.source_runtime_id, agent.source_agent_id))
        if template and (
            agent.tuning.selected_capability_ids is None
            or not template.supports_capabilities
        ):
            candidates[agent.team_id].update(template.default_capability_ids)
    allowed_by_team = await allowed_capability_candidates_by_team(deps, candidates)

    result: dict[str, list[str] | None] = {}
    for agent in agents:
        selected = agent.tuning.selected_capability_ids
        template = templates.get((agent.source_runtime_id, agent.source_agent_id))
        allowed = allowed_by_team.get(agent.team_id, set())
        if template is None:
            result[agent.agent_instance_id] = None if allowed & defaults else selected
            continue
        if selected is None or not template.supports_capabilities:
            selected = [
                cap_id
                for cap_id in _advertised_defaults(
                    template.available_capabilities, template.default_capability_ids
                )
                if cap_id in allowed
            ]
        inherited = (
            advertised_agent_defaults(
                template.available_capabilities,
                allowed & defaults,
                execution_model=template.kind,
            )
            if template.supports_capabilities
            else []
        )
        result[agent.agent_instance_id] = [*selected, *inherited]
    return result


async def _refresh_tuning_contract_from_runtime(
    tuning: ManagedAgentTuning,
    *,
    source_runtime_id: str,
    source_agent_id: str,
    deps: ProductServiceDependencies,
) -> ManagedAgentTuning:
    """
    Refresh mutable tuning contracts from the current runtime template catalog.

    Why this function exists:
    - MCP config fields and tunable chat options can evolve while a managed
      agent instance already exists
    - editing an agent should validate against the current template contract
      instead of getting stuck on a stale snapshot

    How to use it:
    - call before validating update payloads that touch tuning or MCP config
    - on lookup failure, the function falls back to the stored snapshot so the
      update path stays resilient when the runtime is temporarily unavailable

    Example:
    - `base = await _refresh_tuning_contract_from_runtime(record.tuning, ...)`
    """

    source = next(
        (
            item
            for item in deps.configuration.platform.runtime_catalog_sources
            if item.enabled and item.runtime_id == source_runtime_id
        ),
        None,
    )
    if source is None:
        return tuning

    try:
        # Resolving a specific known agent by id — include internal agents so
        # non-public templates (e.g. the self-test agent) remain enrollable.
        runtime_templates = await _fetch_runtime_templates(
            source.base_url, include_non_public=True
        )
    except Exception as exc:
        logger.warning(
            "Failed to refresh runtime template contract for %s:%s: %s",
            source_runtime_id,
            source_agent_id,
            exc,
        )
        return tuning

    template = next(
        (
            item
            for item in runtime_templates
            if item.template_agent_id == source_agent_id
        ),
        None,
    )
    if template is None:
        return tuning

    return tuning.model_copy(
        update={
            "fields": template.default_tuning.fields,
        }
    )


async def _fetch_mcp_catalog(base_url: str) -> dict[str, bool] | None:
    """
    Fetch the live MCP catalog from one runtime pod.

    Returns a mapping of {server_id: enabled} for all declared servers.
    Returns None when the pod is unreachable — callers must distinguish this
    from an empty catalog (pod reachable but no servers configured).
    """
    url = f"{base_url.rstrip('/')}/agents/mcp-catalog"
    try:
        async with httpx.AsyncClient(timeout=5.0) as client:
            response = await client.get(url)
        response.raise_for_status()
        payload = response.json()
        return {
            entry["id"]: bool(entry.get("enabled", True))
            for entry in payload.get("servers", [])
            if isinstance(entry, dict) and "id" in entry
        }
    except Exception as exc:
        # Best-effort (see docstring): an unreachable pod is expected/handled, not
        # a fault worth WARNING-level attention on every poll cycle it recurs.
        logger.debug("Failed to fetch MCP catalog from %s: %s", base_url, exc)
        return None


async def _available_capabilities_for_source(
    base_url: str,
) -> list[CapabilityCatalogEntry]:
    """
    Fetch the pod's installed capability catalog (#1976, RFC §3.7).

    Capabilities are pod-scoped, so every template from one pod advertises the
    same set — merge across templates by id, first occurrence wins, preserving
    the pod's registration order. This is the authoritative source of each
    capability's `version`, which keys the chat-controls cache. Best-effort: an
    unreachable pod yields an empty list (no chat controls this prep).
    """

    available_capabilities, _ = await _runtime_execution_metadata_for_source(base_url)
    return available_capabilities


async def _runtime_execution_metadata_for_source(
    base_url: str,
) -> tuple[list[CapabilityCatalogEntry], int | None]:
    """Fetch pod-scoped metadata needed by one execution preparation.

    Capability descriptors and the chat-input policy live on the same runtime
    template response. Reading them together preserves the existing single
    request per preparation and keeps older runtimes compatible.
    """

    try:
        templates = await _fetch_runtime_templates(base_url, include_non_public=True)
    except Exception as exc:
        # Best-effort: an unreachable or older pod must not make preparation fail.
        logger.debug("Failed to fetch runtime metadata from %s: %s", base_url, exc)
        return [], None
    merged: OrderedDict[str, CapabilityCatalogEntry] = OrderedDict()
    for template in templates:
        for entry in template.available_capabilities:
            if "public_version" not in entry.model_fields_set:
                # A pod predating the version split sends `version` alone,
                # where it meant both. Drop this once no pod below 4.0.0 can
                # register; an explicit null still publishes nothing.
                entry = entry.model_copy(update={"public_version": entry.version})
            merged.setdefault(entry.id, entry)
    max_chat_input_chars = next(
        (
            template.max_chat_input_chars
            for template in templates
            if template.max_chat_input_chars is not None
        ),
        None,
    )
    return list(merged.values()), max_chat_input_chars


async def _inherited_defaults_by_template(
    base_url: str, defaults: set[str]
) -> dict[str, list[str]]:
    if not defaults:
        return {}
    try:
        templates = await _fetch_runtime_templates(base_url, include_non_public=True)
    except Exception:
        logger.debug(
            "Failed to fetch template defaults from %s", base_url, exc_info=True
        )
        return {}
    return {
        template.template_agent_id: advertised_agent_defaults(
            template.available_capabilities, defaults, execution_model=template.kind
        )
        for template in templates
        if template.supports_capabilities
    }


AGENT_CAPABILITY_NAMESPACE_PREFIX = "agent__"
"""Reserved id prefix for every `kind="agent"` catalog entry (GitHub #2004
item 4). `kind="tool"` entries share the SAME flat capability catalog dict
(`capabilities/catalog.py::aggregate_capability_catalog`) and the same FGA
object type — nothing stopped a tool/MCP-server id from coincidentally
matching an (unprefixed) template id, which silently overwrote one or the
other (later-registration-wins). Reserving this prefix for agent projections
and rejecting any `kind="tool"` entry that lands in it (enforced in
`aggregate_capability_catalog`) makes the collision structurally impossible
rather than merely unlikely. See `rename_agent_capability_ids_to_namespaced_form`
below for the one-time tuple-rename migration this prefix required."""


def template_capability_id(runtime_id: str, agent_id: str) -> str:
    """
    Colon-free FGA-safe capability id for one agent template (CAPAB-01, RFC
    §8.6). `template_id` (`f"{runtime_id}:{agent_id}"`, used for routing/lookup
    e.g. at line ~1012 below and in `enroll_agent_instance`) contains `:`,
    which `CAPABILITY_ID_PATTERN` forbids — OpenFGA rejects `:` in object ids,
    the same crash class `#1988` fixed for `mcp:<id>` capabilities. This is a
    parallel identifier used ONLY for ReBAC checks and the admin catalog —
    never for routing, which keeps using `template_id`.

    2026-07-20 (GitHub #2004 item 4): prefixed with `AGENT_CAPABILITY_NAMESPACE_PREFIX`
    so this id can never collide with a `kind="tool"` id (see that constant).
    """

    return f"{AGENT_CAPABILITY_NAMESPACE_PREFIX}{runtime_id}__{agent_id}"


# Internal harness templates that CAPAB-01's admin-grant check (`can_use`) can
# never gate: `_agent_capabilities_for_source` deliberately excludes non-public
# templates from `/admin/capabilities` (AGENT-VISIBILITY-RFC), so no admin can
# ever grant one — visibility (`include_non_public`/`can_see_non_public_templates`,
# already platform_admin-only) is the real access control for these. Deliberately
# an explicit `template_agent_id` allowlist, NOT "any `public=False` template":
# `public=False` is pod-local metadata with its own, independent meaning
# (AGENT-VISIBILITY-RFC §8, "public=True does NOT mean platform-approved" — the
# converse holds too) and other non-public templates (e.g. a future internal/
# review-pending agent) must still go through ordinary CAPAB-01 admission.
_CAPABILITY_GATE_EXEMPT_TEMPLATE_AGENT_IDS = frozenset(
    {"fred.github.self_test", "fred.github.self_test_web"}
)


def capability_gate_exempt(source_agent_id: str) -> bool:
    """True when `source_agent_id`'s template is exempt from the CAPAB-01
    admission gate (see `_CAPABILITY_GATE_EXEMPT_TEMPLATE_AGENT_IDS` above) —
    i.e. its `template_capability_id` was never admitted and never carries a
    `can_use` tuple, so it must not be treated as a dependency anywhere that
    reads capability health/impact (GitHub #2191)."""

    return source_agent_id in _CAPABILITY_GATE_EXEMPT_TEMPLATE_AGENT_IDS


async def _agent_capabilities_for_source(
    base_url: str, runtime_id: str
) -> list[CapabilityCatalogEntry] | None:
    """
    Project this pod's registered agent templates into `kind="agent"` catalog
    entries (CAPAB-01, RFC §8.6) — control-plane side ONLY.

    Why control-plane side, not the runtime's own capability registry:
    every template's `available_capabilities` (the tool-picker list in the
    Create-Agent modal) is built ONCE from the runtime's `capability_registry`
    and reused IDENTICALLY for every template (`agent_app.py:2777-2797`).
    Adding agent entries to that registry would make every other template's
    tool-picker show every agent as a "selectable capability" (e.g. Sentinel
    offered as a tool when creating a SQL Expert agent) — a pure accidental
    side effect, not the deliberate `context.invoke_agent()` agent-as-sub-tool
    composition (unrelated, unstarted idea). This function instead re-uses the
    template list already fetched for `list_agent_templates`, so the runtime's
    per-template tool catalog is never touched.

    `team_scope` is HARDCODED to `ADMIN_GATED` — there is no parameter or code
    path to override it. Every team's access to every agent is an explicit
    admin grant, exactly like every tool (platform policy, 2026-07-17: this
    platform never uses `team_scope: DEFAULT_ON`, see
    `docs/swift/rfc/AGENT-CAPABILITY-RFC.md` §8.3).

    Best-effort: returns `None` when the pod is unreachable, distinguishable
    from a reachable pod that simply registers no templates (`[]`) — callers
    that need to tell the two apart (the compatibility migration) can; callers
    that don't (the admin catalog aggregation) just treat `None` as empty.
    """

    try:
        # Non-public templates (e.g. the internal self-test harness agent,
        # `AgentDefinition.public=False`) must never surface as a selectable
        # `kind="agent"` capability — same policy as the tool-picker they are
        # already hidden from (AGENT-VISIBILITY-RFC). Unlike other callers of
        # `_fetch_runtime_templates`, this one intentionally does NOT pass
        # `include_non_public=True`.
        templates = await _fetch_runtime_templates(base_url)
    except Exception as exc:
        # Best-effort (see docstring): an unreachable pod is expected/handled, not
        # a fault worth WARNING-level attention on every poll cycle it recurs.
        logger.debug(
            "[capability-catalog] failed to fetch agent templates from %s: %s",
            base_url,
            exc,
        )
        return None
    return [
        CapabilityCatalogEntry(
            id=template_capability_id(runtime_id, template.template_agent_id),
            runtime_id=runtime_id,
            source_id=template.template_agent_id,
            # `version` is the stored-config schema version; no public_version
            # because an agent has no version of its own yet. The id above is
            # FGA-safe and mangled, which is why provenance travels as its own
            # fields rather than being parsed back out of it.
            version="1",
            name=template.title,
            description=template.description,
            icon="smart_toy",
            kind="agent",
            team_scope=TeamScopePolicy.ADMIN_GATED,
            default_capability_ids=tuple(template.default_capability_ids),
        )
        for template in templates
    ]


@dataclass(frozen=True)
class PodModelCatalog:
    """One pod's `/agents/models-catalog` payload, projected.

    Why this exists rather than the bare `list[CapabilityCatalogEntry]` this
    fetch used to return (#2387): the payload carries two pod-level values that
    are not per-model and were therefore being dropped on the floor —
    `default_chat_profile_id` and `agent_chat_profile_overrides`, the two
    precedence levels only the pod knows. Control-plane needs them to predict
    which model a chat turn will route to.

    Carrying them on the SAME object the request-scoped fetch cache already
    holds (`_model_catalog_fetch_cache_var`) is the point: both consumers — the
    capability-catalog aggregation and the effective-chat-model resolution —
    now share one fetch per pod per request scope instead of one each.
    """

    entries: list[CapabilityCatalogEntry] = field(default_factory=list)
    default_chat_profile_id: str | None = None
    agent_chat_profile_overrides: dict[str, str] = field(default_factory=dict)


async def _model_capabilities_for_source(
    base_url: str,
) -> PodModelCatalog | None:
    """De-duplicating wrapper around `_model_capabilities_for_source_uncached`
    (see `_pod_catalog_fetch_scope` above) — same cache-miss-fetches,
    cache-hit-awaits-the-same-future shape as `_fetch_runtime_templates`."""

    cache = _model_catalog_fetch_cache_var.get()
    if cache is not None:
        future = cache.get(base_url)
        if future is None:
            future = asyncio.ensure_future(
                _model_capabilities_for_source_uncached(base_url)
            )
            cache[base_url] = future
        return await future
    return await _model_capabilities_for_source_uncached(base_url)


def _reasoning_efforts(raw: object) -> dict[str, tuple[ReasoningEffortLevel, ...]]:
    """A pod's `reasoning_efforts` map, keeping known levels only; an empty
    list (a thinking profile with nothing to send) is kept as is."""
    if not isinstance(raw, dict):
        return {}
    known = set(REASONING_EFFORT_LEVELS)
    return {
        str(profile_id): tuple(
            level for level in REASONING_EFFORT_LEVELS if level in levels
        )
        for profile_id, levels in raw.items()
        if isinstance(levels, list) and (not levels or known.intersection(levels))
    }


def _model_token_limit(raw: object) -> int | None:
    return (
        raw if isinstance(raw, int) and not isinstance(raw, bool) and raw > 0 else None
    )


async def _model_capabilities_for_source_uncached(
    base_url: str,
) -> PodModelCatalog | None:
    """
    Project one pod's routable models into `kind="model"` catalog entries
    (OBSERV-02 v3, `AGENT-CAPABILITY-RFC.md` §8.7).

    Unlike `kind="agent"` projections above, this data does NOT come from
    `/agents/templates` — `models_catalog.yaml` is loaded only by the
    runtime pod itself (routing-internal, no control-plane consumer before
    this), so it needs its own fetch: `GET {base_url}/agents/models-catalog`.
    The runtime derives each entry's `id` (`model_capability_id`, fred-sdk —
    same reserved-prefix contract `aggregate_capability_catalog`'s
    collision guard enforces); control-plane trusts it as-is rather than
    re-deriving it, the same trust boundary `kind="tool"` ids already cross.

    `team_scope` is hardcoded `ADMIN_GATED`, same platform policy as every
    other kind (RFC §8.3 — this deployment never uses `DEFAULT_ON`).

    Best-effort: returns `None` when the pod is unreachable, same contract
    as `_agent_capabilities_for_source` — the caller treats `None` as empty.
    """

    url = f"{base_url.rstrip('/')}/agents/models-catalog"
    try:
        async with httpx.AsyncClient(timeout=5.0) as client:
            response = await client.get(url)
        response.raise_for_status()
        payload = response.json()
    except Exception as exc:
        # Best-effort (see docstring): never fatal, the caller treats `None`
        # as empty. WARNING, not DEBUG (2026-08-01, GitHub #2191): this used
        # to log at DEBUG, so a model-catalog outage was invisible at default
        # log level while the tool fetch (`_available_capabilities_for_source`)
        # logged the equivalent failure at WARNING — matching that level here
        # too. Also covers a pre-#2110 pod that doesn't advertise this route
        # yet (404), which is expected to be noisy exactly until every pod
        # upgrades, same as any other "pod missing a route" warning.
        logger.warning(
            "[capability-catalog] failed to fetch models catalog from %s: %s",
            base_url,
            exc,
        )
        return None
    raw_discovery_source_id = payload.get("discovery_source_id")
    discovery_source_id = (
        raw_discovery_source_id
        if isinstance(raw_discovery_source_id, str) and raw_discovery_source_id
        else None
    )
    discovered_source_by_id: dict[str, str] = {}
    raw_sources = payload.get("discovery_sources")
    if isinstance(raw_sources, list):
        for source in raw_sources:
            if not isinstance(source, dict) or not isinstance(
                source.get("source_id"), str
            ):
                continue
            for model_id in source.get("discovered_model_ids", []):
                if isinstance(model_id, str):
                    discovered_source_by_id[model_id] = source["source_id"]
    elif discovery_source_id is not None and isinstance(
        payload.get("discovered_model_ids"), list
    ):
        discovered_source_by_id = {
            model_id: discovery_source_id
            for model_id in payload["discovered_model_ids"]
            if isinstance(model_id, str)
        }
    entries = [
        CapabilityCatalogEntry(
            id=entry["id"],
            source_id=entry["id"],
            model_discovery_source_id=discovered_source_by_id.get(entry["id"]),
            # No runtime_id on purpose: several pods can serve the same model,
            # and the catalog unions their entries below. A single pod id would
            # be whichever one merged last — arbitrary, and read as fact.
            # No public_version either: a pod advertises a model's routable
            # identity, not a version of it.
            version="1",
            name=entry["name"],
            description=entry.get("description") or entry["name"],
            icon="neurology",
            kind="model",
            team_scope=TeamScopePolicy.ADMIN_GATED,
            model_profile_ids=tuple(entry.get("profile_ids") or ()),
            model_capabilities=tuple(entry.get("capabilities") or ()),
            model_chat_capability_verified=entry.get("chat_capability_verified")
            is True,
            # Team routing is chat-only. Preserve the pod-authored capability
            # projection instead of deriving it from a profile-id naming
            # convention. Missing on an older pod means no chat profile is
            # certified there, which makes writes fail closed during rollout.
            model_chat_profile_ids=tuple(entry.get("chat_profile_ids") or ()),
            model_platform_binding=entry.get("platform_binding"),
            # REASON-01 §5.3 — the pod derives this subset from each profile's
            # `supports_thinking`; control-plane carries it verbatim, exactly
            # like `profile_ids` above. Absent on a pre-REASON-01 pod, which
            # then reads as "no reasoning-capable profile" and shows no
            # reasoning control — the safe direction (§5.6).
            model_thinking_profile_ids=tuple(entry.get("thinking_profile_ids") or ()),
            # Selectable levels per thinking profile; absent on an older pod,
            # which then reads as on/off only.
            model_reasoning_efforts=_reasoning_efforts(entry.get("reasoning_efforts")),
            # Absent on an older pod: no profile reads as vision-capable.
            # Ops-authored display label, carried verbatim. Absent on an older
            # pod, which reads as unnamed and leaves the frontend on its
            # id-splitting heuristic — the previous behaviour exactly.
            model_display_name=entry.get("display_name"),
            model_context_window_tokens=_model_token_limit(
                entry.get("context_window_tokens")
            ),
            model_max_input_tokens=_model_token_limit(entry.get("max_input_tokens")),
            model_max_output_tokens=_model_token_limit(entry.get("max_output_tokens")),
        )
        for entry in payload.get("models", [])
        if isinstance(entry, dict) and "id" in entry and "name" in entry
    ]
    raw_overrides = payload.get("agent_chat_profile_overrides")
    return PodModelCatalog(
        entries=entries,
        # Both absent on a pre-#2387 pod, which reads as "this pod declares no
        # chat default and no static override". During a rolling upgrade that
        # makes the effective-model resolution report nothing for turns served
        # by an old pod rather than guessing — the same fail-quiet direction
        # `model_chat_profile_ids` already takes above.
        default_chat_profile_id=(
            raw_default
            if isinstance(raw_default := payload.get("default_chat_profile_id"), str)
            else None
        ),
        agent_chat_profile_overrides={
            str(agent_id): str(profile_id)
            for agent_id, profile_id in raw_overrides.items()
            if isinstance(agent_id, str) and isinstance(profile_id, str)
        }
        if isinstance(raw_overrides, dict)
        else {},
    )


async def _fetch_chat_controls(
    base_url: str,
    request: ChatControlsRequest,
    authorization: str | None = None,
) -> ChatControlsResponse | None:
    """
    Ask one pod to evaluate a batch of capabilities' chat controls (#1976).

    POST `/agents/capabilities/chat-controls` — forwards the acting user's
    bearer: the pod route requires authentication ("reuses the same bearer
    the pod validates for `/agents/*`"), so on auth-enabled deployments a
    bearer-less call 401s and silently kills every composer control.
    Returns None when the pod is unreachable: the missed capabilities'
    controls are then simply ABSENT from this prep (logged, best-effort — the
    same silent-degrade contract as the catalog fetch), never served from a
    stale entry, since a cache MISS by construction has no entry to fall back
    to.
    """

    if not request.items:
        return ChatControlsResponse(results=[])
    url = f"{base_url.rstrip('/')}/agents/capabilities/chat-controls"
    headers = {"Authorization": authorization} if authorization else None
    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            response = await client.post(
                url, json=request.model_dump(mode="json"), headers=headers
            )
        response.raise_for_status()
        return ChatControlsResponse.model_validate(response.json())
    except Exception as exc:
        logger.warning("Failed to fetch chat controls from %s: %s", base_url, exc)
        return None


async def _resolve_chat_controls(
    tuning: ManagedAgentTuning,
    available_capabilities: Sequence[CapabilityCatalogEntry],
    base_url: str,
    authorization: str | None = None,
) -> list[ChatControlDescriptor]:
    """
    Resolve one instance's chat controls at session prep, cache-aside (#1976).

    For each selected capability the pod advertises (in catalog = registration
    order), form the cache key `(capability_id, catalog version, config_hash)`;
    serve hits from the in-process LRU and batch-evaluate only the misses on the
    pod. Per-capability pod errors (RFC §3.9) skip that capability with a
    warning. The result is flattened in catalog order — the composer host then
    groups by `capability_id` and orders by plugin-registration order (RFC §9).
    Nothing computed here is ever persisted.
    """

    versions = {entry.id: entry.version for entry in available_capabilities}
    catalog_order = [entry.id for entry in available_capabilities]
    selected = set(tuning.selected_capability_ids or [])
    ordered_ids = [cid for cid in catalog_order if cid in selected]

    per_capability: dict[str, list[ChatControlItem]] = {}
    keys_by_id: dict[str, tuple[str, str, str]] = {}
    misses: list[ChatControlsRequestItem] = []
    for cap_id in ordered_ids:
        version = versions[cap_id]
        envelope = tuning.capability_config.get(cap_id)
        key = (cap_id, version, _capability_config_hash(envelope))
        cached = _chat_controls_cache_get(key)
        if cached is not None:
            # Copy cached items so a downstream mutation of a returned
            # descriptor can never poison the shared cache entry.
            per_capability[cap_id] = [item.model_copy(deep=True) for item in cached]
            continue
        try:
            config_envelope = (
                StoredCapabilityConfig.model_validate(envelope)
                if isinstance(envelope, Mapping)
                else None
            )
        except ValidationError as exc:
            # A malformed stored envelope (RFC §3.9 `capability_config_invalid`)
            # skips ONLY this capability's chat controls — it never fails the
            # whole prep, matching the pod-side per-capability error contract.
            logger.warning(
                "Capability %s has an unreadable stored config envelope; "
                "skipping its chat controls: %s",
                cap_id,
                exc,
            )
            continue
        keys_by_id[cap_id] = key
        misses.append(
            ChatControlsRequestItem(
                capability_id=cap_id,
                config_envelope=config_envelope,
            )
        )

    if misses:
        response = await _fetch_chat_controls(
            base_url, ChatControlsRequest(items=misses), authorization=authorization
        )
        if response is not None:
            for result in response.results:
                if result.error:
                    logger.warning(
                        "Capability %s could not compute chat controls: %s",
                        result.capability_id,
                        result.error,
                    )
                    continue
                per_capability[result.capability_id] = result.controls
                key = keys_by_id.get(result.capability_id)
                # Only cache when the pod's installed version matches the catalog
                # version the key was formed from (defends against a mid-deploy
                # version skew between the two pod reads).
                if key is not None and key[1] == result.manifest_version:
                    _chat_controls_cache_put(key, result.controls)

    descriptors: list[ChatControlDescriptor] = []
    for cap_id in ordered_ids:
        for item in per_capability.get(cap_id, []):
            descriptors.append(ChatControlDescriptor.from_item(cap_id, item))
    return descriptors


# REASON-01's composer widget id (§7). Reasoning is NOT a capability — it is a
# property of how the model is called, not a tool an agent can use — so this
# control has no owning capability and control-plane emits it directly.
_REASONING_TOGGLE_WIDGET = "reasoning_toggle"

# Reserved `ChatControlDescriptor.capability_id` for controls the PLATFORM
# contributes rather than a capability. Before REASON-01 every chat control came
# from a capability (`AGENT-CAPABILITY-RFC.md` §3.3); this is the first that does
# not, and it needs an owner id because the field is required and the frontend
# keys its plugin lookup on it. A reserved sentinel — never a real capability id,
# so a plugin can never accidentally claim it and the stock-kit fallback (keyed
# on widget id alone) resolves it.
PLATFORM_CHAT_CONTROL_OWNER = "platform"


def _platform_reasoning_control(
    *,
    reasoning_enabled_model_ids: Sequence[str],
) -> ChatControlDescriptor | None:
    """The composer's reasoning row, or `None` when no model has its reasoning
    enabled platform-wide (`MODEL-REASONING-ENABLEMENT-RFC.md` §8: a control
    that cannot do anything must be absent, never present-and-inert).

    Emitted by the platform, not a capability: reasoning is how the model is
    called, not a tool. It is not narrowed to the routed model because that
    needs a pod-catalog fetch this send path must not make; the composer shows
    the row only for a chosen model whose `reasoning_enabled` is true, and
    seeds it from that model's team default (no `params.default` here).
    """

    if not reasoning_enabled_model_ids:
        return None
    return ChatControlDescriptor(
        capability_id=PLATFORM_CHAT_CONTROL_OWNER,
        widget=_REASONING_TOGGLE_WIDGET,
    )


def _validate_tuning_field_values(
    *,
    field_specs: Sequence[ManagedAgentFieldSpec],
    submitted_values: dict[str, Any],
    context_label: str,
    reject_unknown_keys: bool = False,
) -> dict[str, Any]:
    """
    Filter and validate submitted tuning values against one frozen field-spec list.

    Why this function exists:
    - managed-agent writes already constrain values to declared field keys, but
      they also need one shared validator so prompt/settings/chat-option values
      respect the authored field contract before control-plane persists them

    How to use it:
    - pass the frozen `ManagedAgentFieldSpec` list from the template or stored
      instance together with the submitted values dict
    - unknown keys are ignored by default to preserve current write
      compatibility; pass `reject_unknown_keys=True` for dedicated typed
      contracts
    - a write may carry any subset of the declared fields, so `required` is not
      enforced here — it is a form-level rule, not a per-write one
    - invalid values raise `EnrollmentError(http_status=422)`

    Example:
    - `values = _validate_tuning_field_values(field_specs=tuning.fields, submitted_values={"settings.verbose": True}, context_label="agent enrollment")`
    """

    def _fail(field_key: str, reason: str) -> EnrollmentError:
        return EnrollmentError(
            f"Invalid value for tuning field {field_key!r} during {context_label}: {reason}.",
            http_status=422,
        )

    def _refuse_reserved_tag(value: str) -> str | None:
        # No token validation: the runtime renderer leaves any unknown `{…}`
        # verbatim. A reserved system-prompt tag is the one thing refused: the
        # runtime substitutes each string into the agent template, where it
        # could close the <agent_instructions> block.
        reserved = find_reserved_prompt_tag(value)
        if reserved is None:
            return None
        return f"reserved system-prompt tag <{reserved}> is not allowed"

    return validate_field_values(
        field_specs,
        submitted_values,
        fail=_fail,
        fail_unknown=(lambda keys: _fail(keys[0], "unknown key"))
        if reject_unknown_keys
        else None,
        enforce_required=False,
        enum_on_every_type=True,
        strict_array_items=False,
        text_check=_refuse_reserved_tag,
    )


def _validate_capability_ids(
    *,
    submitted_ids: list[str],
    available_ids: frozenset[str],
    context_label: str,
) -> list[str]:
    """
    Validate submitted capability IDs against the pod-advertised catalog
    (#1974, RFC AGENT-CAPABILITY §3.8 save-time availability check).

    Unknown IDs raise EnrollmentError(422); known IDs are returned as-is.
    An instance may never reference a capability its pod does not advertise.
    """
    unknown = [cid for cid in submitted_ids if cid not in available_ids]
    if unknown:
        raise EnrollmentError(
            f"Unknown capability ID(s) in {context_label}: {unknown!r}. "
            "Only capabilities advertised by the template's source pod are "
            "allowed.",
            http_status=422,
        )
    return submitted_ids


@dataclass(frozen=True)
class CapabilityAssetFile:
    """
    One bounded uploaded capability asset at agent save.

    Validation still relays bytes to the pod. Capabilities declaring preparation
    also store immutable originals in the control-plane object store.
    """

    slot_key: str
    filename: str
    content: bytes
    content_type: str | None = None


async def _validate_capability_config_via_pod(
    *,
    base_url: str,
    capability_id: str,
    config_values: dict[str, Any],
    team_id: TeamId,
    agent_instance_id: str | None,
    authorization: str | None,
    asset_files: Sequence[CapabilityAssetFile] = (),
    routing_params: Mapping[str, str] | None = None,
) -> dict[str, Any]:
    """
    Round-trip one capability's config to its pod for validation (#1974,
    RFC AGENT-CAPABILITY §3.7–§3.8).

    Why this function exists:
    - capability code lives in the pod (RFC §7); control-plane cannot hold the
      typed StoredConfigModels and does not need to — the pod's
      `validate_config` is the schema authority and what it returns
      (the {"schema_version", "config"} envelope) is persisted VERBATIM
    - pod-side 422s (asset-slot violations, content validation) propagate to
      the caller as EnrollmentError(422) with the pod's wording
    - `asset_files` are the save's uploaded asset binaries for THIS capability
      (#1903): forwarded as multipart file fields keyed by slot key, exactly
      the shape the pod endpoint reads into `validate_config`'s uploads
    - `routing_params` (query string, so an older pod simply ignores them) let
      the pod resolve the agent's model at save time; see
      `_capability_save_routing_params`
    """
    url = f"{base_url.rstrip('/')}/agents/capabilities/{capability_id}/validate-config"
    data: dict[str, str] = {
        "config": json.dumps(config_values),
        "team_id": str(team_id),
    }
    if agent_instance_id:
        data["agent_instance_id"] = agent_instance_id
    files = [
        (
            upload.slot_key,
            (
                upload.filename,
                upload.content,
                upload.content_type or "application/octet-stream",
            ),
        )
        for upload in asset_files
    ]
    headers = {"Authorization": authorization} if authorization else None
    started = time.monotonic()
    try:
        async with httpx.AsyncClient(timeout=30.0) as client:
            response = await client.post(
                url,
                data=data,
                files=files or None,
                headers=headers,
                params=dict(routing_params) if routing_params else None,
            )
    except httpx.RequestError as exc:
        if isinstance(exc, (httpx.ConnectError, httpx.ConnectTimeout)):
            code, status, message = (
                "capability_validation_unavailable",
                503,
                "The agent runtime could not be reached to validate the configuration. "
                "Please try again in a moment.",
            )
        elif isinstance(exc, httpx.TimeoutException):
            code, status, message = (
                "capability_validation_timeout",
                504,
                "Configuration validation took too long. Please try again.",
            )
        else:
            code, status, message = (
                "capability_validation_interrupted",
                502,
                "Communication with the agent runtime was interrupted during "
                "configuration validation. Please try again.",
            )
        # The request logging scope supplies existing request/correlation IDs.
        logger.warning(
            "Capability validation transport failed: exception_type=%s duration_ms=%.1f",
            type(exc).__name__,
            (time.monotonic() - started) * 1000,
            extra={
                "capability_id": capability_id,
                "outcome": "failed",
                "error_code": code,
            },
        )
        raise EnrollmentError(message, http_status=status, code=code) from exc
    if response.status_code in (400, 404, 422):
        try:
            detail = response.json().get("detail") or response.text
        except ValueError:
            detail = response.text
        raise EnrollmentError(str(detail), http_status=422)
    if response.status_code >= 400:
        raise EnrollmentError(
            f"Agent runtime service at {base_url} returned "
            f"{response.status_code} while validating capability "
            f"'{capability_id}' configuration.",
            http_status=502,
        )
    envelope = response.json()
    if (
        not isinstance(envelope, dict)
        or "schema_version" not in envelope
        or "config" not in envelope
    ):
        raise EnrollmentError(
            f"Agent runtime service at {base_url} returned a malformed "
            f"stored-config envelope for capability '{capability_id}'.",
            http_status=502,
        )
    return envelope


def _advertised_defaults(
    available: Sequence[CapabilityCatalogEntry], default_capability_ids: Sequence[str]
) -> list[str]:
    available_ids = frozenset(entry.id for entry in available)
    return [cap_id for cap_id in default_capability_ids if cap_id in available_ids]


async def template_default_capability_ids(
    available: Sequence[CapabilityCatalogEntry],
    default_capability_ids: Sequence[str],
    team_id: TeamId,
    deps: ProductServiceDependencies | None,
) -> list[str]:
    """The template defaults the pod advertises, narrowed to what the team may use."""
    candidate_ids = _advertised_defaults(available, default_capability_ids)
    if deps is None or not candidate_ids:
        return candidate_ids
    usable_ids = await usable_capability_ids(deps.team_dependencies.rebac, team_id)
    if usable_ids is None:
        return candidate_ids
    return [cap_id for cap_id in candidate_ids if cap_id in usable_ids]


async def _capability_save_routing_params(
    deps: ProductServiceDependencies,
    team_id: TeamId,
    template_agent_id: str,
    recommended_chat_profile_id: str | None = None,
) -> dict[str, str]:
    """
    The routing a turn of this agent would use (the instance's recommended
    chat model, else the team default), so a capability can call the agent's
    model during its save. Client-tier values like at prepare-execution: the
    pod validates the recommendation and enforces `can_use`. The platform
    binding is not sent — the pod must never trust it from a request.
    """

    chat_default = await resolve_execution_routing_snapshot(team_id, deps)
    params = {"template_agent_id": template_agent_id}
    if chat_default is not None:
        params["chat_default_profile_id"] = chat_default
    if recommended_chat_profile_id is not None:
        params["recommended_chat_profile_id"] = recommended_chat_profile_id
    return params


async def _apply_capability_selection(
    tuning: ManagedAgentTuning,
    *,
    selected_ids: list[str] | None,
    submitted_values: dict[str, dict[str, Any]] | None,
    reset_values: bool,
    available: Sequence[CapabilityCatalogEntry],
    default_capability_ids: Sequence[str],
    base_url: str,
    team_id: TeamId,
    agent_instance_id: str | None,
    authorization: str | None,
    context_label: str,
    deps: ProductServiceDependencies | None = None,
    asset_uploads: Mapping[str, Sequence[CapabilityAssetFile]] | None = None,
    supports_capabilities: bool = True,
    execution_model: str = "react",
    template_agent_id: str | None = None,
    recommended_chat_profile_id: str | None = None,
) -> tuple[ManagedAgentTuning, list[str]]:
    """
    Resolve one save's capability selection into pod-validated tuning slices
    (#1974, RFC AGENT-CAPABILITY §3.8).

    Semantics:
    - `selected_ids`: None = the template's default MCP-server selection
      (`default_capability_ids`, RFC §8.1 amendment), narrowed to the subset
      the team `can_use` — silently, no 403, since this is an implicit
      default rather than a deliberate team request. Validate any explicit
      list against the pod-advertised catalog (unknown → 422).
    - persist the resolved manual selection as an explicit list — `selected_capability_ids` is never left `None` after this
      function runs. This closes the gap where a `None` row skipped every
      ReBAC check (both here and in the capability-revocation sweeps, which
      scan `selected_capability_ids` and silently ignored `None` rows) and
      lets a team obtain an admin-gated capability for free by submitting no
      selection. See `docs/swift/rfc/AGENT-CAPABILITY-RFC.md` §8.1.
    - required defaults cannot be removed or turned into a manual selection.
      Return their effective ids separately for validating config and assets.
    - explicit capabilities and customized required tools round-trip config
      through the pod: the submitted values when provided, else the previously stored
      config (`reset_values=True` forces defaults), else {}; the returned
      envelope is persisted verbatim
    - inactive auto-add eligible tools keep their previously validated config
    - when `deps` is supplied, every EXPLICITLY selected capability is gated
      on ReBAC `can_use` checked with the TARGET TEAM as subject (CAPAB-01 /
      #1980, RFC §8.1): a team may not save an agent using an admin-gated
      capability it is not enabled for (→ 403). The team subject — not the
      acting user — is what keeps a capability enabled for one of the user's
      other teams from being saved here.
    - a template without free selection (`supports_capabilities=False`)
      ignores any submitted selection, as the runtime does: its included
      defaults always take the template-default path, configured like any other
    """
    required: set[str] = set()
    if not supports_capabilities:
        selected_ids = None
    elif deps is not None:
        candidates = set(
            advertised_agent_defaults(
                available,
                await list_agent_defaults(deps),
                execution_model=execution_model,
            )
        )
        required = await allowed_agent_defaults(deps, team_id, candidates)
    if selected_ids is not None:
        _validate_capability_ids(
            submitted_ids=selected_ids,
            available_ids=frozenset(entry.id for entry in available),
            context_label=context_label,
        )
        if deps is not None:
            rebac = deps.team_dependencies.rebac
            denied = [
                cap_id
                for cap_id in selected_ids
                if not await can_team_use_capability(
                    rebac, team_id, capability_id=cap_id
                )
            ]
            if denied:
                raise EnrollmentError(
                    f"Not authorized to use capability {denied!r} during "
                    f"{context_label}: the team is not enabled for it "
                    "(CAPAB-01 / RFC §8.1).",
                    http_status=403,
                )
        manual_ids = list(selected_ids)
    else:
        # Template-default path: narrow to what the pod actually advertises
        # for this template, then to what the team is currently authorized to
        # use. No 403 — an implicit default silently degrades to "whatever
        # this team already has" rather than blocking every fresh team's
        # first save.
        candidate_ids = _advertised_defaults(available, default_capability_ids)
        manual_ids = await template_default_capability_ids(
            available, default_capability_ids, team_id, deps
        )
        # 2026-07-19 fix B (GitHub #2004 item 5, depends_on fast-follow
        # defense-in-depth): the template declared defaults, but every one of
        # them got filtered out by the team's ReBAC grants — persisting `[]`
        # here would silently create/save a working-looking instance with
        # zero tools. This is the residual case Fix A (the enable-time gate
        # in `capabilities/enablement.py`) cannot catch: a dependency
        # capability disabled for this team AFTER the agent capability was
        # already granted. Reject instead of degrading silently.
        if candidate_ids and not manual_ids:
            raise EnrollmentError(
                f"Cannot complete {context_label}: none of this template's "
                f"default capabilities ({sorted(candidate_ids)!r}) are usable "
                "by this team. Ask an admin to enable at least one of them "
                "for this team, or select capabilities explicitly.",
                http_status=422,
            )

    previous = tuning.selected_capability_ids or []
    manual_ids = list(
        dict.fromkeys(
            [
                *(cap_id for cap_id in manual_ids if cap_id not in required),
                *(cap_id for cap_id in previous if cap_id in required),
            ]
        )
    )
    active_ids = list(dict.fromkeys([*manual_ids, *sorted(required)]))
    if inactive_uploads := sorted(set(asset_uploads or ()).difference(active_ids)):
        raise EnrollmentError(
            f"Uploaded files target an unselected capability: {', '.join(inactive_uploads)}",
            http_status=422,
        )
    configured_ids = [
        cap_id
        for cap_id in active_ids
        if cap_id in manual_ids
        or cap_id in tuning.capability_config
        or cap_id in (submitted_values or {})
        or cap_id in (asset_uploads or {})
    ]
    routing_params = (
        await _capability_save_routing_params(
            deps, team_id, template_agent_id, recommended_chat_profile_id
        )
        if deps is not None and template_agent_id is not None and configured_ids
        else None
    )

    async def _build_envelope(cap_id: str) -> tuple[str, dict[str, Any]]:
        if submitted_values is not None and cap_id in submitted_values:
            values = submitted_values[cap_id]
        elif reset_values:
            values = {}
        else:
            stored = tuning.capability_config.get(cap_id)
            values = (
                dict(stored.get("config") or {}) if isinstance(stored, dict) else {}
            )
        envelope = await _validate_capability_config_via_pod(
            base_url=base_url,
            capability_id=cap_id,
            config_values=values,
            team_id=team_id,
            agent_instance_id=agent_instance_id,
            authorization=authorization,
            asset_files=(asset_uploads or {}).get(cap_id, ()),
            routing_params=routing_params,
        )
        return cap_id, envelope

    envelope_pairs = await asyncio.gather(
        *(_build_envelope(cap_id) for cap_id in configured_ids)
    )
    # An inactive tool keeps its settings for a later explicit activation.
    eligible = {entry.id for entry in available if entry.supports_default_activation}
    envelopes = {
        cap_id: envelope
        for cap_id, envelope in tuning.capability_config.items()
        if cap_id in eligible and cap_id not in active_ids
    }
    envelopes.update(envelope_pairs)
    return tuning.model_copy(
        update={
            "selected_capability_ids": manual_ids,
            "capability_config": envelopes,
        }
    ), active_ids


async def list_agent_templates(
    team_id: TeamId,
    deps: ProductServiceDependencies,
    include_non_public: bool = False,
) -> list[AgentTemplateSummary]:
    """
    Aggregate template summaries from all enabled configured runtime pods.

    Why this function exists:
    - template discovery is a control-plane product concern that must merge the
      live catalogs exposed by configured runtime pods

    How to use it:
    - call from the team template-listing route for one team context
    - pass request-scoped product dependencies when available
    - each template's advertised `available_capabilities` is filtered to the
      ones the TEAM CONTEXT `can_use` (CAPAB-01 / #1980, RFC §8.1): admin-gated
      capabilities this team is not enabled for are hidden — including ones
      enabled for OTHER teams the browsing user belongs to. ReBAC disabled
      leaves the list unfiltered.
    - the TEMPLATE ITSELF is also gated on `can_use(team, template_capability_id)`
      (CAPAB-01, RFC §8.6): a team not granted a template does not see it at
      all, same tri-state (enabled/disabled/inherited-on) as any other
      capability — reuses the SAME `usable_ids` batch call as the nested
      filter above, no second `ListObjects`.

    Example:
    - `templates = await list_agent_templates(team_id, deps)`
    """
    # One ListObjects per request drives the whole catalog filter (RFC §8.1),
    # checked with the team as subject — the route already verified the user
    # belongs to `team_id`.
    usable_ids, agent_defaults = await asyncio.gather(
        usable_capability_ids(deps.team_dependencies.rebac, team_id),
        list_agent_defaults(deps),
    )

    templates: list[AgentTemplateSummary] = []
    for source in deps.configuration.platform.runtime_catalog_sources:
        if not source.enabled:
            continue
        try:
            runtime_templates = await _fetch_runtime_templates(
                source.base_url, include_non_public=include_non_public
            )
        except Exception as exc:  # pragma: no cover - defensive logging path
            # An unreachable configured source degrades gracefully (skipped, not
            # fatal) — not worth WARNING-level attention on every recurrence.
            logger.debug(
                "Failed to fetch runtime templates from %s for team %s: %s",
                source.base_url,
                team_id,
                exc,
            )
            continue

        for template in runtime_templates:
            template_cap_id = template_capability_id(
                source.runtime_id, template.template_agent_id
            )
            if (
                not capability_gate_exempt(template.template_agent_id)
                and usable_ids is not None
                and template_cap_id not in usable_ids
            ):
                continue
            available_capabilities = filter_entries_by_usable(
                template.available_capabilities, usable_ids
            )
            templates.append(
                AgentTemplateSummary(
                    template_id=f"{source.runtime_id}:{template.template_agent_id}",
                    source_runtime_id=source.runtime_id,
                    source_agent_id=template.template_agent_id,
                    display_name=template.title,
                    description=template.description,
                    description_by_lang=template.description_by_lang,
                    category=template.kind,
                    capabilities=[template.kind],
                    default_tuning_fields=template.default_tuning.fields,
                    available_capabilities=available_capabilities,
                    inherited_capability_ids=(
                        advertised_agent_defaults(
                            available_capabilities,
                            agent_defaults,
                            execution_model=template.kind,
                        )
                        if template.supports_capabilities
                        else []
                    ),
                    supports_capabilities=template.supports_capabilities,
                    # Unfiltered on purpose: this is the template's DECLARED
                    # default list, and `available_capabilities` above is
                    # already narrowed to what this team `can_use`. The
                    # agent-creation form intersects the two, so a default the
                    # team is not enabled for is never pre-ticked (and never
                    # rendered) — same result as filtering here, without
                    # making the field lie about what the template declares.
                    default_capability_ids=list(template.default_capability_ids),
                )
            )
    return templates


_LISTING_READINESS_MAX = 10
_LISTING_READINESS_TIMEOUT_S = 2.0
# Stateless rotation: any replica may serve the next listing.
_readiness_sampler = secrets.SystemRandom()


async def _refresh_pending_readiness(
    deps: ProductServiceDependencies,
    records: list[AgentInstanceRecord],
    *,
    authorization: str | None,
) -> list[AgentInstanceRecord]:
    """Re-check `capability_pending` instances while listing, so an agent
    whose preparation finished becomes available without anyone polling.
    Concurrent, capped and time-bounded: listing never waits on a slow pod.
    A failed preparation (detail set) only changes on a save, a re-run or
    the form's re-check, so it is skipped; over the cap a random subset is
    checked so every pending agent gets its turn."""

    pending = [
        r
        for r in records
        if r.suspension_reason == SuspensionReason.CAPABILITY_PENDING.value
        and r.suspension_detail is None
    ]
    if not pending:
        return records
    if len(pending) > _LISTING_READINESS_MAX:
        pending = _readiness_sampler.sample(pending, _LISTING_READINESS_MAX)
    results = await asyncio.gather(
        *(
            apply_capability_readiness(
                deps,
                record,
                authorization=authorization,
                timeout=_LISTING_READINESS_TIMEOUT_S,
            )
            for record in pending
        ),
        return_exceptions=True,
    )
    refreshed: dict[str, AgentInstanceRecord] = {}
    for record, result in zip(pending, results):
        if isinstance(result, AgentInstanceRecord):
            refreshed[record.agent_instance_id] = result
        else:
            logger.warning(
                "[capability-readiness] listing re-check failed for %s: %s",
                record.agent_instance_id,
                result,
            )
    return [refreshed.get(r.agent_instance_id, r) for r in records]


async def list_managed_agent_instances(
    team_id: TeamId,
    deps: ProductServiceDependencies,
    authorization: str | None = None,
) -> list[ManagedAgentInstanceSummary]:
    """
    Return the enrolled managed agent instances for one team, with drift detection.

    Why this function exists:
    - the product surface must expose managed agent instances by stable
      `agent_instance_id`, separate from live runtime catalog discovery
    - drift detection surfaces MCP server selection mismatches to the admin
      before they cause silent execution failures

    How to use it:
    - call from the team agent-instances route
    - pass request-scoped product dependencies when available

    Example:
    - `instances = await list_managed_agent_instances(team_id, deps)`
    """
    store = deps.get_agent_instance_store()
    records = await _refresh_pending_readiness(
        deps, await store.list_by_team(team_id), authorization=authorization
    )
    defaults = (
        await allowed_agent_defaults(deps, team_id, await list_agent_defaults(deps))
        if records
        else set()
    )
    runtime_ids = {record.source_runtime_id for record in records}
    sources = [
        source
        for source in deps.configuration.platform.runtime_catalog_sources
        if source.enabled and source.runtime_id in runtime_ids
    ]
    catalogs = await asyncio.gather(
        *(
            asyncio.gather(
                _fetch_mcp_catalog(source.base_url),
                _inherited_defaults_by_template(source.base_url, defaults),
            )
            for source in sources
        )
    )
    catalogs_by_source = dict(
        zip((source.runtime_id for source in sources), catalogs, strict=True)
    )

    inherited_by_agent = {
        record.agent_instance_id: catalogs_by_source.get(
            record.source_runtime_id, (None, {})
        )[1].get(record.source_agent_id, [])
        for record in records
    }
    preparation_verdicts = await _preparation_verdicts(
        deps,
        records,
        {
            record.agent_instance_id: set(
                record.tuning.selected_capability_ids or ()
            ).union(inherited_by_agent[record.agent_instance_id])
            for record in records
        },
    )
    summaries: list[ManagedAgentInstanceSummary] = []
    for record in records:
        catalog, _ = catalogs_by_source.get(record.source_runtime_id, (None, {}))
        inherited = inherited_by_agent[record.agent_instance_id]
        if catalog is None:
            summaries.append(
                _record_to_summary(
                    record,
                    runtime_status="unavailable",
                    inherited_capability_ids=inherited,
                    preparation_verdict=preparation_verdicts.get(
                        record.agent_instance_id
                    ),
                )
            )
            continue

        warnings: list[str] = []
        # An MCP-backed capability's id is the plain catalog server id now
        # (#1988). Drift for those is checked against the pod's MCP catalog map
        # ({server_id -> enabled}, disabled servers included). A selected id that
        # IS a known-but-DISABLED catalog server is warning-only (the live tool
        # provider skips it at assembly). A server REMOVED from the catalog is
        # indistinguishable from a package capability id here, so its "gone"
        # warning is dropped — removal is now covered by availability suspension.
        for cid in record.tuning.selected_capability_ids or []:
            if cid in catalog and not catalog[cid]:
                warnings.append(f"MCP server '{cid}' is disabled in the pod catalog.")
        summaries.append(
            _record_to_summary(
                record,
                catalog_warnings=warnings,
                inherited_capability_ids=inherited,
                preparation_verdict=preparation_verdicts.get(record.agent_instance_id),
            )
        )

    return summaries


@dataclass
class ReconciliationSweepSummary:
    """Outcome of one capability reconciliation sweep (#1975, RFC §3.9)."""

    checked: int = 0
    newly_suspended: int = 0
    cleared: int = 0
    skipped_unreachable: int = 0
    suspended_reasons: dict[str, int] = field(default_factory=dict)


async def _available_capability_ids_by_source(
    deps: ProductServiceDependencies,
) -> dict[str, frozenset[str] | None]:
    """
    Map each enabled runtime source to the set of capability ids its pod
    currently advertises (union across the pod's templates), or None when the
    pod is unreachable so the sweep can skip its instances rather than suspend
    them on a transient outage (#1975, RFC §3.9).
    """

    available: dict[str, frozenset[str] | None] = {}
    for source in deps.configuration.platform.runtime_catalog_sources:
        if not source.enabled:
            continue
        try:
            templates = await _fetch_runtime_templates(
                source.base_url, include_non_public=True
            )
        except Exception as exc:  # pragma: no cover - defensive logging path
            # An unreachable configured source degrades gracefully (instances are
            # skipped, not suspended, per #1975) — not worth WARNING-level
            # attention on every recurrence.
            logger.debug(
                "[capability-suspension] sweep could not fetch templates from %s: %s",
                source.base_url,
                exc,
            )
            available[source.runtime_id] = None
            continue
        ids: set[str] = set()
        for template in templates:
            ids.update(entry.id for entry in template.available_capabilities)
        available[source.runtime_id] = frozenset(ids)
    return available


async def _mcp_catalog_sets_by_source(
    deps: ProductServiceDependencies,
) -> dict[str, tuple[frozenset[str], frozenset[str]]]:
    """
    Map each enabled runtime source to `(disabled_ids, all_ids)` from its pod
    MCP catalog (#1988).

    - `disabled_ids` — servers declared but DISABLED in the pod catalog. The
      sweep tolerates these (they are never an availability suspension because
      the live tool provider skips a disabled server at assembly).
    - `all_ids` — every declared server id (enabled or not). The sweep skips
      pod config-revalidation for these MCP-backed slices.

    An unreachable pod (None catalog) yields two empty sets: with no catalog
    signal the sweep tolerates nothing extra (availability already skips an
    unreachable source entirely, so this only matters for config health, where
    "skip nothing" is the safe default).
    """

    sets: dict[str, tuple[frozenset[str], frozenset[str]]] = {}
    for source in deps.configuration.platform.runtime_catalog_sources:
        if not source.enabled:
            continue
        catalog = await _fetch_mcp_catalog(source.base_url)
        if catalog is None:
            sets[source.runtime_id] = (frozenset(), frozenset())
            continue
        disabled = frozenset(sid for sid, enabled in catalog.items() if not enabled)
        all_ids = frozenset(catalog)
        sets[source.runtime_id] = (disabled, all_ids)
    return sets


async def run_capability_reconciliation_sweep(
    deps: ProductServiceDependencies,
    *,
    dry_run: bool = False,
) -> ReconciliationSweepSummary:
    """
    Reconcile every managed instance's capabilities against the live pod
    manifests, suspending or clearing as needed (#1975, RFC §3.9).

    This is the PROACTIVE detection mechanism: run it whenever the aggregated
    manifests change (pod deploy/registration) so agents leave the catalog
    before anyone hits an assembly error. The control-plane lifecycle Temporal
    queue is the intended host — an activity wraps this call; #1980's ReBAC
    revocation path reuses the finer-grained `reconcile_instance_suspension`
    entry point directly (see `agent_instances/suspension.py`).

    For each instance:
    1. availability — a selected non-MCP capability absent from the pod's
       advertised set → suspend `capability_unavailable` (and clearing when it
       returns), via `reconcile_instance_suspension`.
    2. config health — an active stored slice that no longer validates through
       the pod (incl. a failing `upgrade_config`) → suspend
       `capability_config_invalid`, via `reconcile_instance_config_health`.

    `dry_run=True` computes the outcome without writing (reporting only).
    """

    store = deps.get_agent_instance_store()
    kpi_writer = None if dry_run else deps.get_kpi_writer()
    available_by_source = await _available_capability_ids_by_source(deps)
    base_url_by_source = {
        source.runtime_id: source.base_url
        for source in deps.configuration.platform.runtime_catalog_sources
        if source.enabled
    }
    # Per-source pod MCP catalog: an MCP-backed capability's id IS its plain
    # catalog server id now (#1988). `tolerated` = servers present-but-DISABLED
    # in the pod catalog — never an availability suspension (the live tool
    # provider skips them at assembly); a REMOVED server suspends like any
    # vanished capability. `all_mcp` = every declared server id, used to skip
    # pod config-revalidation of MCP-backed slices (their config lives in the
    # permissive pod bag, not a pod `validate-config` verdict).
    mcp_catalog_by_source = await _mcp_catalog_sets_by_source(deps)

    summary = ReconciliationSweepSummary()
    for record in await store.list_all():
        available = available_by_source.get(record.source_runtime_id)
        if available is None:
            summary.skipped_unreachable += 1
            continue
        summary.checked += 1
        was_suspended = record.suspension_reason is not None
        tolerated_mcp, all_mcp = mcp_catalog_by_source.get(
            record.source_runtime_id, (frozenset(), frozenset())
        )

        if dry_run:
            # Report-only: compute the availability verdict without writing.
            # A disabled catalog MCP server is tolerated, never "missing" (#1988).
            missing = [
                cap_id
                for cap_id in (record.tuning.selected_capability_ids or [])
                if cap_id not in available and cap_id not in tolerated_mcp
            ]
            if missing:
                summary.newly_suspended += 0 if was_suspended else 1
                key = SuspensionReason.CAPABILITY_UNAVAILABLE.value
                summary.suspended_reasons[key] = (
                    summary.suspended_reasons.get(key, 0) + 1
                )
            continue

        reason = await reconcile_instance_suspension(
            instance=record,
            store=store,
            available_capability_ids=available,
            tolerated_ids=tolerated_mcp,
            kpi_writer=kpi_writer,
        )
        if reason is None:
            base_url = base_url_by_source.get(record.source_runtime_id)
            if base_url is not None:
                # Availability reconcile may have just cleared a suspension;
                # re-read so config health sees the current state.
                fresh = await store.get(record.agent_instance_id) or record
                reason = await reconcile_instance_config_health(
                    instance=fresh,
                    store=store,
                    validate_slice=_make_slice_validator(
                        base_url=base_url, team_id=record.team_id
                    ),
                    skip_ids=all_mcp,
                    kpi_writer=kpi_writer,
                )

        if reason is not None and not was_suspended:
            summary.newly_suspended += 1
            summary.suspended_reasons[reason.value] = (
                summary.suspended_reasons.get(reason.value, 0) + 1
            )
        elif was_suspended and reason is None:
            summary.cleared += 1

    logger.info(
        "[capability-suspension] sweep done dry_run=%s checked=%d "
        "newly_suspended=%d cleared=%d skipped_unreachable=%d",
        dry_run,
        summary.checked,
        summary.newly_suspended,
        summary.cleared,
        summary.skipped_unreachable,
    )
    return summary


@dataclass
class CapabilityMaterializationSummary:
    checked: int = 0
    materialized: int = 0
    skipped_unreachable: int = 0
    skipped_unknown_template: int = 0


async def _default_capability_ids_by_source_and_template(
    deps: ProductServiceDependencies,
) -> dict[str, dict[str, list[str]] | None]:
    """
    Map each enabled runtime source to {template_agent_id: default_capability_ids}.

    A `None` value for a source signals it was unreachable, so the caller can
    skip its instances rather than wrongly materialize an empty selection.
    """

    result: dict[str, dict[str, list[str]] | None] = {}
    for source in deps.configuration.platform.runtime_catalog_sources:
        if not source.enabled:
            continue
        try:
            templates = await _fetch_runtime_templates(
                source.base_url, include_non_public=True
            )
        except Exception as exc:  # pragma: no cover - defensive logging path
            logger.warning(
                "[capability-materialization] sweep could not fetch templates "
                "from %s: %s",
                source.base_url,
                exc,
            )
            result[source.runtime_id] = None
            continue
        result[source.runtime_id] = {
            template.template_agent_id: template.default_capability_ids
            for template in templates
        }
    return result


async def materialize_default_capability_selections(
    deps: ProductServiceDependencies,
    *,
    dry_run: bool = False,
    team_ids: set[TeamId] | None = None,
) -> CapabilityMaterializationSummary:
    """
    One-off backfill: resolve every already-persisted instance whose
    `selected_capability_ids` is still `None` into an explicit, ReBAC-filtered
    list (CAPAB-01 / #1980, RFC §8.1 amendment).

    Why this function exists:
    - `_apply_capability_selection` now materializes `None` at every future
      save, but rows created BEFORE that fix shipped are still exploitable —
      `get_runtime_binding_for_team` and the runtime pod both still trust a
      `None` selection as "activate every template default," and the
      capability-revocation sweeps (`suspend_dependent_instances`,
      `set_capability_default_on`, `capabilities/enablement.py`) silently skip
      `None` rows. This sweep is what closes the gap for already-existing
      data, not just new writes.

    How to use it:
    - run once, deploy-time, before/alongside the code fix goes live (same
      standalone-bootstrap pattern as `main_worker.py`: load configuration,
      build the application container, then call this with the resulting
      `ProductServiceDependencies`)
    - `dry_run=True` reports what WOULD be materialized without writing
    - `team_ids`, when given, restricts the sweep to those teams' instances
      only — used by `import_export/importer.py::run_import` (#2004 item 3)
      to fix up just the rows an import just wrote, instead of re-scanning
      every instance on the platform on every restore/backup-copy
    - treat "0 remaining NULL `selected_capability_ids` rows" as the proof of
      closure, not "the sweep ran" — an unreachable pod during the sweep
      leaves its instances untouched (`skipped_unreachable`), so re-run until
      every runtime source is reachable and the count is zero
    """

    store = deps.get_agent_instance_store()
    defaults_by_source = await _default_capability_ids_by_source_and_template(deps)
    usable_ids_by_team: dict[TeamId, set[str] | None] = {}

    summary = CapabilityMaterializationSummary()
    for record in await store.list_all():
        if team_ids is not None and record.team_id not in team_ids:
            continue
        if record.tuning.selected_capability_ids is not None:
            continue
        summary.checked += 1

        templates = defaults_by_source.get(record.source_runtime_id)
        if templates is None:
            summary.skipped_unreachable += 1
            continue
        default_ids = templates.get(record.source_agent_id)
        if default_ids is None:
            summary.skipped_unknown_template += 1
            continue

        if record.team_id not in usable_ids_by_team:
            usable_ids_by_team[record.team_id] = await usable_capability_ids(
                deps.team_dependencies.rebac, record.team_id
            )
        usable_ids = usable_ids_by_team[record.team_id]
        effective_ids = (
            list(default_ids)
            if usable_ids is None
            else [cap_id for cap_id in default_ids if cap_id in usable_ids]
        )

        summary.materialized += 1
        if not dry_run:
            await store.update(
                agent_instance_id=record.agent_instance_id,
                team_id=record.team_id,
                tuning=record.tuning.model_copy(
                    update={"selected_capability_ids": effective_ids}
                ),
            )

    logger.info(
        "[capability-materialization] sweep done dry_run=%s checked=%d "
        "materialized=%d skipped_unreachable=%d skipped_unknown_template=%d",
        dry_run,
        summary.checked,
        summary.materialized,
        summary.skipped_unreachable,
        summary.skipped_unknown_template,
    )
    return summary


@dataclass
class TemplateGrantMigrationSummary:
    teams_checked: int = 0
    templates_checked: int = 0
    grants_written: int = 0
    already_granted: int = 0
    skipped_unreachable_sources: int = 0
    # 2026-07-19, GitHub #2004 item 5: a grant this sweep WOULD have written is
    # instead skipped (not raised) when the template's default tool
    # capabilities aren't usable by the team yet (the `depends_on` gate,
    # `enable_capability_for_team`) — granting anyway would just reproduce the
    # exact "agent enabled, zero working tools" bug this fast-follow closes.
    # Re-run this sweep after enabling the missing tool capability(ies).
    skipped_dependency_not_satisfied: int = 0


async def grant_existing_teams_served_templates(
    deps: ProductServiceDependencies,
    *,
    dry_run: bool = False,
    team_ids: set[TeamId] | None = None,
) -> TemplateGrantMigrationSummary:
    """
    Required compatibility migration (CAPAB-01, RFC §8.6) — a companion to
    `materialize_default_capability_selections` above, for a DIFFERENT gate:
    `kind="agent"` capabilities default `ADMIN_GATED` like everything else
    (platform policy — this deployment never uses `team_scope: DEFAULT_ON`,
    see the dated note in `AGENT-CAPABILITY-RFC.md` §8.3), so without this
    sweep every existing team loses access to every agent template the
    instant `list_agent_templates`'s `can_use` gate goes live.

    Writes an explicit `enabled` tuple (via `enable_capability_for_team` —
    NEVER `default_on`) for every (existing team x currently-served template)
    pair not already granted. Idempotent and safe to re-run: only ever adds a
    missing grant, never touches one that's already explicit (enabled OR
    disabled) — an admin who has already dialed a specific agent down for a
    specific team is not overridden by this sweep.

    2026-07-19 fix (GitHub #2004 item 2): "already explicit" is checked via
    `has_direct_relation` (a literal-tuple read) for BOTH `enabled` and
    `disabled`, never via `usable_capability_ids` (the effective, computed
    `can_use`) — the two are not the same test. `can_use` is false for a team
    with an explicit `disabled` tuple, so the previous usable-based check
    treated "explicitly disabled" identically to "never granted" and
    re-enabled it on every re-run.

    How to use it:
    - run once, at/before deploy, alongside `materialize_default_capability_selections`
      — see the CAPAB-01 plan's deploy-sequencing note: each sweep must
      complete before its corresponding `can_use` gate goes live, and both
      should be rehearsed against a copy of real data before the actual
      go-live, not attempted for the first time in production
    - `dry_run=True` reports what WOULD be granted without writing
    - `team_ids`, when given, restricts the sweep to those teams only — used
      by `import_export/importer.py::run_import` (#2004 item 3) to grant just
      the teams an import just touched, instead of re-granting the whole
      platform on every restore/backup-copy
    """

    from control_plane_backend.capabilities.enablement import (
        agent_capability_missing_dependencies,
        enable_capability_for_team,
    )

    rebac = deps.team_dependencies.rebac
    settings_store = deps.get_team_capability_settings_store()

    template_entries: dict[str, CapabilityCatalogEntry] = {}
    unreachable_sources = 0
    for source in deps.configuration.platform.runtime_catalog_sources:
        if not source.enabled:
            continue
        entries = await _agent_capabilities_for_source(
            source.base_url, source.runtime_id
        )
        if entries is None:
            unreachable_sources += 1
            continue
        for entry in entries:
            template_entries[entry.id] = entry
    summary = TemplateGrantMigrationSummary(
        templates_checked=len(template_entries),
        skipped_unreachable_sources=unreachable_sources,
    )

    teams = await deps.team_dependencies.get_team_metadata_store().list_all()
    for team in teams:
        if team_ids is not None and team.id not in team_ids:
            continue
        summary.teams_checked += 1
        team_ref = RebacReference(type=Resource.TEAM, id=str(team.id))
        for template_id, entry in template_entries.items():
            cap_ref = RebacReference(type=Resource.CAPABILITY, id=template_id)
            has_explicit_decision = await rebac.has_direct_relation(
                team_ref, RelationType.ENABLED, cap_ref
            ) or await rebac.has_direct_relation(
                team_ref, RelationType.DISABLED, cap_ref
            )
            if has_explicit_decision:
                summary.already_granted += 1
                continue
            missing_deps = await agent_capability_missing_dependencies(
                rebac, entry, team.id
            )
            if missing_deps:
                # Granting anyway would just reproduce the "agent enabled,
                # zero working tools" bug this depends_on gate closes (#2004
                # item 5) — skip and let an operator re-run after enabling
                # the missing tool capability(ies) for this team.
                summary.skipped_dependency_not_satisfied += 1
                logger.warning(
                    "[template-grant-migration] skipped team=%s template=%s: "
                    "missing dependency capability id(s) %r",
                    team.id,
                    template_id,
                    missing_deps,
                )
                continue
            summary.grants_written += 1
            if not dry_run:
                await enable_capability_for_team(
                    rebac=rebac,
                    settings_store=settings_store,
                    catalog_entry=entry,
                    team_id=team.id,
                    settings={},
                    updated_by=None,
                )

    logger.info(
        "[template-grant-migration] sweep done dry_run=%s teams_checked=%d "
        "templates_checked=%d grants_written=%d already_granted=%d "
        "skipped_unreachable_sources=%d skipped_dependency_not_satisfied=%d",
        dry_run,
        summary.teams_checked,
        summary.templates_checked,
        summary.grants_written,
        summary.already_granted,
        summary.skipped_unreachable_sources,
        summary.skipped_dependency_not_satisfied,
    )
    return summary


_ORG_REF = RebacReference(type=Resource.ORGANIZATION, id=ORGANIZATION_ID)


@dataclass
class TemplateIdNamespaceMigrationSummary:
    templates_checked: int = 0
    skipped_unreachable_sources: int = 0
    tuples_renamed: int = 0


async def rename_agent_capability_ids_to_namespaced_form(
    deps: ProductServiceDependencies,
    *,
    dry_run: bool = False,
) -> TemplateIdNamespaceMigrationSummary:
    """
    One-time compatibility migration for the `AGENT_CAPABILITY_NAMESPACE_PREFIX`
    fix (GitHub #2004 item 4, RFC §8.6 2026-07-20 dated entry).

    `template_capability_id` used to return the un-prefixed
    `f"{runtime_id}__{agent_id}"`. Any FGA tuple written before this migration
    ships (anchor, `enabled`/`disabled` per team, `default_on`,
    `personal_on`/`personal_disabled`) is keyed on that old id. Simply
    changing the id-generating function would silently orphan every one of
    those tuples — teams that already had a template enabled would
    instantly lose access the moment this code deploys.

    Renames each such tuple in place: writes the identical
    (subject, relation) pair under the new `agent__`-prefixed resource id,
    then deletes the old one. Idempotent and safe to re-run — a tuple already
    renamed (or never granted) has nothing to move under the old id and is
    silently skipped, exactly like `grant_existing_teams_served_templates`.

    How to use it: run once, before this code deploys, the same
    deploy-sequencing rule as `grant_existing_teams_served_templates` (both
    rehearsed against a copy of real data first, never attempted for the
    first time in production). `dry_run=True` reports what WOULD be renamed
    without writing.
    """

    rebac = deps.team_dependencies.rebac
    template_entries: dict[str, CapabilityCatalogEntry] = {}
    unreachable_sources = 0
    for source in deps.configuration.platform.runtime_catalog_sources:
        if not source.enabled:
            continue
        entries = await _agent_capabilities_for_source(
            source.base_url, source.runtime_id
        )
        if entries is None:
            unreachable_sources += 1
            continue
        for entry in entries:
            template_entries[entry.id] = entry
    summary = TemplateIdNamespaceMigrationSummary(
        templates_checked=len(template_entries),
        skipped_unreachable_sources=unreachable_sources,
    )

    teams = await deps.team_dependencies.get_team_metadata_store().list_all()

    for new_id in template_entries:
        old_id = new_id.removeprefix(AGENT_CAPABILITY_NAMESPACE_PREFIX)
        if old_id == new_id:
            # Defensive: template_capability_id always applies the prefix, so
            # a catalog entry without it would mean a non-agent-projection id
            # ended up in `template_entries` — never move a tuple in that case.
            continue
        old_ref = RebacReference(type=Resource.CAPABILITY, id=old_id)
        new_ref = RebacReference(type=Resource.CAPABILITY, id=new_id)

        # Org-subject tuples: anchor + the three platform-wide class markers.
        for relation in (
            RelationType.ORGANIZATION,
            RelationType.DEFAULT_ON,
            RelationType.PERSONAL_ON,
            RelationType.PERSONAL_DISABLED,
        ):
            if await rebac.has_direct_relation(_ORG_REF, relation, old_ref):
                summary.tuples_renamed += 1
                if not dry_run:
                    await rebac.add_relation(
                        Relation(subject=_ORG_REF, relation=relation, resource=new_ref)
                    )
                    await rebac.delete_relation(
                        Relation(subject=_ORG_REF, relation=relation, resource=old_ref)
                    )

        # Team-subject tuples: the per-team enable/disable grant.
        for team in teams:
            team_ref = RebacReference(type=Resource.TEAM, id=str(team.id))
            for relation in (RelationType.ENABLED, RelationType.DISABLED):
                if await rebac.has_direct_relation(team_ref, relation, old_ref):
                    summary.tuples_renamed += 1
                    if not dry_run:
                        await rebac.add_relation(
                            Relation(
                                subject=team_ref, relation=relation, resource=new_ref
                            )
                        )
                        await rebac.delete_relation(
                            Relation(
                                subject=team_ref, relation=relation, resource=old_ref
                            )
                        )

    logger.info(
        "[template-id-namespace-migration] sweep done dry_run=%s "
        "templates_checked=%d tuples_renamed=%d skipped_unreachable_sources=%d",
        dry_run,
        summary.templates_checked,
        summary.tuples_renamed,
        summary.skipped_unreachable_sources,
    )
    return summary


async def _fetch_capability_readiness(
    *,
    client: httpx.AsyncClient,
    base_url: str,
    instance: AgentInstanceRecord,
    authorization: str | None,
    timeout: float = 5.0,
) -> ReadinessVerdict | None:
    """
    Ask the instance's pod whether its saved capability slices are ready.
    An older pod without the route (404) has no capability to wait for, so
    it reads as ready. None means no verdict (unreachable, timeout, error).
    """

    items = [
        {"capability_id": cap_id, "stored": stored}
        for cap_id in instance.tuning.selected_capability_ids or []
        if isinstance(stored := instance.tuning.capability_config.get(cap_id), dict)
        and "schema_version" in stored
        and "config" in stored
    ]
    if not items:
        return ReadinessVerdict(ready=True)
    url = f"{base_url.rstrip('/')}/agents/capabilities/readiness"
    body = {
        "agent_instance_id": instance.agent_instance_id,
        "team_id": str(instance.team_id),
        "items": items,
    }
    headers = {"Authorization": authorization} if authorization else None
    try:
        # Total bound, not per phase: the listing path relies on it.
        async with asyncio.timeout(timeout):
            response = await client.post(
                url, json=body, headers=headers, timeout=timeout
            )
        if response.status_code == 404:
            return ReadinessVerdict(ready=True)
        response.raise_for_status()
        payload = response.json()
    except (httpx.HTTPError, ValueError, TimeoutError) as exc:
        logger.warning(
            "[capability-readiness] no verdict for instance %s from %s: %s",
            instance.agent_instance_id,
            base_url,
            exc,
        )
        return None
    results = payload.get("results") if isinstance(payload, dict) else None
    if not isinstance(results, list):
        return None
    return aggregate_readiness([r for r in results if isinstance(r, dict)])


async def _readiness_verdict(
    deps: ProductServiceDependencies,
    record: AgentInstanceRecord,
    *,
    authorization: str | None,
    timeout: float,
) -> ReadinessVerdict | None:
    source = next(
        (
            s
            for s in deps.configuration.platform.runtime_catalog_sources
            if s.runtime_id == record.source_runtime_id and s.enabled
        ),
        None,
    )
    if source is None:
        return None
    return await _fetch_capability_readiness(
        client=deps.get_runtime_http_client(),
        base_url=source.base_url,
        instance=record,
        authorization=authorization,
        timeout=timeout,
    )


async def apply_capability_readiness(
    deps: ProductServiceDependencies,
    record: AgentInstanceRecord,
    *,
    authorization: str | None,
    timeout: float = 5.0,
) -> AgentInstanceRecord:
    """Set or clear `capability_pending` on one instance from its pod's
    readiness verdict and return the current record; no verdict keeps it."""

    verdict = await _readiness_verdict(
        deps, record, authorization=authorization, timeout=timeout
    )
    if verdict is None:
        return record
    store = deps.get_agent_instance_store()
    await reconcile_instance_readiness(
        instance=record, store=store, verdict=verdict, kpi_writer=deps.get_kpi_writer()
    )
    return await store.get(record.agent_instance_id) or record


async def settle_capability_save(
    deps: ProductServiceDependencies,
    record: AgentInstanceRecord,
    *,
    authorization: str | None,
) -> AgentInstanceRecord:
    """After a save or copy that validated its capability slices, write the
    one suspension state readiness leads to (see
    `settle_readiness_after_save`) and return the current record."""

    verdict = await _readiness_verdict(
        deps, record, authorization=authorization, timeout=5.0
    )
    store = deps.get_agent_instance_store()
    updated = await settle_readiness_after_save(
        instance=record, store=store, verdict=verdict, kpi_writer=deps.get_kpi_writer()
    )
    return updated or record


async def recheck_agent_instance_readiness(
    *,
    team_id: TeamId,
    agent_instance_id: str,
    deps: ProductServiceDependencies,
    authorization: str | None,
) -> ManagedAgentInstanceSummary | None:
    """On-demand readiness re-check, polled by the agent form while a
    capability prepares, so the agent becomes available without a save."""

    store = deps.get_agent_instance_store()
    record = await store.get_for_team(agent_instance_id, team_id)
    if record is None:
        return None
    updated = await apply_capability_readiness(
        deps, record, authorization=authorization
    )
    source = next(
        (
            source
            for source in deps.configuration.platform.runtime_catalog_sources
            if source.enabled and source.runtime_id == record.source_runtime_id
        ),
        None,
    )
    inherited: list[str] = []
    if source is not None:
        allowed = await allowed_agent_defaults(
            deps, team_id, await list_agent_defaults(deps)
        )
        by_template = await _inherited_defaults_by_template(source.base_url, allowed)
        inherited = by_template.get(record.source_agent_id, [])
    verdicts = await _preparation_verdicts(
        deps,
        [updated],
        {
            updated.agent_instance_id: set(
                updated.tuning.selected_capability_ids or ()
            ).union(inherited)
        },
    )
    return _record_to_summary(
        updated,
        inherited_capability_ids=inherited,
        preparation_verdict=verdicts.get(updated.agent_instance_id),
    )


async def _preparation_verdicts(
    deps: ProductServiceDependencies,
    records: Sequence[AgentInstanceRecord],
    active_ids_by_agent: Mapping[str, set[str]],
) -> dict[str, ReadinessVerdict]:
    session_factory_provider = getattr(deps, "get_sql_session_factory", None)
    if not records or session_factory_provider is None:
        return {}
    by_team: dict[str, list[str]] = {}
    for record in records:
        by_team.setdefault(str(record.team_id), []).append(record.agent_instance_id)
    verdicts: dict[str, ReadinessVerdict] = {}
    async with session_factory_provider()() as session:
        for team_id, ids in by_team.items():
            verdicts.update(
                await agent_preparation_readiness(
                    session,
                    team_id=team_id,
                    agent_instance_ids=ids,
                    active_ids_by_agent=active_ids_by_agent,
                )
            )
    return verdicts


def _make_slice_validator(*, base_url: str, team_id: TeamId):
    """
    Build the `validate_slice` callable the config-health reconcile uses: it
    round-trips one stored slice's inner config through the pod's
    `validate-config` endpoint and raises `SliceInvalid` on a 422 (the slice no
    longer validates / `upgrade_config` failed), swallowing transport errors so
    a pod hiccup never suspends an instance (#1975, RFC §3.9).
    """

    async def _validate(capability_id: str, config: dict[str, Any]) -> None:
        try:
            await _validate_capability_config_via_pod(
                base_url=base_url,
                capability_id=capability_id,
                config_values=config,
                team_id=team_id,
                agent_instance_id=None,
                authorization=None,
            )
        except EnrollmentError as exc:
            if exc.http_status == 422:
                raise SliceInvalid(capability_id, str(exc)) from exc
            # 503/502: pod unreachable or malformed — not a config verdict.
            logger.warning(
                "[capability-suspension] slice re-validation for '%s' could "
                "not reach a verdict (%s); leaving suspension unchanged.",
                capability_id,
                exc,
            )

    return _validate


def _record_to_summary(
    record: AgentInstanceRecord,
    *,
    runtime_status: Literal["ok", "unavailable"] = "ok",
    catalog_warnings: list[str] | None = None,
    preparation_verdict: ReadinessVerdict | None = None,
    inherited_capability_ids: list[str] | None = None,
) -> ManagedAgentInstanceSummary:
    """
    Build one frontend-facing summary from a DB-backed agent instance record.

    Why this function exists:
    - the product listing surface needs one canonical projection from stored
      managed-agent records to the summary contract returned to the UI

    How to use it:
    - pass one store record plus optional runtime-status/warning annotations
      computed by the caller

    Chat controls (#1976, RFC §3.7) are intentionally NOT resolved here: they
    are a session-prep projection shipped on `ExecutionPreparation`, not a
    listing-surface field. The retired `effective_chat_options` hint is gone;
    the composer fetches controls via an eager prepare-execution at chat open.

    Example:
    - `_record_to_summary(record, runtime_status="unavailable")`
    """
    reason = record.suspension_reason
    detail = record.suspension_detail
    if preparation_verdict is not None and not preparation_verdict.ready:
        if reason is None or reason == SuspensionReason.CAPABILITY_PENDING.value:
            reason = SuspensionReason.CAPABILITY_PENDING.value
            detail = preparation_verdict.detail or detail
    return ManagedAgentInstanceSummary(
        agent_instance_id=record.agent_instance_id,
        team_id=record.team_id,
        template_id=record.template_id,
        display_name=record.display_name,
        description=record.description,
        role=record.tuning.role,
        usage_statement=record.tuning.usage_statement,
        recommended_chat_profile_id=record.tuning.recommended_chat_profile_id,
        status="enabled" if record.enabled else "disabled",
        suspension_reason=(SuspensionReason(reason) if reason is not None else None),
        suspension_detail=detail,
        created_at=record.created_at,
        updated_at=record.updated_at,
        created_by=record.created_by,
        updated_by=record.updated_by,
        tuning_field_values=record.tuning.values,
        excluded_inherited_capability_ids=record.tuning.excluded_inherited_capability_ids,
        inherited_capability_ids=inherited_capability_ids,
        selected_capability_ids=(
            list(record.tuning.selected_capability_ids)
            if record.tuning.selected_capability_ids is not None
            else None
        ),
        capability_config=dict(record.tuning.capability_config),
        runtime_status=runtime_status,
        catalog_warnings=catalog_warnings or [],
    )


_TEXT_PREVIEW_MAX = 140


class ExecutionPreparationError(Exception):
    """Raised when execution preparation cannot be completed."""

    def __init__(self, message: str, *, http_status: int = 404) -> None:
        super().__init__(message)
        self.http_status = http_status


# Stable discriminator on the 409 body, so the agent form marks its name field.
AGENT_NAME_CONFLICT = "agent_name_conflict"


class EnrollmentError(Exception):
    """Raised when agent instance enrollment fails."""

    def __init__(
        self, message: str, *, http_status: int = 400, code: str | None = None
    ) -> None:
        super().__init__(message)
        self.http_status = http_status
        self.code = code


def agent_name_conflict(team_id: TeamId, display_name: str) -> EnrollmentError:
    return EnrollmentError(
        f"An agent named {display_name!r} already exists in team {team_id!r}.",
        http_status=409,
        code=AGENT_NAME_CONFLICT,
    )


async def ensure_agent_name_free(
    team_id: TeamId,
    display_name: str,
    deps: ProductServiceDependencies,
    *,
    exclude_agent_instance_id: str | None = None,
) -> None:
    """Refuse a taken name before any side effect; the unique index stays the guarantee."""

    wanted = normalize_agent_name(display_name)
    for other in await deps.get_agent_instance_store().list_by_team(team_id):
        if other.agent_instance_id == exclude_agent_instance_id:
            continue
        if normalize_agent_name(other.display_name) == wanted:
            raise agent_name_conflict(team_id, display_name)


# Stable discriminator on the 409 body: a name conflict and a command
# conflict share the status and the endpoint, and the form marks a different
# input for each.
PROMPT_COMMAND_CONFLICT = "prompt_command_conflict"
PROMPT_COMMAND_RESERVED = "prompt_command_reserved"


class PromptRequestError(Exception):
    """Raised when prompt-library CRUD cannot be completed as requested."""

    def __init__(
        self, message: str, *, http_status: int = 400, code: str | None = None
    ) -> None:
        super().__init__(message)
        self.http_status = http_status
        # Set only where the caller must tell two same-status failures apart —
        # a name conflict and a command conflict are both 409 on one endpoint,
        # and the form has to know which input to mark.
        self.code = code


class SessionAlreadyExistsError(Exception):
    """Raised when control-plane session metadata already exists."""

    def __init__(self, session_id: str) -> None:
        super().__init__(f"Session {session_id!r} already exists.")
        self.session_id = session_id


class SessionAgentUnavailableError(Exception):
    """Raised when a new conversation's managed agent no longer exists."""


class SessionAttachmentRequestError(Exception):
    """Raised when a session attachment CRUD operation cannot be completed."""

    def __init__(self, message: str, *, http_status: int = 400) -> None:
        super().__init__(message)
        self.http_status = http_status


def _to_session_attachment_summary(
    record: SessionAttachmentRecord,
) -> SessionAttachmentSummary:
    if record.released_at is not None:
        return SessionAttachmentSummary(
            attachment_id=record.attachment_id,
            name=record.name,
            summary_md="",
            cleanup_pending=True,
        )
    return SessionAttachmentSummary(
        attachment_id=record.attachment_id,
        name=record.name,
        mime=record.mime,
        size_bytes=record.size_bytes,
        summary_md=record.summary_md,
        document_uid=record.document_uid,
        storage_key=record.storage_key,
        created_at=record.created_at,
        updated_at=record.updated_at,
    )


def _record_owned_by_user(
    record: SessionMetadataRecord, *, user_id: str, allow_unowned: bool
) -> bool:
    """
    Whether ``record.user_id`` counts as belonging to ``user_id``.

    Shared by `_get_owned_session_record` (attachment CRUD) and
    `_session_usable_for_execution` (execution context) — both compare the
    same nullable `user_id` column, but must apply different policies to a
    row with no recorded owner (`user_id IS NULL`, e.g. a session created
    before this column existed):

    - `allow_unowned=True`: no owner recorded -> treat as accessible. Matches
      attachment CRUD's historical behavior; an unowned legacy session
      shouldn't lock its own uploader out of managing its attachments.
    - `allow_unowned=False`: deny-by-default. `_session_usable_for_execution`
      exists specifically to stop one session's data from leaking into
      another user's execution (RUNTIME-07) — an unowned row gets no
      benefit of the doubt there.
    """
    if record.user_id is None:
        return allow_unowned
    return record.user_id == user_id


async def _get_owned_session_record(
    *,
    deps: ProductServiceDependencies,
    team_id: TeamId,
    session_id: str,
    user_id: str,
    allow_retained: bool = False,
) -> SessionMetadataRecord:
    """
    Resolve one session metadata row and enforce team + ownership checks.

    Why this function exists:
    - persisted conversation attachments must stay scoped to the same
      team/user session ownership model as the rest of the control-plane
    - centralizing the check keeps the attachment CRUD handlers aligned

    How to use it:
    - call before listing, creating, or deleting session attachments
    - the helper raises `SessionAttachmentRequestError` on not-found or
      ownership mismatches
    """

    record = await deps.get_session_metadata_store().get(session_id)
    if (
        record is None
        or record.team_id != team_id
        or (record.trace_retained_after_delete and not allow_retained)
    ):
        raise SessionAttachmentRequestError(
            f"Session {session_id!r} not found for team {team_id!r}.",
            http_status=404,
        )
    if not _record_owned_by_user(record, user_id=user_id, allow_unowned=True):
        raise SessionAttachmentRequestError(
            f"Session {session_id!r} is not owned by user {user_id!r}.",
            http_status=404,
        )
    return record


async def _delete_knowledge_flow_attachment(
    *,
    deps: ProductServiceDependencies,
    authorization: str,
    document_uid: str | None,
    storage_key: str | None,
    session_id: str,
    token_provider: RefreshableTokenProvider | None = None,
) -> None:
    """
    Orchestrate the Knowledge Flow cleanup path for one persisted attachment.

    Why this function exists:
    - control-plane owns session attachment metadata, but Knowledge Flow owns
      the vectors, metadata artifacts, and uploaded file bytes
    - deleting one attachment must clean both systems in one operation

    How to use it:
    - pass the caller's bearer token through `authorization`
    - the helper returns silently when there is nothing to clean up
    """

    if document_uid is None and storage_key is None:
        return

    if not authorization.strip():
        raise SessionAttachmentRequestError(
            "Missing Authorization header for attachment cleanup.",
            http_status=401,
        )

    if document_uid is None:
        return

    url = (
        f"{deps.configuration.platform.knowledge_flow_base_url.rstrip('/')}"
        f"/fast/delete/{document_uid}"
    )
    params = {"session_id": session_id}
    if storage_key is not None:
        params["storage_key"] = storage_key

    try:
        async with httpx.AsyncClient(
            timeout=15.0,
            auth=M2MBearerAuth(token_provider) if token_provider is not None else None,
        ) as client:
            response = await client.delete(
                url,
                params=params,
                headers={"Authorization": authorization},
            )
    except httpx.RequestError as exc:
        raise SessionAttachmentRequestError(
            f"Knowledge Flow cleanup request failed for attachment document {document_uid!r}: {exc}",
            http_status=502,
        ) from exc

    if 200 <= response.status_code < 300:
        return

    if 400 <= response.status_code < 500:
        # Relay the downstream client-error status (401/403/404/422/...) verbatim
        # so the frontend sees the real reason instead of a generic gateway error.
        try:
            parsed = response.json()
            detail = parsed.get("detail") if isinstance(parsed, dict) else None
        except ValueError:
            detail = None
        detail = (
            str(detail).strip()
            if detail
            else (
                response.text.strip()
                or response.reason_phrase
                or f"HTTP {response.status_code}"
            )
        )
        raise SessionAttachmentRequestError(
            f"Knowledge Flow cleanup failed for attachment document {document_uid!r}: {detail}",
            http_status=response.status_code,
        )

    # Anything else -- 5xx, or a 1xx/3xx this client never asked for (it does not
    # follow redirects) -- is not a client error to relay; a redirect in particular
    # must not be read as success, or a misconfigured/canonicalizing Knowledge Flow
    # URL could make control-plane believe cleanup succeeded when it never ran.
    raise SessionAttachmentRequestError(
        f"Knowledge Flow cleanup failed for attachment document {document_uid!r}: "
        f"Knowledge Flow returned {response.status_code}.",
        http_status=502,
    )


async def _recommendation_capability_id(
    profile_id: str | None,
    *,
    team_id: TeamId,
    source_runtime_id: str,
    deps: ProductServiceDependencies,
) -> str | None:
    """The model capability id of `profile_id` once it is a usable,
    team-enabled chat profile served by the instance's pod (`None` for no
    recommendation); raises a 422 `EnrollmentError` otherwise."""

    if profile_id is None:
        return None
    from control_plane_backend.routing_policy.schemas import (
        ModelDisabledForTeamError,
        ProfileNotUsableError,
        UnknownProfileError,
    )
    from control_plane_backend.routing_policy.service import (
        check_profile_usable_for_team,
    )

    try:
        return await check_profile_usable_for_team(
            deps,
            team_id=team_id,
            profile_id=profile_id,
            source_runtime_ids={source_runtime_id},
        )
    except (
        UnknownProfileError,
        ProfileNotUsableError,
        ModelDisabledForTeamError,
    ) as exc:
        raise EnrollmentError(str(exc), http_status=422) from exc


async def _resolve_enrollable_template(
    *,
    user: KeycloakUser,
    team_id: TeamId,
    template_id: str,
    deps: ProductServiceDependencies,
) -> tuple[RuntimeCatalogSourceConfig, _RuntimeTemplatePayload]:
    """
    Resolve `{source_runtime_id}:{source_agent_id}` to its enabled source and
    the live template this team may use, raising `EnrollmentError` otherwise.
    """
    parts = template_id.split(":", 1)
    if len(parts) != 2:
        raise EnrollmentError(
            f"Invalid template_id {template_id!r}. "
            "Expected format: '{source_runtime_id}:{source_agent_id}'."
        )
    source_runtime_id, source_agent_id = parts

    source = next(
        (
            s
            for s in deps.configuration.platform.runtime_catalog_sources
            if s.runtime_id == source_runtime_id and s.enabled
        ),
        None,
    )
    if source is None:
        raise EnrollmentError(
            f"Runtime source {source_runtime_id!r} is not available or not enabled.",
            http_status=404,
        )

    # Internal (non-public) templates are admin-only to enroll: resolve with the
    # caller's OpenFGA platform_admin privilege (same check as the read-side
    # `get_team_agent_templates`'s `include_non_public`, api.py) so a Keycloak
    # `admin` role alone is not sufficient and a non-admin who guesses a hidden
    # template_id simply gets "template not found" (404) below, exactly as if
    # it did not exist.
    can_see_non_public_templates = (
        await deps.team_dependencies.rebac.has_user_permission(
            user, OrganizationPermission.CAN_MANAGE_PLATFORM, ORGANIZATION_ID
        )
    )
    runtime_templates = await _fetch_runtime_templates(
        source.base_url, include_non_public=can_see_non_public_templates
    )
    template = next(
        (
            item
            for item in runtime_templates
            if item.template_agent_id == source_agent_id
        ),
        None,
    )
    if template is None:
        raise EnrollmentError(
            f"Template {template_id!r} was not found on runtime source "
            f"{source_runtime_id!r}.",
            http_status=404,
        )
    # Defense in depth (CAPAB-01, RFC §8.6): `list_agent_templates` already
    # hides a template the team isn't granted, but never trust the frontend
    # filter alone — re-check here too, same pattern as every other ReBAC gate
    # in this codebase. 404, not 403: a team that guesses a hidden
    # `template_id` gets exactly the same response as a nonexistent one (RFC
    # §7.2/§10 anti-guessing rule, matching the non-public-template check
    # above).
    #
    # An explicitly allowlisted internal harness template (e.g. self-test) is
    # exempt, same reasoning and same narrow allowlist as `list_agent_templates`
    # above (`capability_gate_exempt`) — never any `public=False` template,
    # which has its own, independent meaning.
    gate_exempt = capability_gate_exempt(source_agent_id)
    if not gate_exempt and not await can_team_use_capability(
        deps.team_dependencies.rebac,
        team_id,
        capability_id=template_capability_id(source_runtime_id, source_agent_id),
    ):
        raise EnrollmentError(
            f"Template {template_id!r} was not found on runtime source "
            f"{source_runtime_id!r}.",
            http_status=404,
        )

    return source, template


async def enroll_agent_instance(
    *,
    user: KeycloakUser,
    team_id: TeamId,
    request: CreateAgentInstanceRequest,
    deps: ProductServiceDependencies,
    authorization: str | None = None,
    asset_uploads: Mapping[str, Sequence[CapabilityAssetFile]] | None = None,
) -> ManagedAgentInstanceSummary:
    """
    Enroll one discovered template for a team, creating a DB-backed managed instance.

    Why this function exists:
    - enrollment turns one live template into a DB-backed managed instance that
      can later be prepared for team-scoped execution

    How to use it:
    - pass a validated team, the authenticated user, and the typed enrollment
      request
    - pass request-scoped product dependencies when available
    - `tuning_field_values` configures agent-authored fields only
    - `capability_ids` and `capability_config_values` configure tool activation
      (including MCP servers, which are capabilities keyed by their plain
      catalog server id — #1988) and per-tool options

    Example:
    - `item = await enroll_agent_instance(user=user, team_id=team_id, request=body, deps=deps)`
    """
    await ensure_agent_name_free(team_id, request.display_name, deps)
    source, template = await _resolve_enrollable_template(
        user=user, team_id=team_id, template_id=request.template_id, deps=deps
    )
    agent_instance_id = str(uuid4())
    recommended_capability_id = await _recommendation_capability_id(
        request.recommended_chat_profile_id,
        team_id=team_id,
        source_runtime_id=source.runtime_id,
        deps=deps,
    )
    tuning = template.default_tuning.model_copy(
        update={
            "role": request.role or request.display_name,
            "description": request.description or request.display_name,
            "usage_statement": request.usage_statement,
            "recommended_chat_profile_id": request.recommended_chat_profile_id,
            "excluded_inherited_capability_ids": list(
                dict.fromkeys(request.excluded_inherited_capability_ids)
            ),
        }
    )
    if request.tuning_field_values:
        tuning = tuning.model_copy(
            update={
                "values": _validate_tuning_field_values(
                    field_specs=tuning.fields,
                    submitted_values=request.tuning_field_values,
                    context_label="agent enrollment",
                )
            }
        )
    # MCP activation/config flows through the capability path (#1978): an MCP
    # server is a capability keyed by its plain catalog server id (#1988),
    # validated and stored via the same pod round-trip as every other
    # capability below. This ALWAYS runs, even with no explicit
    # `capability_ids` — the default (no-selection) path is exactly what must
    # be ReBAC-checked and materialized (CAPAB-01 / #1980, RFC §8.1 amendment;
    # a `None` selection previously skipped this check entirely).
    tuning, active_capability_ids = await _apply_capability_selection(
        tuning,
        selected_ids=request.capability_ids,
        submitted_values=request.capability_config_values,
        reset_values=False,
        available=template.available_capabilities,
        default_capability_ids=template.default_capability_ids,
        base_url=source.base_url,
        team_id=team_id,
        agent_instance_id=agent_instance_id,
        authorization=authorization,
        context_label="agent enrollment",
        deps=deps,
        asset_uploads=asset_uploads,
        supports_capabilities=template.supports_capabilities,
        execution_model=template.kind,
        template_agent_id=template.template_agent_id,
        recommended_chat_profile_id=request.recommended_chat_profile_id,
    )
    record = AgentInstanceRecord(
        agent_instance_id=agent_instance_id,
        team_id=team_id,
        template_id=request.template_id,
        source_runtime_id=source.runtime_id,
        source_agent_id=template.template_agent_id,
        display_name=request.display_name,
        description=request.description,
        enabled=True,
        created_by=user.uid,
        tuning=tuning,
    )

    store = deps.get_agent_instance_store()
    preparation_enabled = source.preparation_enabled and any(
        entry.preparation is not None for entry in template.available_capabilities
    )
    staged = []
    content_store = (
        deps.get_content_store()
        if preparation_enabled and asset_uploads and deps.get_content_store
        else None
    )
    if preparation_enabled and asset_uploads:
        if content_store is None:
            raise EnrollmentError(
                "Capability asset storage is unavailable.", http_status=503
            )
        try:
            staged = await stage_assets(
                content_store,
                available=template.available_capabilities,
                selected_ids=active_capability_ids,
                uploads=asset_uploads,
            )
        except ValueError as exc:
            raise EnrollmentError(str(exc), http_status=422) from exc
        except OSError as exc:
            raise EnrollmentError(
                "Capability asset storage is unavailable.", http_status=503
            ) from exc
    new_preparations: list[str] = []
    try:
        if preparation_enabled:
            if deps.get_sql_session_factory is None:
                raise EnrollmentError(
                    "Preparation database is unavailable.", http_status=503
                )
            session_factory = deps.get_sql_session_factory()
            async with session_factory() as session:
                async with session.begin():
                    created = await store.create(
                        record,
                        session=session,
                        recommended_capability_id=recommended_capability_id,
                    )
                    new_preparations = await persist_agent_preparations(
                        session,
                        owner_id=agent_instance_id,
                        team_id=str(team_id),
                        runtime_id=source.runtime_id,
                        available=template.available_capabilities,
                        selected_ids=active_capability_ids,
                        capability_config=tuning.capability_config,
                        staged=staged,
                    )
        else:
            created = await store.create(
                record, recommended_capability_id=recommended_capability_id
            )
    except AgentNameAlreadyExistsError as exc:
        if content_store is not None:
            await cleanup_staged_assets(content_store, staged)
        raise agent_name_conflict(team_id, request.display_name) from exc
    except ValueError as exc:
        if content_store is not None:
            await cleanup_staged_assets(content_store, staged)
        raise EnrollmentError(str(exc), http_status=422) from exc
    except Exception:
        if content_store is not None:
            await cleanup_staged_assets(content_store, staged)
        raise
    schedule_preparations(deps, new_preparations)
    created = await settle_capability_save(deps, created, authorization=authorization)
    emit_agent_created_kpi(created, user=user, deps=deps)
    preparation_verdicts = await _preparation_verdicts(
        deps, [created], {created.agent_instance_id: set(active_capability_ids)}
    )
    return _record_to_summary(
        created,
        preparation_verdict=preparation_verdicts.get(created.agent_instance_id),
    )


def emit_agent_created_kpi(
    record: AgentInstanceRecord,
    *,
    user: KeycloakUser,
    deps: ProductServiceDependencies,
) -> None:
    """Count one created agent instance; a KPI failure never fails the save."""

    try:
        system_prompt = record.tuning.values.get("prompts.system")
        system_prompt_chars = len(str(system_prompt)) if system_prompt else 0
        deps.get_kpi_writer().count(
            "agent.created_total",
            dims={
                "team_id": str(record.team_id),
                "template_id": record.template_id,
                "source_runtime_id": record.source_runtime_id,
                "agent_instance_id": record.agent_instance_id,
                "system_prompt_chars": str(system_prompt_chars),
            },
            actor=to_kpi_actor(user),
        )
    except Exception:
        logger.exception("[control-plane][kpi] Failed to emit agent.created_total")


async def update_agent_instance(
    *,
    team_id: TeamId,
    agent_instance_id: str,
    request: UpdateAgentInstanceRequest,
    deps: ProductServiceDependencies,
    user: KeycloakUser,
    authorization: str | None = None,
    asset_uploads: Mapping[str, Sequence[CapabilityAssetFile]] | None = None,
) -> ManagedAgentInstanceSummary | None:
    """
    Update display_name, description, or tuning field values for one managed instance.

    Why this function exists:
    - teams need to be able to customise display metadata and per-instance field
      values after enrollment without re-enrolling from scratch

    How to use it:
    - pass only the fields to change
    - omitted fields are left unchanged
    - `tuning_field_values=None` clears stored agent tuning values
    - `capability_ids=None` resets the instance to the template default
      capability selection; `capability_ids=[]` activates no capabilities
      (MCP servers are capabilities keyed by their plain catalog server id,
      #1988)
    - `capability_config_values=None` resets every selected capability to its
      defaults

    Policy — current template contract:
    - update validation uses the latest field specs exposed by the source
      runtime template
    - stored values and selected capabilities are preserved, but the editable
      contract follows the current template catalog

    Example:
    - `result = await update_agent_instance(team_id=team_id, agent_instance_id=id, request=req, deps=deps, user=user)`
    """
    store = deps.get_agent_instance_store()
    record = await store.get_for_team(agent_instance_id, team_id)
    if record is None:
        return None
    if request.display_name is not None:
        await ensure_agent_name_free(
            team_id,
            request.display_name,
            deps,
            exclude_agent_instance_id=agent_instance_id,
        )

    # Same template gate as enrollment: a revoked grant blocks editing (unenroll
    # stays allowed). Exempt harness templates never carry a `can_use` tuple.
    if not capability_gate_exempt(
        record.source_agent_id
    ) and not await can_team_use_capability(
        deps.team_dependencies.rebac,
        team_id,
        capability_id=template_capability_id(
            record.source_runtime_id, record.source_agent_id
        ),
    ):
        raise EnrollmentError(
            "This agent's template access has been revoked for your team; it "
            "can no longer be edited (unenroll is still allowed).",
            http_status=403,
        )

    tuning_fields_set = request.model_fields_set
    new_tuning: ManagedAgentTuning | None = None
    preparation_catalog: Sequence[CapabilityCatalogEntry] = ()
    active_capability_ids = record.tuning.selected_capability_ids or []
    if {
        "tuning_field_values",
        "capability_ids",
        "capability_config_values",
    } & tuning_fields_set:
        base = await _refresh_tuning_contract_from_runtime(
            record.tuning,
            source_runtime_id=record.source_runtime_id,
            source_agent_id=record.source_agent_id,
            deps=deps,
        )
        if "tuning_field_values" in tuning_fields_set:
            if request.tuning_field_values is None:
                base = base.model_copy(update={"values": {}})
            else:
                base = base.model_copy(
                    update={
                        "values": _validate_tuning_field_values(
                            field_specs=base.fields,
                            submitted_values=request.tuning_field_values,
                            context_label="agent update",
                        )
                    }
                )
        # MCP activation/config is part of the capability selection now (#1978):
        # an MCP-backed capability (keyed by its plain catalog server id, #1988)
        # is validated and stored through the same pod round-trip as every other
        # capability below.
        if {"capability_ids", "capability_config_values"} & tuning_fields_set:
            # Capability writes REQUIRE the live pod: the availability check
            # runs against what the pod advertises and every active slice is
            # re-validated through the pod round-trip (RFC §3.8). A successful
            # save is what clears a config-invalid state (RFC §3.9), so no
            # stale-snapshot fallback here.
            source = next(
                (
                    s
                    for s in deps.configuration.platform.runtime_catalog_sources
                    if s.runtime_id == record.source_runtime_id and s.enabled
                ),
                None,
            )
            if source is None:
                raise EnrollmentError(
                    f"Runtime source {record.source_runtime_id!r} is not "
                    "available or not enabled; capability settings cannot be "
                    "changed.",
                    http_status=503,
                )
            runtime_templates = await _fetch_runtime_templates(
                source.base_url, include_non_public=True
            )
            template = next(
                (
                    item
                    for item in runtime_templates
                    if item.template_agent_id == record.source_agent_id
                ),
                None,
            )
            if template is None:
                raise EnrollmentError(
                    f"Template {record.template_id!r} was not found on runtime "
                    f"source {record.source_runtime_id!r}; capability settings "
                    "cannot be changed.",
                    http_status=503,
                )
            preparation_catalog = template.available_capabilities
            selected = (
                request.capability_ids
                if "capability_ids" in tuning_fields_set
                else base.selected_capability_ids
            )
            base, active_capability_ids = await _apply_capability_selection(
                base,
                selected_ids=selected,
                submitted_values=(
                    request.capability_config_values
                    if "capability_config_values" in tuning_fields_set
                    else None
                ),
                reset_values=(
                    "capability_config_values" in tuning_fields_set
                    and request.capability_config_values is None
                ),
                available=template.available_capabilities,
                default_capability_ids=template.default_capability_ids,
                base_url=source.base_url,
                team_id=team_id,
                agent_instance_id=agent_instance_id,
                authorization=authorization,
                context_label="agent update",
                deps=deps,
                asset_uploads=asset_uploads,
                supports_capabilities=template.supports_capabilities,
                execution_model=template.kind,
                template_agent_id=record.source_agent_id,
                recommended_chat_profile_id=(
                    request.recommended_chat_profile_id
                    if "recommended_chat_profile_id" in tuning_fields_set
                    else base.recommended_chat_profile_id
                ),
            )
        new_tuning = base

    if request.excluded_inherited_capability_ids is not None:
        new_tuning = (new_tuning or record.tuning).model_copy(
            update={
                "excluded_inherited_capability_ids": list(
                    dict.fromkeys(request.excluded_inherited_capability_ids)
                ),
            }
        )

    if request.role is not None:
        # A role rename is a plain string edit — unlike tuning_field_values/
        # capability_ids above, it never needs the live-pod contract refresh,
        # so it's applied independently instead of joining that trigger set
        # (#2076). Same "None means unchanged" convention as display_name/
        # description below. Layers on top of `new_tuning` when the heavier
        # branch above already ran for the same request.
        new_tuning = (new_tuning or record.tuning).model_copy(
            update={"role": request.role}
        )

    if request.usage_statement is not None:
        # Same "None means unchanged" convention as role above (#2105) — the
        # agent edit form always submits it, so this only stays None for
        # partial-update callers like the enable/disable toggle.
        new_tuning = (new_tuning or record.tuning).model_copy(
            update={"usage_statement": request.usage_statement}
        )

    recommendation_set = "recommended_chat_profile_id" in tuning_fields_set
    recommended_capability_id: str | None = None
    if recommendation_set:
        # Absent leaves it unchanged; an explicit null follows the team again.
        recommended_capability_id = await _recommendation_capability_id(
            request.recommended_chat_profile_id,
            team_id=team_id,
            source_runtime_id=record.source_runtime_id,
            deps=deps,
        )
        new_tuning = (new_tuning or record.tuning).model_copy(
            update={"recommended_chat_profile_id": request.recommended_chat_profile_id}
        )

    preparation_enabled = any(
        source.runtime_id == record.source_runtime_id and source.preparation_enabled
        for source in deps.configuration.platform.runtime_catalog_sources
    ) and any(entry.preparation is not None for entry in preparation_catalog)
    staged = []
    content_store = (
        deps.get_content_store()
        if preparation_enabled and asset_uploads and deps.get_content_store
        else None
    )
    if preparation_enabled and asset_uploads:
        if content_store is None:
            raise EnrollmentError(
                "Capability asset storage is unavailable.", http_status=503
            )
        try:
            staged = await stage_assets(
                content_store,
                available=preparation_catalog,
                selected_ids=active_capability_ids,
                uploads=asset_uploads,
            )
        except ValueError as exc:
            raise EnrollmentError(str(exc), http_status=422) from exc
        except OSError as exc:
            raise EnrollmentError(
                "Capability asset storage is unavailable.", http_status=503
            ) from exc
    try:
        update_kwargs: dict[str, Any] = dict(
            agent_instance_id=agent_instance_id,
            team_id=team_id,
            display_name=request.display_name,
            description=request.description,
            enabled=request.status == "enabled" if request.status is not None else None,
            tuning=new_tuning,
            updated_by=user.uid,
            recommended_capability_id=recommended_capability_id,
            keep_stored_recommendation=not recommendation_set,
            keep_stored_inherited_exclusions=request.excluded_inherited_capability_ids
            is None,
        )
        new_preparations: list[str] = []
        if preparation_enabled:
            if deps.get_sql_session_factory is None:
                raise EnrollmentError(
                    "Preparation database is unavailable.", http_status=503
                )
            session_factory = deps.get_sql_session_factory()
            async with session_factory() as session:
                async with session.begin():
                    updated = await store.update(**update_kwargs, session=session)
                    if updated is not None:
                        new_preparations = await persist_agent_preparations(
                            session,
                            owner_id=agent_instance_id,
                            team_id=str(team_id),
                            runtime_id=record.source_runtime_id,
                            available=preparation_catalog,
                            selected_ids=active_capability_ids,
                            capability_config=updated.tuning.capability_config,
                            staged=staged,
                            retained_ids=updated.tuning.capability_config.keys()
                            - set(active_capability_ids),
                        )
        else:
            updated = await store.update(**update_kwargs)
    except AgentNameAlreadyExistsError as exc:
        if content_store is not None:
            await cleanup_staged_assets(content_store, staged)
        raise agent_name_conflict(team_id, exc.display_name) from exc
    except ValueError as exc:
        if content_store is not None:
            await cleanup_staged_assets(content_store, staged)
        raise EnrollmentError(str(exc), http_status=422) from exc
    except Exception:
        if content_store is not None:
            await cleanup_staged_assets(content_store, staged)
        raise
    schedule_preparations(deps, new_preparations)
    # A save that re-validated every ACTIVE capability slice through the pod
    # resolves any earlier suspension (RFC §3.9); readiness then decides, in
    # one write, whether the agent is available or `capability_pending`.
    if (
        updated is not None
        and {"capability_ids", "capability_config_values"} & tuning_fields_set
    ):
        updated = await settle_capability_save(
            deps, updated, authorization=authorization
        )
    if updated is not None:
        try:
            effective_tuning = new_tuning if new_tuning is not None else record.tuning
            system_prompt = effective_tuning.values.get("prompts.system")
            system_prompt_chars = len(str(system_prompt)) if system_prompt else 0
            deps.get_kpi_writer().count(
                "agent.updated",
                dims={
                    "team_id": str(team_id),
                    "agent_instance_id": agent_instance_id,
                    "system_prompt_chars": str(system_prompt_chars),
                },
                actor=to_kpi_actor(user),
            )
        except Exception:
            logger.exception("[control-plane][kpi] Failed to emit agent.updated")
    if updated is None:
        return None
    preparation_verdicts = await _preparation_verdicts(
        deps, [updated], {updated.agent_instance_id: set(active_capability_ids)}
    )
    return _record_to_summary(
        updated,
        preparation_verdict=preparation_verdicts.get(updated.agent_instance_id),
    )


async def unenroll_agent_instance(
    *,
    team_id: TeamId,
    agent_instance_id: str,
    deps: ProductServiceDependencies,
    user: KeycloakUser | None = None,
) -> bool:
    """
    Unenroll (delete) one managed agent instance for a team.

    Why this function exists:
    - managed agent lifecycle stays in control-plane, so unbinding is a local
      metadata deletion rather than a runtime call

    How to use it:
    - call after team authorization has already been checked
    - pass request-scoped product dependencies when available

    Example:
    - `deleted = await unenroll_agent_instance(team_id=team_id, agent_instance_id="inst-1", deps=deps)`
    """
    store = deps.get_agent_instance_store()
    if deps.get_sql_session_factory is None:
        deleted = await store.delete(
            agent_instance_id, team_id, actor_uid=user.uid if user else None
        )
    else:
        async with deps.get_sql_session_factory()() as session:
            async with session.begin():
                deleted = await store.delete(
                    agent_instance_id,
                    team_id,
                    session=session,
                    actor_uid=user.uid if user else None,
                )
                if deleted:
                    await retire_agent_preparations(
                        session,
                        team_id=str(team_id),
                        agent_instance_ids=[agent_instance_id],
                    )
    if deleted:
        try:
            deps.get_kpi_writer().count(
                "agent.deleted_total",
                dims={
                    "team_id": str(team_id),
                    "agent_instance_id": agent_instance_id,
                },
                actor=to_kpi_actor(user) if user else KPIActor(type="system"),
            )
        except Exception:
            logger.exception("[control-plane][kpi] Failed to emit agent.deleted_total")
    return deleted


async def prepare_runtime_agent_execution(
    *,
    user: KeycloakUser,
    team_id: TeamId,
    runtime_id: str,
    agent_id: str,
    deps: ProductServiceDependencies,
) -> "RuntimeAgentExecutionPreparation":
    """
    Prepare an execution grant for a direct runtime agent target.

    Used by the evaluation worker to call POST /agents/evaluate on a
    configured runtime without exposing cluster-internal URLs.
    """

    source = next(
        (
            s
            for s in deps.configuration.platform.runtime_catalog_sources
            if s.runtime_id == runtime_id and s.enabled
        ),
        None,
    )
    if source is None:
        raise ExecutionPreparationError(
            f"Runtime '{runtime_id}' is not available or not enabled.",
            http_status=422,
        )
    if not source.ingress_prefix:
        raise ExecutionPreparationError(
            f"Runtime '{runtime_id}' has no ingress_prefix configured.",
            http_status=503,
        )

    # Non-public agents are NOT available via the direct agent_id path for anyone —
    # not even admins. The runtime is the enforcement point: it refuses direct
    # execution of a non-public agent_id with 404 before execution
    # (agent_app.py _resolve_agent_instance, AGENT-VISIBILITY-RFC §3.1). So minting
    # a direct grant for a hidden agent would only hand back an UNUSABLE grant.
    # We therefore resolve with include_non_public=False unconditionally: a hidden
    # agent_id resolves to "not found" here too, keeping control-plane and runtime
    # consistent. Internal agents remain reachable only via the managed path
    # (enrollment, which IS admin-gated) — never the direct path.
    try:
        runtime_templates = await _fetch_runtime_templates(
            source.base_url, include_non_public=False
        )
    except EnrollmentError as exc:
        raise ExecutionPreparationError(str(exc), http_status=exc.http_status) from exc
    if not any(t.template_agent_id == agent_id for t in runtime_templates):
        raise ExecutionPreparationError(
            f"Agent '{agent_id}' is not available on runtime '{runtime_id}'.",
            http_status=404,
        )

    # RUNTIME-07 rev. 2: no signed grant — just the ingress-relative evaluate URL.
    prefix = source.ingress_prefix.rstrip("/")

    return RuntimeAgentExecutionPreparation(
        runtime_id=runtime_id,
        agent_id=agent_id,
        team_id=team_id,
        evaluate_url=f"{prefix}/agents/evaluate",
    )


async def _resolve_context_prompt_text(
    prompt_id: str,
    deps: ProductServiceDependencies,
    *,
    team_ids: Sequence[TeamId],
) -> str | None:
    """Resolve one attached chat-context prompt id to its current text.

    Library prompts resolve via ``PromptStore`` scoped to ``team_ids`` — the
    caller's authorized teams (active team plus personal team), matching the
    prompts the context picker can surface (PROMPTS.md §4/§6). A team-scoped
    lookup is used instead of a raw ``get(prompt_id)`` by primary key so a
    session cannot resolve a prompt owned by an unrelated team. Unknown /
    deleted / out-of-scope ids resolve to ``None`` and are skipped by the
    caller, so a stale id never breaks an open conversation (PROMPTS.md §5).
    """

    store = deps.get_prompt_store()
    for team_id in team_ids:
        prompt = await store.get_for_team(prompt_id, team_id)
        if prompt is not None:
            return prompt.text
    return None


def _session_usable_for_execution(
    session_record: SessionMetadataRecord | None,
    *,
    team_id: TeamId,
    user_id: str,
    agent_instance_id: str,
) -> bool:
    """
    Whether ``session_record`` may lend its context prompts to this execution.

    Why this exists:
    - `prepare_execution` used to load any `session_id` unchecked (a raw
      primary-key fetch) and resolve its `context_prompt_ids` with no
      ownership check at all — a caller could pass a foreign session_id and
      have ITS context prompts influence a DIFFERENT user's/team's/agent's
      execution. The sibling `get_session` already guards its own raw fetch
      with a `team_id` check; `prepare_execution` never did.

    How to use it:
    - call right after loading the session record, before touching
      `context_prompt_ids`

    Ownership rule:
    - the session must exist, and belong to the same team and the same user
    - a session with no recorded owner (`user_id IS NULL`, e.g. predating
      that column) is deny-by-default here — see `_record_owned_by_user`'s
      `allow_unowned` doc for why this deliberately differs from the more
      permissive attachment-CRUD ownership check
    - `agent_instance_id` is only enforced when the session was actually
      scoped to an instance at creation (it is optional on
      `CreateSessionRequest`) — an agent-agnostic session matches any
      instance the same user/team requests
    """
    if (
        session_record is None
        or session_record.trace_retained_after_delete
        or session_record.trace_erasing
        or session_record.fork_status in {"preparing", "failed"}
    ):
        return False
    if str(session_record.team_id) != str(team_id):
        return False
    if not _record_owned_by_user(session_record, user_id=user_id, allow_unowned=False):
        return False
    if (
        session_record.agent_instance_id is not None
        and session_record.agent_instance_id != agent_instance_id
    ):
        return False
    return True


async def prepare_execution(
    *,
    user: Principal,
    team_id: TeamId,
    agent_instance_id: str,
    session_id: str | None = None,
    deps: ProductServiceDependencies,
    authorization: str | None = None,
    agent_model_override: str | None = None,
    model_override_authorized: bool = False,
) -> ExecutionPreparation:
    """
    Prepare one authorized runtime execution context for one managed agent instance.

    Why this function exists:
    - control-plane must issue team-scoped execution context and ingress-safe
      runtime URLs without taking over runtime execution itself

    How to use it:
    - call after team membership has already been validated
    - pass request-scoped product dependencies when available
    - the returned payload now includes `effective_chat_options`, the typed
      chat-affordance surface resolved from the stored managed-agent config
    - `agent_model_override`, when set, is returned as `chat_profile_id` (the
      user level, above the instance recommendation) for THIS call only —
      never persisted, never visible via `GET .../routing-policy`. Restricted to the evaluator's
      service identity (`is_service_agent`, without the delegation caller role);
      rejected outright for any other caller, and rejected if the profile isn't
      `can_use`-enabled for the team.

    Example:
    - `prep = await prepare_execution(user=user, team_id=team_id, agent_instance_id="inst-1", deps=deps)`
    """
    store = deps.get_agent_instance_store()

    instance = await store.get_for_team(agent_instance_id, team_id)
    if instance is None:
        raise ExecutionPreparationError(
            f"Unknown agent instance {agent_instance_id!r} for team {team_id!r}."
        )
    bind_operation_context(
        user_id=user.uid,
        team_id=str(team_id),
        agent_instance_id=agent_instance_id,
    )
    if not instance.enabled:
        raise ExecutionPreparationError(
            f"Agent instance {agent_instance_id!r} is disabled.",
            http_status=409,
        )
    # --- #1975 suspension guard (RFC §3.9) — BEGIN -------------------------
    # A suspended instance has a broken/unavailable capability; execution must
    # fail loudly and typed rather than silently degrade (an agent missing its
    # tools would answer from priors). This early guard is intentionally
    # self-contained so it hand-merges cleanly with #1976's chat-control work
    # below. Touches ONLY these lines.
    if instance.suspension_reason is not None:
        raise ExecutionPreparationError(
            f"Agent instance {agent_instance_id!r} is suspended "
            f"({instance.suspension_reason}): a capability it uses is broken or "
            "unavailable. An editor must fix it in the agent settings before it "
            "can run.",
            http_status=409,
        )
    # --- #1975 suspension guard — END -------------------------------------

    source = next(
        (
            s
            for s in deps.configuration.platform.runtime_catalog_sources
            if s.runtime_id == instance.source_runtime_id and s.enabled
        ),
        None,
    )
    if source is None:
        raise ExecutionPreparationError(
            f"Runtime source {instance.source_runtime_id!r} is not available.",
            http_status=503,
        )
    if not source.ingress_prefix:
        raise ExecutionPreparationError(
            f"Runtime source {instance.source_runtime_id!r} has no ingress_prefix "
            "configured. Set ingress_prefix in platform.runtime_catalog_sources.",
            http_status=503,
        )

    # RUNTIME-07 rev. 2: the control-plane issues NO signed grant. It returns
    # ingress-relative URLs (+ resolved context prompt). The runtime authenticates
    # the user (Keycloak JWT), authorizes via OpenFGA, and resolves this instance's
    # template + tuning through the team-scoped resolution endpoint.
    prefix = source.ingress_prefix.rstrip("/")

    context_prompt_text: str | None = None
    if session_id is not None:
        session_record = await deps.get_session_metadata_store().get(session_id)
        if not _session_usable_for_execution(
            session_record,
            team_id=team_id,
            user_id=user.uid,
            agent_instance_id=agent_instance_id,
        ):
            # Deliberately the same error (message and status) whether the
            # session_id is unknown or belongs to another user/team/agent
            # instance — distinguishing the two would let a caller probe for
            # the existence of a foreign session_id (finding: prior code
            # loaded ANY session_id unchecked and fell back to "no context
            # prompt" instead of rejecting, silently discarding an attacker's
            # or a stale client's mismatched session rather than surfacing
            # the mismatch).
            raise ExecutionPreparationError(
                f"Session {session_id!r} is not usable for this execution."
            )
        assert session_record is not None
        bind_operation_context(session_id=session_record.session_id)
        if session_record.context_prompt_ids:
            # Resolve library prompts only within the caller's authorized scope:
            # the active team plus the caller's personal team (the same union the
            # context picker draws from — PROMPTS.md §4/§6).
            allowed_team_ids: list[TeamId] = [team_id]
            personal_tid = personal_team_id(user.uid)
            if personal_tid != team_id:
                allowed_team_ids.append(personal_tid)
            resolved: list[str] = []
            for prompt_id in session_record.context_prompt_ids:
                text = await _resolve_context_prompt_text(
                    prompt_id, deps, team_ids=allowed_team_ids
                )
                if text:
                    resolved.append(text)
            # PROMPTS.md §5: concatenate control-plane-side so the runtime
            # contract stays a single scalar (fred-sdk/fred-runtime untouched).
            context_prompt_text = "\n\n".join(resolved) or None

    # Chat-time composer controls (#1976, RFC §3.3/§3.7): computed per capability
    # on the pod at session prep, version-keyed cache-aside, never persisted.
    # Descriptors ship on ExecutionPreparation — the slot the retired
    # `effective_chat_options` occupied. Best-effort: an unreachable pod yields
    # no controls this prep (logged), never a failed prep.
    tuning = instance.tuning
    explicit = tuning.selected_capability_ids or []
    with _pod_catalog_fetch_scope():
        (
            (available_capabilities, max_chat_input_chars),
            agent_defaults,
        ) = await asyncio.gather(
            _runtime_execution_metadata_for_source(source.base_url),
            list_agent_defaults(deps),
        )
        allowed = await allowed_agent_defaults(deps, team_id, agent_defaults)
        inherited_by_template = await _inherited_defaults_by_template(
            source.base_url, allowed
        )
    inherited = inherited_by_template.get(instance.source_agent_id)
    if inherited:
        tuning = tuning.model_copy(
            update={
                "selected_capability_ids": list(dict.fromkeys([*explicit, *inherited]))
            }
        )
    preparation_verdict = (
        await _preparation_verdicts(
            deps,
            [instance],
            {instance.agent_instance_id: set(tuning.selected_capability_ids or ())},
        )
    ).get(instance.agent_instance_id)
    if preparation_verdict is not None and not preparation_verdict.ready:
        raise ExecutionPreparationError(
            f"Agent instance {agent_instance_id!r} is waiting for capability "
            f"preparation: {', '.join(preparation_verdict.capability_ids)}.",
            http_status=409,
        )
    capability_base_urls = {
        cap_id: f"{prefix}/capabilities/{cap_id}"
        for cap_id in tuning.selected_capability_ids or []
    }
    # Only a caller's own bearer is ever presented to the pod.
    chat_controls = (
        []
        if isinstance(user, AssertedUser)
        else await _resolve_chat_controls(
            tuning,
            available_capabilities,
            source.base_url,
            authorization=authorization,
        )
    )

    # Team routing policy snapshot (TEAM-ROUTING-POLICY-RFC.md §8.2, TEAM-05,
    # #2118) — resolved once here at session prep, same lifecycle as
    # context_prompt_text above, NOT a per-turn lookup (that's how model
    # *authorization*/usable_model_ids works, deliberately not this).
    # Second snapshot on the same lifecycle: the platform reasoning activation
    # (REASON-01, `MODEL-REASONING-ENABLEMENT-RFC.md` §5.5), for the same
    # reason — the runtime must not do a live lookup per turn. Deliberately NOT
    # filtered against this team's usable models: reasoning is global, and the
    # runtime keys on the model it actually resolves.
    #
    # The platform-operator chat model binding is deliberately NOT resolved
    # here: unlike the two snapshots above, it must never be a client-forwarded,
    # session-open value — it is resolved fresh on every turn by the runtime's
    # own per-turn `ManagedAgentRuntimeBinding` lookup (`get_runtime_binding_for_team`
    # below), the same trust boundary as `reasoning_enabled_model_ids` there.
    # Two independent reads, so gathered rather than chained — this is a
    # user-facing send path.
    (
        chat_default_profile_id,
        reasoning_enabled_ids,
    ) = await asyncio.gather(
        resolve_execution_routing_snapshot(team_id, deps),
        # One indexed read of the enabled ids, no catalog fetch on this send
        # path. It used to pull two extra snapshot columns for the composer's
        # effort and model labels; #2387 removed both, so the narrow read is
        # back.
        deps.get_model_reasoning_store().list_enabled_model_ids(),
    )

    # One-shot evaluator override (fred-agent-evaluator): a user-level choice
    # for this call only, never persisted.
    # Fails closed rather than silently falling back to the team default —
    # a caller who asked for model X and silently got the team default would
    # draw wrong conclusions from the resulting evaluation scores.
    if agent_model_override is not None:
        # A delegation client holds the service role too; it never takes this path.
        if not model_override_authorized and not (
            is_service_agent(user) and not holds_caller_role(user)
        ):
            raise ExecutionPreparationError(
                "agent_model_override is only honored for the evaluator's "
                "service identity.",
                http_status=403,
            )
        # Lazy import: breaks the product.service <-> routing_policy import
        # cycle (same reason routing_policy/service.py imports this module
        # lazily for `_pod_catalog_fetch_scope`).
        from control_plane_backend.routing_policy.schemas import (
            ModelDisabledForTeamError,
            ProfileNotUsableError,
            UnknownProfileError,
        )
        from control_plane_backend.routing_policy.service import (
            check_profile_usable_for_team,
        )

        try:
            await check_profile_usable_for_team(
                deps,
                team_id=team_id,
                profile_id=agent_model_override,
                source_runtime_ids={instance.source_runtime_id},
            )
        except (
            UnknownProfileError,
            ProfileNotUsableError,
            ModelDisabledForTeamError,
        ) as exc:
            # 422, not 400: fred-agent-evaluator's error mapper only classifies
            # 401/403/404/409/422 from this endpoint, and 422 ("target_invalid")
            # is the closest existing fit for a bad request parameter.
            raise ExecutionPreparationError(str(exc), http_status=422) from exc

    sorted_reasoning_model_ids = sorted(reasoning_enabled_ids)
    # The reasoning toggle (REASON-01 §7) is contributed by the PLATFORM, not by
    # a capability — appended last so it sits after the capability-owned rows in
    # the composer menu, and omitted entirely when a gate upstream is closed (§8).
    reasoning_control = _platform_reasoning_control(
        reasoning_enabled_model_ids=sorted_reasoning_model_ids,
    )
    if reasoning_control is not None:
        chat_controls = [*chat_controls, reasoning_control]
    if not isinstance(user, AssertedUser):
        chat_controls = [
            *chat_controls,
            ChatControlDescriptor(
                capability_id=PLATFORM_CHAT_CONTROL_OWNER,
                widget="ask_user_toggle",
                params={"default": True},
            ),
        ]

    return ExecutionPreparation(
        agent_instance_id=agent_instance_id,
        team_id=team_id,
        runtime_id=source.runtime_id,
        execute_url=f"{prefix}/agents/execute",
        execute_stream_url=f"{prefix}/agents/execute/stream",
        messages_url_template=f"{prefix}/agents/sessions/{{session_id}}/messages",
        chat_controls=chat_controls,
        runtime_display_name=source.runtime_id,
        context_prompt_text=context_prompt_text,
        capability_base_urls=capability_base_urls,
        chat_default_profile_id=chat_default_profile_id,
        chat_profile_id=agent_model_override,
        reasoning_enabled_model_ids=sorted_reasoning_model_ids,
        max_chat_input_chars=max_chat_input_chars,
    )


async def _in_read_session(deps: ProductServiceDependencies, reads):
    """Run `reads(session)` on one pooled connection when a session factory is
    wired, else let each store open its own session."""

    if deps.get_sql_session_factory is None:
        return await reads(None)
    async with deps.get_sql_session_factory()() as session, session.begin():
        return await reads(session)


async def get_runtime_binding_for_team(
    agent_instance_id: str,
    team_id: TeamId,
    deps: ProductServiceDependencies,
    *,
    trace_scope: tuple[str, frozenset[str]] | None = None,
    owner_session: tuple[str, str] | None = None,
) -> ManagedAgentRuntimeBinding | None:
    """
    Resolve one managed instance into its runtime binding, scoped to one team.

    Why this function exists (RUNTIME-07 rev. 2):
    - The runtime pod resolves an `agent_instance_id` into its template + tuning
      at execution time. This is the team-scoped, ReBAC-gated path that replaced
      the removed admin-only unscoped `store.get` lookup (finding F2).
    - It returns config only (logical ids + tuning snapshot) — never a secret,
      connection string, or a signed capability. Authorization of the end user is
      enforced by the runtime pod (Keycloak JWT + OpenFGA) AND by the caller of
      this function (team ReBAC at the endpoint), so the binding it returns is
      tenant-isolated by construction.
    - Also resolves the current reasoning-enabled model set: the pod already
      calls this once per turn for the instance/team settings above, so this
      is the one place that can hand back a trustworthy reasoning toggle at no
      extra round-trip cost — see
      `ManagedAgentRuntimeBinding.reasoning_enabled_model_ids`.
    - Same reasoning for the platform-operator `chat` model binding
      (`ManagedAgentRuntimeBinding.platform_chat_model_binding`): it must be
      resolved fresh, trusted, on every turn (including HITL resume) rather
      than trusted from a client-forwarded, session-open snapshot — the
      request-forgery and stale-session risk this endpoint's ReBAC-gated,
      server-to-server nature exists to close. This call is already
      per-turn, so adding it costs one more cheap, independent store read,
      not a new round trip.

    How to use it:
    - call from the team-scoped resolution endpoint after a team ReBAC check
    - returns None when no instance with that id exists in that team
    """

    # Two concurrent sessions of short sequential reads: at most 2 pooled
    # connections per turn instead of one per read (design.md, D12 notes).
    async def _team_reads(session: AsyncSession | None):
        if owner_session is not None:
            user_id, session_id = owner_session
            store = deps.get_session_metadata_store()
            if is_managed_fork_session_id(session_id):
                record = await store.get(session_id, session=session)
                if (
                    record is None
                    or record.team_id != team_id
                    or record.user_id != user_id
                    or record.agent_instance_id != agent_instance_id
                    or record.deleted_at is not None
                    or record.trace_erasing
                    or record.trace_retained_after_delete
                    or record.fork_status != "ready"
                ):
                    raise ExecutionPreparationError("fork_not_ready", http_status=409)
            elif await store.owner_hidden_sessions(
                None, user_id, [session_id], session=session
            ):
                raise ExecutionPreparationError("conversation_removed", http_status=403)
        if session is not None:
            # Keep the agent revision stable until its preparation gate and result are read.
            await session.execute(
                select(AgentInstanceRow.agent_instance_id)
                .where(
                    AgentInstanceRow.agent_instance_id == agent_instance_id,
                    AgentInstanceRow.team_id == str(team_id),
                )
                .with_for_update(read=True)
            )
        instance = await deps.get_agent_instance_store().get_for_team(
            agent_instance_id, team_id, session=session
        )
        if instance is None:
            return None
        settings = await deps.get_team_capability_settings_store().list_for_team(
            team_id, session=session
        )
        # Primary-key read; the pod trusts only this copy of the disabled set.
        policy = await deps.get_team_routing_policy_store().get(
            team_id=team_id, session=session
        )
        results: dict[str, str] = {}
        platform_settings: dict[str, dict[str, object]] = {}
        agent_preparations: Sequence[PreparationStatus] = ()
        runtime_sources = getattr(
            getattr(getattr(deps, "configuration", None), "platform", None),
            "runtime_catalog_sources",
            (),
        )
        platform_preparation_enabled = any(
            source.runtime_id == instance.source_runtime_id
            and source.enabled
            and source.preparation_enabled
            for source in runtime_sources
        )
        session_factory_provider = getattr(deps, "get_sql_session_factory", None)
        if session_factory_provider is not None:
            if session is None:
                async with session_factory_provider()() as results_session:
                    results = await current_agent_results(
                        results_session,
                        agent_instance_id=agent_instance_id,
                        team_id=str(team_id),
                    )
                    if platform_preparation_enabled:
                        (
                            platform_results,
                            platform_settings,
                        ) = await current_platform_results(
                            results_session, runtime_id=instance.source_runtime_id
                        )
                        results.update(platform_results)
            else:
                agent_preparations = await current_agent_preparations(
                    session,
                    agent_instance_id=agent_instance_id,
                    team_id=str(team_id),
                )
                if platform_preparation_enabled:
                    (
                        platform_results,
                        platform_settings,
                    ) = await current_platform_results(
                        session, runtime_id=instance.source_runtime_id
                    )
                    results.update(platform_results)
        return (
            instance,
            settings,
            policy,
            results,
            platform_settings,
            agent_preparations,
        )

    async def _team_snapshot():
        async def reads(session: AsyncSession | None):
            team_result = await _team_reads(session)
            if (
                trace_scope is None
                or team_result is None
                or team_result[0].source_runtime_id not in trace_scope[1]
                or session is None
            ):
                return team_result, None
            try:
                # Reuse the team snapshot connection and isolate a failed optional read.
                async with session.begin_nested():
                    async with asyncio.timeout(0.15):
                        eligible = await capture_eligible(
                            session,
                            trace_scope[0],
                            deps.configuration.conversation_trace_local_development,
                        )
            except Exception as exc:
                # Ordinary reads are complete. A timed-out driver may have invalidated
                # its transaction, so end it instead of committing after the savepoint.
                await session.rollback()
                deps.get_kpi_writer().count(
                    "conversation_trace.binding",
                    dims={"status": "unavailable"},
                    actor=KPIActor(type="system"),
                )
                eligible = None if isinstance(exc, TimeoutError) else False
            return team_result, eligible

        return await _in_read_session(deps, reads)

    async def _platform_reads(session: AsyncSession | None):
        reasoning = await deps.get_model_reasoning_store().list_enabled_model_ids(
            session=session
        )
        binding = await resolve_platform_chat_model_binding(deps, session=session)
        pod_defaults = await deps.get_pod_chat_default_store().list_all(session=session)
        pod_fallbacks = await deps.get_pod_chat_default_store().list_fallbacks(
            session=session
        )
        discovery_states = await deps.get_model_discovery_state_store().list_all(
            session=session
        )
        prompt = await resolve_platform_prompt_text(deps, session=session)
        disabled_skills = (
            await deps.get_platform_skill_policy_store().list_disabled_skill_names(
                session=session
            )
        )
        assistant = await deps.get_creation_assistant_settings_store().get(
            session=session
        )
        return (
            reasoning,
            binding,
            pod_defaults,
            pod_fallbacks,
            discovery_states,
            prompt,
            disabled_skills,
            assistant.title_model_profile_id if assistant else None,
            await list_agent_defaults(deps, session=session),
        )

    (team_result, trace_eligible), platform_result = await asyncio.gather(
        _team_snapshot(),
        _in_read_session(deps, _platform_reads),
    )
    if team_result is None:
        return None
    (
        instance,
        all_team_settings,
        routing_policy,
        preparation_results,
        platform_preparation_settings,
        agent_preparations,
    ) = team_result
    if instance.suspension_reason == SuspensionReason.CAPABILITY_ACCESS_REVOKED.value:
        raise ExecutionPreparationError(
            "A capability selected by this agent is no longer available in this space.",
            http_status=409,
        )
    (
        reasoning_enabled_model_ids,
        platform_chat_model_binding,
        pod_defaults,
        pod_fallbacks,
        discovery_states,
        platform_prompt,
        disabled_skills,
        title_model_profile_id,
        agent_defaults,
    ) = platform_result
    confirmed_removed_chat_profiles = {
        profile_id: item["id"]
        for state in discovery_states
        for item in state.removed
        for profile_id in item.get("chat_profile_ids", [])
    }
    # Ship only the settings slices of the capabilities this instance selected
    # (CAPAB-01, RFC §8.2); the pod carries each to `CapabilityContext`.
    selected = set(instance.tuning.selected_capability_ids or [])
    inherited = await allowed_agent_defaults(deps, team_id, agent_defaults)
    prepared_results, preparation_verdict = preparation_snapshot(
        agent_preparations, selected.union(inherited)
    )
    preparation_results = {**prepared_results, **preparation_results}
    team_capability_settings = {
        cap_id: settings
        for cap_id, settings in all_team_settings.items()
        if cap_id in selected or cap_id in inherited
    }
    return ManagedAgentRuntimeBinding(
        agent_instance_id=instance.agent_instance_id,
        template_agent_id=instance.source_agent_id,
        display_name=instance.display_name,
        owner_team_id=instance.team_id,
        enabled=instance.enabled,
        tuning=instance.tuning,
        inherited_capability_ids=sorted(inherited),
        preparation_results=preparation_results,
        platform_preparation_settings=platform_preparation_settings,
        preparation_blocked=(
            preparation_verdict is not None and not preparation_verdict.ready
        ),
        team_capability_settings=team_capability_settings,
        reasoning_enabled_model_ids=sorted(reasoning_enabled_model_ids),
        team_disabled_model_ids=(
            sorted(routing_policy.disabled_model_ids)
            if routing_policy is not None
            else []
        ),
        platform_chat_model_binding=platform_chat_model_binding,
        pod_chat_default_profile_id=pod_defaults.get(instance.source_runtime_id),
        pod_chat_fallback_profile_id=pod_fallbacks.get(instance.source_runtime_id),
        model_discovery_urls={
            state.source_id: state.active_url or state.yaml_url
            for state in discovery_states
        },
        model_discovery_revisions={
            state.source_id: state.revision for state in discovery_states
        },
        confirmed_removed_chat_profiles=confirmed_removed_chat_profiles,
        platform_prompt=platform_prompt,
        disabled_platform_skills=sorted(disabled_skills),
        title_model_profile_id=title_model_profile_id,
        trace_eligible=trace_eligible,
    )


# ---------------------------------------------------------------------------
# Prompt library
# ---------------------------------------------------------------------------


def _prompt_record_to_summary(record: PromptRecord) -> PromptSummary:
    """Project one stored prompt record into the list/command summary shape.

    Why this function exists:
    - prompt list surfaces should hide the full prompt text by default while
      keeping one consistent typed projection

    How to use it:
    - call after reading prompt records from the store for list/create/update
      responses

    Example:
    - `summary = _prompt_record_to_summary(record)`
    """

    text = record.text or ""
    preview = (
        text
        if len(text) <= _TEXT_PREVIEW_MAX
        else text[:_TEXT_PREVIEW_MAX].rsplit(" ", 1)[0] + "…"
    )
    return PromptSummary(
        id=record.prompt_id,
        name=record.name,
        command=record.command,
        description=record.description,
        category_id=record.category_id,
        emoji=record.emoji,
        tags=record.tags,
        text_preview=preview or None,
        created_by=record.created_by,
        version=record.version,
        published=record.published,
        import_count=record.import_count,
        session_count=record.session_count,
        score=record.score,
        avg_input_tokens=record.avg_input_tokens,
        avg_output_tokens=record.avg_output_tokens,
        created_at=record.created_at,
        updated_at=record.updated_at,
    )


def _prompt_record_to_detail(record: PromptRecord) -> PromptDetail:
    """Project one stored prompt record into the full detail response shape.

    Why this function exists:
    - prompt inspection flows need the saved text, team scope, and metadata in
      one stable outward-facing contract

    How to use it:
    - call after reading one prompt record for the detail endpoint or CLI
      inspection flows

    Example:
    - `detail = _prompt_record_to_detail(record)`
    """

    return PromptDetail(
        id=record.prompt_id,
        team_id=record.team_id,
        name=record.name,
        command=record.command,
        description=record.description,
        category_id=record.category_id,
        emoji=record.emoji,
        tags=record.tags,
        text=record.text,
        created_by=record.created_by,
        version=record.version,
        published=record.published,
        import_count=record.import_count,
        session_count=record.session_count,
        score=record.score,
        avg_input_tokens=record.avg_input_tokens,
        avg_output_tokens=record.avg_output_tokens,
        created_at=record.created_at,
        updated_at=record.updated_at,
    )


def _reject_reserved_prompt_command(command: str | None) -> None:
    """Reserve the platform skill dispatcher while preserving legacy rows."""
    if command == "skill":
        raise PromptRequestError(
            "The /skill command is reserved for platform skills; rename this prompt command.",
            http_status=409,
            code=PROMPT_COMMAND_RESERVED,
        )


async def create_prompt(
    *,
    user: KeycloakUser,
    team_id: TeamId,
    request: CreatePromptRequest,
    deps: ProductServiceDependencies,
) -> PromptSummary:
    """
    Create one team-scoped prompt-library record.

    Why this function exists:
    - prompt authoring must become a first-class control-plane product surface
      instead of staying buried inside managed-agent instance forms

    How to use it:
    - call from the prompt-library POST route after team membership is checked
    - duplicate prompt names inside the same team raise `PromptRequestError(409)`

    Example:
    - `summary = await create_prompt(user=user, team_id=team_id, request=body, deps=deps)`
    """

    _reject_reserved_prompt_command(request.command)
    record = PromptRecord(
        prompt_id=str(uuid4()),
        team_id=team_id,
        name=request.name,
        description=request.description,
        command=request.command,
        category_id=request.category_id,
        emoji=request.emoji,
        tags=request.tags,
        text=request.text,
        created_by=user.uid,
    )
    try:
        created = await deps.get_prompt_store().create(record)
    except PromptCommandAlreadyExistsError as exc:
        raise PromptRequestError(
            f"Prompt command {request.command!r} already exists for team {team_id!r}.",
            http_status=409,
            code=PROMPT_COMMAND_CONFLICT,
        ) from exc
    except PromptAlreadyExistsError as exc:
        raise PromptRequestError(
            f"Prompt name {request.name!r} already exists for team {team_id!r}.",
            http_status=409,
        ) from exc
    return _prompt_record_to_summary(created)


async def list_prompts(
    team_id: TeamId,
    deps: ProductServiceDependencies,
    *,
    user_id: str | None = None,
    limit: int = 100,
) -> list[PromptSummary]:
    """
    List prompt-library records for one team.

    Why this function exists:
    - prompt management needs a stable control-plane listing surface separate
      from managed-agent CRUD

    How to use it:
    - call from the team prompts route after team membership is checked

    Sort order:
    - session_count DESC (most-used first)

    Example:
    - `prompts = await list_prompts(team_id, deps)`
    """

    store = deps.get_prompt_store()
    records = await store.list_by_team(team_id, limit=limit)
    favorites = (
        await store.favorite_ids(user_id, [r.prompt_id for r in records])
        if user_id
        else set()
    )
    return sorted(
        (
            _prompt_record_to_summary(r).model_copy(
                update={"is_favorite": r.prompt_id in favorites}
            )
            for r in records
        ),
        key=lambda p: -p.session_count,
    )


async def list_prompt_commands(
    team_id: TeamId,
    deps: ProductServiceDependencies,
) -> list[PromptCommandSummary]:
    """List every invocable prompt of one team, ordered by command.

    Why this function exists:
    - the chat composer resolves a typed `/command` against the team's commands,
      and `list_prompts` is capped: a real command past that cap would be
      unresolvable, and silently, since an unmatched token is sent as text

    How to use it:
    - call from the team prompt-commands route after team membership is checked

    Example:
    - `commands = await list_prompt_commands(team_id, deps)`
    """

    records = await deps.get_prompt_store().list_commanded_by_team(team_id)
    return [
        PromptCommandSummary(
            prompt_id=record.prompt_id,
            command=record.command,
            name=record.name,
            description=record.description,
            emoji=record.emoji,
        )
        for record in records
        if record.command != "skill"
    ]


async def get_prompt(
    team_id: TeamId,
    prompt_id: str,
    deps: ProductServiceDependencies,
) -> PromptDetail | None:
    """
    Return one full prompt-library record for one team.

    Why this function exists:
    - operators need to inspect saved prompt text independently from agent
      bindings

    How to use it:
    - call from the prompt detail route with the resolved team scope

    Example:
    - `detail = await get_prompt(team_id, prompt_id, deps)`
    """

    record = await deps.get_prompt_store().get_for_team(prompt_id, team_id)
    if record is None:
        return None
    return _prompt_record_to_detail(record)


async def record_prompt_use(
    prompt_id: str,
    team_id: TeamId,
    user: KeycloakUser,
    deps: ProductServiceDependencies,
) -> None:
    """Increment usage counter for any prompt selected from a picker.

    Covers both the chat context picker and the agent-form prompt picker.
    Silently skips if the prompt has been deleted.
    """

    store = deps.get_prompt_store()
    prompt = await store.get_for_team(prompt_id, team_id)
    if prompt is None:
        prompt = await store.get_for_team(prompt_id, personal_team_id(user.uid))
    if prompt is not None:
        await store.increment_session_count(prompt_id, prompt.team_id)


async def update_prompt(
    team_id: TeamId,
    prompt_id: str,
    request: UpdatePromptRequest,
    deps: ProductServiceDependencies,
) -> PromptSummary | None:
    """
    Replace one team-scoped prompt-library record.

    Why this function exists:
    - the initial prompt-library slice intentionally keeps one simple mutable
      record model instead of version graphs or per-field patch semantics

    How to use it:
    - call from the prompt PUT route after team membership is checked
    - returns `None` when the prompt does not belong to `team_id`
    - duplicate names raise `PromptRequestError(409)`

    Example:
    - `summary = await update_prompt(team_id, prompt_id, request, deps)`
    """

    if request.command == "skill":
        existing = await deps.get_prompt_store().get_for_team(prompt_id, team_id)
        if existing is None:
            return None
        if existing.command != "skill":
            _reject_reserved_prompt_command(request.command)
    try:
        updated = await deps.get_prompt_store().update(
            prompt_id,
            team_id,
            name=request.name,
            description=request.description,
            command=request.command,
            category_id=request.category_id,
            emoji=request.emoji,
            tags=request.tags,
            text=request.text,
        )
    except PromptCommandAlreadyExistsError as exc:
        raise PromptRequestError(
            f"Prompt command {request.command!r} already exists for team {team_id!r}.",
            http_status=409,
            code=PROMPT_COMMAND_CONFLICT,
        ) from exc
    except PromptAlreadyExistsError as exc:
        raise PromptRequestError(
            f"Prompt name {request.name!r} already exists for team {team_id!r}.",
            http_status=409,
        ) from exc
    if updated is None:
        return None
    return _prompt_record_to_summary(updated)


async def delete_prompt(
    team_id: TeamId,
    prompt_id: str,
    deps: ProductServiceDependencies,
) -> bool:
    """
    Delete one team-scoped prompt-library record.

    Why this function exists:
    - prompt-library cleanup belongs to control-plane product lifecycle, not to
      managed-agent instance writes

    How to use it:
    - call from the prompt DELETE route after team membership is checked

    Example:
    - `deleted = await delete_prompt(team_id, prompt_id, deps)`
    """

    return await deps.get_prompt_store().delete(prompt_id, team_id)


async def list_context_prompts(
    user: KeycloakUser,
    team_id: TeamId,
    deps: ProductServiceDependencies,
) -> list[ContextPromptSummary]:
    """Return the space's own prompts for the chat-context picker.

    Personal prompts appear only in the personal space — a team context
    exposes the team's prompts, never the caller's personal ones. Ordered by
    session_count DESC (most-used first).
    """

    store = deps.get_prompt_store()
    records = await store.list_context_prompts(personal_team_id(user.uid), team_id)
    favorites = await store.favorite_ids(user.uid, [r.prompt_id for r in records])
    return [
        ContextPromptSummary(
            id=r.prompt_id,
            name=r.name,
            description=r.description,
            scope=r.scope,  # type: ignore[arg-type]
            category_id=r.category_id,
            version=r.version,
            session_count=r.session_count,
            score=r.score,
            is_favorite=r.prompt_id in favorites,
        )
        for r in records
    ]


async def set_prompt_favorite(
    user: KeycloakUser,
    team_id: TeamId,
    prompt_id: str,
    favorite: bool,
    deps: ProductServiceDependencies,
) -> None:
    """Mark or unmark one of the team's prompts as a favorite of the caller.

    The caller's read access to the team is checked by the route; a prompt
    that is not the team's is a 404, so an id from elsewhere cannot be starred.
    """

    store = deps.get_prompt_store()
    if await store.get_for_team(prompt_id, team_id) is None:
        raise PromptRequestError(
            f"Prompt {prompt_id!r} not found for team {team_id!r}.", http_status=404
        )
    await store.set_favorite(user.uid, prompt_id, favorite)


async def promote_prompt(
    user: KeycloakUser,
    team_id: TeamId,
    prompt_id: str,
    request: PromptPromoteRequest,
    deps: ProductServiceDependencies,
) -> PromptSummary:
    """Copy one prompt from team_id to request.target_team_id. Returns the new copy."""

    store = deps.get_prompt_store()
    source = await store.get_for_team(prompt_id, team_id)
    if source is None:
        raise PromptRequestError(
            f"Prompt {prompt_id!r} not found for team {team_id!r}.", http_status=404
        )
    _reject_reserved_prompt_command(source.command)
    target_team_id = TeamId(request.target_team_id)
    record = PromptRecord(
        prompt_id=str(uuid4()),
        team_id=target_team_id,
        name=source.name,
        description=source.description,
        # Carried like the name, and refused the same way on a collision:
        # promote keeps the source's identity rather than inventing a variant,
        # unlike a marketplace import.
        command=source.command,
        # category_id is deliberately NOT copied: prompt categories are
        # team-scoped rows (PROMPT-09), so the source category_id does not
        # exist in target_team_id — carrying it over would point the copy at
        # another team's category. emoji/tags are plain metadata with no team
        # scope, so those do carry over.
        emoji=source.emoji,
        tags=source.tags,
        text=source.text,
        created_by=user.uid,
    )
    try:
        created = await store.create(record)
    except PromptCommandAlreadyExistsError:
        raise PromptRequestError(
            f"Prompt command {source.command!r} already exists in team "
            f"{request.target_team_id!r}. Change the command on the existing "
            "prompt or on the source before promoting.",
            http_status=409,
            code=PROMPT_COMMAND_CONFLICT,
        )
    except PromptAlreadyExistsError:
        raise PromptRequestError(
            f"Prompt name {source.name!r} already exists in team {request.target_team_id!r}. "
            "Rename the existing prompt or the source before promoting.",
            http_status=409,
        )
    return _prompt_record_to_summary(created)


# ---------------------------------------------------------------------------
# Prompts marketplace (PROMPT-06) — publish / discover / use / import
# ---------------------------------------------------------------------------


async def set_prompt_published(
    team_id: TeamId,
    prompt_id: str,
    published: bool,
    deps: ProductServiceDependencies,
) -> PromptSummary | None:
    """Publish or unpublish one team prompt to the global marketplace.

    Publishing is a live visibility flag on the team's own row (PROMPT-06): the
    marketplace shows this same record, so later edits and the shared usage
    counter propagate immediately. Only real team prompts are publishable —
    personal-space prompts stay private. Returns `None` when the prompt does
    not belong to `team_id`; raises `PromptRequestError(400)` when asked to
    publish a personal-space prompt.
    """

    if published and is_personal_team_id(team_id):
        raise PromptRequestError(
            "Personal-space prompts cannot be published to the marketplace.",
            http_status=400,
        )
    updated = await deps.get_prompt_store().set_published(prompt_id, team_id, published)
    if updated is None:
        return None
    return _prompt_record_to_summary(updated)


async def list_marketplace_prompts(
    deps: ProductServiceDependencies,
    *,
    limit: int = 500,
) -> list[MarketplacePromptSummary]:
    """Return every published prompt across all teams, with the author team name.

    Ordered by shared usage (most-used first). Carries only ``text_preview`` —
    the full prompt text is fetched on demand via ``get_marketplace_prompt`` when
    a card is opened, so the listing payload stays small however many prompts
    are published. The author team's display name is resolved once for the whole
    page (single batched lookup, no N+1) and used as both the card label and the
    team filter chip; a missing team's raw id is used as a fallback so a prompt
    is never dropped from the listing.
    """

    store = deps.get_prompt_store()
    records = await store.list_published(limit=limit)
    if not records:
        return []

    team_ids = list({r.team_id for r in records})
    metadata = await deps.get_team_metadata_store().get_by_team_ids(team_ids)

    results: list[MarketplacePromptSummary] = []
    for record in records:
        summary = _prompt_record_to_summary(record)
        meta = metadata.get(record.team_id)
        team_name = meta.name if meta is not None else str(record.team_id)
        results.append(
            MarketplacePromptSummary(
                **summary.model_dump(), team_id=record.team_id, team_name=team_name
            )
        )
    return results


async def get_marketplace_prompt(
    prompt_id: str,
    deps: ProductServiceDependencies,
) -> MarketplacePromptDetail | None:
    """Return one published prompt with its full text and author team name.

    Fetched on demand when a marketplace card is opened (the listing carries
    only previews). Any authenticated user may read it — gated only on the
    prompt being published. Returns ``None`` when the prompt is missing or not
    published (the route maps this to 404).
    """

    record = await get_published_prompt(prompt_id, deps)
    if record is None:
        return None
    detail = _prompt_record_to_detail(record)
    meta = await deps.get_team_metadata_store().get_by_team_id(record.team_id)
    team_name = meta.name if meta is not None else str(record.team_id)
    return MarketplacePromptDetail(**detail.model_dump(), team_name=team_name)


async def record_marketplace_prompt_use(
    prompt_id: str,
    deps: ProductServiceDependencies,
) -> bool:
    """Increment the shared usage counter for one published prompt.

    Called when any authenticated user "uses" (copies to clipboard) a prompt
    from the marketplace, regardless of team membership — the counter reflects
    total, global usage. Only published prompts are counted; returns False when
    the prompt is missing or not published (the route maps this to 404).
    """

    store = deps.get_prompt_store()
    record = await store.get(prompt_id)
    if record is None or not record.published:
        return False
    return await store.increment_session_count_global(prompt_id)


async def get_published_prompt(
    prompt_id: str,
    deps: ProductServiceDependencies,
) -> PromptRecord | None:
    """Return one published prompt by id, or `None` if missing/unpublished."""

    record = await deps.get_prompt_store().get(prompt_id)
    if record is None or not record.published:
        return None
    return record


async def _next_imported_name(
    store: PromptStore,
    target_team_id: TeamId,
    base_name: str,
) -> str:
    """Pick the first free ``{base}_imported-N`` name in the target team.

    An imported prompt is always renamed (even on the first import) so it never
    collides with an existing prompt: N starts at 1 and grows until the name is
    free within the target team. The suffix is applied to a truncated base so
    the result still fits the 255-char name limit.
    """

    existing = {r.name for r in await store.list_by_team(target_team_id, limit=1000)}
    # Reserve room for the "_imported-N" suffix within the 255-char name column.
    trimmed_base = base_name[:230]
    n = 1
    while f"{trimmed_base}_imported-{n}" in existing:
        n += 1
    return f"{trimmed_base}_imported-{n}"


async def _next_imported_command(
    store: PromptStore,
    target_team_id: TeamId,
    base_command: str | None,
) -> str | None:
    """Pick the source command, or the first free ``{base}-N`` from N=2.

    Unlike the name, which is always suffixed, a free command is kept as it
    is: a command is meant to be typed, and `summary` is worth keeping when
    nothing in the target team claims it. The base is trimmed so the suffix
    still fits the 64-character column.
    """

    _reject_reserved_prompt_command(base_command)
    if base_command is None:
        return None
    taken = await store.list_commands_by_team(target_team_id)
    if base_command not in taken:
        return base_command
    n = 2
    while True:
        suffix = f"-{n}"
        candidate = f"{base_command[: COMMAND_MAX_LENGTH - len(suffix)]}{suffix}"
        if candidate not in taken:
            return candidate
        n += 1


async def import_published_prompt_into_team(
    user: KeycloakUser,
    prompt_id: str,
    target_team_id: TeamId,
    deps: ProductServiceDependencies,
) -> PromptSummary:
    """Copy one published marketplace prompt (by value) into a target space.

    The copy is a fresh, independent instance: new id, reset usage counter
    (version 1, import_count 0, session_count 0, score null, unpublished) and a
    ``_imported-N`` name so it never collides in the target team. Categories are
    not carried over — they are team-scoped (see `promote_prompt`). Raises
    `PromptRequestError(404)` when the prompt is missing or not published.
    """

    store = deps.get_prompt_store()
    source = await get_published_prompt(prompt_id, deps)
    if source is None:
        raise PromptRequestError(
            f"Published prompt {prompt_id!r} not found in the marketplace.",
            http_status=404,
        )
    # Copied, unlike `category_id` just below: a category is an id pointing at
    # a row the destination team does not have, while a command is a plain
    # string meaning the same thing everywhere.
    command = await _next_imported_command(store, target_team_id, source.command)
    name = await _next_imported_name(store, target_team_id, source.name)
    record = PromptRecord(
        prompt_id=str(uuid4()),
        team_id=target_team_id,
        name=name,
        command=command,
        description=source.description,
        emoji=source.emoji,
        tags=source.tags,
        text=source.text,
        created_by=user.uid,
    )
    try:
        created = await store.create(record)
    except PromptCommandAlreadyExistsError:
        # Two concurrent imports into one team can pick the same free suffix;
        # the partial unique index refuses the loser. Same shape as the name
        # race below.
        raise PromptRequestError(
            f"Prompt command {command!r} already exists in team {target_team_id!r}.",
            http_status=409,
            code=PROMPT_COMMAND_CONFLICT,
        )
    except PromptAlreadyExistsError:
        # _next_imported_name already avoids collisions; a conflict here means a
        # concurrent import raced us — surface it as a conflict rather than 500.
        raise PromptRequestError(
            f"Prompt name {name!r} already exists in team {target_team_id!r}.",
            http_status=409,
        )
    return _prompt_record_to_summary(created)


async def update_prompt_score(
    team_id: TeamId,
    prompt_id: str,
    request: PromptScoreUpdateRequest,
    deps: ProductServiceDependencies,
) -> PromptSummary | None:
    """Set the explicit quality score (0.0–5.0) for one team-scoped prompt."""

    updated = await deps.get_prompt_store().update_score(
        prompt_id, team_id, request.score
    )
    if updated is None:
        return None
    return _prompt_record_to_summary(updated)


# ---------------------------------------------------------------------------
# Prompt categories (PROMPT-09) — team-owned, no global taxonomy
# ---------------------------------------------------------------------------


def _category_record_to_summary(
    record: PromptCategoryRecord,
) -> PromptCategorySummary:
    return PromptCategorySummary(
        id=record.category_id,
        team_id=record.team_id,
        name=record.name,
        created_at=record.created_at,
        updated_at=record.updated_at,
    )


async def list_prompt_categories(
    team_id: TeamId,
    deps: ProductServiceDependencies,
) -> list[PromptCategorySummary]:
    """List one team's prompt categories, alphabetically."""

    records = await deps.get_prompt_category_store().list_by_team(team_id)
    return [_category_record_to_summary(r) for r in records]


async def create_prompt_category(
    team_id: TeamId,
    request: CreatePromptCategoryRequest,
    deps: ProductServiceDependencies,
) -> PromptCategorySummary:
    """Create one team-scoped prompt category. Raises 409 on a duplicate name."""

    record = PromptCategoryRecord(
        category_id=str(uuid4()),
        team_id=team_id,
        name=request.name,
    )
    try:
        created = await deps.get_prompt_category_store().create(record)
    except PromptCategoryAlreadyExistsError as exc:
        raise PromptRequestError(
            f"Category name {request.name!r} already exists for team {team_id!r}.",
            http_status=409,
        ) from exc
    return _category_record_to_summary(created)


async def update_prompt_category(
    team_id: TeamId,
    category_id: str,
    request: UpdatePromptCategoryRequest,
    deps: ProductServiceDependencies,
) -> PromptCategorySummary | None:
    """Rename one team-scoped prompt category.

    Returns `None` when the category does not belong to `team_id`. Raises 409
    on a duplicate name.
    """

    try:
        updated = await deps.get_prompt_category_store().update(
            category_id, team_id, name=request.name
        )
    except PromptCategoryAlreadyExistsError as exc:
        raise PromptRequestError(
            f"Category name {request.name!r} already exists for team {team_id!r}.",
            http_status=409,
        ) from exc
    if updated is None:
        return None
    return _category_record_to_summary(updated)


async def delete_prompt_category(
    team_id: TeamId,
    category_id: str,
    deps: ProductServiceDependencies,
) -> bool:
    """
    Delete one team-scoped prompt category.

    Returns `False` when the category does not belong to `team_id` (the route
    maps this to 404). Raises `PromptRequestError(409)` when at least one
    prompt in the team still references this category — the user-facing
    requirement is a hard block, never an automatic reassignment.
    """

    in_use = await deps.get_prompt_store().count_by_category(team_id, category_id)
    if in_use > 0:
        raise PromptRequestError(
            f"Category {category_id!r} is still used by {in_use} prompt(s) — "
            "reassign or delete them first.",
            http_status=409,
        )
    return await deps.get_prompt_category_store().delete(category_id, team_id)


# ---------------------------------------------------------------------------
# Session metadata
# ---------------------------------------------------------------------------


async def create_session(
    user: KeycloakUser,
    team_id: TeamId,
    request: CreateSessionRequest,
    deps: ProductServiceDependencies,
) -> SessionListItem:
    """
    Register one new control-plane-owned session metadata record.

    Why this function exists:
    - the frontend needs a lightweight control-plane row as soon as a team
      session starts, before later activity refreshes
    - duplicate `session_id` creation should surface as a domain conflict
      rather than a storage-specific exception

    How to use it:
    - call once when a team starts a brand-new session id
    - catch `SessionAlreadyExistsError` when a duplicate should map to HTTP 409

    Example:
    - `item = await create_session(user, team_id, request, deps)`
    """
    bind_operation_context(user_id=user.uid, team_id=str(team_id))
    record = SessionMetadataRecord(
        session_id=request.session_id,
        team_id=team_id,
        agent_instance_id=request.agent_instance_id,
        user_id=user.uid,
        title=request.title,
    )
    try:
        created = await deps.get_session_metadata_store().create(
            record, capture_agent_snapshot=True
        )
    except SessionMetadataAlreadyExistsError as exc:
        raise SessionAlreadyExistsError(request.session_id) from exc
    except SessionMetadataAgentMissingError as exc:
        raise SessionAgentUnavailableError("Unknown agent instance.") from exc
    bind_operation_context(
        {"agent_instance_id": created.agent_instance_id}
        if created.agent_instance_id is not None
        and created.source_runtime_id is not None
        else {},
        session_id=created.session_id,
    )
    try:
        deps.get_kpi_writer().count(
            "session.created_total",
            dims={
                "team_id": team_id,
                "scope_type": "personal" if is_personal_team_id(team_id) else "team",
                "agent_instance_id": request.agent_instance_id,
            },
            actor=to_kpi_actor(user),
        )
    except Exception:
        logger.exception("[control-plane][kpi] Failed to emit session.created_total")
    logger.info("Conversation created", extra={"outcome": "succeeded"})
    return _record_to_item(created)


async def list_sessions(
    team_id: TeamId,
    deps: ProductServiceDependencies,
    user_id: str | None = None,
    limit: int = 50,
) -> list[SessionListItem]:
    """
    List session metadata records for one team, newest first.

    Why this function exists:
    - the frontend sidebar needs a lightweight control-plane list, separate from
      runtime-owned message history

    How to use it:
    - call from the team sessions route
    - pass request-scoped product dependencies when available
    - pass user_id to restrict results to sessions owned by that user

    Example:
    - `sessions = await list_sessions(team_id, user_id=user.uid, deps=deps)`
    """
    records = await deps.get_session_metadata_store().list_by_team(
        team_id,
        user_id=user_id,
        limit=limit,
    )
    return [_record_to_item(r) for r in records]


# Home cleanup tool (#2298). Per-team scan cap: a user's own session count in one
# space is small, but bound it so a runaway space can't produce an unbounded scan.
_INACTIVE_SESSION_SCAN_LIMIT = 500
# Bound concurrent deletes so a large selection can't saturate the DB pool or the
# runtime erase fan-out.
_BULK_DELETE_CONCURRENCY = 5


def _as_aware_utc(dt: datetime) -> datetime:
    """Treat a naive timestamp as UTC (SQLite may hand back naive datetimes)."""
    return dt if dt.tzinfo is not None else dt.replace(tzinfo=timezone.utc)


async def list_inactive_sessions(
    user: KeycloakUser,
    deps: ProductServiceDependencies,
    *,
    inactive_days: int,
) -> InactiveSessionsResponse:
    """The caller's conversations that have gone quiet, across every space they
    belong to (personal + each team) — home dashboard cleanup tool (#2298).

    "Inactive" = no activity for more than `inactive_days` (updated_at older than
    the cutoff). Deliberately NOT period-scoped: a cleanup tool should surface
    every stale conversation, however old, so the user can clear as much as
    possible — the home period selector doesn't apply here. The agent display
    name is resolved here (one batch lookup per space) so the cleanup list needs
    no extra call.
    """
    now = _utcnow()
    cutoff = now - timedelta(days=inactive_days)

    teams = await list_teams_from_service(user, deps.team_dependencies)

    async def _for_team(team_id: TeamId) -> list[InactiveSessionItem]:
        sessions = await list_sessions(
            team_id, deps, user_id=user.uid, limit=_INACTIVE_SESSION_SCAN_LIMIT
        )
        inactive = [
            s
            for s in sessions
            if s.updated_at is not None and _as_aware_utc(s.updated_at) <= cutoff
        ]
        if not inactive:
            return []
        agents = await deps.get_agent_instance_store().list_by_team(team_id)
        name_by_id = {a.agent_instance_id: a.display_name for a in agents}
        return [
            InactiveSessionItem(
                session_id=s.session_id,
                team_id=team_id,
                title=s.title,
                agent_name=(
                    name_by_id.get(s.agent_instance_id, s.agent_display_name)
                    if s.agent_instance_id
                    else None
                ),
                updated_at=s.updated_at,
            )
            for s in inactive
        ]

    # Scan every space concurrently — independent per-team reads.
    per_team = await asyncio.gather(*[_for_team(team.id) for team in teams])
    sessions = [item for group in per_team for item in group]
    # Newest-first, so each per-space group in the dialog reads consistently.
    sessions.sort(key=lambda s: s.updated_at or now, reverse=True)
    return InactiveSessionsResponse(sessions=sessions)


async def bulk_delete_sessions(
    user: KeycloakUser,
    refs: list[BulkDeleteSessionRef],
    *,
    authorization: str,
    deps: ProductServiceDependencies,
) -> BulkDeleteSessionsResponse:
    """Delete several of the caller's conversations in one action (home cleanup
    tool). Reuses the single-session governed delete primitive per item, so each
    goes through the same deferred-erase lifecycle; ownership is enforced there,
    so a foreign/already-gone session lands in `failed` rather than aborting the
    batch. Concurrency is bounded (`_BULK_DELETE_CONCURRENCY`)."""
    semaphore = asyncio.Semaphore(_BULK_DELETE_CONCURRENCY)

    async def _delete(ref: BulkDeleteSessionRef) -> tuple[str, bool]:
        async with semaphore:
            try:
                await delete_or_defer_session(
                    team_id=ref.team_id,
                    session_id=ref.session_id,
                    user_id=user.uid,
                    authorization=authorization,
                    deps=deps,
                )
                return ref.session_id, True
            except Exception:
                logger.warning(
                    "[control-plane][home] bulk delete failed for session %s in team %s",
                    ref.session_id,
                    ref.team_id,
                    exc_info=True,
                )
                return ref.session_id, False

    results = await asyncio.gather(*[_delete(ref) for ref in refs])
    deleted = [sid for sid, ok in results if ok]
    failed = [sid for sid, ok in results if not ok]
    return BulkDeleteSessionsResponse(deleted=deleted, failed=failed)


async def update_session_activity(
    team_id: TeamId,
    session_id: str,
    request: UpdateSessionRequest,
    deps: ProductServiceDependencies,
    user: KeycloakUser | None = None,
) -> SessionListItem | None:
    """
    Refresh control-plane metadata for one completed managed turn.

    Why this function exists:
    - The sidebar sorts sessions by control-plane-owned `updated_at`, while
      runtime remains the only owner of message content.

    How to use it:
    - call from the PATCH session metadata endpoint after runtime reports a
      completed turn.

    Example:
    - `await update_session_activity(team_id, session_id, request, deps)`
    """
    store = deps.get_session_metadata_store()
    if user is None:
        # Fail closed: metadata updates are user-owned operations.
        return None

    record: SessionMetadataRecord | None = None

    if request.title is not None or request.updated_at is not None:
        record = await store.update_metadata(
            session_id=session_id,
            team_id=team_id,
            user_id=user.uid,
            title=request.title,
            updated_at=request.updated_at,
        )
        if record is None:
            return None

    # A present `context_prompt_ids` (even null/[]) replaces the full set; an
    # absent field leaves the context untouched — so freshness-only PATCHes do
    # not wipe a conversation's attached prompts (PROMPTS.md §5).
    if "context_prompt_ids" in request.model_fields_set:
        prompt_ids = request.context_prompt_ids or []
        result = await store.replace_context_prompts(
            session_id, team_id, user.uid, prompt_ids
        )
        if result is None:
            return None
        record, newly_attached = result
        # session_count increments on first attach only (PROMPTS.md §5).
        for prompt_id in newly_attached:
            await record_prompt_use(prompt_id, team_id, user, deps)

    if record is None:
        # Neither metadata nor context changed (e.g. an empty PATCH): fetch the
        # current record, enforcing team + owner scoping ourselves.
        record = await store.get(session_id)
        if (
            record is None
            or record.trace_retained_after_delete
            or str(record.team_id) != str(team_id)
            or record.user_id != user.uid
        ):
            return None

    return _record_to_item(record)


async def list_session_attachments(
    *,
    team_id: TeamId,
    session_id: str,
    user_id: str,
    deps: ProductServiceDependencies,
    include_pending_cleanup: bool = False,
) -> list[SessionAttachmentSummary]:
    """
    List persisted conversation attachments for one owned session.

    Why this function exists:
    - the chat drawer needs a reload-safe source of truth for session-level
      attachments after transient composer chips have cleared

    How to use it:
    - call after team authorization has already succeeded
    - the function enforces that the session belongs to the given user
    """

    conversation = await _get_owned_session_record(
        deps=deps,
        team_id=team_id,
        session_id=session_id,
        user_id=user_id,
    )
    records = await deps.get_session_attachment_store().list_for_session(
        session_id,
        include_released=include_pending_cleanup and conversation.user_id == user_id,
    )
    return [_to_session_attachment_summary(record) for record in records]


async def create_session_attachment(
    *,
    team_id: TeamId,
    session_id: str,
    user_id: str,
    request: CreateSessionAttachmentRequest,
    deps: ProductServiceDependencies,
) -> SessionAttachmentSummary:
    """
    Persist one attachment summary for a conversation after fast-ingest.

    Why this function exists:
    - upload/ingest is handled by Knowledge Flow, but the chat product surface
      needs durable session-scoped metadata for reload, preview, and deletion

    How to use it:
    - call once the frontend has both the storage upload result and the
      fast-ingest response
    - repeated calls with the same `attachment_id` update the stored row
    """

    await _get_owned_session_record(
        deps=deps,
        team_id=team_id,
        session_id=session_id,
        user_id=user_id,
    )
    bind_operation_context(
        user_id=user_id,
        team_id=str(team_id),
        session_id=session_id,
        attachment_id=request.attachment_id,
        document_uid=request.document_uid,
    )
    store = deps.get_session_attachment_store()
    try:
        await store.save(
            SessionAttachmentRecord(
                session_id=session_id,
                attachment_id=request.attachment_id,
                name=request.name,
                mime=request.mime,
                size_bytes=request.size_bytes,
                summary_md=request.summary_md,
                document_uid=request.document_uid,
                storage_key=request.storage_key,
            ),
            owner=(user_id, str(team_id)),
        )
    except AttachmentRegistrationError as exc:
        raise SessionAttachmentRequestError(str(exc), http_status=409) from exc
    saved = await store.list_for_session(session_id)
    created = next(
        (item for item in saved if item.attachment_id == request.attachment_id), None
    )
    if created is None:
        raise SessionAttachmentRequestError(
            f"Failed to persist attachment {request.attachment_id!r} for session {session_id!r}.",
            http_status=500,
        )
    logger.info("Conversation attachment persisted", extra={"outcome": "succeeded"})
    return _to_session_attachment_summary(created)


async def delete_session_attachment(
    *,
    team_id: TeamId,
    session_id: str,
    attachment_id: str,
    user_id: str,
    authorization: str,
    deps: ProductServiceDependencies,
) -> bool:
    """
    Delete one persisted attachment and its Knowledge Flow artifacts.

    Why this function exists:
    - the drawer delete action must remove both control-plane metadata and the
      underlying vectors/content owned by Knowledge Flow

    How to use it:
    - call after team authorization has already succeeded
    - pass the caller's `Authorization` header so cleanup can run with the
      same user identity in Knowledge Flow
    """

    await _get_owned_session_record(
        deps=deps,
        team_id=team_id,
        session_id=session_id,
        user_id=user_id,
    )
    store = deps.get_session_attachment_store()
    found, pending = await store.release(session_id, attachment_id)
    if pending is not None:
        await purge_released_attachment(deps, pending, authorization)
    return found


async def purge_released_attachment(
    deps: ProductServiceDependencies,
    record: SessionAttachmentRecord,
    authorization: str,
    token_provider: RefreshableTokenProvider | None = None,
) -> None:
    await _delete_knowledge_flow_attachment(
        deps=deps,
        authorization=authorization,
        document_uid=record.document_uid,
        storage_key=record.storage_key,
        session_id=record.session_id,
        token_provider=token_provider,
    )
    await deps.get_session_attachment_store().finish_release(record)


async def delete_session(
    team_id: TeamId,
    session_id: str,
    user_id: str,
    authorization: str,
    deps: ProductServiceDependencies,
) -> bool:
    """
    Remove one control-plane session metadata record and cleanup attachments.

    Thin wrapper over `ConversationErasureService.erase_session` (CTRLP-12 A1):
    the erasure logic now lives in the service, which returns an auditable
    `ErasureReceipt`. This function keeps its historical bool contract —
    True when the metadata row was deleted, False when it did not exist.

    Returns True when a row was deleted, False when the session did not exist.
    """
    # Local import avoids an import cycle: erasure_service reaches back into
    # this module for `_get_owned_session_record` / `_delete_knowledge_flow_attachment`.
    from control_plane_backend.sessions.erasure_service import (
        STORE_SESSION_METADATA,
        ConversationErasureService,
    )

    receipt = await ConversationErasureService(deps).erase_session(
        team_id=team_id,
        session_id=session_id,
        user_id=user_id,
        authorization=authorization,
    )
    logger.info(
        "[CTRLP-12] erase_session receipt session_id=%s ok=%s stores=%s",
        session_id,
        receipt.ok,
        receipt.model_dump()["stores"],
    )
    metadata_result = next(
        (r for r in receipt.stores if r.store == STORE_SESSION_METADATA), None
    )
    return bool(metadata_result and metadata_result.deleted_count) or not receipt.stores


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


async def _resolve_delete_window(
    *,
    team_id: TeamId,
    deps: ProductServiceDependencies,
) -> str | None:
    """Resolve the governed delete window (ISO-8601) for a conversation's space.

    The window *source* is the only thing that differs between the two spaces
    (CTRLP-12 A5, RFC §3.A DoD#2):

    - **personal** (`is_personal_team_id`) → the platform `personal_delete_grace`
      read straight off the policy catalog. It is platform-only and never
      overridable, so a user cannot shorten a post-incident retention window.
    - **team** → the effective `team_delete_grace` from the B3 resolver: the
      owner-set value clamped to the platform cap.

    Returns None when no window is configured for that space → the caller erases
    immediately (the default).

    **Immediate by default (CTRLP-12 D1, RFC §1.2 / §3.B):** the platform cap is a
    *ceiling* for what a team MAY set, never an implicit default window. A team
    that has set **no** value erases immediately — it does not inherit the cap as
    a deferral window. Deferral (now real: erase-at-expiry via C1+C2+E1) applies
    only when the team owner has explicitly set `team_delete_grace`, and is
    clamped to the platform cap.
    """
    purge = deps.get_policy_catalog().conversation_policies.purge
    if is_personal_team_id(team_id):
        return purge.personal_delete_grace

    # CTRLP-12 (RFC §3.B): per-team retention lives on team_metadata, read off the
    # already-fetched record — no separate override store.
    metadata = await deps.get_team_metadata_store().get_by_team_id(team_id)
    team_grace = metadata.team_delete_grace if metadata else None
    if team_grace is None:
        # Unset ⇒ immediate delete. Do NOT inherit the cap as a default window.
        return None
    # The team opted in: clamp its value to the platform cap (team may only
    # tighten). PATCH already rejects > cap (422), so this returns the team value.
    resolution = resolve_team_retention_view(
        policy=purge,
        team_id=team_id,
        team_delete_grace_override=team_grace,
        max_idle_override=metadata.max_idle if metadata else None,
    )
    return resolution.team_delete_grace.effective


async def _defer_erasure(
    *,
    session: SessionMetadataRecord,
    team_id: TeamId,
    session_id: str,
    user_id: str,
    deleted_at: datetime,
    due_at: datetime,
    reason: ErasureReason,
    deps: ProductServiceDependencies,
) -> None:
    """Hide the conversation now and register a *converging* erasure at `due_at`.

    Marks the metadata row `deleted_at` (hidden from the sidebar, history
    retained), enqueues an idempotent `USER_DELETED` purge-queue entry, and
    surfaces an observable scheduled erasure task. The lifecycle worker runs
    `erase_session` at `due_at` and marks the queue entry done only on
    `receipt.ok`, so a partial fan-out keeps retrying until it converges — the
    reason this is reused by both the deferred path and the immediate-erase
    failure fallback (CTRLP-12).
    """
    await deps.get_session_metadata_store().mark_deleted(
        session_id=session_id,
        team_id=team_id,
        user_id=user_id,
        deleted_at=deleted_at,
    )
    inserted = await deps.get_purge_queue_store().enqueue(
        session_id=session_id,
        team_id=str(team_id),
        user_id=user_id,
        due_at=due_at,
    )
    await _record_deferred_erasure_task(
        session=session,
        team_id=team_id,
        session_id=session_id,
        user_id=user_id,
        due_at=due_at,
        reason=reason,
        inserted=inserted,
        deps=deps,
    )


async def _record_deferred_erasure_task(
    *,
    session: SessionMetadataRecord,
    team_id: TeamId,
    session_id: str,
    user_id: str,
    due_at: datetime,
    reason: ErasureReason,
    inserted: bool,
    deps: ProductServiceDependencies,
) -> None:
    # CTRLP-12 (P2): the enqueue above is idempotent for an already-pending
    # session, so a retried / double-clicked deferred delete keeps the original
    # queue row. Only mint the observable scheduled erasure task alongside a NEW
    # row — the lifecycle worker advances just the first active task per session,
    # so a second task would sit pending in the admin schedule forever.
    task_service = deps.get_task_service()
    create_task = inserted
    if not inserted:
        # The pending queue row was kept, so its scheduled task normally already
        # exists. But schedule_erasure_task is best-effort (it swallows failures):
        # if the original creation failed, the queue would still converge while
        # the admin schedule stayed blind. Heal that by recreating the task only
        # when none is active — preserving the anti-duplication guarantee. Task
        # bookkeeping is best-effort and must never block the durable erasure.
        try:
            create_task = (
                await find_active_erasure_task_id(
                    task_service, session_id=session_id, team_id=str(team_id)
                )
                is None
            )
        except Exception:
            logger.exception(
                "[CTRLP-12] erasure-task existence check failed for session %s; "
                "skipping task creation (erasure still converges via the queue)",
                session_id,
            )
            create_task = False
    if create_task:
        await schedule_erasure_task(
            task_service,
            session_id=session_id,
            team_id=str(team_id),
            user_id=user_id,
            title=getattr(session, "title", None),
            due_at=due_at,
            reason=reason,
        )


async def delete_or_defer_session(
    *,
    team_id: TeamId,
    session_id: str,
    user_id: str,
    authorization: str,
    deps: ProductServiceDependencies,
    keep_shared_diagnostics: bool = False,
    expected_trace_grant_id: str | None = None,
) -> None:
    """The conversation delete button: hide now, erase after a governed window.

    CTRLP-12 A5 (RFC §3.A DoD#2). Both spaces behave identically — hide the
    conversation immediately and defer the full `erase_session` — and differ
    only in the window *source* (see `_resolve_delete_window`):

    - window resolved (team `team_delete_grace` / personal `personal_delete_grace`)
      → mark the row `deleted_at` (hidden from the sidebar, history retained) and
      enqueue a `USER_DELETED` purge-queue entry due at `now + window`; the
      lifecycle runs `erase_session` at expiry (A6).
    - window unset/None → erase immediately (back-compat), via `erase_session`.
      If that immediate erase is *incomplete* (a store/runtime failure retains
      the metadata row), it does not silently return 204 — it falls back to the
      same queue path (due now) so the lifecycle worker retries until the erasure
      converges (CTRLP-12).

    Ownership is enforced up front (`_get_owned_session_record` raises 404 for a
    missing / non-owned session), identical to the immediate-erase path.
    """
    # Enforce team + ownership before either branch (raises 404 on a miss).
    session = await _get_owned_session_record(
        deps=deps,
        team_id=team_id,
        session_id=session_id,
        user_id=user_id,
        allow_retained=keep_shared_diagnostics,
    )

    window = await _resolve_delete_window(team_id=team_id, deps=deps)
    if keep_shared_diagnostics:
        due_at = (
            _utcnow() + timedelta(seconds=duration_to_seconds(window))
            if window is not None
            else None
        )
        grant_id = await deps.get_session_metadata_store().retain_for_support(
            session_id,
            team_id,
            user_id,
            due_at,
            expected_grant_id=expected_trace_grant_id,
        )
        if grant_id is None:
            raise SessionAttachmentRequestError(
                "trace_consent_no_longer_available", http_status=409
            )
        emit_audit_log(
            "conversation_trace.owner.removed_and_retained",
            user_id=user_id,
            session_id=session_id,
            grant_id=grant_id,
        )
        return
    if expected_trace_grant_id is not None:
        now = _utcnow()
        due_at = (
            now + timedelta(seconds=duration_to_seconds(window))
            if window is not None
            else now
        )
        queue = deps.get_purge_queue_store()
        inserted = await deps.get_session_metadata_store().schedule_owner_trace_erasure(
            session_id,
            team_id,
            user_id,
            expected_grant_id=(
                None
                if expected_trace_grant_id == "unshared"
                else expected_trace_grant_id
            ),
            deleted_at=now,
            due_at=due_at,
            queue=queue,
        )
        if inserted is None:
            raise SessionAttachmentRequestError(
                "trace_consent_no_longer_available", http_status=409
            )
        if (
            window is None
            and inserted
            and await delete_session(
                team_id=team_id,
                session_id=session_id,
                user_id=user_id,
                authorization=authorization,
                deps=deps,
            )
        ):
            try:
                await queue.mark_done(session_id=session_id)
            except Exception:
                logger.warning(
                    "Owner erasure completed. Purge acknowledgement will retry.",
                    exc_info=True,
                )
            return
        await _record_deferred_erasure_task(
            session=session,
            team_id=team_id,
            session_id=session_id,
            user_id=user_id,
            due_at=due_at,
            reason=ErasureReason.user_deleted,
            inserted=inserted,
            deps=deps,
        )
        return
    if window is None:
        # No governed window for this space → erase now (back-compat). The
        # session provably exists here (ownership was enforced above), so a
        # False return means the fan-out was INCOMPLETE and the metadata row was
        # RETAINED. Do not silently drop it (CTRLP-12): the endpoint would return
        # 204 while the conversation stays visible and never converges. Instead,
        # fall back to the queue — hide it now and let the lifecycle worker retry
        # the erase (due immediately) until `receipt.ok`.
        deleted = await delete_session(
            team_id=team_id,
            session_id=session_id,
            user_id=user_id,
            authorization=authorization,
            deps=deps,
        )
        if deleted:
            return
        now = _utcnow()
        logger.warning(
            "[CTRLP-12] immediate erase incomplete session_id=%s space=%s → "
            "deferring retry via purge queue (due now)",
            session_id,
            "personal" if is_personal_team_id(team_id) else "team",
        )
        await _defer_erasure(
            session=session,
            team_id=team_id,
            session_id=session_id,
            user_id=user_id,
            deleted_at=now,
            due_at=now,
            reason=ErasureReason.user_deleted,
            deps=deps,
        )
        return

    now = _utcnow()
    due_at = now + timedelta(seconds=duration_to_seconds(window))
    # CTRLP-12: hide the conversation now and make the scheduled erasure observable
    # to platform/team admins the instant it is deferred — with its due date.
    await _defer_erasure(
        session=session,
        team_id=team_id,
        session_id=session_id,
        user_id=user_id,
        deleted_at=now,
        due_at=due_at,
        reason=ErasureReason.user_deleted,
        deps=deps,
    )
    logger.info(
        "[CTRLP-12] deferred delete session_id=%s space=%s window=%s due=%s",
        session_id,
        "personal" if is_personal_team_id(team_id) else "team",
        window,
        now + timedelta(seconds=duration_to_seconds(window)),
    )


def _record_to_item(record: SessionMetadataRecord) -> SessionListItem:
    return SessionListItem(
        session_id=record.session_id,
        team_id=record.team_id,
        agent_instance_id=record.agent_instance_id,
        agent_display_name=record.agent_display_name,
        title=record.title,
        context_prompt_ids=record.context_prompt_ids,
        created_at=record.created_at,
        updated_at=record.updated_at,
        fork_status=record.fork_status,
    )
