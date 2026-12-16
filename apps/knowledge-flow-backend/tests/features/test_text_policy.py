# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Provider decisions must survive the internal text route without raw content."""

from types import SimpleNamespace
from unittest.mock import AsyncMock

import httpx
import pytest
from fastapi import FastAPI
from langchain_core.messages import AIMessage

from knowledge_flow_backend.features.text.controller import TextController, _worker_principal_context


@pytest.mark.asyncio
@pytest.mark.parametrize("case", ["protection", "filtered", "validation", "unavailable", "ok"])
async def test_internal_text_policy(case, monkeypatch):
    invoke = AsyncMock(return_value=AIMessage(content="answer"))
    if case == "filtered":
        invoke.return_value = AIMessage(content="private", response_metadata={"finish_reason": "content_filter"})
    elif case != "ok":
        request = httpx.Request("POST", "https://example.org")
        error = {"type": "Dataprotection", "code": "Stopped", "param": "scanDetected", "message": "private"}
        if case == "validation":
            error["param"] = "other"
        response = httpx.Response(503 if case == "unavailable" else 422, request=request, json={"error": error})
        invoke.side_effect = httpx.HTTPStatusError("private", request=request, response=response)

    model = SimpleNamespace(ainvoke=invoke, metadata={"fred_model_provider": "azure-apim"})
    app = FastAPI()
    controller = TextController(app.router, SimpleNamespace(get_utility_model=lambda: model))
    monkeypatch.setattr(controller, "_require_worker", lambda _: None)
    app.dependency_overrides[_worker_principal_context] = lambda: None
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        result = await client.post("/internal/text/complete", json={"system": "role", "user": "private"})
    invoke.assert_awaited_once()
    assert "private" not in result.text
    if case in ("validation", "unavailable"):
        assert result.status_code == 503
    elif case == "ok":
        assert result.json() == {"text": "answer"}
    else:
        assert result.status_code == 422
        detail = result.json()["detail"]
        assert detail["notice"]["kind"] == ("content_blocked" if case == "protection" else "output_filtered")
        assert detail["reason"] == ("thales_data_protection" if case == "protection" else None)
