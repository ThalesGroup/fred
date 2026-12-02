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

import logging
import uuid as _uuid_mod
from typing import Annotated
from uuid import UUID

from fastapi import (
    APIRouter,
    Depends,
    FastAPI,
    File,
    Path,
    Query,
    Request,
    UploadFile,
    status,
)
from fastapi.responses import JSONResponse
from fred_core import (
    ORGANIZATION_ID,
    BaseUserStore,
    KeycloakUser,
    OrganizationPermission,
    RebacEngine,
    get_current_user,
)
from fred_core.common import personal_team_id
from fred_core.security.oidc import get_current_user_before_gcu
from fred_core.security.platform_access.access_control import (
    get_platform_access,
    platform_access_available,
)
from fred_core.security.platform_access.store import PlatformAccessStore
from fred_core.users.store.postgres_user_store import get_user_store
from pydantic import BaseModel, ConfigDict

from control_plane_backend.announcements.store import AnnouncementStore
from control_plane_backend.app.dependencies import get_application_container
from control_plane_backend.bootstrap.store import PlatformBootstrapStore
from control_plane_backend.platform_access.service import (
    mark_user_join_history_deleted,
    require_own_credential,
)
from control_plane_backend.prompts.store import PromptStore
from control_plane_backend.teams.dependencies import (
    TeamServiceDependencies,
    get_team_service_dependencies,
)
from control_plane_backend.teams.schemas import (
    TeamWithPermissions,
)
from control_plane_backend.teams.service import (
    get_team_by_id as get_team_by_id_from_service,
)
from control_plane_backend.teams.service import join_default_teams_for_new_user
from control_plane_backend.users.dependencies import (
    UserServiceDependencies,
    get_user_service_dependencies,
)
from control_plane_backend.users.platform_roles import (
    grant_platform_role as grant_platform_role_from_service,
)
from control_plane_backend.users.platform_roles import (
    list_platform_roles as list_platform_roles_from_service,
)
from control_plane_backend.users.platform_roles import (
    revoke_platform_role as revoke_platform_role_from_service,
)
from control_plane_backend.users.preferences import (
    CompleteOnboardingRequest,
    OnboardingRequest,
    OnboardingResponse,
    PatchUserPreferences,
    UserPreferences,
    UserPreferencesStore,
)
from control_plane_backend.users.schemas import (
    AccountSuspensionDisabledError,
    CreateUserRequest,
    GrantPlatformRoleRequest,
    IdentityManagedByProviderError,
    KeycloakM2MUserOperationDisabledError,
    PlatformAdminRootOnlyError,
    PlatformBootstrapNotCompletedError,
    PlatformRoleNotHeldError,
    PlatformRoleRelation,
    PlatformRoleRootProtectedError,
    PlatformRolesRebacDisabledError,
    PlatformRolesResponse,
    UserAlreadyExistsError,
    UserNotFoundError,
    UserSummary,
)
from control_plane_backend.users.service import (
    _get_keycloak_admin_for_user_operations,
    find_user_details_by_id,
    remove_user_avatar,
    update_gcu_validation,
    upload_user_avatar,
)
from control_plane_backend.users.service import (
    create_user as create_user_from_service,
)
from control_plane_backend.users.service import (
    delete_user as delete_user_from_service,
)
from control_plane_backend.users.service import (
    get_users_by_ids as get_users_by_ids_from_service,
)
from control_plane_backend.users.service import (
    list_users as list_users_from_service,
)

router = APIRouter(tags=["Users"])
logger = logging.getLogger(__name__)
UserDependencies = Annotated[
    UserServiceDependencies,
    Depends(get_user_service_dependencies),
]
TeamDependencies = Annotated[
    TeamServiceDependencies,
    Depends(get_team_service_dependencies),
]


def _get_rebac_engine(request: Request) -> RebacEngine:
    return get_application_container(request).get_rebac_engine()


async def _mark_user_join_history_deleted(request: Request, user_id: str) -> None:
    if platform_access_available():
        await mark_user_join_history_deleted(get_platform_access().store, user_id)
    else:
        store = PlatformAccessStore(
            get_application_container(request).get_pg_async_engine()
        )
        await mark_user_join_history_deleted(store, user_id, table_may_be_missing=True)


def _get_platform_bootstrap_store(request: Request) -> PlatformBootstrapStore:
    return get_application_container(request).get_platform_bootstrap_store()


def _get_prompt_store(request: Request) -> PromptStore:
    return get_application_container(request).get_prompt_store()


def _get_announcement_store(request: Request) -> AnnouncementStore:
    return get_application_container(request).get_announcement_store()


def _get_user_preferences_store(request: Request) -> UserPreferencesStore:
    return UserPreferencesStore(
        get_application_container(request).get_pg_async_engine()
    )


def _parse_user_uuid(user: KeycloakUser) -> UUID:
    """
    Return the persisted user UUID for the authenticated subject.

    Why this function exists:
    - control-plane persists GCU acceptance in the shared `fred_core.users`
      store, but no-security mode injects a mock admin with uid="admin"
    - non-UUID subjects (standalone mode) get a deterministic UUID derived
      from their uid so the same SQLite upsert path works for everyone

    How to use it:
    - call before reading or writing GCU state

    Example:
    - `user_uuid = _parse_user_uuid(user)`
    """
    try:
        return UUID(user.uid)
    except ValueError:
        # Standalone / no-security mode: derive a stable UUID from the string
        # subject so GCU acceptance can be stored and read back normally.
        return _uuid_mod.uuid5(_uuid_mod.NAMESPACE_DNS, f"dev-user-{user.uid}")


def register_exception_handlers(app: FastAPI) -> None:
    """Register user-domain exception handlers."""

    @app.exception_handler(AccountSuspensionDisabledError)
    async def account_suspension_disabled_handler(
        _request, exc: AccountSuspensionDisabledError
    ) -> JSONResponse:
        return JSONResponse(
            status_code=403,
            content={"detail": str(exc), "reason": "account_suspension_disabled"},
        )

    @app.exception_handler(KeycloakM2MUserOperationDisabledError)
    async def keycloak_disabled_for_users_handler(
        _request,
        exc: KeycloakM2MUserOperationDisabledError,
    ) -> JSONResponse:
        return JSONResponse(status_code=503, content={"detail": str(exc)})

    @app.exception_handler(IdentityManagedByProviderError)
    async def identity_managed_by_provider_handler(
        _request, exc: IdentityManagedByProviderError
    ) -> JSONResponse:
        return JSONResponse(
            status_code=409,
            content={
                "detail": str(exc),
                "reason": "managed_by_identity_provider",
            },
        )

    @app.exception_handler(UserAlreadyExistsError)
    async def user_already_exists_handler(
        _request,
        exc: UserAlreadyExistsError,
    ) -> JSONResponse:
        return JSONResponse(status_code=409, content={"detail": str(exc)})

    @app.exception_handler(UserNotFoundError)
    async def user_not_found_handler(_request, exc: UserNotFoundError) -> JSONResponse:
        return JSONResponse(status_code=404, content={"detail": str(exc)})

    @app.exception_handler(PlatformAdminRootOnlyError)
    async def platform_admin_root_only_handler(
        _request, exc: PlatformAdminRootOnlyError
    ) -> JSONResponse:
        return JSONResponse(status_code=403, content={"detail": str(exc)})

    @app.exception_handler(PlatformRoleRootProtectedError)
    async def platform_role_root_protected_handler(
        _request, exc: PlatformRoleRootProtectedError
    ) -> JSONResponse:
        return JSONResponse(status_code=403, content={"detail": str(exc)})

    @app.exception_handler(PlatformBootstrapNotCompletedError)
    async def platform_bootstrap_not_completed_handler(
        _request, exc: PlatformBootstrapNotCompletedError
    ) -> JSONResponse:
        return JSONResponse(status_code=409, content={"detail": str(exc)})

    @app.exception_handler(PlatformRoleNotHeldError)
    async def platform_role_not_held_handler(
        _request, exc: PlatformRoleNotHeldError
    ) -> JSONResponse:
        return JSONResponse(status_code=404, content={"detail": str(exc)})

    @app.exception_handler(PlatformRolesRebacDisabledError)
    async def platform_roles_rebac_disabled_handler(
        _request, exc: PlatformRolesRebacDisabledError
    ) -> JSONResponse:
        return JSONResponse(status_code=503, content={"detail": str(exc)})


@router.get(
    "/users",
    response_model=list[UserSummary],
    response_model_exclude_none=True,
    summary="List users registered in Keycloak.",
)
async def list_users(
    deps: UserDependencies,
    rebac: Annotated[RebacEngine, Depends(_get_rebac_engine)],
    user: KeycloakUser = Depends(get_current_user),
) -> list[UserSummary]:
    await rebac.check_user_permission_or_raise(
        user, OrganizationPermission.CAN_ADMINISTER_USERS, ORGANIZATION_ID
    )
    """
    Return the user-administration list surface backed by explicit DI wiring.

    Why this endpoint exists:
    - temporary admin tooling still needs one typed user-list route while the
      platform bootstrap migrates toward stronger ownership boundaries

    How to use it:
    - call as an authenticated admin user
    - the response is empty when Keycloak M2M is not configured

    Example:
    - `GET /control-plane/v1/users`
    """
    return await list_users_from_service(user, deps)


@router.get(
    "/users/by-ids",
    response_model=list[UserSummary],
    response_model_exclude_none=True,
    summary="Resolve a batch of user ids to display summaries.",
)
async def get_users_by_ids(
    deps: UserDependencies,
    ids: Annotated[list[str], Query(min_length=1, max_length=100)],
    _user: KeycloakUser = Depends(get_current_user),
) -> list[UserSummary]:
    """
    Resolve up to 100 user ids to normalized display summaries (#1952).

    Why this endpoint exists:
    - audit fields (`created_by` / `updated_by` on managed agent instances)
      store raw uids; the frontend needs first/last names without pulling the
      whole unpaginated realm through `GET /users` (admin-only)

    How to use it:
    - repeat the query param: `GET /users/by-ids?ids=a&ids=b`
    - any authenticated user may call it; it only exposes display identity
      (name/username/email), never roles or credentials
    - every requested id gets exactly one entry, in request order; unknown ids
      (or a disabled Keycloak M2M client) degrade to an id-only summary so the
      caller can always fall back to rendering the uid

    Example:
    - `GET /control-plane/v1/users/by-ids?ids=75730f40-...`
    """
    summaries = await get_users_by_ids_from_service(ids, deps)
    seen: set[str] = set()
    results: list[UserSummary] = []
    for user_id in ids:
        if not user_id or user_id in seen:
            continue
        seen.add(user_id)
        results.append(summaries.get(user_id) or UserSummary(id=user_id))
    return results


@router.get(
    "/users/platform-roles",
    response_model=PlatformRolesResponse,
    response_model_exclude_none=True,
    summary="List platform-role holders.",
)
async def list_platform_roles(
    deps: UserDependencies,
    rebac: Annotated[RebacEngine, Depends(_get_rebac_engine)],
    bootstrap_store: Annotated[
        PlatformBootstrapStore, Depends(_get_platform_bootstrap_store)
    ],
    user: KeycloakUser = Depends(get_current_user),
) -> PlatformRolesResponse:
    """PLATFORM-ADMIN-DELEGATION-RFC.md §3.1 (#2405): the admin UI's read
    surface — every holder of an org-level platform role, with the bootstrap
    root flagged so the UI can render its badge and hide forbidden actions."""
    return await list_platform_roles_from_service(user, rebac, bootstrap_store, deps)


@router.post(
    "/users/{user_id}/platform-roles",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Grant one platform role to a user.",
)
async def grant_platform_role(
    user_id: Annotated[str, Path(min_length=1)],
    request: GrantPlatformRoleRequest,
    deps: UserDependencies,
    rebac: Annotated[RebacEngine, Depends(_get_rebac_engine)],
    bootstrap_store: Annotated[
        PlatformBootstrapStore, Depends(_get_platform_bootstrap_store)
    ],
    user: KeycloakUser = Depends(get_current_user),
) -> None:
    """PLATFORM-ADMIN-DELEGATION-RFC.md §3: every role may be granted
    by any `platform_admin`; `platform_admin` itself only by the bootstrap
    root (403 otherwise, 409 if bootstrap never ran). 404 when Keycloak does
    not know the target uid (skipped when M2M is disabled)."""
    await grant_platform_role_from_service(
        user, user_id, request.relation, rebac, bootstrap_store, deps
    )


@router.delete(
    "/users/{user_id}/platform-roles/{relation}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Revoke one platform role from a user.",
)
async def revoke_platform_role(
    user_id: Annotated[str, Path(min_length=1)],
    relation: Annotated[PlatformRoleRelation, Path()],
    rebac: Annotated[RebacEngine, Depends(_get_rebac_engine)],
    bootstrap_store: Annotated[
        PlatformBootstrapStore, Depends(_get_platform_bootstrap_store)
    ],
    user: KeycloakUser = Depends(get_current_user),
) -> None:
    """PLATFORM-ADMIN-DELEGATION-RFC.md §3: every role may be revoked
    by any `platform_admin`; `platform_admin` itself only by the bootstrap
    root, and never targeting the root itself — for any caller, root
    included."""
    await revoke_platform_role_from_service(
        user, user_id, relation, rebac, bootstrap_store
    )


@router.post(
    "/users",
    status_code=status.HTTP_201_CREATED,
    response_model=UserSummary,
    response_model_exclude_none=True,
    summary="Temporary bootstrap endpoint to create a user.",
)
async def create_user(
    request: CreateUserRequest,
    deps: UserDependencies,
    rebac: Annotated[RebacEngine, Depends(_get_rebac_engine)],
    user: KeycloakUser = Depends(get_current_user),
) -> UserSummary:
    await rebac.check_user_permission_or_raise(
        user, OrganizationPermission.CAN_ADMINISTER_USERS, ORGANIZATION_ID
    )
    """
    Create a Keycloak user for temporary bootstrap and testing flows.

    Why this endpoint exists:
    - control-plane still owns a short-lived admin bootstrap surface for local
      setup and migration testing

    How to use it:
    - call as an authenticated admin user with username, email, and password
    - expect HTTP 409 on duplicate usernames

    Example:
    - `POST /control-plane/v1/users`
    """
    return await create_user_from_service(user, request, deps)


@router.delete(
    "/users/{user_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Delete a user and revoke their access.",
)
async def delete_user(
    user_id: Annotated[str, Path(min_length=1)],
    request: Request,
    deps: UserDependencies,
    rebac: Annotated[RebacEngine, Depends(_get_rebac_engine)],
    bootstrap_store: Annotated[
        PlatformBootstrapStore, Depends(_get_platform_bootstrap_store)
    ],
    prompt_store: Annotated[PromptStore, Depends(_get_prompt_store)],
    announcement_store: Annotated[AnnouncementStore, Depends(_get_announcement_store)],
    preferences_store: Annotated[
        UserPreferencesStore, Depends(_get_user_preferences_store)
    ],
    user: KeycloakUser = Depends(get_current_user),
) -> None:
    await rebac.check_user_permission_or_raise(
        user, OrganizationPermission.CAN_ADMINISTER_USERS, ORGANIZATION_ID
    )
    # Deleting the root would freeze bootstrap with no in-product recovery.
    if user_id == await bootstrap_store.get_completed_by():
        raise PlatformRoleRootProtectedError()
    # "*" is the wildcard subject and "#" marks a userset: neither names a person.
    if user_id == "*" or "#" in user_id:
        raise UserNotFoundError(user_id)
    if deps.configuration.security.user_directory == "local":
        if not rebac.requires_active_accounts:
            raise AccountSuspensionDisabledError()
        await rebac.suspend_account(user_id)
        await preferences_store.delete(user_id)
        await _mark_user_join_history_deleted(request, user_id)
        return

    admin = _get_keycloak_admin_for_user_operations(deps)
    # The ban alone ends access, so the person's other relations stay. It comes before
    # the identity-provider account: a failure after it leaves the person refused, and
    # a retry rewrites the same ban.
    if rebac.requires_active_accounts:
        await rebac.suspend_account(user_id)
    # Before the account, so a failure here is retried rather than orphaned.
    await prompt_store.delete_favorites_for_user(user_id)
    await announcement_store.delete_seen_for_user(user_id)
    await preferences_store.delete(user_id)
    await remove_user_avatar(user_id, deps)
    try:
        await delete_user_from_service(admin, user_id)
    except UserNotFoundError:
        await _mark_user_join_history_deleted(request, user_id)
        raise
    await _mark_user_join_history_deleted(request, user_id)


@router.post(
    "/users/me/avatar",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Upload the caller's profile picture.",
)
async def upload_my_avatar(
    deps: UserDependencies,
    file: UploadFile = File(
        ..., description="Profile picture file (max 5MB, JPEG/PNG/WebP)"
    ),
    user: KeycloakUser = Depends(get_current_user),
) -> None:
    """Replace the caller's profile picture; the target is always the caller."""
    await upload_user_avatar(user, file, deps)


@router.delete(
    "/users/me/avatar",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Delete the caller's profile picture.",
)
async def delete_my_avatar(
    deps: UserDependencies,
    user: KeycloakUser = Depends(get_current_user),
) -> None:
    """Remove the caller's profile picture; succeeds when there is none."""
    await remove_user_avatar(user.uid, deps)


@router.get(
    "/users/me/preferences",
    response_model=UserPreferences,
    summary="Read the caller's display preferences.",
)
async def get_my_preferences(
    user: KeycloakUser = Depends(get_current_user_before_gcu),
    store: UserPreferencesStore = Depends(_get_user_preferences_store),
) -> UserPreferences:
    return await store.get(user.uid)


@router.patch(
    "/users/me/preferences",
    response_model=UserPreferences,
    summary="Partially update the caller's display preferences.",
)
async def patch_my_preferences(
    patch: PatchUserPreferences,
    user: KeycloakUser = Depends(get_current_user_before_gcu),
    store: UserPreferencesStore = Depends(_get_user_preferences_store),
) -> UserPreferences:
    return await store.patch(user.uid, patch)


@router.post("/users/me/onboarding", response_model=OnboardingResponse)
async def begin_onboarding(
    body: OnboardingRequest,
    user: KeycloakUser = Depends(get_current_user),
    store: UserPreferencesStore = Depends(_get_user_preferences_store),
) -> OnboardingResponse:
    require_own_credential(user)
    offer = await store.begin_onboarding(
        user.uid,
        automatic=body.automatic,
    )
    return OnboardingResponse(offer=offer)


@router.post("/users/me/onboarding/complete", response_model=OnboardingResponse)
async def complete_onboarding(
    body: CompleteOnboardingRequest,
    user: KeycloakUser = Depends(get_current_user),
    store: UserPreferencesStore = Depends(_get_user_preferences_store),
) -> OnboardingResponse:
    require_own_credential(user)
    return OnboardingResponse(
        offer=await store.complete_onboarding(
            user.uid,
            skipped=body.skipped,
            completed_tours=body.completed_tours,
        )
    )


class UserDetails(BaseModel):
    cguValidated: str | None
    personalTeam: TeamWithPermissions
    currentUser: UserSummary | None = None


@router.get(
    "/user",
    summary="Return user informations.",
)
async def get_user_details(
    team_deps: TeamDependencies,
    user: KeycloakUser = Depends(get_current_user_before_gcu),
    user_store: BaseUserStore = Depends(get_user_store),
) -> UserDetails:
    """Return the personal team through the shared team resolver.

    Why this function exists:
    - this temporary helper endpoint must not duplicate personal-team shaping
      while the shell migrates away from it

    How to use it:
    - treat it as a temporary helper only; bootstrap should use
      `/frontend/bootstrap`
    """
    user_uuid = _parse_user_uuid(user)
    user_details = await find_user_details_by_id(user_uuid, user_store)
    personal_team = await get_team_by_id_from_service(
        user, personal_team_id(user.uid), team_deps
    )

    return UserDetails(
        cguValidated=user_details.gcuVersionAccepted if user_details else None,
        personalTeam=personal_team,
        currentUser=UserSummary(id=user.uid, username=user.username, email=user.email),
    )


class AcceptGcuRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    onboarding_enabled: bool = False


@router.post("/gcu")
async def validate_gcu(
    deps: UserDependencies,
    team_deps: TeamDependencies,
    user: KeycloakUser = Depends(get_current_user_before_gcu),
    user_store: BaseUserStore = Depends(get_user_store),
    body: AcceptGcuRequest | None = None,
    preferences: Annotated[
        UserPreferencesStore | None, Depends(_get_user_preferences_store)
    ] = None,
) -> None:
    """
    Persist the current user's accepted GCU version.

    Why this function exists:
    - GCU acceptance must be writable before the stricter `get_current_user()`
      dependency starts enforcing it
    - standalone/no-security subjects (non-UUID uid) get a deterministic UUID
      so the same SQLite upsert path works for them too
    - a first acceptance joins the default teams for new users (contract §52)

    Example:
    - `POST /control-plane/v1/gcu`
    """
    user_uuid = _parse_user_uuid(user)
    version = deps.configuration.app.gcu_version
    if version is not None:
        previous = await find_user_details_by_id(user_uuid, user_store)
        # Membership first: a failed grant fails the call, so the retry still
        # counts as a first acceptance.
        if previous is None or previous.gcuVersionAccepted is None:
            await join_default_teams_for_new_user(user.uid, team_deps)
            if (
                body is not None
                and body.onboarding_enabled
                and preferences is not None
                and isinstance(user, KeycloakUser)
                and deps.configuration.security.user.enabled
                and await preferences.account_created_after_cutover(
                    user.uid, deps.create_keycloak_admin_client
                )
            ):
                await preferences.accept_new_account_gcu(
                    user.uid, user_uuid, version, user_store
                )
                return
    await update_gcu_validation(user_uuid, user_store, deps)
