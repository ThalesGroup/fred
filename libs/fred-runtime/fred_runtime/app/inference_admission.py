# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Private Control Plane admission shared by model calls without a conversation."""

from typing import Any, TypeVar

import httpx
from fastapi import HTTPException
from pydantic import BaseModel

from fred_runtime.common.outbound_credentials import (
    DelegatedCredentialProvider,
    OutboundCredentialProvider,
)
from fred_runtime.runtime_context import RuntimeConfig

T = TypeVar("T", bound=BaseModel)


async def request_admission(
    config: RuntimeConfig,
    credentials: OutboundCredentialProvider | None,
    person: str,
    agent: str,
    path: str,
    contract: type[T],
    *,
    body: dict[str, Any] | None = None,
) -> T:
    if (
        not isinstance(credentials, DelegatedCredentialProvider)
        or not config.control_plane_url
        or config.control_plane_http_client is None
    ):
        raise HTTPException(503, "Trusted inference admission is unavailable")
    call = await credentials.credentials()
    params = dict(call.parameters or {})
    if params.get("person") != person or params.get("agent") != agent:
        raise HTTPException(403, "Inference delegation mismatch")
    lease = await credentials.get_token_lease()
    try:
        response = await config.control_plane_http_client.post(
            f"{config.control_plane_url.rstrip('/')}{path}",
            headers={"Authorization": f"Bearer {lease.token}"},
            params=params,
            auth=httpx.Auth(),
            follow_redirects=False,
            **({"json": body} if body is not None else {}),
        )
        if response.status_code != 200:
            code = response.status_code
            raise HTTPException(
                code if code in (403, 404, 409, 422) else 503,
                "Inference admission was refused or unavailable",
            )
        admission = contract.model_validate(response.json())
    except (httpx.HTTPError, ValueError):
        raise HTTPException(
            503, "Inference admission is unavailable or incomplete"
        ) from None
    await credentials.credentials()
    if getattr(admission, "subject_id", None) != person or getattr(
        admission, "run_id", None
    ) != params.get("run"):
        raise HTTPException(403, "Inference admission mismatch")
    return admission
