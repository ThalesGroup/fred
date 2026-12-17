# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

import asyncio
import logging
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import httpx
import pytest
from fred_runtime.app import conversation_trace


@pytest.mark.asyncio
@pytest.mark.parametrize("failure", [401, 403, 503, "connection", "storage"])
async def test_cleanup_reports_outage_once_then_recovery(monkeypatch, caplog, failure):
    # An isolated failure is quiet; two outage/recovery cycles each emit one pair.
    outcomes = iter([False, True, False, False, False, True, True, False, False, True])
    calls = 0
    work = {
        "id": str(uuid4()),
        "lease": str(uuid4()),
        "session_id": "synthetic",
        "refs": ["opaque"],
        "measure": False,
    }

    def respond(request):
        nonlocal calls
        calls += 1
        healthy = next(outcomes)
        if healthy:
            return httpx.Response(200, content=b"null")
        if failure == "connection":
            raise httpx.ConnectError("private payload", request=request)
        if failure == "storage":
            return httpx.Response(200, json=work)
        return httpx.Response(failure, text="private payload")

    async def sleep(_):
        if calls == 10:
            raise asyncio.CancelledError

    monkeypatch.setattr(conversation_trace.asyncio, "sleep", sleep)
    caplog.set_level(logging.INFO, logger=conversation_trace.__name__)
    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as http:
        client = conversation_trace.ConversationTraceClient.__new__(
            conversation_trace.ConversationTraceClient
        )
        client._client = http
        client._url = "http://control-plane.invalid/cleanup-test"
        client._auth = None
        client.artifacts = MagicMock()
        client._clean_storage_unit = AsyncMock(return_value=False)
        with pytest.raises(asyncio.CancelledError):
            await client._clean_storage()
    records = [r for r in caplog.records if r.name == conversation_trace.__name__]
    assert [r.levelno for r in records] == [logging.WARNING, logging.INFO] * 2
    assert [r.getMessage().rsplit("_", 1)[-1] for r in records] == [
        "unavailable",
        "recovered",
    ] * 2
    assert "private" not in caplog.text
    assert all(r.exc_info is None for r in records)
