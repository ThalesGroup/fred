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
from functools import partial
from typing import Annotated, TypedDict, cast
from urllib.parse import unquote

from fastapi import (
    APIRouter,
    BackgroundTasks,
    Body,
    Depends,
    File,
    Form,
    HTTPException,
    Path,
    Query,
    Request,
    UploadFile,
)
from fastapi.responses import Response
from fred_core import (
    ORGANIZATION_ID,
    AssertedUser,
    KeycloakUser,
    OrganizationPermission,
    TeamPermission,
    get_current_user,
    get_principal_context,
    is_service_agent,
    require_own_credential,
    require_workload_caller,
)
from fred_core.common import TeamId
from fred_core.conversation_trace import (
    TRACE_BINDING_SESSION_HEADER,
    TRACE_BINDING_WORKLOAD_HEADER,
    is_local_trace_request,
)
from fred_core.history.conversation_search import SearchSessionIds
from fred_core.history.history_schema import (
    OWNER_VISIBILITY_BATCH,
    SESSION_BINDING_HEADER,
)
from fred_core.kpi import runtime_stage_timer
from fred_core.security.oidc import (
    decode_jwt,
    require_own_credential_or_service,
)
from fred_core.security.structure import LOCAL_DEV_CLIENT_ID, PrincipalContext
from fred_sdk.contracts.agent_draft import (
    AgentDraftRequest,
    AgentDraftResult,
    CreationAssistantRuntimeSettings,
)
from fred_sdk.contracts.skills import SkillCatalog, SkillDetail
from pydantic import ValidationError

from control_plane_backend.agent_instances.store import AgentInstanceRecord
from control_plane_backend.agent_marketplace.service import attach_marketplace_states
from control_plane_backend.app.container import ControlPlaneContainer
from control_plane_backend.app.dependencies import get_application_container
from control_plane_backend.product.agent_copy import (
    copy_agent_instance,
    list_agent_copy_targets,
)
from control_plane_backend.product.conversation_search import (
    SEARCH_TIMEOUT_SECONDS,
    search_conversations,
)
from control_plane_backend.product.creation_assistant import (
    creation_assistant_runtime_settings,
    draft_agent,
)
from control_plane_backend.product.dependencies import (
    ProductServiceDependencies,
    get_product_service_dependencies,
)
from control_plane_backend.product.home_agents import (
    get_home_showcase,
    list_home_agents,
)
from control_plane_backend.product.schemas import (
    AgentCopyRequest,
    AgentCopyResponse,
    AgentCopyTargetsResponse,
    AgentTemplateSummary,
    BulkDeleteSessionsRequest,
    BulkDeleteSessionsResponse,
    ContextPromptSummary,
    ConversationSearchRequest,
    ConversationSearchResponse,
    CreateAgentInstanceRequest,
    CreateConversationForkRequest,
    CreatePromptCategoryRequest,
    CreatePromptRequest,
    CreateSessionAttachmentRequest,
    CreateSessionRequest,
    ExecutionPreparation,
    FrontendBootstrap,
    FrontendConfig,
    HomeAgentsResponse,
    HomeShowcaseResponse,
    InactiveSessionsResponse,
    ManagedAgentInstanceSummary,
    ManagedAgentRuntimeBinding,
    MarketplaceImportRequest,
    MarketplaceImportResponse,
    MarketplaceImportResult,
    MarketplacePromptDetail,
    MarketplacePromptSummary,
    PromptCategorySummary,
    PromptCommandSummary,
    PromptDetail,
    PromptPromoteRequest,
    PromptScoreUpdateRequest,
    PromptSummary,
    RuntimeAgentExecutionPreparation,
    SessionAttachmentSummary,
    SessionDetails,
    SessionListItem,
    UpdateAgentInstanceRequest,
    UpdatePromptCategoryRequest,
    UpdatePromptRequest,
    UpdateSessionRequest,
)
from control_plane_backend.product.service import (
    CapabilityAssetFile,
    EnrollmentError,
    ExecutionPreparationError,
    PromptRequestError,
    SessionAgentUnavailableError,
    SessionAlreadyExistsError,
    SessionAttachmentRequestError,
    build_frontend_bootstrap,
    build_frontend_config,
    bulk_delete_sessions,
    create_prompt,
    create_prompt_category,
    create_session,
    create_session_attachment,
    delete_or_defer_session,
    delete_prompt,
    delete_prompt_category,
    delete_session_attachment,
    enroll_agent_instance,
    get_marketplace_prompt,
    get_prompt,
    get_runtime_binding_for_team,
    import_published_prompt_into_team,
    list_agent_templates,
    list_context_prompts,
    list_inactive_sessions,
    list_managed_agent_instances,
    list_marketplace_prompts,
    list_prompt_categories,
    list_prompt_commands,
    list_prompts,
    list_session_attachments,
    list_sessions,
    prepare_execution,
    prepare_runtime_agent_execution,
    promote_prompt,
    recheck_agent_instance_readiness,
    record_marketplace_prompt_use,
    record_prompt_use,
    set_prompt_favorite,
    set_prompt_published,
    unenroll_agent_instance,
    update_agent_instance,
    update_prompt,
    update_prompt_category,
    update_prompt_score,
    update_session_activity,
)
from control_plane_backend.product.session_details import get_session
from control_plane_backend.sessions.fork_preparation import (
    list_conversation_fork_anchors,
    reserve_conversation_fork,
    retry_conversation_fork,
    schedule_fork,
)
from control_plane_backend.teams.service import require_team_access

router = APIRouter(tags=["Product"])
ProductDependencies = Annotated[
    ProductServiceDependencies,
    Depends(get_product_service_dependencies),
]


class _RuntimeBindingScope(TypedDict, total=False):
    trace_scope: tuple[str, frozenset[str]]
    owner_session: tuple[str, str]


def _document_optional_delegation_grant_query(
    person: Annotated[str | None, Query()] = None,
    run: Annotated[str | None, Query()] = None,
    agent: Annotated[str | None, Query()] = None,
) -> None:
    """The same grant on a route a person also reaches in their own right.

    Required parameters would reject the interactive caller, who presents a token
    and names nobody, so these stay optional.
    """


def _coded_error_detail(
    exc: PromptRequestError | EnrollmentError,
) -> str | dict[str, str]:
    """Carry a machine-readable code when one exists, a plain string otherwise.

    A prompt name and command conflict share a 409, and an agent name conflict
    must land on the form's name field, so forms need more than prose to mark
    the right input. Errors with no code keep the string shape callers handle.
    """

    if exc.code is None:
        return str(exc)
    return {"code": exc.code, "message": str(exc)}


@router.get(
    "/frontend/bootstrap",
    response_model=FrontendBootstrap,
    response_model_exclude_none=True,
    summary="Get the Phase 3a frontend bootstrap surface.",
)
async def get_frontend_bootstrap(
    deps: ProductDependencies,
    user: KeycloakUser = Depends(get_current_user),
) -> FrontendBootstrap:
    """
    Return the typed frontend bootstrap payload owned by control-plane.

    Why this endpoint exists:
    - the frontend needs one small, control-plane-owned bootstrap surface for
      current user, team context, feature flags, and permissions

    How to use it:
    - call after user authentication during frontend startup

    Example:
    - `GET /control-plane/v1/frontend/bootstrap`
    """
    return await build_frontend_bootstrap(user, deps)


@router.get(
    "/frontend/config",
    response_model=FrontendConfig,
    response_model_exclude_none=True,
    summary="Get the public pre-auth frontend configuration surface.",
)
async def get_frontend_config(deps: ProductDependencies) -> FrontendConfig:
    """
    Return the public (unauthenticated) pre-auth frontend config.

    Why this endpoint exists:
    - the frontend must decide whether to initialize Keycloak BEFORE any login,
      so the auth decision cannot live on the authenticated `/frontend/bootstrap`
      surface (chicken-and-egg). The flag is derived from the backend
      `security.user` config, the single source of truth for user auth.

    How to use it:
    - call at Stage 0 of frontend startup, before the auth decision. No bearer
      token is required; only public OIDC client values are returned.

    Example:
    - `GET /control-plane/v1/frontend/config`
    """
    return await build_frontend_config(deps)


@router.get(
    "/teams/{team_id}/agent-templates",
    response_model=list[AgentTemplateSummary],
    response_model_exclude_none=True,
    summary="List instantiable agent templates for one team context.",
)
async def get_team_agent_templates(
    team_id: Annotated[TeamId, Path()],
    deps: ProductDependencies,
    user: KeycloakUser = Depends(get_current_user),
    include_non_public: bool = False,
) -> list[AgentTemplateSummary]:
    """
    Return the instantiable runtime templates visible from configured sources.

    Why this endpoint exists:
    - enrollment starts from live runtime catalogs, but the frontend should see
      one aggregated control-plane view

    How to use it:
    - call with one team id after authentication
    - pass `include_non_public=true` to also list internal agents
      (`AgentDefinition.public=False`); the default catalog hides them so they
      do not appear in "create agent" (see AGENT-VISIBILITY-RFC)

    Internal agents are an admin concern: `include_non_public` is honored only for
    OpenFGA `platform_admin`/`platform_observer` subjects (checked via
    `CAN_MANAGE_PLATFORM`) and silently ignored for everyone else, so a non-admin
    team member cannot enumerate hidden agents, and a Keycloak `admin` role alone
    is no longer sufficient.

    Example:
    - `GET /control-plane/v1/teams/personal/agent-templates`
    """
    await require_team_access(
        user,
        team_id,
        deps.team_dependencies,
        required_permissions=[TeamPermission.CAN_USE_TEAM_AGENTS],
    )
    rebac = deps.team_dependencies.rebac
    effective_include_non_public = (
        include_non_public
        and await rebac.has_user_permission(
            user, OrganizationPermission.CAN_MANAGE_PLATFORM, ORGANIZATION_ID
        )
    )
    return await list_agent_templates(
        team_id, deps, include_non_public=effective_include_non_public
    )


@router.get(
    "/teams/{team_id}/agent-instances",
    response_model=list[ManagedAgentInstanceSummary],
    response_model_exclude_none=True,
    summary="List managed agent instances for one team.",
)
async def get_team_agent_instances(
    team_id: Annotated[TeamId, Path()],
    deps: ProductDependencies,
    http_request: Request,
    user: KeycloakUser = Depends(get_current_user),
) -> list[ManagedAgentInstanceSummary]:
    """
    Return the managed agent instances enrolled for one team.

    Why this endpoint exists:
    - the frontend needs a stable product list keyed by `agent_instance_id`,
      independent from runtime template availability

    How to use it:
    - call with one team id after authentication

    Example:
    - `GET /control-plane/v1/teams/personal/agent-instances`
    """
    team_id = await require_team_access(
        user,
        team_id,
        deps.team_dependencies,
        required_permissions=[TeamPermission.CAN_USE_TEAM_AGENTS],
    )
    # The caller's token lets a pending capability be re-checked on its pod.
    summaries = await list_managed_agent_instances(
        team_id, deps, authorization=http_request.headers.get("Authorization")
    )
    await attach_marketplace_states(
        user=user, team_id=team_id, summaries=summaries, deps=deps
    )
    return summaries


@router.post(
    "/teams/{team_id}/agent-instances",
    response_model=ManagedAgentInstanceSummary,
    response_model_exclude_none=True,
    status_code=201,
    summary="Enroll a discovered template as a managed agent instance for a team.",
)
async def post_team_agent_instance(
    team_id: Annotated[TeamId, Path()],
    body: CreateAgentInstanceRequest,
    deps: ProductDependencies,
    http_request: Request,
    user: KeycloakUser = Depends(require_own_credential),
) -> ManagedAgentInstanceSummary:
    """
    Enroll one discovered template for the given team.

    Why this endpoint exists:
    - The frontend needs to create DB-backed managed instances from catalog templates
      before execution preparation (and therefore SSE execution) can work end-to-end.

    What this endpoint does:
    - Validates team access via require_team_access (ReBAC/OpenFGA — Keycloak
      only authenticates the caller, it is never the team-authorization source).
    - Derives source_runtime_id and source_agent_id from template_id.
    - Creates a new DB-backed ManagedAgentInstance record.
    - Returns the typed managed instance summary with the new agent_instance_id.

    Returns 404 if the template_id references an unknown or disabled runtime source.
    Returns 400 if template_id is malformed.
    """
    team_id = await require_team_access(
        user,
        team_id,
        deps.team_dependencies,
        required_permissions=[TeamPermission.CAN_UPDATE_AGENTS],
    )
    try:
        return await enroll_agent_instance(
            user=user,
            team_id=team_id,
            request=body,
            deps=deps,
            # Forwarded to the pod's capability validate-config round-trip
            # (#1974) so pod-side auth sees the acting user.
            authorization=http_request.headers.get("Authorization"),
        )
    except EnrollmentError as exc:
        raise HTTPException(
            status_code=exc.http_status, detail=_coded_error_detail(exc)
        ) from exc


@router.post(
    "/teams/{team_id}/agent-templates/{template_id}/draft-agent",
    response_model=AgentDraftResult,
    summary="Draft an agent system prompt and capability selection from a description.",
)
async def post_draft_agent(
    team_id: Annotated[TeamId, Path()],
    template_id: Annotated[str, Path(min_length=3)],
    body: AgentDraftRequest,
    deps: ProductDependencies,
    http_request: Request,
    user: KeycloakUser = Depends(require_own_credential),
) -> AgentDraftResult:
    """
    Turn a plain-language description into a system prompt for an agent built
    on `template_id`, and recommend capabilities among those the team may use.
    Nothing is saved: the agent form applies the result.
    """
    team_id = await require_team_access(
        user,
        team_id,
        deps.team_dependencies,
        required_permissions=[TeamPermission.CAN_UPDATE_AGENTS],
    )
    try:
        return await draft_agent(
            user=user,
            team_id=team_id,
            template_id=template_id,
            request=body,
            deps=deps,
            authorization=http_request.headers.get("Authorization"),
        )
    except EnrollmentError as exc:
        raise HTTPException(status_code=exc.http_status, detail=str(exc)) from exc


@router.get(
    "/teams/{team_id}/creation-assistant/settings",
    response_model=CreationAssistantRuntimeSettings,
    summary="Admin settings a pod applies to a creation assistant draft.",
)
async def get_creation_assistant_runtime_settings(
    team_id: Annotated[TeamId, Path()],
    deps: ProductDependencies,
    user: KeycloakUser = Depends(get_current_user),
) -> CreationAssistantRuntimeSettings:
    """
    Called by the pod while drafting, with the caller's token: the pod is
    browser-reachable, so it never takes these settings from a request body.
    """
    await require_team_access(
        user,
        team_id,
        deps.team_dependencies,
        required_permissions=[TeamPermission.CAN_UPDATE_AGENTS],
    )
    return await creation_assistant_runtime_settings(deps)


@router.patch(
    "/teams/{team_id}/agent-instances/{agent_instance_id}",
    response_model=ManagedAgentInstanceSummary,
    response_model_exclude_none=True,
    summary="Update display metadata or tuning field values for a managed agent instance.",
)
async def patch_team_agent_instance(
    team_id: Annotated[TeamId, Path()],
    agent_instance_id: Annotated[str, Path(min_length=1)],
    body: UpdateAgentInstanceRequest,
    deps: ProductDependencies,
    http_request: Request,
    user: KeycloakUser = Depends(require_own_credential),
) -> ManagedAgentInstanceSummary:
    """
    Update display_name, description, or tuning field values for one managed instance.

    Why this endpoint exists:
    - teams need to be able to customise an enrolled agent's display name,
      description, and per-instance field values without re-enrolling

    Policy — frozen snapshot:
    - field specs (ManagedAgentFieldSpec) are frozen at enrollment time and are
      never re-merged with the current template when the instance is edited
    - only field keys present in the instance's tuning.fields are considered;
      unknown keys are ignored for compatibility
    - known values are validated against the frozen field contract; invalid
      type/enum/range/pattern values return HTTP 422

    Returns 404 if the instance is not found for the given team.
    """
    team_id = await require_team_access(
        user,
        team_id,
        deps.team_dependencies,
        required_permissions=[TeamPermission.CAN_UPDATE_AGENTS],
    )
    try:
        result = await update_agent_instance(
            team_id=team_id,
            agent_instance_id=agent_instance_id,
            request=body,
            deps=deps,
            user=user,
            authorization=http_request.headers.get("Authorization"),
        )
    except EnrollmentError as exc:
        raise HTTPException(
            status_code=exc.http_status, detail=_coded_error_detail(exc)
        ) from exc
    if result is None:
        raise HTTPException(
            status_code=404,
            detail=f"Agent instance {agent_instance_id!r} not found for team {team_id!r}.",
        )
    return result


MAX_CAPABILITY_ASSET_BYTES = 64 * 1024 * 1024
MAX_CAPABILITY_REQUEST_BYTES = 64 * 1024 * 1024


async def _parse_capability_asset_uploads(
    asset_slots: list[str],
    asset_files: list[UploadFile],
) -> dict[str, list[CapabilityAssetFile]]:
    """
    Pair the parallel `asset_slots` / `asset_files` multipart arrays (#1903).

    Each slot entry is `{capability_id}:{slot_key}` and addresses the file at
    the same index. Reads are bounded before pod validation and immutable
    object storage for capabilities declaring preparation.
    """
    if len(asset_slots) != len(asset_files):
        raise HTTPException(
            status_code=422,
            detail=(
                "asset_slots and asset_files must have the same length "
                f"(got {len(asset_slots)} slots for {len(asset_files)} files)."
            ),
        )
    if len(asset_files) > 32:
        raise HTTPException(status_code=413, detail="Too many capability assets.")
    uploads: dict[str, list[CapabilityAssetFile]] = {}
    total_bytes = 0
    for slot_ref, upload in zip(asset_slots, asset_files):
        capability_id, separator, slot_key = slot_ref.partition(":")
        if not separator or not capability_id or not slot_key:
            raise HTTPException(
                status_code=422,
                detail=(
                    f"Invalid asset slot reference {slot_ref!r}; expected "
                    "'{capability_id}:{slot_key}'."
                ),
            )
        remaining = MAX_CAPABILITY_REQUEST_BYTES - total_bytes
        content = await upload.read(min(MAX_CAPABILITY_ASSET_BYTES, remaining) + 1)
        if len(content) > MAX_CAPABILITY_ASSET_BYTES:
            raise HTTPException(
                status_code=413, detail="Capability asset exceeds 64 MiB."
            )
        if len(content) > remaining:
            raise HTTPException(
                status_code=413, detail="Capability assets exceed 64 MiB in total."
            )
        total_bytes += len(content)
        uploads.setdefault(capability_id, []).append(
            CapabilityAssetFile(
                slot_key=slot_key,
                filename=upload.filename or slot_key,
                content=content,
                content_type=upload.content_type,
            )
        )
    return uploads


@router.post(
    "/teams/{team_id}/agent-instances/with-assets",
    response_model=ManagedAgentInstanceSummary,
    response_model_exclude_none=True,
    status_code=201,
    summary=(
        "Enroll a template as a managed agent instance with capability asset "
        "uploads (multipart)."
    ),
)
async def post_team_agent_instance_with_assets(
    team_id: Annotated[TeamId, Path()],
    deps: ProductDependencies,
    http_request: Request,
    request: Annotated[
        str, Form(description="CreateAgentInstanceRequest as a JSON object string")
    ],
    asset_slots: Annotated[
        list[str],
        Form(
            description=(
                "One '{capability_id}:{slot_key}' reference per uploaded file, "
                "aligned by index with asset_files."
            )
        ),
    ] = [],
    asset_files: Annotated[list[UploadFile], File()] = [],
    user: KeycloakUser = Depends(require_own_credential),
) -> ManagedAgentInstanceSummary:
    """
    Multipart companion of `POST /teams/{team_id}/agent-instances` (#1903,
    AGENT-CAPABILITY-RFC §3.4).

    Why this endpoint exists:
    - an asset-bearing capability needs its uploaded file during agent save.
      The pod validates its content; a declared preparation also stores an
      immutable original and a durable intention with the agent revision
    - the JSON route stays unchanged for every save that carries no upload
    """
    team_id = await require_team_access(
        user,
        team_id,
        deps.team_dependencies,
        required_permissions=[TeamPermission.CAN_UPDATE_AGENTS],
    )
    try:
        body = CreateAgentInstanceRequest.model_validate_json(request)
    except ValidationError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    uploads = await _parse_capability_asset_uploads(asset_slots, asset_files)
    try:
        return await enroll_agent_instance(
            user=user,
            team_id=team_id,
            request=body,
            deps=deps,
            authorization=http_request.headers.get("Authorization"),
            asset_uploads=uploads,
        )
    except EnrollmentError as exc:
        raise HTTPException(
            status_code=exc.http_status, detail=_coded_error_detail(exc)
        ) from exc


@router.patch(
    "/teams/{team_id}/agent-instances/{agent_instance_id}/with-assets",
    response_model=ManagedAgentInstanceSummary,
    response_model_exclude_none=True,
    summary=(
        "Update a managed agent instance with capability asset uploads (multipart)."
    ),
)
async def patch_team_agent_instance_with_assets(
    team_id: Annotated[TeamId, Path()],
    agent_instance_id: Annotated[str, Path(min_length=1)],
    deps: ProductDependencies,
    http_request: Request,
    request: Annotated[
        str, Form(description="UpdateAgentInstanceRequest as a JSON object string")
    ],
    asset_slots: Annotated[
        list[str],
        Form(
            description=(
                "One '{capability_id}:{slot_key}' reference per uploaded file, "
                "aligned by index with asset_files."
            )
        ),
    ] = [],
    asset_files: Annotated[list[UploadFile], File()] = [],
    user: KeycloakUser = Depends(require_own_credential),
) -> ManagedAgentInstanceSummary:
    """
    Multipart companion of `PATCH /teams/{team_id}/agent-instances/{id}` (#1903)
    — same relay semantics as the enroll variant; see it for the rationale.
    """
    team_id = await require_team_access(
        user,
        team_id,
        deps.team_dependencies,
        required_permissions=[TeamPermission.CAN_UPDATE_AGENTS],
    )
    try:
        body = UpdateAgentInstanceRequest.model_validate_json(request)
    except ValidationError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    uploads = await _parse_capability_asset_uploads(asset_slots, asset_files)
    try:
        result = await update_agent_instance(
            team_id=team_id,
            agent_instance_id=agent_instance_id,
            request=body,
            deps=deps,
            user=user,
            authorization=http_request.headers.get("Authorization"),
            asset_uploads=uploads,
        )
    except EnrollmentError as exc:
        raise HTTPException(
            status_code=exc.http_status, detail=_coded_error_detail(exc)
        ) from exc
    if result is None:
        raise HTTPException(
            status_code=404,
            detail=f"Agent instance {agent_instance_id!r} not found for team {team_id!r}.",
        )
    return result


@router.post(
    "/teams/{team_id}/agent-instances/{agent_instance_id}/readiness-check",
    response_model=ManagedAgentInstanceSummary,
    response_model_exclude_none=True,
    summary="Re-check a managed agent instance's capability readiness.",
)
async def post_team_agent_instance_readiness_check(
    team_id: Annotated[TeamId, Path()],
    agent_instance_id: Annotated[str, Path(min_length=1)],
    deps: ProductDependencies,
    http_request: Request,
    user: KeycloakUser = Depends(require_own_credential),
) -> ManagedAgentInstanceSummary:
    """
    Ask the instance's pod whether its capabilities finished preparing their
    saved configuration, and set or clear `capability_pending` accordingly.
    Polled by the agent form so the agent becomes available without a save.
    """
    team_id = await require_team_access(
        user,
        team_id,
        deps.team_dependencies,
        required_permissions=[TeamPermission.CAN_UPDATE_AGENTS],
    )
    result = await recheck_agent_instance_readiness(
        team_id=team_id,
        agent_instance_id=agent_instance_id,
        deps=deps,
        authorization=http_request.headers.get("Authorization"),
    )
    if result is None:
        raise HTTPException(
            status_code=404,
            detail=f"Agent instance {agent_instance_id!r} not found for team {team_id!r}.",
        )
    return result


@router.delete(
    "/teams/{team_id}/agent-instances/{agent_instance_id}",
    status_code=204,
    response_model=None,
    summary="Unenroll (delete) a managed agent instance for a team.",
)
async def delete_team_agent_instance(
    team_id: Annotated[TeamId, Path()],
    agent_instance_id: Annotated[str, Path(min_length=1)],
    deps: ProductDependencies,
    user: KeycloakUser = Depends(get_current_user),
) -> None:
    """
    Unenroll one managed agent instance for the given team.

    Why this endpoint exists:
    - Teams need to be able to remove agents they previously enrolled.

    Returns 404 if the instance is not found for the given team.
    """
    team_id = await require_team_access(
        user,
        team_id,
        deps.team_dependencies,
        required_permissions=[TeamPermission.CAN_UPDATE_AGENTS],
    )
    deleted = await unenroll_agent_instance(
        team_id=team_id,
        agent_instance_id=agent_instance_id,
        deps=deps,
        user=user,
    )
    if not deleted:
        raise HTTPException(
            status_code=404,
            detail=f"Agent instance {agent_instance_id!r} not found for team {team_id!r}.",
        )


async def _editable_agent_record(
    user: KeycloakUser,
    team_id: TeamId,
    agent_instance_id: str,
    deps: ProductServiceDependencies,
) -> AgentInstanceRecord:
    """The agent to copy, once the caller is checked as an editor of its team."""

    team_id = await require_team_access(
        user,
        team_id,
        deps.team_dependencies,
        required_permissions=[TeamPermission.CAN_UPDATE_AGENTS],
    )
    record = await deps.get_agent_instance_store().get_for_team(
        agent_instance_id, team_id
    )
    if record is None:
        raise HTTPException(
            status_code=404,
            detail=f"Agent instance {agent_instance_id!r} not found for team {team_id!r}.",
        )
    return record


@router.get(
    "/teams/{team_id}/agent-instances/{agent_instance_id}/copy-targets",
    response_model=AgentCopyTargetsResponse,
    summary="List where an agent can be copied, with each destination's readiness.",
)
async def get_agent_instance_copy_targets(
    team_id: Annotated[TeamId, Path()],
    agent_instance_id: Annotated[str, Path(min_length=1)],
    deps: ProductDependencies,
    user: KeycloakUser = Depends(get_current_user),
) -> AgentCopyTargetsResponse:
    """
    For the personal space and every team the caller edits: whether the agent
    template is enabled there, and which of the agent's capabilities are not.

    Advisory only: the copy re-checks everything.

    Example:
    - `GET /control-plane/v1/teams/bid-and-capture/agent-instances/abc/copy-targets`
    """
    record = await _editable_agent_record(user, team_id, agent_instance_id, deps)
    try:
        targets = await list_agent_copy_targets(user=user, record=record, deps=deps)
    except EnrollmentError as exc:
        raise HTTPException(
            status_code=exc.http_status, detail=_coded_error_detail(exc)
        ) from exc
    return AgentCopyTargetsResponse(targets=targets)


@router.post(
    "/teams/{team_id}/agent-instances/{agent_instance_id}/copy",
    response_model=AgentCopyResponse,
    response_model_exclude_none=True,
    summary="Copy an agent into one or more teams, or duplicate it in its own team.",
)
async def post_agent_instance_copy(
    team_id: Annotated[TeamId, Path()],
    agent_instance_id: Annotated[str, Path(min_length=1)],
    body: AgentCopyRequest,
    deps: ProductDependencies,
    http_request: Request,
    user: KeycloakUser = Depends(require_own_credential),
) -> AgentCopyResponse:
    """
    Copy one agent's configuration into every selected destination.

    The caller must edit agents in the source team and in each destination.
    Public settings travel; scope-private settings are reset when the team
    changes; configuration files are recreated in the destination. A
    capability the destination cannot use, or rejects, is left out and listed
    in `dropped_capabilities`. A failed destination never stops the others.

    Example:
    - `POST /control-plane/v1/teams/bid-and-capture/agent-instances/abc/copy`
      `{ "target_team_ids": ["personal", "proposals"] }`
    """
    record = await _editable_agent_record(user, team_id, agent_instance_id, deps)
    if body.display_name is not None and (
        len(body.target_team_ids) != 1
        or await require_team_access(
            user,
            TeamId(body.target_team_ids[0]),
            deps.team_dependencies,
            required_permissions=[TeamPermission.CAN_UPDATE_AGENTS],
        )
        != record.team_id
    ):
        raise HTTPException(
            status_code=422,
            detail="display_name is only allowed when duplicating into the source team.",
        )

    async def require_editor(target_team_id: TeamId) -> TeamId:
        return await require_team_access(
            user,
            target_team_id,
            deps.team_dependencies,
            required_permissions=[TeamPermission.CAN_UPDATE_AGENTS],
        )

    try:
        results = await copy_agent_instance(
            user=user,
            record=record,
            target_team_ids=body.target_team_ids,
            display_name=body.display_name,
            deps=deps,
            authorization=http_request.headers.get("Authorization"),
            require_editor=require_editor,
            locale=body.locale,
        )
    except EnrollmentError as exc:
        raise HTTPException(
            status_code=exc.http_status, detail=_coded_error_detail(exc)
        ) from exc
    return AgentCopyResponse(results=results)


@router.get(
    "/teams/{team_id}/prompts",
    response_model=list[PromptSummary],
    response_model_exclude_none=True,
    summary="List prompt-library records for one team.",
)
async def get_team_prompts(
    team_id: Annotated[TeamId, Path()],
    deps: ProductDependencies,
    user: KeycloakUser = Depends(get_current_user),
) -> list[PromptSummary]:
    """
    Return the team-scoped prompt library.

    Why this endpoint exists:
    - prompt management must be a first-class control-plane product surface,
      independent from managed-agent instance CRUD
    - every prompt is a real, editable team row (PROMPT-09) — new teams start
      with a starter kit seeded at creation, not a read-only platform catalog

    How to use it:
    - call with one team id after authentication

    Example:
    - `GET /control-plane/v1/teams/personal/prompts`
    """

    team_id = await require_team_access(
        user,
        team_id,
        deps.team_dependencies,
        required_permissions=[TeamPermission.CAN_USE_TEAM_AGENTS],
    )
    return await list_prompts(team_id, deps, user_id=user.uid)


@router.get(
    "/teams/{team_id}/prompt-commands",
    response_model=list[PromptCommandSummary],
    response_model_exclude_none=True,
    summary="List the invocable prompts of one team.",
)
async def get_team_prompt_commands(
    team_id: Annotated[TeamId, Path()],
    deps: ProductDependencies,
    user: KeycloakUser = Depends(get_current_user),
) -> list[PromptCommandSummary]:
    """
    Return every prompt of the team that carries a command.

    Why this endpoint exists:
    - the chat composer resolves a typed `/command` against the team's commands,
      and the prompt listing is capped: a command past that cap would be
      unresolvable, and silently, since an unmatched token is sent as text
    - a command menu needs neither the prompt text nor its counters, so this
      stays a small payload even uncapped

    How to use it:
    - call with one team id after authentication

    Example:
    - `GET /control-plane/v1/teams/personal/prompt-commands`
    """

    team_id = await require_team_access(
        user,
        team_id,
        deps.team_dependencies,
        required_permissions=[TeamPermission.CAN_USE_TEAM_AGENTS],
    )
    return await list_prompt_commands(team_id, deps)


@router.post(
    "/teams/{team_id}/prompts",
    response_model=PromptSummary,
    response_model_exclude_none=True,
    status_code=201,
    summary="Create one team-scoped prompt-library record.",
)
async def post_team_prompt(
    team_id: Annotated[TeamId, Path()],
    body: CreatePromptRequest,
    deps: ProductDependencies,
    user: KeycloakUser = Depends(get_current_user),
) -> PromptSummary:
    """
    Create one new prompt-library record for the given team.

    Why this endpoint exists:
    - prompt authoring and reuse should not require creating a managed agent
      instance first

    How to use it:
    - call with a team id plus `{ name, text, description? }`

    Example:
    - `POST /control-plane/v1/teams/personal/prompts`
    """

    team_id = await require_team_access(
        user,
        team_id,
        deps.team_dependencies,
        required_permissions=[TeamPermission.CAN_UPDATE_RESOURCES],
    )
    try:
        return await create_prompt(user=user, team_id=team_id, request=body, deps=deps)
    except PromptRequestError as exc:
        raise HTTPException(
            status_code=exc.http_status, detail=_coded_error_detail(exc)
        ) from exc


@router.get(
    "/teams/{team_id}/prompts/context",
    response_model=list[ContextPromptSummary],
    summary="List personal + team prompts for the chat context picker.",
)
async def get_context_prompts_early(
    team_id: Annotated[TeamId, Path()],
    deps: ProductDependencies,
    user: KeycloakUser = Depends(get_current_user),
) -> list[ContextPromptSummary]:
    """
    Return the calling user's personal prompts (personal space) or the team's
    prompts (team space) for the chat-context picker, ordered by session_count
    DESC (most-used first).

    Registered before ``/prompts/{prompt_id}`` so FastAPI does not swallow
    the literal segment ``context`` as a path parameter.

    Example:
    - ``GET /control-plane/v1/teams/bid-and-capture/prompts/context``
    """

    team_id = await require_team_access(
        user,
        team_id,
        deps.team_dependencies,
        required_permissions=[TeamPermission.CAN_USE_TEAM_AGENTS],
    )
    return await list_context_prompts(user, team_id, deps)


@router.get(
    "/teams/{team_id}/prompts/{prompt_id}",
    response_model=PromptDetail,
    response_model_exclude_none=True,
    summary="Get one team-scoped prompt-library record.",
)
async def get_team_prompt(
    team_id: Annotated[TeamId, Path()],
    prompt_id: Annotated[str, Path(min_length=1)],
    deps: ProductDependencies,
    user: KeycloakUser = Depends(get_current_user),
) -> PromptDetail:
    """
    Return the full prompt-library record for one saved prompt.

    Why this endpoint exists:
    - prompt text inspection belongs to the control-plane product surface, not
      to managed-agent runtime bindings

    How to use it:
    - call with one team id and prompt id after authentication

    Example:
    - `GET /control-plane/v1/teams/personal/prompts/1234`
    """

    team_id = await require_team_access(
        user,
        team_id,
        deps.team_dependencies,
        required_permissions=[TeamPermission.CAN_USE_TEAM_AGENTS],
    )
    result = await get_prompt(team_id, prompt_id, deps)
    if result is None:
        raise HTTPException(
            status_code=404,
            detail=f"Prompt {prompt_id!r} not found for team {team_id!r}.",
        )
    return result


@router.post(
    "/teams/{team_id}/prompts/{prompt_id}/use",
    response_class=Response,
    status_code=204,
    summary="Record one use of a prompt selected from any picker.",
)
async def post_record_prompt_use(
    team_id: Annotated[TeamId, Path()],
    prompt_id: Annotated[str, Path(min_length=1)],
    deps: ProductDependencies,
    user: KeycloakUser = Depends(get_current_user),
) -> Response:
    """
    Increment the session_count for one prompt.

    Why this endpoint exists:
    - prompts can be selected from the chat context picker or from the agent-form
      prompt picker; both paths should contribute to the usage counter
    - the chat context picker fires this implicitly through PATCH /sessions,
      but the agent-form picker needs an explicit call

    How to use it:
    - fire-and-forget after the user confirms a prompt selection in any picker

    AUTHZ-05 post-implementation review finding: this write (it increments a
    persistent counter) used to fall back to the default `CAN_READ`, which
    also admits `public` — any authenticated user who could merely view a
    public team, without being a member, could repeatedly call this to skew
    the "most-used" prompt ranking. Gated on `CAN_USE_TEAM_AGENTS` instead —
    the existing team_member-only (excludes `public`) capability already used
    for the sibling agent-template/agent-instance listing endpoints; prompt
    selection happens from the same chat/agent-form pickers this capability
    already gates, so no new capability is introduced for this one call site.

    Example:
    - ``POST /control-plane/v1/teams/personal/prompts/abc-123/use``
    """

    team_id = await require_team_access(
        user,
        team_id,
        deps.team_dependencies,
        required_permissions=[TeamPermission.CAN_USE_TEAM_AGENTS],
    )
    await record_prompt_use(prompt_id, team_id, user, deps)
    return Response(status_code=204)


@router.put(
    "/teams/{team_id}/prompts/{prompt_id}",
    response_model=PromptSummary,
    response_model_exclude_none=True,
    summary="Replace one team-scoped prompt-library record.",
)
async def put_team_prompt(
    team_id: Annotated[TeamId, Path()],
    prompt_id: Annotated[str, Path(min_length=1)],
    body: UpdatePromptRequest,
    deps: ProductDependencies,
    user: KeycloakUser = Depends(get_current_user),
) -> PromptSummary:
    """
    Replace one saved prompt-library record for the given team.

    Why this endpoint exists:
    - prompt management starts with one intentionally simple mutable-record
      model before any future versioning or publication layers

    How to use it:
    - call with the full replacement `{ name, text, description? }`

    Example:
    - `PUT /control-plane/v1/teams/personal/prompts/1234`
    """

    team_id = await require_team_access(
        user,
        team_id,
        deps.team_dependencies,
        required_permissions=[TeamPermission.CAN_UPDATE_RESOURCES],
    )
    try:
        result = await update_prompt(team_id, prompt_id, body, deps)
    except PromptRequestError as exc:
        raise HTTPException(
            status_code=exc.http_status, detail=_coded_error_detail(exc)
        ) from exc
    if result is None:
        raise HTTPException(
            status_code=404,
            detail=f"Prompt {prompt_id!r} not found for team {team_id!r}.",
        )
    return result


async def _set_team_prompt_favorite(
    team_id: TeamId,
    prompt_id: str,
    favorite: bool,
    deps: ProductDependencies,
    user: KeycloakUser,
) -> None:
    # Reading a prompt is enough to favorite it: read-only members can too.
    team_id = await require_team_access(
        user,
        team_id,
        deps.team_dependencies,
        required_permissions=[TeamPermission.CAN_USE_TEAM_AGENTS],
    )
    try:
        await set_prompt_favorite(user, team_id, prompt_id, favorite, deps)
    except PromptRequestError as exc:
        raise HTTPException(
            status_code=exc.http_status, detail=_coded_error_detail(exc)
        ) from exc


@router.put(
    "/teams/{team_id}/prompts/{prompt_id}/favorite",
    status_code=204,
    response_model=None,
    summary="Mark one of the team's prompts as a favorite of the caller.",
)
async def add_team_prompt_favorite(
    team_id: Annotated[TeamId, Path()],
    prompt_id: Annotated[str, Path(min_length=1)],
    deps: ProductDependencies,
    user: KeycloakUser = Depends(get_current_user),
) -> None:
    """Idempotent. `PUT /control-plane/v1/teams/personal/prompts/1234/favorite`"""

    await _set_team_prompt_favorite(team_id, prompt_id, True, deps, user)


@router.delete(
    "/teams/{team_id}/prompts/{prompt_id}/favorite",
    status_code=204,
    response_model=None,
    summary="Remove one of the team's prompts from the caller's favorites.",
)
async def remove_team_prompt_favorite(
    team_id: Annotated[TeamId, Path()],
    prompt_id: Annotated[str, Path(min_length=1)],
    deps: ProductDependencies,
    user: KeycloakUser = Depends(get_current_user),
) -> None:
    """Idempotent. `DELETE /control-plane/v1/teams/personal/prompts/1234/favorite`"""

    await _set_team_prompt_favorite(team_id, prompt_id, False, deps, user)


@router.delete(
    "/teams/{team_id}/prompts/{prompt_id}",
    status_code=204,
    response_model=None,
    summary="Delete one team-scoped prompt-library record.",
)
async def delete_team_prompt(
    team_id: Annotated[TeamId, Path()],
    prompt_id: Annotated[str, Path(min_length=1)],
    deps: ProductDependencies,
    user: KeycloakUser = Depends(get_current_user),
) -> None:
    """
    Delete one saved prompt-library record for the given team.

    Why this endpoint exists:
    - prompt cleanup is a normal product operation and should stay available
      without entering the agent-creation flow

    How to use it:
    - call with a team id and prompt id after authentication

    Example:
    - `DELETE /control-plane/v1/teams/personal/prompts/1234`
    """

    team_id = await require_team_access(
        user,
        team_id,
        deps.team_dependencies,
        required_permissions=[TeamPermission.CAN_UPDATE_RESOURCES],
    )
    deleted = await delete_prompt(team_id, prompt_id, deps)
    if not deleted:
        raise HTTPException(
            status_code=404,
            detail=f"Prompt {prompt_id!r} not found for team {team_id!r}.",
        )


@router.post(
    "/teams/{team_id}/prompts/{prompt_id}/promote",
    response_model=PromptSummary,
    status_code=201,
    summary="Copy one prompt by value to a target team.",
)
async def post_promote_prompt(
    team_id: Annotated[TeamId, Path()],
    prompt_id: Annotated[str, Path(min_length=1)],
    body: PromptPromoteRequest,
    deps: ProductDependencies,
    user: KeycloakUser = Depends(get_current_user),
) -> PromptSummary:
    """
    Promote one team-scoped prompt to another team by copying its text and metadata.

    The source prompt is never modified. The new copy starts at version 1,
    import_count 0, session_count 0, score null.

    Returns 409 if a prompt with the same name already exists in the target team —
    the caller must rename first.

    AUTHZ-05 post-implementation review finding (2026-07-11): promoting only
    checked `CAN_UPDATE_RESOURCES` on the source team. The target team was never
    resolved or permission-checked, so any team_editor could copy a prompt's
    text into an arbitrary team_id — including teams they hold no relation to —
    as long as the name didn't collide there. Resolving the target team here,
    under the same `CAN_UPDATE_RESOURCES` requirement as the source, closes that
    cross-team write and also turns an unknown target into a 404 instead of a
    silent orphan row.

    Example:
    - ``POST /control-plane/v1/teams/personal/prompts/abc-123/promote``
      ``{ "target_team_id": "bid-and-capture" }``
    """

    team_id = await require_team_access(
        user,
        team_id,
        deps.team_dependencies,
        required_permissions=[TeamPermission.CAN_UPDATE_RESOURCES],
    )
    await require_team_access(
        user,
        TeamId(body.target_team_id),
        deps.team_dependencies,
        required_permissions=[TeamPermission.CAN_UPDATE_RESOURCES],
    )
    try:
        return await promote_prompt(user, team_id, prompt_id, body, deps)
    except PromptRequestError as exc:
        raise HTTPException(
            status_code=exc.http_status, detail=_coded_error_detail(exc)
        ) from exc


@router.post(
    "/teams/{team_id}/prompts/{prompt_id}/publish",
    response_model=PromptSummary,
    response_model_exclude_none=True,
    summary="Publish one team prompt to the global marketplace.",
)
async def post_publish_prompt(
    team_id: Annotated[TeamId, Path()],
    prompt_id: Annotated[str, Path(min_length=1)],
    deps: ProductDependencies,
    user: KeycloakUser = Depends(get_current_user),
) -> PromptSummary:
    """
    Publish one team prompt to the "Prompts de la communauté" marketplace.

    Publishing is a live visibility flag on the team's own row (PROMPT-06): the
    marketplace shows this same record, so edits and the shared usage counter
    propagate immediately. Only team editors of the author team may publish, and
    only real team prompts are publishable (personal-space prompts stay private,
    rejected with 400).

    Example:
    - ``POST /control-plane/v1/teams/bid-and-capture/prompts/abc-123/publish``
    """

    team_id = await require_team_access(
        user,
        team_id,
        deps.team_dependencies,
        required_permissions=[TeamPermission.CAN_UPDATE_RESOURCES],
    )
    try:
        result = await set_prompt_published(team_id, prompt_id, True, deps)
    except PromptRequestError as exc:
        raise HTTPException(
            status_code=exc.http_status, detail=_coded_error_detail(exc)
        ) from exc
    if result is None:
        raise HTTPException(
            status_code=404,
            detail=f"Prompt {prompt_id!r} not found for team {team_id!r}.",
        )
    return result


@router.post(
    "/teams/{team_id}/prompts/{prompt_id}/unpublish",
    response_model=PromptSummary,
    response_model_exclude_none=True,
    summary="Remove one team prompt from the global marketplace.",
)
async def post_unpublish_prompt(
    team_id: Annotated[TeamId, Path()],
    prompt_id: Annotated[str, Path(min_length=1)],
    deps: ProductDependencies,
    user: KeycloakUser = Depends(get_current_user),
) -> PromptSummary:
    """
    Withdraw one team prompt from the marketplace.

    Only team editors of the author team may unpublish. After this call the
    prompt is no longer discoverable, usable, or importable by other users; the
    team keeps its own private copy unchanged.

    Example:
    - ``POST /control-plane/v1/teams/bid-and-capture/prompts/abc-123/unpublish``
    """

    team_id = await require_team_access(
        user,
        team_id,
        deps.team_dependencies,
        required_permissions=[TeamPermission.CAN_UPDATE_RESOURCES],
    )
    try:
        result = await set_prompt_published(team_id, prompt_id, False, deps)
    except PromptRequestError as exc:
        raise HTTPException(
            status_code=exc.http_status, detail=_coded_error_detail(exc)
        ) from exc
    if result is None:
        raise HTTPException(
            status_code=404,
            detail=f"Prompt {prompt_id!r} not found for team {team_id!r}.",
        )
    return result


@router.patch(
    "/teams/{team_id}/prompts/{prompt_id}",
    response_model=PromptSummary,
    summary="Update the quality score of one team-scoped prompt.",
)
async def patch_team_prompt(
    team_id: Annotated[TeamId, Path()],
    prompt_id: Annotated[str, Path(min_length=1)],
    body: PromptScoreUpdateRequest,
    deps: ProductDependencies,
    user: KeycloakUser = Depends(get_current_user),
) -> PromptSummary:
    """
    Set the explicit quality score (0.0–5.0) for one team-scoped prompt.

    Score is admin-settable. It will also be writable by the evaluation track (O1)
    once that harness is live. A null score is displayed as "-" in the UI.

    Example:
    - ``PATCH /control-plane/v1/teams/bid-and-capture/prompts/abc-123``
      ``{ "score": 4.5 }``
    """

    team_id = await require_team_access(
        user,
        team_id,
        deps.team_dependencies,
        required_permissions=[TeamPermission.CAN_UPDATE_RESOURCES],
    )
    result = await update_prompt_score(team_id, prompt_id, body, deps)
    if result is None:
        raise HTTPException(
            status_code=404,
            detail=f"Prompt {prompt_id!r} not found for team {team_id!r}.",
        )
    return result


# ---------------------------------------------------------------------------
# Prompts marketplace (PROMPT-06) — cross-team discovery / use / import
# ---------------------------------------------------------------------------


@router.get(
    "/marketplace/prompts",
    response_model=list[MarketplacePromptSummary],
    response_model_exclude_none=True,
    summary="List every published prompt in the global marketplace.",
)
async def get_marketplace_prompts(
    deps: ProductDependencies,
    user: KeycloakUser = Depends(get_current_user),
    limit: int = Query(default=500, ge=1, le=500),
) -> list[MarketplacePromptSummary]:
    """
    Return all published prompts ("Prompts de la communauté"), most-used first.

    Not team-scoped: any authenticated user may browse the community marketplace
    regardless of team membership. Each entry carries the author team's display
    name, used as the card label and the team filter chip.

    Example:
    - ``GET /control-plane/v1/marketplace/prompts``
    """

    return await list_marketplace_prompts(deps, limit=limit)


@router.get(
    "/marketplace/prompts/{prompt_id}",
    response_model=MarketplacePromptDetail,
    response_model_exclude_none=True,
    summary="Get one published marketplace prompt, with its full text.",
)
async def get_marketplace_prompt_detail(
    prompt_id: Annotated[str, Path(min_length=1)],
    deps: ProductDependencies,
    user: KeycloakUser = Depends(get_current_user),
) -> MarketplacePromptDetail:
    """
    Return one published prompt's full text (the listing carries only previews).

    Fetched on demand when a marketplace card is opened, so the "copy to
    clipboard" action has the full text. Any authenticated user may read it,
    gated only on the prompt being published; an unpublished/unknown id is 404.

    Example:
    - ``GET /control-plane/v1/marketplace/prompts/abc-123``
    """

    detail = await get_marketplace_prompt(prompt_id, deps)
    if detail is None:
        raise HTTPException(
            status_code=404,
            detail=f"Published prompt {prompt_id!r} not found in the marketplace.",
        )
    return detail


@router.post(
    "/marketplace/prompts/{prompt_id}/use",
    response_class=Response,
    status_code=204,
    summary="Record one use of a published marketplace prompt.",
)
async def post_marketplace_prompt_use(
    prompt_id: Annotated[str, Path(min_length=1)],
    deps: ProductDependencies,
    user: KeycloakUser = Depends(get_current_user),
) -> Response:
    """
    Increment the shared usage counter when a user copies a marketplace prompt.

    The counter reflects total, global usage across the whole application, so
    any authenticated user's copy counts — team membership is not required.
    Only published prompts are counted; an unpublished/unknown id is 404.

    Example:
    - ``POST /control-plane/v1/marketplace/prompts/abc-123/use``
    """

    recorded = await record_marketplace_prompt_use(prompt_id, deps)
    if not recorded:
        raise HTTPException(
            status_code=404,
            detail=f"Published prompt {prompt_id!r} not found in the marketplace.",
        )
    return Response(status_code=204)


@router.post(
    "/marketplace/prompts/{prompt_id}/import",
    response_model=MarketplaceImportResponse,
    summary="Import a published prompt into one or more teams.",
)
async def post_marketplace_prompt_import(
    prompt_id: Annotated[str, Path(min_length=1)],
    body: MarketplaceImportRequest,
    deps: ProductDependencies,
    user: KeycloakUser = Depends(get_current_user),
) -> MarketplaceImportResponse:
    """
    Copy one published prompt (by value) into every selected target space.

    Each target is authorized independently: the caller must be an editor of
    the target space (personal space or a team where they hold `team_editor`).
    A target the caller cannot edit, or an unknown team, yields a per-target
    error rather than failing the whole request. Each successful copy is a fresh
    instance with a reset counter and a ``_imported-N`` name.

    Example:
    - ``POST /control-plane/v1/marketplace/prompts/abc-123/import``
      ``{ "target_team_ids": ["personal", "bid-and-capture"] }``
    """

    async def import_into(raw_team_id: str) -> MarketplaceImportResult:
        try:
            target_team_id = await require_team_access(
                user,
                TeamId(raw_team_id),
                deps.team_dependencies,
                required_permissions=[TeamPermission.CAN_UPDATE_RESOURCES],
            )
        except HTTPException as exc:
            return MarketplaceImportResult(team_id=raw_team_id, error=str(exc.detail))
        try:
            summary = await import_published_prompt_into_team(
                user, prompt_id, target_team_id, deps
            )
            return MarketplaceImportResult(team_id=str(target_team_id), prompt=summary)
        except PromptRequestError as exc:
            return MarketplaceImportResult(
                team_id=str(target_team_id), error=str(exc), error_code=exc.code
            )

    # Dedupe (preserving order) so two imports into the same team can't race on
    # the `_imported-N` suffix; distinct targets have no ordering dependency, so
    # run them concurrently.
    unique_team_ids = list(dict.fromkeys(body.target_team_ids))
    results = await asyncio.gather(
        *(import_into(raw_team_id) for raw_team_id in unique_team_ids)
    )
    return MarketplaceImportResponse(results=list(results))


@router.get(
    "/teams/{team_id}/prompt-categories",
    response_model=list[PromptCategorySummary],
    summary="List one team's prompt categories.",
)
async def get_team_prompt_categories(
    team_id: Annotated[TeamId, Path()],
    deps: ProductDependencies,
    user: KeycloakUser = Depends(get_current_user),
) -> list[PromptCategorySummary]:
    """
    List one team's prompt categories, alphabetically.

    Why this endpoint exists (PROMPT-09):
    - categories are team-owned content, not a platform-wide taxonomy — every
      team manages its own set, starting from a starter kit seeded at creation

    Example:
    - `GET /control-plane/v1/teams/bid-and-capture/prompt-categories`
    """

    team_id = await require_team_access(
        user,
        team_id,
        deps.team_dependencies,
        required_permissions=[TeamPermission.CAN_USE_TEAM_AGENTS],
    )
    return await list_prompt_categories(team_id, deps)


@router.post(
    "/teams/{team_id}/prompt-categories",
    response_model=PromptCategorySummary,
    status_code=201,
    summary="Create one team-scoped prompt category.",
)
async def post_team_prompt_category(
    team_id: Annotated[TeamId, Path()],
    body: CreatePromptCategoryRequest,
    deps: ProductDependencies,
    user: KeycloakUser = Depends(get_current_user),
) -> PromptCategorySummary:
    """
    Create one new prompt category for the given team.

    Example:
    - `POST /control-plane/v1/teams/bid-and-capture/prompt-categories`
      `{ "name": "Support client" }`
    """

    team_id = await require_team_access(
        user,
        team_id,
        deps.team_dependencies,
        required_permissions=[TeamPermission.CAN_UPDATE_RESOURCES],
    )
    try:
        return await create_prompt_category(team_id, body, deps)
    except PromptRequestError as exc:
        raise HTTPException(
            status_code=exc.http_status, detail=_coded_error_detail(exc)
        ) from exc


@router.put(
    "/teams/{team_id}/prompt-categories/{category_id}",
    response_model=PromptCategorySummary,
    summary="Rename one team-scoped prompt category.",
)
async def put_team_prompt_category(
    team_id: Annotated[TeamId, Path()],
    category_id: Annotated[str, Path(min_length=1)],
    body: UpdatePromptCategoryRequest,
    deps: ProductDependencies,
    user: KeycloakUser = Depends(get_current_user),
) -> PromptCategorySummary:
    """
    Rename one saved prompt category for the given team.

    Example:
    - `PUT /control-plane/v1/teams/bid-and-capture/prompt-categories/abc-123`
      `{ "name": "Relation client" }`
    """

    team_id = await require_team_access(
        user,
        team_id,
        deps.team_dependencies,
        required_permissions=[TeamPermission.CAN_UPDATE_RESOURCES],
    )
    try:
        result = await update_prompt_category(team_id, category_id, body, deps)
    except PromptRequestError as exc:
        raise HTTPException(
            status_code=exc.http_status, detail=_coded_error_detail(exc)
        ) from exc
    if result is None:
        raise HTTPException(
            status_code=404,
            detail=f"Category {category_id!r} not found for team {team_id!r}.",
        )
    return result


@router.delete(
    "/teams/{team_id}/prompt-categories/{category_id}",
    status_code=204,
    response_model=None,
    summary="Delete one team-scoped prompt category.",
)
async def delete_team_prompt_category(
    team_id: Annotated[TeamId, Path()],
    category_id: Annotated[str, Path(min_length=1)],
    deps: ProductDependencies,
    user: KeycloakUser = Depends(get_current_user),
) -> None:
    """
    Delete one saved prompt category for the given team.

    Returns 409 when at least one prompt in the team still references this
    category — the caller must reassign or delete those prompts first.

    Example:
    - `DELETE /control-plane/v1/teams/bid-and-capture/prompt-categories/abc-123`
    """

    team_id = await require_team_access(
        user,
        team_id,
        deps.team_dependencies,
        required_permissions=[TeamPermission.CAN_UPDATE_RESOURCES],
    )
    try:
        deleted = await delete_prompt_category(team_id, category_id, deps)
    except PromptRequestError as exc:
        raise HTTPException(
            status_code=exc.http_status, detail=_coded_error_detail(exc)
        ) from exc
    if not deleted:
        raise HTTPException(
            status_code=404,
            detail=f"Category {category_id!r} not found for team {team_id!r}.",
        )


@router.get(
    "/teams/{team_id}/agent-instances/{agent_instance_id}/runtime",
    response_model=ManagedAgentRuntimeBinding,
    response_model_exclude_none=True,
    summary="Resolve one managed agent instance into its runtime binding (team-scoped).",
)
async def get_team_agent_instance_runtime(
    team_id: Annotated[TeamId, Path()],
    agent_instance_id: Annotated[str, Path(min_length=1)],
    request: Request,
    deps: ProductDependencies,
    user: KeycloakUser | AssertedUser = Depends(get_current_user),
) -> ManagedAgentRuntimeBinding:
    """
    Resolve one managed agent instance's runtime binding, scoped to one team.

    Why this endpoint exists (RUNTIME-07 rev. 2):
    - The runtime pod calls this at execution time to turn an `agent_instance_id`
      into its template + tuning. It is the team-scoped, ReBAC-gated replacement
      for the admin-only resolution path (finding F2): a plain team member with
      `CAN_READ` resolves their own team's instance, and resolution is restricted
      to the team via `store.get_for_team`, so no cross-tenant reach remains.
    - It returns config only (logical ids + tuning) — never a secret or a signed
      capability. End-user authorization is enforced independently at the pod
      (Keycloak JWT + OpenFGA); this endpoint adds team ReBAC as defense in depth.

    How to use it:
    - `GET /control-plane/v1/teams/{team_id}/agent-instances/{id}/runtime`

    TURN-01 correlation: the pod sends `X-Request-Id` on this call and times its
    own resolution as `runtime.stage_latency_ms{runtime_stage=runtime_binding}`
    with the same id as `trace.trace_id` — this handler mirrors that id on its
    own `runtime_binding_internal` stage so the two can be joined without
    relying on timestamp coincidence.
    """
    request_id = request.headers.get("X-Request-Id")
    async with runtime_stage_timer(
        deps.get_kpi_writer(), "runtime_binding_internal", trace_id=request_id
    ):
        team_id = await require_team_access(
            user,
            team_id,
            deps.team_dependencies,
            required_permissions=[TeamPermission.CAN_READ],
        )
        raw_session = request.headers.get(SESSION_BINDING_HEADER, "")
        owner_session = unquote(raw_session) if len(raw_session) <= 3060 else ""
        raw_trace_session = request.headers.get(TRACE_BINDING_SESSION_HEADER, "")
        trace_session = (
            unquote(raw_trace_session) if len(raw_trace_session) <= 3060 else ""
        )
        if trace_session and len(trace_session) <= 255:
            trace_runtimes = _trace_binding_runtimes(
                request,
                deps,
                user,
                agent_instance_id,
                allow_workload_proof=owner_session == trace_session,
            )
        else:
            trace_runtimes = frozenset()
        scope: _RuntimeBindingScope = {}
        if trace_runtimes:
            scope["trace_scope"] = (trace_session, trace_runtimes)
        if owner_session and len(owner_session) <= 255:
            scope["owner_session"] = (user.uid, owner_session)
        try:
            binding = await get_runtime_binding_for_team(
                agent_instance_id, team_id, deps, **scope
            )
        except ExecutionPreparationError as exc:
            raise HTTPException(exc.http_status, str(exc)) from exc
    if binding is None:
        raise HTTPException(status_code=404, detail="Unknown agent instance.")
    if not binding.enabled:
        raise HTTPException(
            status_code=409, detail="Managed agent instance is disabled."
        )
    if getattr(binding, "preparation_blocked", False):
        raise HTTPException(
            status_code=409,
            detail="Managed agent instance is waiting for capability preparation.",
        )
    if (
        binding.disabled_platform_skills
        and request.headers.get("X-Fred-Skill-Policy") != "1"
    ):
        raise HTTPException(
            status_code=409,
            detail="Runtime must support platform skill policy before executing this turn.",
        )
    return binding


def _trace_binding_runtimes(
    request: Request,
    deps: ProductServiceDependencies,
    user: KeycloakUser | AssertedUser,
    agent_instance_id: str,
    *,
    allow_workload_proof: bool,
) -> frozenset[str]:
    config = deps.configuration
    client_id = user.client_id
    if isinstance(user, AssertedUser):
        if user.agent_id != agent_instance_id:
            return frozenset()
    elif not (
        (config.security.m2m.enabled and is_service_agent(user))
        or (
            config.conversation_trace_local_development
            and user.client_id == LOCAL_DEV_CLIENT_ID
            and is_local_trace_request(
                request.client.host if request.client is not None else None,
                request.url.hostname,
            )
        )
    ):
        if not allow_workload_proof or not config.security.m2m.enabled:
            return frozenset()
        proof = request.headers.get(TRACE_BINDING_WORKLOAD_HEADER, "")
        if not proof or len(proof) > 8192:
            return frozenset()
        scheme, _, token = proof.partition(" ")
        if scheme.lower() != "bearer" or not token:
            return frozenset()
        try:
            workload = decode_jwt(token, cached_jwks_only=True)
        except (HTTPException, TypeError, ValueError):
            return frozenset()
        if not is_service_agent(workload):
            return frozenset()
        client_id = workload.client_id
    return frozenset(
        source.runtime_id
        for source in config.platform.runtime_catalog_sources
        if source.enabled
        and client_id is not None
        and source.preparation_client_id == client_id
    )


@router.post(
    "/teams/{team_id}/sessions",
    response_model=SessionListItem,
    response_model_exclude_none=True,
    status_code=201,
    summary="Register session metadata in control-plane at session creation time.",
)
async def post_team_session(
    team_id: Annotated[TeamId, Path()],
    body: CreateSessionRequest,
    deps: ProductDependencies,
    user: KeycloakUser = Depends(get_current_user),
) -> SessionListItem:
    """
    Create a control-plane session metadata record for a new conversation.

    Called by the frontend after generating a session_id (before or just after
    the first SSE turn). Does not affect runtime execution or history.

    Returns 409 if the session_id already exists, or 404 if its agent is gone.
    """
    team_id = await require_team_access(user, team_id, deps.team_dependencies)
    try:
        return await create_session(
            user=user,
            team_id=team_id,
            request=body,
            deps=deps,
        )
    except SessionAlreadyExistsError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except SessionAgentUnavailableError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.get(
    "/teams/{team_id}/sessions",
    response_model=list[SessionListItem],
    response_model_exclude_none=True,
    summary="List session metadata for one team (sidebar use).",
)
async def get_team_sessions(
    team_id: Annotated[TeamId, Path()],
    deps: ProductDependencies,
    user: KeycloakUser = Depends(get_current_user),
) -> list[SessionListItem]:
    """
    Return the most recent control-plane session metadata for one team.

    Why this endpoint exists:
    - the sidebar needs a lightweight team-scoped session list without loading
      runtime-owned message history

    How to use it:
    - call with one team id after authentication

    Example:
    - `GET /control-plane/v1/teams/personal/sessions`
    """
    team_id = await require_team_access(
        user,
        team_id,
        deps.team_dependencies,
        required_permissions=[TeamPermission.CAN_READ_CONVERSATIONS],
    )
    return await list_sessions(team_id, user_id=user.uid, deps=deps)


@router.post(
    "/teams/{team_id}/conversation-search",
    operation_id="search_conversations",
    summary="Search the caller's visible conversation messages in one space.",
)
async def post_team_conversation_search(
    team_id: Annotated[TeamId, Path()],
    search: ConversationSearchRequest,
    deps: ProductDependencies,
    request: Request,
    response: Response,
    container: Annotated[ControlPlaneContainer, Depends(get_application_container)],
    user: KeycloakUser = Depends(require_own_credential),
) -> ConversationSearchResponse:
    team_id = await require_team_access(
        user, team_id, deps.team_dependencies, [TeamPermission.CAN_READ_CONVERSATIONS]
    )
    response.headers["Cache-Control"] = "no-store"
    progress: ConversationSearchResponse | None = None

    def record_progress(page: ConversationSearchResponse) -> None:
        nonlocal progress
        progress = page

    try:
        return await container.conversation_search_work.run(
            partial(
                search_conversations,
                team_id=team_id,
                user_id=user.uid,
                authorization=request.headers.get("Authorization"),
                request=search,
                deps=deps,
                is_disconnected=request.is_disconnected
                if search.limit is not None
                else None,
                on_progress=record_progress if search.limit is not None else None,
            ),
            timeout=SEARCH_TIMEOUT_SECONDS,
            queue_timeout=0.25,
        )
    except TimeoutError as exc:
        # A canceled SQL operation can still be releasing its connection at
        # the outer deadline. Return the last completed group progress.
        if progress is not None:
            return progress.model_copy(update={"timed_out": True})
        raise HTTPException(503, "conversation_search_unavailable") from exc


@router.post(
    "/internal/teams/{team_id}/searchable-conversations", include_in_schema=False
)
async def post_searchable_conversations(
    team_id: Annotated[TeamId, Path()],
    session_ids: SearchSessionIds,
    deps: ProductDependencies,
    user: KeycloakUser = Depends(require_own_credential),
) -> list[str]:
    """Authorize a bounded batch of runtime search candidates against current product state."""
    team_id = await require_team_access(
        user, team_id, deps.team_dependencies, [TeamPermission.CAN_READ_CONVERSATIONS]
    )
    return await deps.get_session_metadata_store().searchable_conversation_ids(
        team_id, user.uid, session_ids
    )


@router.get(
    "/me/home-agents",
    response_model=HomeAgentsResponse,
    summary="Accessible home agents, recent conversation activity first.",
)
async def get_my_home_agents(
    deps: ProductDependencies,
    user: KeycloakUser = Depends(get_current_user),
    limit: Annotated[int, Query(ge=1, le=20)] = 5,
) -> HomeAgentsResponse:
    """List launchers using current permissions, without querying runtime pods."""
    return await list_home_agents(user, deps, limit=limit)


@router.get(
    "/me/home",
    response_model=HomeShowcaseResponse,
    summary="Home page mode and the featured agents the user can chat with.",
)
async def get_my_home(
    deps: ProductDependencies,
    user: KeycloakUser = Depends(get_current_user),
) -> HomeShowcaseResponse:
    return await get_home_showcase(user, deps)


@router.get(
    "/me/inactive-sessions",
    response_model=InactiveSessionsResponse,
    response_model_exclude_none=True,
    summary="List the caller's inactive conversations across every space (home cleanup tool).",
)
async def get_my_inactive_sessions(
    deps: ProductDependencies,
    inactive_days: Annotated[int, Query(ge=1, le=365)] = 5,
    user: KeycloakUser = Depends(get_current_user),
) -> InactiveSessionsResponse:
    """Every conversation the caller owns that has had no activity for more than
    `inactive_days`, across their personal space and each team they belong to.

    Not period-scoped — a cleanup tool surfaces every stale conversation however
    old. Self-scoped: only the caller's own sessions are returned (the service
    filters by `user_id`), so no per-team permission gate is needed here.
    """
    return await list_inactive_sessions(user, deps, inactive_days=inactive_days)


@router.post("/internal/sessions/owner-hidden", include_in_schema=False)
async def get_owner_hidden_sessions(
    session_ids: Annotated[
        list[str], Body(min_length=1, max_length=OWNER_VISIBILITY_BATCH)
    ],
    deps: ProductDependencies,
    user: KeycloakUser | AssertedUser = Depends(get_current_user),
    erasing_only: bool = False,
    runtime_id: str | None = None,
) -> list[str]:
    """Find the authenticated owner's conversations hidden by product lifecycle."""
    store = deps.get_session_metadata_store()
    if erasing_only:
        if not runtime_id:
            return []
        return await store.owner_hidden_sessions(
            runtime_id, user.uid, session_ids, erasing_only=True
        )
    return await store.owner_hidden_sessions(None, user.uid, session_ids)


@router.get(
    "/internal/sessions/{session_id}/fork-erasure",
    include_in_schema=False,
    status_code=204,
)
async def authorize_fork_erasure(
    session_id: Annotated[str, Path(min_length=1, max_length=255)],
    runtime_id: Annotated[str, Query(min_length=1, max_length=255)],
    deps: ProductDependencies,
    request: Request,
    caller: KeycloakUser = Depends(require_own_credential_or_service),
) -> Response:
    if not await deps.fork_workload.accepts(request, caller):
        raise HTTPException(403, "fork_service_required")
    session = await deps.get_session_metadata_store().get(session_id)
    if (
        session is None
        or session.fork is None
        or not session.trace_erasing
        or session.source_runtime_id != runtime_id
    ):
        raise HTTPException(404, "fork_erasure_unavailable")
    return Response(status_code=204)


@router.post(
    "/me/sessions/bulk-delete",
    response_model=BulkDeleteSessionsResponse,
    summary="Delete several of the caller's conversations at once (home cleanup tool).",
)
async def post_bulk_delete_my_sessions(
    body: BulkDeleteSessionsRequest,
    request: Request,
    deps: ProductDependencies,
    user: KeycloakUser = Depends(require_own_credential),
) -> BulkDeleteSessionsResponse:
    """Delete a batch of the caller's conversations across their spaces. Reuses
    the governed single-session delete per item, so each follows the same
    deferred-erase lifecycle; ownership is enforced per session, so a foreign or
    already-gone session lands in `failed` rather than aborting the batch.
    """
    return await bulk_delete_sessions(
        user,
        body.sessions,
        authorization=request.headers.get("Authorization", ""),
        deps=deps,
    )


@router.get(
    "/teams/{team_id}/sessions/{session_id}",
    response_model=SessionDetails,
    response_model_exclude_none=True,
    summary="Fetch metadata for one team-scoped session.",
)
async def get_team_session(
    team_id: Annotated[TeamId, Path()],
    session_id: Annotated[str, Path(min_length=1)],
    deps: ProductDependencies,
    user: KeycloakUser = Depends(get_current_user),
) -> SessionDetails:
    """
    Return control-plane metadata for one session by ID, scoped to a team.

    Why this endpoint exists:
    - the chat header needs the session title without loading the full session list

    Returns 404 when the session does not exist for the given team.
    """
    team_id = await require_team_access(user, team_id, deps.team_dependencies)
    item = await get_session(
        team_id=team_id, session_id=session_id, user_id=user.uid, deps=deps
    )
    if item is None:
        raise HTTPException(
            status_code=404,
            detail=f"Session {session_id!r} not found for team {team_id!r}.",
        )
    return item


def _fork_dependencies(
    request: Request, deps: ProductDependencies
) -> ProductServiceDependencies:
    # The ASGI server may bind a wider address than the configured app host.
    if deps.fork_workload.loopback_only and not is_local_trace_request(
        request.client.host if request.client else None, request.url.hostname
    ):
        raise HTTPException(403, "local_fork_requires_loopback")
    return deps


ForkDependencies = Annotated[ProductServiceDependencies, Depends(_fork_dependencies)]


@router.get(
    "/teams/{team_id}/sessions/{session_id}/fork-anchors",
    operation_id="list_conversation_fork_anchors",
)
async def get_conversation_fork_anchors(
    team_id: Annotated[TeamId, Path()],
    session_id: Annotated[str, Path(min_length=1, max_length=255)],
    deps: ForkDependencies,
    user: KeycloakUser = Depends(require_own_credential),
) -> list[str]:
    """List eligible completed exchange IDs without exposing checkpoints."""
    team_id = await require_team_access(
        user,
        team_id,
        deps.team_dependencies,
        required_permissions=[
            TeamPermission.CAN_READ_CONVERSATIONS,
            TeamPermission.CAN_USE_TEAM_AGENTS,
        ],
    )
    return await list_conversation_fork_anchors(
        deps=deps, user_id=user.uid, team_id=team_id, source_session_id=session_id
    )


@router.post(
    "/teams/{team_id}/sessions/{session_id}/fork",
    response_model=SessionListItem,
    response_model_exclude_none=True,
    status_code=202,
    operation_id="create_conversation_fork",
)
async def post_conversation_fork(
    team_id: Annotated[TeamId, Path()],
    session_id: Annotated[str, Path(min_length=1, max_length=255)],
    body: CreateConversationForkRequest,
    deps: ForkDependencies,
    background_tasks: BackgroundTasks,
    user: KeycloakUser = Depends(require_own_credential),
) -> SessionListItem:
    """Reserve a branch and return immediately while it is being prepared."""
    team_id = await require_team_access(
        user,
        team_id,
        deps.team_dependencies,
        required_permissions=[
            TeamPermission.CAN_READ_CONVERSATIONS,
            TeamPermission.CAN_USE_TEAM_AGENTS,
        ],
    )
    record = await reserve_conversation_fork(
        deps=deps,
        user_id=user.uid,
        team_id=team_id,
        source_session_id=session_id,
        request=body,
    )
    schedule_fork(background_tasks, deps, record)
    return SessionListItem.model_validate(record, from_attributes=True)


@router.post(
    "/teams/{team_id}/sessions/{session_id}/fork/retry",
    response_model=SessionListItem,
    response_model_exclude_none=True,
    status_code=202,
    operation_id="retry_conversation_fork",
)
async def post_retry_conversation_fork(
    team_id: Annotated[TeamId, Path()],
    session_id: Annotated[str, Path(min_length=1, max_length=255)],
    deps: ForkDependencies,
    background_tasks: BackgroundTasks,
    user: KeycloakUser = Depends(require_own_credential),
) -> SessionListItem:
    """Restart preparation of a failed branch with the same identity."""
    team_id = await require_team_access(
        user,
        team_id,
        deps.team_dependencies,
        required_permissions=[
            TeamPermission.CAN_READ_CONVERSATIONS,
            TeamPermission.CAN_USE_TEAM_AGENTS,
        ],
    )
    record = await retry_conversation_fork(
        deps=deps, team_id=team_id, user_id=user.uid, session_id=session_id
    )
    schedule_fork(background_tasks, deps, record)
    return SessionListItem.model_validate(record, from_attributes=True)


@router.patch(
    "/teams/{team_id}/sessions/{session_id}",
    response_model=SessionListItem,
    response_model_exclude_none=True,
    summary="Refresh session metadata after a managed turn.",
)
async def patch_team_session(
    team_id: Annotated[TeamId, Path()],
    session_id: Annotated[str, Path(min_length=1)],
    body: UpdateSessionRequest,
    deps: ProductDependencies,
    user: KeycloakUser = Depends(get_current_user),
) -> SessionListItem:
    """
    Update control-plane-owned metadata for one team-scoped session.

    Why this endpoint exists:
    - The sidebar is sorted from control-plane session metadata, but runtime
      remains the owner of message history and the hot execution path.

    How to use it:
    - after a managed turn completes, PATCH `{ "updated_at": "<ISO datetime>" }`
      for the active team/session.

    Returns 404 if the session does not exist for the given team.
    """
    team_id = await require_team_access(user, team_id, deps.team_dependencies)
    updated = await update_session_activity(
        team_id=team_id,
        session_id=session_id,
        request=body,
        deps=deps,
        user=user,
    )
    if updated is None:
        raise HTTPException(
            status_code=404,
            detail=f"Session {session_id!r} not found for team {team_id!r}.",
        )
    return updated


@router.get(
    "/teams/{team_id}/sessions/{session_id}/attachments",
    response_model=list[SessionAttachmentSummary],
    response_model_exclude_none=True,
    summary="List persisted attachments for one team-scoped session.",
)
async def get_team_session_attachments(
    team_id: Annotated[TeamId, Path()],
    session_id: Annotated[str, Path(min_length=1)],
    deps: ProductDependencies,
    include_pending_cleanup: Annotated[
        bool, Query(description="Include items whose cleanup the owner can retry.")
    ] = False,
    user: KeycloakUser | AssertedUser = Depends(get_current_user),
) -> list[SessionAttachmentSummary]:
    """
    Return the persisted conversation-level attachments for one session.

    Why this endpoint exists:
    - the chat drawer needs reload-safe attachment state separate from the
      transient composer chips used for the current turn
    """

    if include_pending_cleanup:
        await require_own_credential(user)
    team_id = await require_team_access(user, team_id, deps.team_dependencies)
    try:
        return await list_session_attachments(
            team_id=team_id,
            session_id=session_id,
            user_id=user.uid,
            deps=deps,
            include_pending_cleanup=include_pending_cleanup,
        )
    except SessionAttachmentRequestError as exc:
        raise HTTPException(status_code=exc.http_status, detail=str(exc)) from exc


@router.post(
    "/teams/{team_id}/sessions/{session_id}/attachments",
    response_model=SessionAttachmentSummary,
    response_model_exclude_none=True,
    status_code=201,
    summary="Persist one attachment summary for a team-scoped session.",
)
async def post_team_session_attachment(
    team_id: Annotated[TeamId, Path()],
    session_id: Annotated[str, Path(min_length=1)],
    body: CreateSessionAttachmentRequest,
    deps: ProductDependencies,
    user: KeycloakUser = Depends(get_current_user),
) -> SessionAttachmentSummary:
    """
    Persist one conversation attachment after successful upload and fast-ingest.
    """

    team_id = await require_team_access(user, team_id, deps.team_dependencies)
    try:
        return await create_session_attachment(
            team_id=team_id,
            session_id=session_id,
            user_id=user.uid,
            request=body,
            deps=deps,
        )
    except SessionAttachmentRequestError as exc:
        raise HTTPException(status_code=exc.http_status, detail=str(exc)) from exc


@router.delete(
    "/teams/{team_id}/sessions/{session_id}/attachments/{attachment_id}",
    status_code=204,
    response_class=Response,
    summary="Delete one persisted session attachment and its Knowledge Flow artifacts.",
)
async def delete_team_session_attachment(
    request: Request,
    team_id: Annotated[TeamId, Path()],
    session_id: Annotated[str, Path(min_length=1)],
    attachment_id: Annotated[str, Path(min_length=1)],
    deps: ProductDependencies,
    user: KeycloakUser = Depends(require_own_credential),
) -> Response:
    """
    Delete one persisted attachment for future turns.

    Existing chat history is left untouched; the deletion only affects future
    retrieval and future conversation context.
    """

    team_id = await require_team_access(user, team_id, deps.team_dependencies)
    try:
        await delete_session_attachment(
            team_id=team_id,
            session_id=session_id,
            attachment_id=attachment_id,
            user_id=user.uid,
            authorization=request.headers.get("Authorization", ""),
            deps=deps,
        )
    except SessionAttachmentRequestError as exc:
        raise HTTPException(status_code=exc.http_status, detail=str(exc)) from exc
    return Response(status_code=204)


@router.delete(
    "/teams/{team_id}/sessions/{session_id}",
    status_code=204,
    response_class=Response,
    summary="Delete session metadata for one team-scoped session.",
)
async def delete_team_session(
    team_id: Annotated[TeamId, Path()],
    session_id: Annotated[str, Path(min_length=1)],
    request: Request,
    deps: ProductDependencies,
    user: KeycloakUser = Depends(require_own_credential),
    keep_shared_diagnostics: bool = False,
    expected_trace_grant_id: Annotated[
        str | None,
        Query(
            min_length=1,
            max_length=36,
            description="The reviewed active trace consent grant ID, or `unshared`.",
        ),
    ] = None,
) -> Response:
    """
    Delete one team-scoped conversation (CTRLP-12 A5).

    Hides the conversation immediately and erases it fully after the governed
    delete window (team `team_delete_grace`, personal platform
    `personal_delete_grace`); when no window is configured for the space the
    erase is immediate (back-compat). Runtime history is retained for the window.

    Returns 204 on success. Returns 404 when the session does not exist or is
    not owned by the caller (ownership is enforced up front, identical to the
    immediate-erase path).

    To check the owner's reviewed sharing state, supply the active grant ID or
    `unshared` as expected_trace_grant_id. Keeping shared diagnostics requires
    a grant ID. Returns 409 if the current sharing state differs.
    """
    team_id = await require_team_access(user, team_id, deps.team_dependencies)
    try:
        await delete_or_defer_session(
            team_id=team_id,
            session_id=session_id,
            user_id=user.uid,
            authorization=request.headers.get("Authorization", ""),
            deps=deps,
            keep_shared_diagnostics=keep_shared_diagnostics,
            expected_trace_grant_id=expected_trace_grant_id,
        )
    except SessionAttachmentRequestError as exc:
        raise HTTPException(status_code=exc.http_status, detail=str(exc)) from exc
    return Response(status_code=204)


@router.post(
    "/teams/{team_id}/runtimes/{runtime_id}/agents/{agent_id}/prepare-execution",
    response_model=RuntimeAgentExecutionPreparation,
    response_model_exclude_none=True,
    summary="Prepare an execution grant for a direct runtime agent (evaluation use).",
)
async def post_prepare_runtime_agent_execution(
    team_id: Annotated[TeamId, Path()],
    runtime_id: Annotated[str, Path(min_length=1)],
    agent_id: Annotated[str, Path(min_length=1)],
    deps: ProductDependencies,
    user: KeycloakUser = Depends(get_current_user),
    _grant_query: Annotated[
        None, Depends(_document_optional_delegation_grant_query)
    ] = None,
) -> RuntimeAgentExecutionPreparation:
    """
    Prepare an ingress-safe execution URL and short-lived grant for a direct
    runtime agent target. Used by the evaluation worker.
    """
    team_id = await require_team_access(user, team_id, deps.team_dependencies)
    try:
        return await prepare_runtime_agent_execution(
            user=user,
            team_id=team_id,
            runtime_id=runtime_id,
            agent_id=agent_id,
            deps=deps,
        )
    except ExecutionPreparationError as exc:
        raise HTTPException(status_code=exc.http_status, detail=str(exc)) from exc


@router.get(
    "/teams/{team_id}/agent-instances/{agent_instance_id}/skills",
    response_model=SkillCatalog,
    operation_id="get_agent_instance_skills",
)
async def get_agent_instance_skills(
    team_id: Annotated[TeamId, Path()],
    agent_instance_id: Annotated[str, Path(min_length=1)],
    deps: ProductDependencies,
    http_request: Request,
    user: KeycloakUser = Depends(get_current_user),
) -> SkillCatalog:
    """Discover skills on the selected instance after team-use authorization."""
    from control_plane_backend.product.skills import get_instance_skills

    team_id = await require_team_access(
        user,
        team_id,
        deps.team_dependencies,
        required_permissions=[TeamPermission.CAN_USE_TEAM_AGENTS],
    )
    try:
        return await get_instance_skills(
            team_id, agent_instance_id, deps, http_request.headers.get("Authorization")
        )
    except ExecutionPreparationError as exc:
        raise HTTPException(status_code=exc.http_status, detail=str(exc)) from None


@router.get(
    "/teams/{team_id}/agent-instances/{agent_instance_id}/skills/{skill_name}",
    response_model=SkillDetail,
    operation_id="get_agent_instance_skill_detail",
)
async def get_agent_instance_skill_detail(
    team_id: Annotated[TeamId, Path()],
    agent_instance_id: Annotated[str, Path(min_length=1)],
    skill_name: Annotated[
        str, Path(pattern=r"^[a-z0-9]+(?:-[a-z0-9]+)*$", max_length=64)
    ],
    deps: ProductDependencies,
    http_request: Request,
    user: KeycloakUser = Depends(get_current_user),
) -> SkillDetail:
    from control_plane_backend.product.skills import get_instance_skill_detail

    team_id = await require_team_access(
        user,
        team_id,
        deps.team_dependencies,
        required_permissions=[TeamPermission.CAN_USE_TEAM_AGENTS],
    )
    try:
        return await get_instance_skill_detail(
            team_id,
            agent_instance_id,
            skill_name,
            deps,
            http_request.headers.get("Authorization"),
        )
    except ExecutionPreparationError as exc:
        raise HTTPException(status_code=exc.http_status, detail=str(exc)) from None


@router.post(
    "/teams/{team_id}/agent-instances/{agent_instance_id}/prepare-execution",
    response_model=ExecutionPreparation,
    response_model_exclude_none=True,
    operation_id="prepare_agent_execution",
    summary="Prepare one authorized runtime execution context for one managed agent instance.",
)
async def post_prepare_execution(
    team_id: Annotated[TeamId, Path()],
    agent_instance_id: Annotated[str, Path(min_length=1)],
    deps: ProductDependencies,
    http_request: Request,
    principals: PrincipalContext | KeycloakUser = Depends(get_principal_context),
    session_id: str | None = None,
    agent_model_override: str | None = None,
    _grant_query: Annotated[
        None, Depends(_document_optional_delegation_grant_query)
    ] = None,
) -> ExecutionPreparation:
    """
    Prepare an execution context for one team-scoped managed agent instance.

    Does not proxy runtime SSE, expose cluster-internal hostnames, or execute the agent.

    Returns an ExecutionPreparation with ingress-relative URLs (and the resolved
    context prompt). RUNTIME-07 rev. 2: the control-plane issues NO signed grant —
    the pod authenticates the user (Keycloak JWT) and authorizes via OpenFGA.

    Pass ``session_id`` (query param) to include ``context_prompt_text`` in the response
    when the session has a context prompt configured. Library prompts are stored
    verbatim (language-agnostic).

    Pass ``agent_model_override`` (query param) to force this instance's chat
    model for this call only — service-agent callers only, validated against
    the team's `can_use`-enabled profiles; see ``prepare_execution``.

    HITL resume needs no special preparation — the runtime derives the resume action
    from the request's ``resume_payload``.

    AUTHZ-05 post-implementation review finding: this used to fall back to the
    default ``CAN_READ`` (team_member or ``public``). Unlike the sibling
    ``get_team_agent_instance_runtime`` (deliberately kept on ``CAN_READ`` — it
    returns config only, never prompt content, real enforcement happens at the
    pod), this endpoint can return ``context_prompt_text`` — real prompt
    library content — directly from control-plane, before the pod is ever
    reached. Gated on ``CAN_USE_TEAM_AGENTS`` instead, the same team_member-only
    capability already required to list this team's agent instances in the
    first place (the natural next step in the same flow).
    """
    principal_context = (
        principals
        if isinstance(principals, PrincipalContext)
        else PrincipalContext(caller=principals, subject=principals)
    )
    user = principal_context.subject
    team_id = await require_team_access(
        cast(KeycloakUser, user),
        team_id,
        deps.team_dependencies,
        required_permissions=[TeamPermission.CAN_USE_TEAM_AGENTS],
    )

    # A person a grant names holds no roles, so the bearer decides; any other
    # caller keeps the service-identity rule of prepare_execution.
    delegated_override = agent_model_override is not None and isinstance(
        user, AssertedUser
    )
    if delegated_override:
        require_workload_caller(principal_context.caller)
    try:
        return await prepare_execution(
            user=user,
            team_id=team_id,
            agent_instance_id=agent_instance_id,
            session_id=session_id,
            deps=deps,
            # Forwarded to the pod's chat-controls evaluation so the pod-side
            # auth sees the acting user — same pattern as the validate-config
            # round-trip on enroll/update.
            authorization=http_request.headers.get("Authorization"),
            agent_model_override=agent_model_override,
            model_override_authorized=delegated_override,
        )
    except ExecutionPreparationError as exc:
        raise HTTPException(status_code=exc.http_status, detail=str(exc)) from exc
