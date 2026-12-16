# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Dedicated-pod waits through the real admitted model and observed HTTP stack."""

import asyncio
import json
import threading
from datetime import datetime, timedelta, timezone
from email.utils import format_datetime
from types import SimpleNamespace
from typing import cast
from unittest.mock import MagicMock

import httpx
import pytest
import pytest_asyncio
from deepagents.backends import StateBackend
from deepagents.middleware.summarization import create_summarization_middleware
from fred_core.conversation_trace import TRACE_MAX_HTTP_ATTEMPTS
from fred_core.model import factory as core_factory
from fred_core.model.http_capture import active_http_capture
from fred_core.model.http_clients import TransportTuning
from fred_core.model.streamed_tool_call_ids import AsyncToolCallIdTransport
from fred_runtime.app import conversation_trace_artifacts as traces
from fred_runtime.app.agent_app import _build_chat_model_factory
from fred_runtime.app.config import AgentPodConfig, PodAIConfig
from fred_runtime.model_routing import guard
from fred_runtime.model_routing import provider as routed_provider
from fred_runtime.model_routing.provider import RoutedChatModelFactory
from fred_runtime.runtime_support.authority import AuthorityLostError
from fred_runtime.runtime_support.run_scope import RunScope
from langchain_core.messages import HumanMessage
from langchain_openai import ChatOpenAI
from openai import APIConnectionError, RateLimitError
from pydantic import ValidationError
from test_inference_admission import build
from test_inference_connection import (
    API_KEY,
    API_KEY_ENV,
    APIM_CHAT,
    APIM_RESPONSES,
    CLIENT_SECRET,
    CLIENT_SECRET_ENV,
    COMPATIBLE,
    GATEWAY,
    GATEWAY_KEY,
    GATEWAY_KEY_ENV,
    OLLAMA,
    Credential,
    _reply,
    admission_of,
    local_binding,
    turn,
)


@pytest_asyncio.fixture
async def provider(monkeypatch):
    state = SimpleNamespace(calls=[], responses=[], reply=_reply)

    async def send(request):
        # Copy headers: the request itself is deliberately reused.
        state.calls.append((request.content, dict(request.headers)))
        response = state.reply(request)
        if asyncio.iscoroutine(response):
            response = await response
        state.responses.append(response)
        return response

    async with httpx.AsyncClient(
        transport=AsyncToolCallIdTransport(httpx.MockTransport(send))
    ) as asynchronous:
        with httpx.Client(transport=httpx.MockTransport(_reply)) as sync:
            monkeypatch.setattr(
                core_factory,
                "get_shared_stack",
                lambda *a, **k: (
                    TransportTuning(httpx.Limits(), httpx.Timeout(10)),
                    sync,
                    asynchronous,
                ),
            )
            monkeypatch.setenv(API_KEY_ENV, API_KEY)
            monkeypatch.setenv(GATEWAY_KEY_ENV, GATEWAY_KEY)
            yield state


@pytest.fixture
def clock(monkeypatch):
    state = SimpleNamespace(now=0.0, sleeps=[])

    async def sleep(seconds):
        state.sleeps.append(seconds)
        state.now += seconds
        await asyncio.sleep(0)

    monkeypatch.setattr(guard, "time", SimpleNamespace(monotonic=lambda: state.now))
    monkeypatch.setattr(
        guard, "asyncio", SimpleNamespace(sleep=sleep, to_thread=asyncio.to_thread)
    )
    return state


def factory(*names, enabled=True):
    return RoutedChatModelFactory(
        credentials=tuple(local_binding(name) for name in (names or (COMPATIBLE,))),
        wait_for_model_capacity=enabled,
    )


def throttle(headers=None, body=None):
    return httpx.Response(
        429,
        headers=headers or {"retry-after-ms": "1"},
        stream=httpx.ByteStream(
            json.dumps(body or {"type": "rate_limited", "code": "1300"}).encode()
        ),
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("name", [COMPATIBLE, OLLAMA, GATEWAY])
async def test_retries_preserve_buffered_payload_and_auth(provider, clock, name):
    provider.reply = lambda request: (
        throttle() if len(provider.calls) <= 6 else _reply(request)
    )
    binding = admission_of(name)
    with turn(binding):
        model = build(factory(name), binding)
        result = await model.ainvoke("question")
    assert result.content == "simulated answer"
    assert len(provider.calls) == 7
    assert len({body for body, _ in provider.calls}) == 1
    assert all(headers == provider.calls[0][1] for _, headers in provider.calls)
    headers = provider.calls[0][1]
    if name in (OLLAMA, GATEWAY):
        assert "authorization" not in headers
    if name == GATEWAY:
        assert GATEWAY_KEY in headers.values()
    assert all(response.is_closed for response in provider.responses)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("headers", "expected"),
    [
        ({"retry-after-ms": "1500", "retry-after": "99"}, 1.5),
        ({"retry-after-ms": "NaN", "retry-after": "0.5"}, 0.5),
        ({"retry-after-ms": "-1", "retry-after": "0.5"}, 0.5),
        ({"retry-after-ms": "broken", "retry-after": "0.5"}, 0.5),
    ],
)
async def test_retry_hint_priority(provider, clock, headers, expected):
    provider.reply = lambda request: (
        throttle(headers) if len(provider.calls) == 1 else _reply(request)
    )
    binding = admission_of(COMPATIBLE)
    with turn(binding):
        await build(factory(), binding).ainvoke("question")
    assert clock.now == pytest.approx(expected)
    assert max(clock.sleeps) <= 0.25


@pytest.mark.asyncio
async def test_http_date_and_capped_jitter_fallback(provider, clock, monkeypatch):
    raw = format_datetime(datetime.now(timezone.utc) + timedelta(seconds=30))
    provider.reply = lambda request: (
        throttle({"retry-after": raw}) if len(provider.calls) == 1 else _reply(request)
    )
    binding = admission_of(COMPATIBLE)
    with turn(binding):
        await build(factory(), binding).ainvoke("question")
    assert 28 <= clock.now <= 30
    bounds = []

    def jitter(low, high):
        bounds.append((low, high))
        return high

    monkeypatch.setattr(guard.random, "uniform", jitter)
    provider.calls.clear()
    provider.reply = lambda request: (
        throttle({"retry-after": "inf"})
        if len(provider.calls) <= 8
        else _reply(request)
    )
    with turn(binding):
        await build(factory(), binding).ainvoke("question")
    assert bounds == [(x / 2, x) for x in (2, 4, 8, 16, 32, 60, 60, 60)]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("headers", "body"),
    [
        ({"x-should-retry": "false"}, None),
        (None, {"error": {"code": "insufficient_quota"}}),
        (None, {"type": "billing_hard_limit_reached"}),
    ],
)
async def test_permanent_rejections_return_to_sdk(provider, clock, headers, body):
    provider.reply = lambda request: throttle(headers, body)
    binding = admission_of(COMPATIBLE)
    with turn(binding):
        model = build(factory(), binding)
        cast(ChatOpenAI, model).root_async_client.max_retries = 0
        with pytest.raises(RateLimitError) as caught:
            await model.ainvoke("question")
        response = caught.value.response
    assert response.status_code == 429
    assert response.json()
    assert response.is_closed
    assert len(provider.calls) == 1 and not clock.sleeps


@pytest.mark.asyncio
async def test_default_mode_leaves_sdk_retry_budget_unchanged(provider, clock):
    provider.reply = lambda request: throttle()
    binding = admission_of(COMPATIBLE)
    with turn(binding):
        model = build(factory(enabled=False), binding)
        with pytest.raises(RateLimitError):
            await model.ainvoke("question")
        assert (
            len(provider.calls)
            == cast(ChatOpenAI, model).root_async_client.max_retries + 1
        )
    assert not clock.sleeps


@pytest.mark.asyncio
@pytest.mark.parametrize("stop", [False, True])
async def test_cancel_or_local_stop_during_wait_releases_response(
    provider, monkeypatch, stop
):
    entered = asyncio.Event()
    release = asyncio.Event()

    async def sleep(seconds):
        assert seconds <= 0.25
        assert provider.responses[-1].is_closed
        entered.set()
        await release.wait()

    monkeypatch.setattr(guard, "asyncio", SimpleNamespace(sleep=sleep))
    provider.reply = lambda request: throttle({"retry-after": "3600"})
    binding = admission_of(COMPATIBLE)
    with turn(binding):
        model = build(factory(), binding)
        task = asyncio.create_task(model.ainvoke("q"))
        await asyncio.wait_for(entered.wait(), 2)
        if stop:
            scope = RunScope.current()
            assert scope is not None
            scope.record_stop(AuthorityLostError())
            release.set()
            with pytest.raises(AuthorityLostError):
                await asyncio.wait_for(task, 2)
        else:
            task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await task
    assert len(provider.calls) == 1


@pytest.mark.asyncio
async def test_accepted_partial_stream_is_never_replayed(provider, clock):
    class BrokenStream(httpx.AsyncByteStream):
        async def __aiter__(self):
            yield b'data: {"id":"x","model":"m","choices":[{"index":0,"delta":{"content":"partial"},"finish_reason":null}]}\n\n'
            raise httpx.ReadError("connection lost after accepted output")

    provider.reply = lambda request: httpx.Response(
        200, headers={"content-type": "text/event-stream"}, stream=BrokenStream()
    )
    chunks = []
    binding = admission_of(COMPATIBLE)
    with turn(binding):
        with pytest.raises(APIConnectionError):
            async for chunk in build(factory(), binding).astream("q"):
                chunks.append(chunk.content)
    assert "partial" in chunks
    assert len(provider.calls) == 1 and not clock.sleeps


@pytest.mark.asyncio
async def test_deep_compaction_and_observed_trace_bound(provider, clock):
    provider.reply = lambda request: (
        throttle()
        if len(provider.calls) <= TRACE_MAX_HTTP_ATTEMPTS + 2
        else _reply(request)
    )
    binding = admission_of(COMPATIBLE)
    buffer = traces.HttpTurnBuffer(block_writer=MagicMock())
    capture = traces.ModelHttpCapture(buffer, "call", "test")
    token = active_http_capture.set(capture)
    try:
        with turn(binding):
            middleware = create_summarization_middleware(
                build(factory(), binding), StateBackend()
            )
            summary = await middleware._acreate_summary(
                [HumanMessage(content="Earlier work")]
            )
    finally:
        active_http_capture.reset(token)
    assert summary == "simulated answer"
    assert len(provider.calls) == TRACE_MAX_HTTP_ATTEMPTS + 3
    assert len({body for body, _ in provider.calls}) == 1
    assert len(buffer.attempts) == TRACE_MAX_HTTP_ATTEMPTS
    assert buffer.incomplete
    assert all(attempt.status == 429 for attempt in buffer.attempts)


@pytest.mark.asyncio
async def test_sdk_retries_after_capacity_wait_cannot_bypass_trace_bound(
    provider, clock
):
    provider.reply = lambda request: (
        throttle()
        if len(provider.calls) <= TRACE_MAX_HTTP_ATTEMPTS + 2
        else throttle(body={"error": {"code": "insufficient_quota"}})
    )
    binding = admission_of(COMPATIBLE)
    buffer = traces.HttpTurnBuffer(block_writer=MagicMock())
    token = active_http_capture.set(traces.ModelHttpCapture(buffer, "call", "test"))
    try:
        with turn(binding):
            model = build(factory(), binding)
            cast(ChatOpenAI, model).root_async_client.max_retries = 2
            with pytest.raises(RateLimitError):
                await model.ainvoke("question")
    finally:
        active_http_capture.reset(token)
    assert len(provider.calls) == TRACE_MAX_HTTP_ATTEMPTS + 5
    assert len(buffer.attempts) == TRACE_MAX_HTTP_ATTEMPTS
    assert buffer.incomplete


def test_configuration_is_server_owned_strict_and_wired():
    assert not PodAIConfig().wait_for_model_capacity
    with pytest.raises(ValidationError):
        PodAIConfig.model_validate({"wait_for_model_capacity": "true"})
    configured = _build_chat_model_factory(
        AgentPodConfig.model_construct(ai=PodAIConfig(wait_for_model_capacity=True))
    )
    assert isinstance(configured, RoutedChatModelFactory)
    assert configured._resume_at == {}


@pytest.mark.asyncio
async def test_shared_cooldown_extends_without_coupling_other_sources_or_origins(
    provider,
    monkeypatch,
):
    now = 0.0
    tick = asyncio.Condition()
    b_inflight, release_b = asyncio.Event(), asyncio.Event()
    sleeping = asyncio.Queue()
    calls = []

    async def sleep(seconds):
        async with tick:
            sleeping.put_nowait(None)
            await tick.wait()

    monkeypatch.setattr(guard, "time", SimpleNamespace(monotonic=lambda: now))
    monkeypatch.setattr(guard, "asyncio", SimpleNamespace(sleep=sleep))

    async def reply(request):
        name = json.loads(request.content)["messages"][-1]["content"]
        first = not any(previous == name for previous, _ in calls)
        calls.append((name, now))
        if first and name == "a":
            await b_inflight.wait()
            return throttle({"retry-after": "10"})
        if first and name == "b":
            b_inflight.set()
            await release_b.wait()
            return throttle({"retry-after": "20"})
        return _reply(request)

    provider.reply = reply
    shared = factory(COMPATIBLE, OLLAMA)
    binding = admission_of(COMPATIBLE)
    selection = binding.inference.selection
    other_source = binding.model_copy(
        update={
            "inference": binding.inference.model_copy(
                update={
                    "selection": selection.model_copy(
                        update={
                            "key": selection.key.model_copy(
                                update={"source_id": "other-source"}
                            )
                        }
                    )
                }
            )
        }
    )
    other_origin = admission_of(OLLAMA)
    assert other_origin.inference.selection.key.source_id == selection.key.source_id

    async def invoke(name, admitted):
        with turn(admitted):
            return await build(shared, admitted).ainvoke(name)

    async with asyncio.TaskGroup() as group:
        a = group.create_task(invoke("a", binding))
        b = group.create_task(invoke("b", binding))
        await asyncio.wait_for(sleeping.get(), 2)
        release_b.set()
        await asyncio.wait_for(sleeping.get(), 2)
        c = group.create_task(invoke("c", binding))
        await asyncio.wait_for(sleeping.get(), 2)
        await asyncio.wait_for(invoke("d", other_source), 2)
        await asyncio.wait_for(invoke("e", other_origin), 2)
        assert calls == [("a", 0), ("b", 0), ("d", 0), ("e", 0)]
        # The second refusal extended 10 to 20; all three must recheck it.
        async with tick:
            now = 10
            tick.notify_all()
        for _ in range(3):
            await asyncio.wait_for(sleeping.get(), 2)
        assert not any(task.done() for task in (a, b, c))
        assert len(calls) == 4
        async with tick:
            now = 20
            tick.notify_all()
    assert sorted(calls[4:]) == [("a", 20), ("b", 20), ("c", 20)]


@pytest.mark.asyncio
async def test_cancelled_source_cooldown_expires_on_another_sources_request(
    provider, monkeypatch
):
    now = 0.0
    sleeping = asyncio.Event()
    release = asyncio.Event()

    async def sleep(seconds):
        sleeping.set()
        await release.wait()

    monkeypatch.setattr(guard, "time", SimpleNamespace(monotonic=lambda: now))
    monkeypatch.setattr(guard, "asyncio", SimpleNamespace(sleep=sleep))
    provider.reply = lambda request: (
        throttle({"retry-after": "10"})
        if json.loads(request.content)["messages"][-1]["content"] == "a"
        else _reply(request)
    )
    shared = factory()
    binding = admission_of(COMPATIBLE)
    data = binding.model_dump()
    data["inference"]["selection"]["key"]["source_id"] = "other-source"
    other_source = type(binding).model_validate(data)

    async def invoke(name, admitted):
        with turn(admitted):
            return await build(shared, admitted).ainvoke(name)

    async with asyncio.TaskGroup() as group:
        first = group.create_task(invoke("a", binding))
        await asyncio.wait_for(sleeping.wait(), 2)
        first.cancel()
        with pytest.raises(asyncio.CancelledError):
            await first
        active = dict(shared._resume_at or {})
        assert list(active.values()) == [10]
        assert (await invoke("b", other_source)).content == "simulated answer"
        assert shared._resume_at == active

        sleeping.clear()
        second = group.create_task(invoke("a", binding))
        await asyncio.wait_for(sleeping.wait(), 2)
        assert len(provider.calls) == 2  # The source still waits without sending.
        second.cancel()
        with pytest.raises(asyncio.CancelledError):
            await second
        assert shared._resume_at == active

        now = 10.1
        assert (await invoke("b", other_source)).content == "simulated answer"
        assert shared._resume_at == {}
        assert len(provider.calls) == 3


@pytest.fixture
def entra(monkeypatch):
    monkeypatch.setattr(Credential, "created", [])
    monkeypatch.setattr(Credential, "tokens", ["expired-token", "fresh-token"])
    monkeypatch.setattr(Credential, "error", None)
    monkeypatch.setattr(Credential, "constructor_error", None)
    monkeypatch.setattr(routed_provider, "ClientSecretCredential", Credential)
    monkeypatch.setenv(CLIENT_SECRET_ENV, CLIENT_SECRET)


@pytest.mark.asyncio
@pytest.mark.parametrize("name", [APIM_CHAT, APIM_RESPONSES])
@pytest.mark.parametrize("initial_cooldown", [False, True])
async def test_entra_renews_after_capacity_wait(
    provider, clock, entra, name, initial_cooldown
):
    def reply(request):
        if not initial_cooldown and len(provider.calls) == 1:
            return throttle({"retry-after": "3601"})
        if request.headers["authorization"] != "Bearer fresh-token":
            return httpx.Response(401, json={"error": {"message": "Token expired"}})
        return _reply(request)

    provider.reply = reply
    binding = admission_of(name)
    shared = factory(name)
    if initial_cooldown:
        url = httpx.URL(binding.inference.connection.api_root)
        assert shared._resume_at is not None
        shared._resume_at[
            (
                binding.inference.selection.key.source_id,
                f"{url.scheme}://{url.netloc.decode()}",
            )
        ] = 3601
    with turn(binding):
        model = build(shared, binding)
        cast(ChatOpenAI, model).root_async_client.max_retries = 0
        assert (await model.ainvoke("question")).text == "simulated answer"
    assert clock.now == 3601
    assert len(provider.calls) == (1 if initial_cooldown else 2)
    assert provider.calls[-1][1]["authorization"] == "Bearer fresh-token"
    assert all(GATEWAY_KEY in headers.values() for _, headers in provider.calls)
    (credential,) = Credential.created
    assert credential.position == 2
    assert all(thread != threading.get_ident() for thread in credential.threads)
    assert credential.kwargs["connection_timeout"] == 5
    assert credential.kwargs["read_timeout"] == 15
    assert credential.kwargs["retry_total"] == 0


@pytest.mark.asyncio
@pytest.mark.parametrize("outcome", ["cancel", "stop", "extend"])
async def test_entra_renewal_observes_cancellation_stop_and_extended_cooldown(
    provider, clock, entra, monkeypatch, outcome
):
    entered, finished = asyncio.Event(), asyncio.Event()
    release = threading.Event()
    loop = asyncio.get_running_loop()
    original = Credential.get_token

    def get_token(credential, scope):
        if credential.position == 1:
            loop.call_soon_threadsafe(entered.set)
            try:
                assert release.wait(2), "Test must release the credential provider"
            finally:
                loop.call_soon_threadsafe(finished.set)
        return original(credential, scope)

    monkeypatch.setattr(Credential, "get_token", get_token)
    provider.reply = lambda request: (
        throttle() if len(provider.calls) == 1 else _reply(request)
    )
    binding = admission_of(APIM_CHAT)
    shared = factory(APIM_CHAT)
    try:
        with turn(binding):
            task = asyncio.create_task(build(shared, binding).ainvoke("question"))
            await asyncio.wait_for(entered.wait(), 2)
            if outcome == "cancel":
                task.cancel()
                with pytest.raises(asyncio.CancelledError):
                    await task
            elif outcome == "stop":
                scope = RunScope.current()
                assert scope is not None
                scope.record_stop(AuthorityLostError())
                release.set()
                with pytest.raises(AuthorityLostError):
                    await asyncio.wait_for(task, 2)
            else:
                assert shared._resume_at is not None
                (key,) = shared._resume_at
                shared._resume_at[key] = 10
                release.set()
                assert (await asyncio.wait_for(task, 2)).content == "simulated answer"
                assert clock.now == 10
                assert Credential.created[0].position == 3
    finally:
        release.set()
        await asyncio.wait_for(finished.wait(), 2)
    assert len(provider.calls) == (2 if outcome == "extend" else 1)
