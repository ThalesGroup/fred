# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
from fastapi import FastAPI, HTTPException, Request
from fastapi.testclient import TestClient
from fred_capability_web_research.router import build_router
from fred_sdk.contracts.runtime import (
    CAPABILITY_TEAM_AUTHORIZER_STATE,
    CAPABILITY_WEB_RESEARCH_SETTINGS_STATE,
    CapabilityTeamAuthorizer,
)
from fred_sdk.contracts.web_research import (
    WebResearchSettings,
    WebResearchSettingsPort,
    WebResearchSettingsView,
)

VIEW = WebResearchSettingsView(
    defaults=WebResearchSettings(quota_period="day"),
    overrides=WebResearchSettings(),
    effective=WebResearchSettings(quota_period="day"),
)


class Authorizer(CapabilityTeamAuthorizer):
    def __init__(self, manager: bool) -> None:
        self.manager = manager

    async def require_agent_editor(self, team_id: str) -> None:
        del team_id

    async def require_capability_manager(self) -> None:
        if not self.manager:
            raise HTTPException(status_code=403, detail="denied")


class Port(WebResearchSettingsPort):
    def __init__(self) -> None:
        self.written: list[WebResearchSettings] = []

    async def read(self) -> WebResearchSettingsView:
        return VIEW

    async def write(self, overrides: WebResearchSettings) -> WebResearchSettingsView:
        if overrides.activity_retention_days == 1:
            raise ValueError("activity_retention_days: too short")
        self.written.append(overrides)
        return VIEW.model_copy(update={"overrides": overrides})


def client(*, manager: bool = True, port: Port | None = None) -> TestClient:
    app = FastAPI()

    @app.middleware("http")
    async def bind(request: Request, call_next):  # the pod binds these before routes
        setattr(request.state, CAPABILITY_TEAM_AUTHORIZER_STATE, Authorizer(manager))
        if port is not None:
            setattr(request.state, CAPABILITY_WEB_RESEARCH_SETTINGS_STATE, port)
        return await call_next(request)

    app.include_router(build_router())
    return TestClient(app)


def test_capability_managers_read_and_replace_the_overrides():
    port = Port()
    api = client(port=port)
    initial = api.get("/platform/settings")
    assert initial.status_code == 200
    assert initial.json()["effective"]["quota_period"] == "day"
    assert initial.json()["overrides"] == {}

    overrides = {"quota_period": "month", "max_searches_per_user": None}
    response = api.put("/platform/settings", json=overrides)
    assert response.status_code == 200
    assert response.json()["overrides"] == overrides
    assert port.written[0].model_dump(exclude_unset=True) == overrides


def test_provider_url_is_deployment_only():
    port = Port()
    response = client(port=port).put(
        "/platform/settings", json={"provider_url": "https://search.example"}
    )
    assert response.status_code == 422
    assert response.json()["detail"][0]["loc"] == ["body", "provider_url"]
    assert not port.written


def test_other_callers_are_refused():
    assert (
        client(manager=False, port=Port()).get("/platform/settings").status_code == 403
    )


def test_a_pod_without_web_research_answers_503():
    response = client().get("/platform/settings")
    assert (response.status_code, response.json()["detail"]) == (
        503,
        "web_research_unavailable",
    )


def test_rejected_settings_answer_422_with_the_reason():
    response = client(port=Port()).put(
        "/platform/settings", json={"activity_retention_days": 1}
    )
    assert (response.status_code, response.json()["detail"]) == (
        422,
        "activity_retention_days: too short",
    )
