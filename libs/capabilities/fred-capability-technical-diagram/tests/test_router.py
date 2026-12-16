# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

from unittest.mock import AsyncMock
from uuid import uuid4

import httpx
import pytest
from fastapi import FastAPI, HTTPException
from fred_capability_technical_diagram import router
from fred_core import KeycloakUser


@pytest.mark.asyncio
async def test_routes_delegate_access_and_return_exact_published_xml(monkeypatch):
    app = FastAPI()
    app.include_router(router.build_router())
    user = KeycloakUser(uid="viewer", username="viewer", roles=[])
    app.dependency_overrides[router.authenticate_request] = lambda: user
    authorize = AsyncMock()
    monkeypatch.setattr(router, "authorize_history_read", authorize)
    read = AsyncMock(return_value=None)
    listing = AsyncMock(return_value=[])
    monkeypatch.setattr(router.DiagramStore, "__init__", lambda self: None)
    monkeypatch.setattr(router.DiagramStore, "read", read)
    monkeypatch.setattr(router.DiagramStore, "list", listing)
    sid, diagram, revision = str(uuid4()), str(uuid4()), "a" * 64
    path = f"/sessions/{sid}/diagrams"
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        response = await client.get(
            path + "?space_id=space", headers={"Authorization": "Bearer token"}
        )
        assert response.status_code == 200 and response.json() == []
        authorize.assert_awaited_once_with(sid, user, "Bearer token", space_id="space")
        assert (
            await client.get(path + f"/{diagram}/revisions/{revision}")
        ).status_code == 404
        authorize.side_effect = HTTPException(404, "Conversation unavailable")
        read.reset_mock()
        assert (
            await client.get(path + f"/{diagram}/revisions/{revision}")
        ).status_code == 404
        read.assert_not_awaited()
        authorize.side_effect = None
        from types import SimpleNamespace

        read.return_value = SimpleNamespace(xml=b"<mxfile><diagram/></mxfile>")
        response = await client.get(path + f"/{diagram}/revisions/{revision}")
        assert response.content == read.return_value.xml
        assert response.headers["content-type"] == router.MIME
        assert response.headers["cache-control"] == "private, no-store"
        read.assert_awaited_once_with(sid, diagram, revision)
