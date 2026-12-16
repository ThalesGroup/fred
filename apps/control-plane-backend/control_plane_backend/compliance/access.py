# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

from fastapi import HTTPException
from fred_core import ORGANIZATION_ID, KeycloakUser, OrganizationPermission, RebacEngine

from control_plane_backend.users.schemas import UserSummary


async def require_compliance_access(rebac: RebacEngine, user: KeycloakUser) -> None:
    if not rebac.enabled:
        raise HTTPException(403, "compliance_export_requires_rebac")
    await rebac.check_user_permission_or_raise(
        user,
        OrganizationPermission.CAN_EXPORT_COMPLIANCE,
        ORGANIZATION_ID,
        consistency_token=RebacEngine.HIGHER_CONSISTENCY,
    )


def person_name(person: UserSummary) -> str | None:
    full_name = " ".join(part for part in (person.first_name, person.last_name) if part)
    for candidate in (full_name, person.username, person.email):
        if candidate and (name := candidate.strip()) and name != person.id:
            return name
    return None
