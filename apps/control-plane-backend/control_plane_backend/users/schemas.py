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

from enum import Enum
from typing import Any

from fred_core import RelationType
from pydantic import BaseModel, Field


class KeycloakM2MUserOperationDisabledError(Exception):
    """Raised when Keycloak M2M client is disabled for user operations."""

    def __init__(self) -> None:
        super().__init__("Keycloak M2M is disabled; cannot perform user operations.")


class IdentityManagedByProviderError(Exception):
    """The identity provider owns user creation in local directory mode."""

    def __init__(self, username: str | None = None) -> None:
        subject = f" for '{username}'" if username else ""
        super().__init__(
            f"Identity creation{subject} is managed by the identity provider "
            "(managed_by_identity_provider)."
        )


class AccountSuspensionDisabledError(Exception):
    """Local deletion cannot revoke access without account-status enforcement."""

    def __init__(self) -> None:
        super().__init__("Account suspension is disabled in this deployment.")


class UserNotFoundError(Exception):
    """Raised when a user cannot be found in Keycloak."""

    def __init__(self, user_id: str) -> None:
        super().__init__(f"User with id '{user_id}' was not found.")


class UserAlreadyExistsError(Exception):
    """Raised when a username or email already exists in Keycloak."""

    def __init__(self, username: str) -> None:
        super().__init__(f"User '{username}' already exists.")


class PlatformAdminRootOnlyError(Exception):
    """Raised when a non-root caller tries to grant or revoke `platform_admin`.

    PLATFORM-ADMIN-DELEGATION-RFC.md §3: the `platform_admin` population is
    managed exclusively by the bootstrap root (`platformbootstrap.completed_by`)
    — appointed admins can neither appoint other admins nor revoke them.
    """

    def __init__(self) -> None:
        super().__init__("Only the bootstrap root can grant or revoke platform_admin.")


class PlatformRoleRootProtectedError(Exception):
    """Raised when an action targets the bootstrap root identity.

    PLATFORM-ADMIN-DELEGATION-RFC.md §3: the root is unrevocable for every
    caller, itself included — root self-demotion would be irreversible because
    bootstrap never reopens. Guards both the `platform_admin` revocation route
    and `DELETE /users/{user_id}` (deleting the root's Keycloak account would
    freeze the platform_admin population the same irreversible way).
    """

    def __init__(self) -> None:
        super().__init__(
            "The bootstrap root identity is protected: its platform_admin "
            "cannot be revoked and its account cannot be deleted."
        )


class PlatformBootstrapNotCompletedError(Exception):
    """Raised when platform_admin management is attempted before bootstrap ran.

    PLATFORM-ADMIN-DELEGATION-RFC.md §3: with no `platformbootstrap` row there
    is no root — `POST /bootstrap/platform-admin` is still open by definition
    (the marker is what closes it) and must be run first.
    """

    def __init__(self) -> None:
        super().__init__(
            "Root bootstrap has never run; run POST /bootstrap/platform-admin first."
        )


class PlatformRoleNotHeldError(Exception):
    """Raised when revoking a platform role the target user does not hold."""

    def __init__(self, user_id: str, relation: str) -> None:
        super().__init__(f"User '{user_id}' does not hold '{relation}'.")


class PlatformRolesRebacDisabledError(Exception):
    """Raised when platform-role management is attempted with ReBAC disabled.

    Mirrors `BootstrapRebacDisabledError`: with ReBAC disabled every write is
    a silent no-op (`NoopRebacEngine`) and every read is a
    `RebacDisabledResult`, so the surface must refuse instead of pretending.
    """

    def __init__(self) -> None:
        super().__init__("ReBAC is disabled; platform roles cannot be managed.")


class PlatformRoleRelation(str, Enum):
    """The org-level role relations the platform-roles surface manages.

    Deliberately narrower than `RelationType`: this surface must never write
    any other relation shape onto `organization:fred`. A new role costs a
    member here *and* an entry in `product/service.py::_PLATFORM_ROLE_CHECKS`
    — without the second, bootstrap never reports the role as held.
    """

    PLATFORM_ADMIN = RelationType.PLATFORM_ADMIN.value
    PLATFORM_OBSERVER = RelationType.PLATFORM_OBSERVER.value
    TEAM_MANAGER = RelationType.TEAM_MANAGER.value
    PLATFORM_ACCESS_MANAGER = RelationType.PLATFORM_ACCESS_MANAGER.value
    FEATURE_MANAGER = RelationType.FEATURE_MANAGER.value
    PROMPT_EDITOR = RelationType.PROMPT_EDITOR.value
    TRACE_READER = RelationType.TRACE_READER.value
    COMPLIANCE_OFFICER = RelationType.COMPLIANCE_OFFICER.value

    def to_relation(self) -> RelationType:
        return RelationType(self.value)


class GrantPlatformRoleRequest(BaseModel):
    """Payload for `POST /users/{user_id}/platform-roles`."""

    relation: PlatformRoleRelation


class PlatformRoleHolder(BaseModel):
    """One user holding at least one platform role (RFC §3.1)."""

    user: "UserSummary"
    relations: list[PlatformRoleRelation]
    is_bootstrap_root: bool = False


class PlatformRolesResponse(BaseModel):
    """Response of `GET /users/platform-roles` (RFC §3.1).

    `caller_is_bootstrap_root` is a display convenience for the admin UI —
    the backend guards never rely on it.
    """

    holders: list[PlatformRoleHolder]
    caller_is_bootstrap_root: bool


class UserSummary(BaseModel):
    """Normalized user projection returned by Control Plane APIs."""

    id: str
    first_name: str | None = None
    last_name: str | None = None
    username: str | None = None
    email: str | None = None
    avatar_image_url: str | None = None

    @classmethod
    def from_keycloak_user(cls, user: Any) -> "UserSummary":
        """
        Build a user summary from the authenticated Keycloak user object.

        Why this helper exists:
        - control-plane bootstrap endpoints already work with authenticated
          `KeycloakUser` values and should not rebuild user projections inline

        How to use it:
        - pass the current authenticated user dependency result

        Example:
        - `summary = UserSummary.from_keycloak_user(current_user)`
        """

        return cls(
            id=str(getattr(user, "uid")),
            username=getattr(user, "username", None),
        )

    @classmethod
    def from_raw_user(cls, raw_user: dict[str, Any]) -> "UserSummary":
        """Build a user summary from a raw Keycloak user payload."""
        user_id = raw_user.get("id")
        if not user_id:
            raise ValueError("Cannot build UserSummary without an 'id'.")

        def _sanitize(value: object) -> str | None:
            if value is None:
                return None
            text = str(value).strip()
            return text or None

        return cls(
            id=user_id,
            first_name=_sanitize(raw_user.get("firstName")),
            last_name=_sanitize(raw_user.get("lastName")),
            username=_sanitize(raw_user.get("username")),
            email=_sanitize(raw_user.get("email")),
        )


class CreateUserRequest(BaseModel):
    """Minimal payload to create a user for temporary bootstrap workflows."""

    username: str = Field(..., min_length=1)
    email: str = Field(..., min_length=1)
    password: str = Field(..., min_length=1)
    first_name: str | None = None
    last_name: str | None = None
    enabled: bool = True

    def to_keycloak_payload(self) -> dict[str, object]:
        """Return the Keycloak-compatible user payload."""
        return {
            "username": self.username,
            "email": self.email,
            "enabled": self.enabled,
            "firstName": self.first_name,
            "lastName": self.last_name,
            "credentials": [
                {
                    "type": "password",
                    "value": self.password,
                    "temporary": False,
                }
            ],
        }
