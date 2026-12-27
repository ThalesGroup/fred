# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Publication guarantees shared by SSE and managed delegation."""

import asyncio
import json
from collections.abc import AsyncGenerator
from types import SimpleNamespace
from typing import Any, cast
from unittest.mock import AsyncMock

import pytest
from fred_core.history.history_schema import Role, TextPart
from fred_core.history.postgres_history_store import (
    PostgresHistoryStore,
    create_history_schema,
)
from fred_runtime.app import agent_app
from fred_runtime.app.turn_execution import TurnPublication
from fred_runtime.runtime_context import RuntimeConfig, RuntimeContext
from fred_runtime.runtime_support.active_turn import ActiveTurnLost
from fred_runtime.runtime_support.conversation_fork_capabilities import (
    TurnPublicationFailed,
)
from fred_sdk.authoring import ReActAgent
from sqlalchemy.ext.asyncio import create_async_engine


class Template(ReActAgent):
    agent_id: str = "publication-test"
    role: str = "Assistant"
    description: str = "Synthetic publication test"
    system_prompt_template: str = "Answer."


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "failure", [None, ActiveTurnLost, TurnPublicationFailed, RuntimeError]
)
async def test_terminal_waits_for_commit_and_release(failure):
    order = []
    publication = TurnPublication()

    async def source():
        try:
            yield {"kind": "assistant_delta", "delta": "answer"}
            yield {"kind": "final", "content": "answer"}
        finally:
            order.append("source_closed")

    async def persist(payloads):
        order.append("history")
        assert payloads is publication.payloads
        assert payloads[-1]["kind"] == "final"
        if failure is not None:
            raise failure()
        return 2

    async def release():
        order.append("release")

    events = publication.iterate(
        source(),
        persist=persist,
        active_turn=cast(Any, SimpleNamespace(release=release)),
        capture=None,
        language="en",
    )
    assert (await anext(events))["kind"] == "assistant_delta"
    assert not order
    if failure is RuntimeError:
        with pytest.raises(RuntimeError):
            await anext(events)
    else:
        terminal = await anext(events)
        assert order == ["source_closed", "history", "release"]
        assert terminal["kind"] == ("final" if failure is None else "execution_error")
        assert publication.observed_through_rank == (2 if failure is None else None)
    await events.aclose()
    assert order == ["source_closed", "history", "release"]


@pytest.mark.asyncio
@pytest.mark.parametrize("ending", ["cancelled", "timeout"])
async def test_interrupted_consumer_awaits_partial_history_and_lease_cleanup(ending):
    running, writing, finish_write = asyncio.Event(), asyncio.Event(), asyncio.Event()
    publication = TurnPublication()
    order = []

    async def source():
        try:
            yield {"kind": "assistant_delta", "delta": "partial"}
            running.set()
            await asyncio.Event().wait()
        finally:
            order.append("source_closed")

    async def persist(payloads):
        writing.set()
        await finish_write.wait()
        assert payloads == [{"kind": "assistant_delta", "delta": "partial"}]
        order.append("history")
        return 1

    async def release():
        order.append("release")

    async def consume():
        async with asyncio.timeout(0.01 if ending == "timeout" else None):
            async for _ in publication.iterate(
                source(),
                persist=persist,
                active_turn=cast(Any, SimpleNamespace(release=release)),
                capture=None,
                language=None,
            ):
                pass

    consumer = asyncio.create_task(consume())
    await running.wait()
    if ending == "cancelled":
        consumer.cancel()
    await writing.wait()
    assert not consumer.done()
    finish_write.set()
    with pytest.raises(
        asyncio.CancelledError if ending == "cancelled" else TimeoutError
    ):
        await consumer
    assert order == ["source_closed", "history", "release"]
    assert publication.lease_released


@pytest.mark.asyncio
@pytest.mark.parametrize("sse", [False, True])
async def test_internal_and_sse_publish_only_after_real_history_commit(
    monkeypatch, sse
):
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    await create_history_schema(engine)
    store = PostgresHistoryStore(engine)
    runtime = RuntimeContext(
        RuntimeConfig(knowledge_flow_url="https://kf.invalid", history_store=store)
    )
    monkeypatch.setattr(agent_app, "get_runtime_context", lambda: runtime)
    reported = AsyncMock()
    monkeypatch.setattr(agent_app, "report_run_usage", reported)
    closed = []
    model_choice = {"source_id": "catalogue", "upstream_model_id": "admitted-model"}

    async def source(*args, **kwargs) -> AsyncGenerator[dict[str, Any], None]:
        try:
            yield {"kind": "assistant_delta", "delta": "answer"}
            yield {"kind": "final", "content": "answer", "model_choice": model_choice}
        finally:
            closed.append(True)

    monkeypatch.setattr(agent_app, "_iterate_runtime_event_payloads", source)
    execute = agent_app._stream if sse else agent_app._execute_turn
    try:
        request = agent_app._AgentExecuteRequest(
            agent_id="publication-test",
            message="question",
            context={"session_id": "child", "user_id": "alice"},
        )
        events = execute(
            Template(),
            request,
            container=cast(Any, SimpleNamespace()),
            exchange_id="exchange",
        )
        async for event in events:
            payload = (
                json.loads(event.removeprefix("data: "))
                if isinstance(event, str)
                else event
            )
            if payload["kind"] == "final":
                assert closed
                messages = await store.get("child", "alice")
                assert [
                    part.text
                    for message in messages
                    if message.role == Role.assistant
                    for part in message.parts
                    if isinstance(part, TextPart)
                ] == ["answer"]
                final = next(
                    message for message in messages if message.role == Role.assistant
                )
                assert final.metadata is not None
                assert final.metadata.model_choice is not None
                assert final.metadata.model_choice.model_dump() == model_choice
                assert payload["model_choice"] == model_choice
                assert await store.get("child", "other-person") == []
                assert payload["forkable"] is False
        await asyncio.sleep(0)
        reported.assert_awaited_once()
        assert reported.await_args is not None
        assert reported.await_args.kwargs["exchange_id"] == "exchange"
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_delegated_runner_replays_in_same_child_without_sse_or_result_cache(
    monkeypatch,
):
    from fred_runtime.app.agent_delegation import CalleeRequest, CalleeResultReducer

    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    await create_history_schema(engine)
    store = PostgresHistoryStore(engine)
    runtime = RuntimeContext(
        RuntimeConfig(knowledge_flow_url="https://kf.invalid", history_store=store)
    )
    monkeypatch.setattr(agent_app, "get_runtime_context", lambda: runtime)
    admissions, runs = [], []
    target = SimpleNamespace(
        definition=Template(),
        tuning=None,
        team_settings={},
        platform_prompt=None,
        trace_eligible=False,
    )

    async def resolve(**kwargs):
        admissions.append(kwargs["request"].agent_instance_id)
        return target

    async def source(*args, **kwargs):
        runs.append(kwargs["exchange_id"])
        yield {"kind": "final", "content": "full answer"}

    def no_sse(*args):
        pytest.fail("Managed delegation must not frame or parse SSE")

    monkeypatch.setattr(agent_app, "_resolve_agent_instance", resolve)
    monkeypatch.setattr(agent_app, "_take_active_turn", AsyncMock())
    monkeypatch.setattr(agent_app, "_iterate_runtime_event_payloads", source)
    monkeypatch.setattr(agent_app, "_sse", no_sse)
    request = CalleeRequest(
        agent_instance_id="00000000-0000-0000-0000-000000000001",
        session_id="child",
        user_id="alice",
        space_id="00000000-0000-0000-0000-000000000002",
        message="brief",
        language=None,
        credentials=cast(Any, None),
    )
    container = cast(
        Any,
        SimpleNamespace(
            conversation_trace_client=None, get_control_plane_http_client=lambda: None
        ),
    )
    try:
        for expected_turns in (1, 2):
            reducer = CalleeResultReducer()
            async for event in agent_app._run_delegated_callee(
                request, container=container, registry={}, capability_registry=None
            ):
                reducer.accept(event)
                if event["kind"] == "final":
                    history = await store.get("child", "alice")
                    assert (
                        sum(m.role == Role.assistant for m in history) == expected_turns
                    )
            result = reducer.result(
                agent_instance_id=request.agent_instance_id,
                agent_name=None,
                session_id=request.session_id,
            )
            assert result.answer == "full answer"
        assert len(set(runs)) == 2
        assert admissions == [request.agent_instance_id] * 2
    finally:
        await engine.dispose()
