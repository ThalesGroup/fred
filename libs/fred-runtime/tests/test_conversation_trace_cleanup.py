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
@pytest.mark.parametrize("measure", [False, True])
async def test_cleanup_reports_outage_once_then_recovery(
    monkeypatch, caplog, failure, measure
):
    # Empty polls between leased retries must neither hide an outage nor claim recovery.
    outcomes = [
        False,
        None,
        True,
        False,
        None,
        False,
        None,
        False,
        True,
        None,
        False,
        None,
        False,
        True,
    ]
    remaining = iter(outcomes)
    healthy = None
    calls = 0
    work = {
        "id": str(uuid4()),
        "lease": str(uuid4()),
        "session_id": "synthetic",
        "refs": [uuid4().hex],
        "measure": measure,
    }

    def respond(request):
        nonlocal calls, healthy
        if request.method == "PUT":
            return httpx.Response(200)
        calls += 1
        healthy = next(remaining)
        if healthy is None:
            return httpx.Response(200, content=b"null")
        if healthy:
            return httpx.Response(200, json=work)
        if failure == "connection":
            raise httpx.ConnectError("private payload", request=request)
        if failure == "storage":
            return httpx.Response(200, json=work)
        return httpx.Response(failure, text="private payload")

    async def storage_operation(*_):
        if not healthy:
            raise OSError("private storage payload")
        return 0

    async def sleep(_):
        # Inspect intermediate states: a later successful unit must not mask a false recovery.
        records = [r for r in caplog.records if r.name == conversation_trace.__name__]
        expected = []
        if calls >= 6:
            expected.append(logging.WARNING)
        if calls >= 9:
            expected.append(logging.INFO)
        if calls >= 13:
            expected.append(logging.WARNING)
        if calls >= 14:
            expected.append(logging.INFO)
        assert [r.levelno for r in records] == expected
        if calls == len(outcomes):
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
        client.artifacts = MagicMock(
            erase=AsyncMock(side_effect=storage_operation),
            measure=AsyncMock(side_effect=storage_operation),
        )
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
