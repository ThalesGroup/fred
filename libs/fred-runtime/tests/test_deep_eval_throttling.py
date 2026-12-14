# Copyright Thales 2026
# Licensed under the Apache License, Version 2.0.

import asyncio
from types import SimpleNamespace
from unittest.mock import MagicMock

import httpx
import pytest
from deepagents.backends import StateBackend
from deepagents.middleware.summarization import create_summarization_middleware
from fred_core.model import eval_http
from fred_core.model.http_capture import active_http_capture
from fred_core.model.streamed_tool_call_ids import AsyncToolCallIdTransport
from fred_runtime.app import conversation_trace_artifacts as traces
from langchain_core.messages import HumanMessage
from langchain_openai import ChatOpenAI
from pydantic import SecretStr


@pytest.mark.asyncio
async def test_deep_compaction_survives_repeated_provider_throttling(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls: list[bytes] = []
    elapsed = 0.0

    async def sleep(seconds: float) -> None:
        nonlocal elapsed
        elapsed += seconds

    monkeypatch.setattr(eval_http, "time", SimpleNamespace(monotonic=lambda: elapsed))
    monkeypatch.setattr(eval_http, "asyncio", SimpleNamespace(sleep=sleep))

    def provider(request: httpx.Request) -> httpx.Response:
        calls.append(request.content)
        if len(calls) <= 5:
            return httpx.Response(429, json={"type": "rate_limited", "code": "1300"})
        return httpx.Response(
            200,
            headers={"content-type": "text/event-stream"},
            stream=httpx.ByteStream(
                b'data: {"id":"summary","model":"test","choices":[{"index":0,'
                b'"delta":{"role":"assistant","content":"Saved context"},"finish_reason":"stop"}]}\n\n'
                b"data: [DONE]\n\n"
            ),
        )

    transport = AsyncToolCallIdTransport(httpx.MockTransport(provider))
    async with eval_http.EvalModelClient(transport=transport) as client:
        model = ChatOpenAI(
            model="test",
            api_key=SecretStr("test"),
            base_url="https://provider.test/v1",
            http_async_client=client,
            streaming=True,
            max_retries=0,
        )
        middleware = create_summarization_middleware(model, StateBackend())
        monkeypatch.setattr(traces, "TRACE_MAX_HTTP_ATTEMPTS", 2)
        buffer = traces.HttpTurnBuffer(block_writer=MagicMock())
        token = active_http_capture.set(traces.ModelHttpCapture(buffer, "call", "test"))
        try:
            summary = await asyncio.wait_for(
                middleware._acreate_summary([HumanMessage(content="Earlier work")]),
                timeout=5,
            )
        finally:
            active_http_capture.reset(token)
        assert len(buffer.attempts) == 2 and buffer.incomplete
        assert summary == "Saved context"
        assert len(calls) == 6 and len(set(calls)) == 1
