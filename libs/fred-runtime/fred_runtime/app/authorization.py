# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Fresh Control Plane decisions for independent pod administration operations."""

from collections.abc import Sequence
from uuid import UUID

import httpx
from fastapi import HTTPException
from fred_core.logs.propagation import outbound_context_headers
from fred_core.security.control_plane import allowed_response, authorization_request

from fred_runtime.runtime_context import get_runtime_context


async def is_allowed(
    authorization: str | None, permission: str, *, space_id: str | None = None
) -> bool:
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(401, "credential_required")
    runtime = get_runtime_context().config
    if not runtime.control_plane_url or runtime.control_plane_http_client is None:
        raise HTTPException(503, "authorization_unavailable")
    body = {"permission": permission}
    if space_id is not None:
        body["space_id"] = space_id
    result = await authorization_request(
        runtime.control_plane_http_client,
        f"{runtime.control_plane_url.rstrip('/')}/authorize/{'space' if space_id is not None else 'platform'}",
        body,
        headers={"Authorization": authorization},
        auth=None,
    )
    return allowed_response(result)


async def require_permission(
    authorization: str | None, permission: str, *, space_id: str | None = None
) -> None:
    if not await is_allowed(authorization, permission, space_id=space_id):
        raise HTTPException(403, "access_denied")


async def callable_agents(
    authorization: str | None, space_id: str | None, agent_instance_ids: Sequence[str]
) -> list[str]:
    """Use CP's filtered profiles for save-time validation, without a turn grant."""
    if not space_id:
        raise HTTPException(422, "space_id_required")
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(401, "credential_required")
    runtime = get_runtime_context().config
    client = runtime.control_plane_http_client
    if not runtime.control_plane_url or client is None:
        raise HTTPException(503, "authorization_unavailable")
    try:
        response = await client.post(
            f"{runtime.control_plane_url.rstrip('/')}/spaces/{UUID(space_id)}/agent-instances/profiles",
            json={"agent_instance_ids": list(agent_instance_ids)},
            headers={**outbound_context_headers(), "Authorization": authorization},
            auth=None,
            follow_redirects=False,
            timeout=10,
        )
        if response.status_code in (401, 403):
            raise HTTPException(response.status_code, "access_denied")
        response.raise_for_status()
        return [str(UUID(item["agent_instance_id"])) for item in response.json()]
    except (httpx.HTTPError, ValueError, TypeError, KeyError) as exc:
        raise HTTPException(503, "authorization_unavailable") from exc
