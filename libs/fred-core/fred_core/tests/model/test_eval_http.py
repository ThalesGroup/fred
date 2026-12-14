# Copyright Thales 2026
# Licensed under the Apache License, Version 2.0.

import asyncio
from types import SimpleNamespace

import httpx
import pytest
from fred_core.model import eval_http
from fred_core.model.eval_http import EvalModelClient

CHAT = "https://provider.test/v1/chat/completions"


@pytest.mark.asyncio
async def test_throttled_stream_retries_only_rejected_request(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    delays: list[float] = []
    calls: list[bytes] = []
    rejected: list[httpx.Response] = []

    async def sleep(seconds: float) -> None:
        assert rejected[-1].is_closed
        delays.append(seconds)

    monkeypatch.setattr(
        eval_http, "time", SimpleNamespace(monotonic=lambda: sum(delays))
    )
    monkeypatch.setattr(eval_http, "asyncio", SimpleNamespace(sleep=sleep))

    def reply(request: httpx.Request) -> httpx.Response:
        calls.append(request.content)
        if len(calls) <= 10:
            headers = {
                1: {"Retry-After": "125", "retry-after-ms": "invalid"},
                2: {"Retry-After": "1", "retry-after-ms": "60000"},
            }.get(len(calls), {})
            rejected.append(
                httpx.Response(429, headers=headers, stream=httpx.ByteStream(b"busy"))
            )
            return rejected[-1]
        return httpx.Response(200, stream=httpx.ByteStream(b"data: done\n\n"))

    async with EvalModelClient(transport=httpx.MockTransport(reply)) as client:
        async with client.stream("POST", CHAT, json={"stream": True}) as response:
            assert not response.is_stream_consumed
            assert await response.aread() == b"data: done\n\n"
    assert len(calls) == 11 and len(set(calls)) == 1
    assert delays[0] >= 125
    assert 60 <= delays[1] <= 61
    assert 30 <= delays[-1] <= 61


@pytest.mark.asyncio
async def test_cooldown_shared_per_origin_and_cancellable() -> None:
    calls: list[str] = []
    first = asyncio.Event()

    def reply(request: httpx.Request) -> httpx.Response:
        calls.append(request.url.host)
        if len(calls) == 1:
            first.set()
            return httpx.Response(429, headers={"Retry-After": "3600"})
        return httpx.Response(200)

    async with EvalModelClient(transport=httpx.MockTransport(reply)) as client:
        task = asyncio.create_task(client.post(CHAT, json={}))
        await asyncio.wait_for(first.wait(), timeout=1)
        sibling = asyncio.create_task(client.post(CHAT, json={}))
        await asyncio.sleep(0)
        await asyncio.wait_for(
            client.post("https://other.test/v1/responses", json={}), timeout=1
        )
        for pending in (task, sibling):
            pending.cancel()
            with pytest.raises(asyncio.CancelledError):
                await pending
    assert calls == ["provider.test", "other.test"]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("status", "body"),
    [(429, {"error": {"type": "insufficient_quota"}}), (403, {}), (503, {})],
)
async def test_terminal_response_remains_readable(status: int, body: dict) -> None:
    def reply(request: httpx.Request) -> httpx.Response:
        return httpx.Response(status, json=body)

    async with EvalModelClient(transport=httpx.MockTransport(reply)) as client:
        response = await asyncio.wait_for(client.post(CHAT, json={}), timeout=1)
        assert response.status_code == status and response.json() == body


@pytest.mark.asyncio
async def test_partial_stream_failure_does_not_replay() -> None:
    calls = 0

    class BrokenStream(httpx.AsyncByteStream):
        async def __aiter__(self):
            yield b"data: started\n\n"
            raise httpx.ReadError("disconnected")

    def reply(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        return httpx.Response(200, stream=BrokenStream())

    async with EvalModelClient(transport=httpx.MockTransport(reply)) as client:
        with pytest.raises(httpx.ReadError):
            await client.post(CHAT, json={})
    assert calls == 1


@pytest.mark.asyncio
async def test_workers_can_still_call_provider_in_parallel() -> None:
    barrier = asyncio.Barrier(10)

    async def reply(request: httpx.Request) -> httpx.Response:
        await barrier.wait()
        return httpx.Response(200)

    async with EvalModelClient(transport=httpx.MockTransport(reply)) as client:
        async with asyncio.timeout(2):
            responses = await asyncio.gather(
                *(client.post(CHAT, json={}) for _ in range(10))
            )
    assert all(response.is_success for response in responses)
