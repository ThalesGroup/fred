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

"""
Admin capability-enablement routes (CAPAB-01 / #1980, RFC §8.5).

All routes are gated on `capability#can_manage`, which the schema resolves
through the organization's `can_manage_capabilities`. Structural FGA
tuples are written only through this surface — callers everywhere else check
`can_use`.
"""

from __future__ import annotations

from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Path, Query
from fred_core import KeycloakUser, get_current_user
from fred_core.common import TeamId
from fred_core.security.models import AuthorizationError

from control_plane_backend.app.route_errors import map_error as _map_error
from control_plane_backend.capabilities import service as capability_service
from control_plane_backend.capabilities.enablement import (
    AgentCapabilityDependencyNotSatisfied,
    ApplicationTeamScopeNotAllowed,
    CapabilityNotFound,
    CapabilitySettingsInvalid,
    DefaultOnNotAllowed,
    PersonalScopeNotAllowed,
    ReasoningNotSupported,
)
from control_plane_backend.capabilities.schemas import (
    CapabilityAgentDefaultResult,
    CapabilityDefaultOnResult,
    CapabilityEnablementList,
    CapabilityImpactPreview,
    CapabilityPersonalScopeResult,
    EnableTeamCapabilityRequest,
    ModelDisplayNameResult,
    ModelReasoningResult,
    SetCapabilityAgentDefaultRequest,
    SetCapabilityDefaultOnRequest,
    SetCapabilityPersonalScopeRequest,
    SetModelDisplayNameRequest,
    SetModelReasoningRequest,
    TeamCapabilityEnablementResult,
)
from control_plane_backend.product.dependencies import (
    ProductServiceDependencies,
    get_product_service_dependencies,
)

router = APIRouter(tags=["Capabilities"])
ProductDependencies = Annotated[
    ProductServiceDependencies,
    Depends(get_product_service_dependencies),
]


@router.put(
    "/admin/capabilities/{capability_id}/display-name",
    response_model=ModelDisplayNameResult,
    summary="Set or clear a model's platform display name.",
)
async def put_model_display_name(
    capability_id: Annotated[str, Path(min_length=1)],
    body: SetModelDisplayNameRequest,
    deps: ProductDependencies,
    user: KeycloakUser = Depends(get_current_user),
) -> ModelDisplayNameResult:
    try:
        return await capability_service.set_model_display_name(
            user=user,
            capability_id=capability_id,
            display_name=body.display_name,
            deps=deps,
        )
    except (AuthorizationError, CapabilityNotFound) as exc:
        raise _map_error(exc) from exc


@router.get(
    "/admin/capabilities",
    response_model=CapabilityEnablementList,
    summary="List capabilities with their team-scope and enablement state.",
)
async def get_admin_capabilities(
    deps: ProductDependencies,
    user: KeycloakUser = Depends(get_current_user),
) -> CapabilityEnablementList:
    try:
        return await capability_service.list_capability_enablement(user=user, deps=deps)
    except (AuthorizationError, CapabilityNotFound) as exc:
        raise _map_error(exc) from exc


@router.get(
    "/admin/capabilities/{capability_id}/revoke-impact",
    response_model=CapabilityImpactPreview,
    summary="Preview which agents revoking a capability would suspend.",
)
async def get_capability_revoke_impact(
    capability_id: Annotated[str, Path(min_length=1)],
    deps: ProductDependencies,
    team_id: Annotated[
        TeamId | None,
        Query(
            description=(
                "Preview one team's disable. Omit for a platform-wide "
                "default-off preview."
            )
        ),
    ] = None,
    user: KeycloakUser = Depends(get_current_user),
) -> CapabilityImpactPreview:
    try:
        return await capability_service.preview_capability_revoke(
            user=user,
            capability_id=capability_id,
            team_id=team_id,
            deps=deps,
        )
    except (AuthorizationError, CapabilityNotFound) as exc:
        raise _map_error(exc) from exc


@router.put(
    "/admin/capabilities/{capability_id}/teams/{team_id}",
    response_model=TeamCapabilityEnablementResult,
    summary="Enable a capability for a team with validated settings.",
)
async def put_team_capability(
    capability_id: Annotated[str, Path(min_length=1)],
    team_id: Annotated[TeamId, Path()],
    body: EnableTeamCapabilityRequest,
    deps: ProductDependencies,
    user: KeycloakUser = Depends(get_current_user),
) -> TeamCapabilityEnablementResult:
    try:
        return await capability_service.enable_team_capability(
            user=user,
            capability_id=capability_id,
            team_id=team_id,
            settings=body.settings,
            deps=deps,
        )
    except (
        AuthorizationError,
        CapabilityNotFound,
        CapabilitySettingsInvalid,
        DefaultOnNotAllowed,
        AgentCapabilityDependencyNotSatisfied,
        ApplicationTeamScopeNotAllowed,
    ) as exc:
        raise _map_error(exc) from exc


@router.delete(
    "/admin/capabilities/{capability_id}/teams/{team_id}",
    response_model=TeamCapabilityEnablementResult,
    summary="Disable a capability for a team, or reset it to the platform default.",
)
async def delete_team_capability(
    capability_id: Annotated[str, Path(min_length=1)],
    team_id: Annotated[TeamId, Path()],
    deps: ProductDependencies,
    mode: Annotated[
        Literal["disable", "default"],
        Query(
            description=(
                "`disable` writes an explicit opt-out (tri-state 'disabled'); "
                "`default` clears both the grant and the opt-out so the "
                "platform default applies (tri-state 'default'). Both suspend "
                "dependent instances when the team loses access."
            ),
        ),
    ] = "disable",
    user: KeycloakUser = Depends(get_current_user),
) -> TeamCapabilityEnablementResult:
    try:
        if mode == "default":
            return await capability_service.reset_team_capability(
                user=user,
                capability_id=capability_id,
                team_id=team_id,
                deps=deps,
            )
        return await capability_service.disable_team_capability(
            user=user,
            capability_id=capability_id,
            team_id=team_id,
            deps=deps,
        )
    except (
        AuthorizationError,
        CapabilityNotFound,
        ApplicationTeamScopeNotAllowed,
    ) as exc:
        raise _map_error(exc) from exc


@router.put(
    "/admin/capabilities/{capability_id}/default-on",
    response_model=CapabilityDefaultOnResult,
    summary="Toggle a capability's platform-wide default-on marker.",
)
async def put_capability_default_on(
    capability_id: Annotated[str, Path(min_length=1)],
    body: SetCapabilityDefaultOnRequest,
    deps: ProductDependencies,
    user: KeycloakUser = Depends(get_current_user),
) -> CapabilityDefaultOnResult:
    try:
        return await capability_service.set_default_on(
            user=user,
            capability_id=capability_id,
            default_on=body.default_on,
            deps=deps,
        )
    except (
        AuthorizationError,
        CapabilityNotFound,
        DefaultOnNotAllowed,
        # #2470: turning an agent template default-on is refused when its
        # `default_capability_ids` are not default-on themselves. Without this
        # the 409 would escape as an unhandled 500.
        AgentCapabilityDependencyNotSatisfied,
    ) as exc:
        raise _map_error(exc) from exc


@router.put(
    "/admin/capabilities/{capability_id}/agent-default",
    response_model=CapabilityAgentDefaultResult,
    summary="Set whether the platform requires a tool on eligible agents.",
)
async def put_capability_agent_default(
    capability_id: Annotated[str, Path(min_length=1)],
    body: SetCapabilityAgentDefaultRequest,
    deps: ProductDependencies,
    user: KeycloakUser = Depends(get_current_user),
) -> CapabilityAgentDefaultResult:
    try:
        return await capability_service.set_agent_default(
            user=user, capability_id=capability_id, enabled=body.enabled, deps=deps
        )
    except (AuthorizationError, CapabilityNotFound, CapabilitySettingsInvalid) as exc:
        raise _map_error(exc) from exc


@router.put(
    "/admin/capabilities/{capability_id}/personal-scope",
    response_model=CapabilityPersonalScopeResult,
    summary="Set the personal-space class tri-state for a capability.",
)
async def put_capability_personal_scope(
    capability_id: Annotated[str, Path(min_length=1)],
    body: SetCapabilityPersonalScopeRequest,
    deps: ProductDependencies,
    user: KeycloakUser = Depends(get_current_user),
) -> CapabilityPersonalScopeResult:
    try:
        return await capability_service.set_personal_scope(
            user=user,
            capability_id=capability_id,
            scope=body.scope,
            deps=deps,
        )
    except (
        AuthorizationError,
        CapabilityNotFound,
        PersonalScopeNotAllowed,
        AgentCapabilityDependencyNotSatisfied,
    ) as exc:
        raise _map_error(exc) from exc


@router.patch(
    "/admin/capabilities/{capability_id}/reasoning",
    response_model=ModelReasoningResult,
    summary="Switch one model's platform-wide reasoning on or off (REASON-01).",
)
async def patch_capability_reasoning(
    capability_id: Annotated[str, Path(min_length=1)],
    body: SetModelReasoningRequest,
    deps: ProductDependencies,
    user: KeycloakUser = Depends(get_current_user),
) -> ModelReasoningResult:
    """Level 2 of `MODEL-REASONING-ENABLEMENT-RFC.md` — the platform admin's
    per-model reasoning activation.

    Global and subject-less by design (§5.1): this is not a permission, so it
    is a table row rather than a ReBAC grant, and it does NOT touch the
    per-team `can_use` enablement that decides who may use the model at all.
    409s for a capability with no thinking-capable profile — aptitude is
    declared in `models_catalog.yaml`, never granted here (§5.3).
    """

    try:
        return await capability_service.set_model_reasoning(
            user=user,
            capability_id=capability_id,
            reasoning_enabled=body.reasoning_enabled,
            deps=deps,
        )
    except (
        AuthorizationError,
        CapabilityNotFound,
        ReasoningNotSupported,
    ) as exc:
        raise _map_error(exc) from exc
