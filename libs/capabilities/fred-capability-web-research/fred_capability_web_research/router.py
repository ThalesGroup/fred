# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Admin > Features routes: the platform settings of the pod's web research engine."""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from fred_sdk.contracts.runtime import (
    CapabilityTeamAuthorizer,
    capability_team_authorizer,
    capability_web_research_settings,
)
from fred_sdk.contracts.web_research import (
    WebResearchSettings,
    WebResearchSettingsPort,
    WebResearchSettingsView,
)


def _available(port: WebResearchSettingsPort | None) -> WebResearchSettingsPort:
    if port is None:
        raise HTTPException(status_code=503, detail="web_research_unavailable")
    return port


def build_router() -> APIRouter:
    router = APIRouter()

    @router.get(
        "/platform/settings",
        response_model=WebResearchSettingsView,
        response_model_exclude_unset=True,
        operation_id="getWebResearchPlatformSettings",
    )
    async def get_settings(
        authorizer: CapabilityTeamAuthorizer = Depends(capability_team_authorizer),
        port: WebResearchSettingsPort | None = Depends(
            capability_web_research_settings
        ),
    ) -> WebResearchSettingsView:
        """Deployment defaults, Admin > Features overrides and the effective policy."""
        await authorizer.require_capability_manager()
        return await _available(port).read()

    @router.put(
        "/platform/settings",
        response_model=WebResearchSettingsView,
        response_model_exclude_unset=True,
        operation_id="putWebResearchPlatformSettings",
    )
    async def put_settings(
        body: WebResearchSettings,
        authorizer: CapabilityTeamAuthorizer = Depends(capability_team_authorizer),
        port: WebResearchSettingsPort | None = Depends(
            capability_web_research_settings
        ),
    ) -> WebResearchSettingsView:
        """Replace the overrides; an absent field falls back to the deployment value."""
        await authorizer.require_capability_manager()
        try:
            return await _available(port).write(body)
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from None

    return router
