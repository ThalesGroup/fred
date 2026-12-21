# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

"""Exercise opt-in memory compaction through the SDK graph and its SQL thread."""

from __future__ import annotations

import asyncio
from collections.abc import Sequence
from functools import partial
from typing import ClassVar
from uuid import uuid4

import pytest
from fred_core.history.history_schema import make_assistant_final
from fred_core.history.postgres_history_store import PostgresHistoryStore
from fred_core.portable import Tracer
from fred_runtime.app.execution_diagnostics import classify_terminal_failure
from fred_runtime.graph.graph_executor import GraphExecutor
from fred_runtime.graph.node_context import NodeContext
from fred_runtime.react.react_model_adapter import TRACE_MODEL_SPAN_NAME
from fred_runtime.runtime_support.checkpoints import (
    CheckpointWriteObservation,
    graph_thread_id,
)
from fred_runtime.runtime_support.context_operations import (
    ContextReplyUnavailable,
    operate_conversation_context,
)
from fred_runtime.runtime_support.context_summary_prompt import (
    CONTEXT_SUMMARY_INSTRUCTIONS,
)
from fred_runtime.runtime_support.conversation_fork import copy_managed_runtime_fork
from fred_runtime.runtime_support.llm_diagnostics import REACT_INPUT_LIMIT_METADATA
from fred_runtime.runtime_support.model_metadata import (
    CONTEXT_COMPACTION_THRESHOLD_METADATA,
)
from fred_runtime.runtime_support.sql_checkpointer import (
    CheckpointHeadChanged,
    FredSqlCheckpointer,
)
from fred_runtime.support.tool_loop import ChatTurnTooLargeError
from fred_sdk import GraphAgent, GraphWorkflow, StepResult, typed_node
from fred_sdk.contracts.context import (
    BoundRuntimeContext,
    ConversationalState,
    ConversationTurn,
)
from fred_sdk.contracts.runtime import (
    AwaitingHumanRuntimeEvent,
    ExecutionConfig,
    FinalRuntimeEvent,
    HumanInputRequest,
    RuntimeEvent,
    RuntimeServices,
    StatusRuntimeEvent,
)
from fred_sdk.graph.runtime import GraphNodeContext
from langchain_core.messages import AIMessage, BaseMessage, HumanMessage
from langchain_core.runnables import RunnableLambda
from langchain_core.tools import BaseTool, tool
from pydantic import BaseModel, Field
from test_conversation_fork_checkpoint_probe import _config, _ForkOwner
from test_conversation_fork_checkpoint_probe import savers as savers
from test_graph_runtime_observability import _RecordingTracer
from test_platform_skills import Model, binding

OWNER: _ForkOwner = {
    "user_id": "owner",
    "team_id": "team",
    "agent_instance_id": "agent",
}


class _Input(BaseModel):
    message: str


class _State(ConversationalState):
    message: str
    final_text: str = ""
    cells: list[dict[str, int]] = Field(default_factory=list)


@typed_node(_State)
async def _answer(state: _State, context: GraphNodeContext) -> StepResult:
    response = await context.invoke_model(
        [HumanMessage(state.message)], include_conversation_history=True
    )
    return StepResult(
        state_update={"final_text": response.text, "cells": [{"value": 42}]}
    )


@typed_node(_State)
async def _pause(state: _State, context: GraphNodeContext) -> StepResult:
    await context.request_human_input(HumanInputRequest(stage="confirm"))
    return StepResult(state_update={"final_text": "confirmed"})


class _DefaultAgent(GraphAgent):
    agent_id: str = "memory-graph"
    role: str = "Memory probe"
    description: str = "Graph SDK memory probe"
    input_schema = _Input
    state_schema = _State
    workflow = GraphWorkflow(entry="answer", nodes={"answer": _answer})

    def build_completed_state(self, state: BaseModel) -> BaseModel:
        assert isinstance(state, _State)
        turn = ConversationTurn(
            user_message=state.message, agent_response=state.final_text
        )
        return state.model_copy(
            update={"conversation_history": (*state.conversation_history, turn)}
        )


class _CompactingAgent(_DefaultAgent):
    context_compaction_enabled: ClassVar[bool] = True


class _PausingAgent(_CompactingAgent):
    workflow = GraphWorkflow(entry="pause", nodes={"pause": _pause})


def _binding(session: str) -> BoundRuntimeContext:
    bound = binding()
    return bound.model_copy(
        update={
            "runtime_context": bound.runtime_context.model_copy(
                update={"session_id": session, **OWNER}
            ),
            "portable_context": bound.portable_context.model_copy(
                update={
                    "session_id": session,
                    "user_id": OWNER["user_id"],
                    "team_id": OWNER["team_id"],
                    "baggage": {"agent_instance_id": OWNER["agent_instance_id"]},
                }
            ),
        }
    )


def _executor(
    checkpointer: FredSqlCheckpointer,
    session: str,
    model: Model,
    definition: GraphAgent | None = None,
    *,
    tracer: Tracer | None = None,
    runtime_tools: tuple[BaseTool, ...] = (),
) -> GraphExecutor:
    return GraphExecutor(
        definition=definition or _CompactingAgent(),
        binding=_binding(session),
        services=RuntimeServices(checkpointer=checkpointer, tracer=tracer),
        model=model,
        runtime_tools=runtime_tools,
        checkpointer=checkpointer,
        checkpoint_ns=OWNER["agent_instance_id"],
    )


async def _turn(
    executor: GraphExecutor,
    session: str,
    message: str,
    prior: tuple[ConversationTurn, ...] = (),
    *,
    resume: AwaitingHumanRuntimeEvent | None = None,
):
    config = ExecutionConfig(
        session_id=session,
        invocation_turns=prior,
        interrupt_id=resume.request.interrupt_id if resume else None,
        resume_payload="yes" if resume else None,
    )
    observation = CheckpointWriteObservation(thread_id=executor.thread_id(config))
    events = [
        event
        async for event in observation.iterate(
            executor.stream(_Input(message=message), config)
        )
    ]
    return observation, events


def _reply(text: str) -> AIMessage:
    return AIMessage(
        text,
        usage_metadata={"input_tokens": 30, "output_tokens": 10, "total_tokens": 40},
    )


def _final(events: Sequence[RuntimeEvent]) -> FinalRuntimeEvent:
    event = events[-1]
    assert isinstance(event, FinalRuntimeEvent)
    return event


def _total_usage(event: FinalRuntimeEvent | AwaitingHumanRuntimeEvent) -> int:
    assert event.token_usage is not None
    return event.token_usage["total_tokens"]


@pytest.mark.asyncio
async def test_graph_compaction_is_opt_in(savers):
    writer, _ = savers
    session = f"session-{uuid4().hex}"
    model = Model(script=[_reply("answer")])
    agent = _DefaultAgent()
    previous = tuple(
        ConversationTurn(user_message=f"question {i}", agent_response=f"answer {i}")
        for i in range(25)
    )
    executor = _executor(writer, session, model, agent)
    observation, events = await _turn(executor, session, "new", previous)
    assert isinstance(events[-1], FinalRuntimeEvent)
    assert _final(events).content == "answer"
    assert not observation.context_compacted
    assert len(model.calls) == 1
    snapshot = await writer.aget_tuple(_config(observation.thread_id))
    assert snapshot is not None
    state = _State.model_validate(snapshot.checkpoint["channel_values"])
    assert len(state.conversation_history) == 21
    assert state.conversation_history[0].user_message == "question 5"
    assert state.conversation_summary is None


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "at_entry,threshold,evidence_repeats",
    [(False, 85, 400), (True, 85, 850), (False, 40, 180), (True, 40, 400)],
)
async def test_automatic_graph_compaction_uses_the_model_budget_and_persists_memory(
    savers, at_entry, threshold, evidence_repeats
):
    writer, reader = savers
    session = f"session-{uuid4().hex}"
    old = ConversationTurn(
        user_message="remember evidence",
        agent_response="evidence " * evidence_repeats,
    )
    latest = ConversationTurn(
        user_message="latest question", agent_response="latest exact answer"
    )
    message = "work item" if at_entry else ' {"cell": 42}' * 220
    model = Model(
        metadata={
            REACT_INPUT_LIMIT_METADATA: 6000,
            CONTEXT_COMPACTION_THRESHOLD_METADATA: threshold,
        },
        script=[_reply("Evidence was validated."), _reply("done")],
    )
    tracer = _RecordingTracer()
    executor = _executor(writer, session, model, tracer=tracer)
    observation, events = await _turn(executor, session, message, (old, latest))
    assert _final(events).content == "done"
    assert observation.context_compacted
    assert [
        (e.status, e.detail)
        for e in events
        if isinstance(e, StatusRuntimeEvent) and e.status.startswith("context_compact")
    ] == [
        ("context_compaction_progress", "started"),
        ("context_compaction_progress", "finished"),
        ("context_compacted", None),
    ]
    assert _total_usage(_final(events)) == 80
    assert len(model.calls) == 2
    assert CONTEXT_SUMMARY_INSTRUCTIONS in model.calls[0][0].text
    node = next(call for call in tracer.calls if call["name"] == "v2.graph.node")
    summary_call = next(
        call for call in tracer.calls if call["name"] == TRACE_MODEL_SPAN_NAME
    )
    assert summary_call["parent"] is node["span"]
    assert all("evidence evidence evidence" not in msg.text for msg in model.calls[1])
    assert any("Evidence was validated." in msg.text for msg in model.calls[1])
    assert any(msg.text == latest.agent_response for msg in model.calls[1])
    assert any(msg.text == message for msg in model.calls[1])
    snapshot = await reader.aget_tuple(_config(observation.thread_id))
    assert snapshot is not None
    state = _State.model_validate(snapshot.checkpoint["channel_values"])
    assert state.conversation_summary is not None
    assert state.conversation_summary.summarized_turns == 1
    assert state.conversation_history[0] == latest
    assert state.cells == [{"value": 42}]

    # A different GraphExecutor reads the checkpoint and only announces a new summary.
    next_model = Model(script=[_reply("continued")])
    next_observation, next_events = await _turn(
        _executor(reader, session, next_model), session, "continue"
    )
    assert _final(next_events).content == "continued"
    assert not next_observation.context_compacted
    assert any("Evidence was validated." in msg.text for msg in next_model.calls[0])


@pytest.mark.asyncio
async def test_manual_graph_compaction_preserves_the_published_fork_anchor(savers):
    writer, reader = savers
    session = f"session-{uuid4().hex}"
    prior = (ConversationTurn(user_message="audit", agent_response="evidence " * 250),)
    executor = _executor(writer, session, Model(script=[_reply("latest plan")]))
    observation, events = await _turn(executor, session, "keep this exchange", prior)
    assert _final(events).content == "latest plan"
    thread = graph_thread_id(session, OWNER["agent_instance_id"])
    reply_checkpoint = observation.completed_checkpoint_id
    assert reply_checkpoint
    before_snapshot = await reader.aget_tuple(_config(thread, reply_checkpoint))
    assert before_snapshot is not None
    history = PostgresHistoryStore(writer.store.engine)
    mark = partial(
        history.mark_context_compacted_after_reply,
        session_id=session,
        user_id=OWNER["user_id"],
        agent_instance_id=OWNER["agent_instance_id"],
    )
    model = Model(
        script=[_reply("Evidence was validated."), _reply("Evidence was validated.")]
    )

    measured = await operate_conversation_context(
        reader,
        model,
        _binding(session),
        compact=False,
        graph_agent_instance_id=OWNER["agent_instance_id"],
    )
    assert model.calls == []
    with pytest.raises(ContextReplyUnavailable):
        await operate_conversation_context(
            reader,
            model,
            _binding(session),
            compact=True,
            mark_compacted=mark,
            graph_agent_instance_id=OWNER["agent_instance_id"],
        )
    assert (
        await reader.aget_tuple(_config(thread))
    ).checkpoint == before_snapshot.checkpoint
    await history.save_managed_turn(
        session_id=session,
        **OWNER,
        fork_checkpoint_id=reply_checkpoint,
        messages=[make_assistant_final(session, "latest", 0, "latest plan")],
    )
    result = await operate_conversation_context(
        reader,
        model,
        _binding(session),
        compact=True,
        mark_compacted=mark,
        graph_agent_instance_id=OWNER["agent_instance_id"],
    )
    assert result.outcome == "compacted"
    assert result.compaction_after_rank == 0
    assert result.used_tokens < measured.used_tokens
    assert (await history.get(session, OWNER["user_id"]))[
        -1
    ].metadata.context_compacted_after
    after = await reader.aget_tuple(_config(thread))
    state = _State.model_validate(after.checkpoint["channel_values"])
    assert state.conversation_summary is not None
    assert state.conversation_summary.text == "Evidence was validated."
    assert state.conversation_history[0].agent_response == "latest plan"
    assert state.cells == [{"value": 42}]
    repeated = await operate_conversation_context(
        reader,
        model,
        _binding(session),
        compact=True,
        mark_compacted=mark,
        graph_agent_instance_id=OWNER["agent_instance_id"],
    )
    assert repeated.outcome == "already_compact"
    assert len(model.calls) == 2

    continuation_model = Model(script=[_reply("next answer")])
    next_observation, _ = await _turn(
        _executor(reader, session, continuation_model), session, "next"
    )
    assert not next_observation.context_compacted
    assert any(
        "Evidence was validated." in msg.text for msg in continuation_model.calls[0]
    )
    await history.save_managed_turn(
        session_id=session,
        **OWNER,
        fork_checkpoint_id=next_observation.completed_checkpoint_id,
        messages=[make_assistant_final(session, "next", 1, "next answer")],
    )
    for exchange, compacted in (("latest", False), ("next", True)):
        fork = f"session-{uuid4().hex}"
        await copy_managed_runtime_fork(
            reader,
            source=session,
            target=fork,
            exchange_id=exchange,
            graph=True,
            **OWNER,
        )
        fork_state = await reader.aget_tuple(
            _config(graph_thread_id(fork, OWNER["agent_instance_id"]))
        )
        fork_memory = _State.model_validate(fork_state.checkpoint["channel_values"])
        assert bool(fork_memory.conversation_summary) == compacted
        assert fork_memory.cells == [{"value": 42}]
        anchor = (await history.get(fork, OWNER["user_id"], rank=0))[0]
        assert bool(anchor.metadata.context_compacted_after) == compacted


@pytest.mark.asyncio
async def test_graph_manual_compaction_rejects_an_interrupted_node(savers):
    writer, reader = savers
    session = f"session-{uuid4().hex}"
    prior = tuple(
        ConversationTurn(user_message=f"q{i}", agent_response="evidence " * 100)
        for i in range(2)
    )
    model = Model()
    await _turn(
        _executor(writer, session, model, _PausingAgent()), session, "pause", prior
    )
    with pytest.raises(CheckpointHeadChanged):
        await operate_conversation_context(
            reader,
            model,
            _binding(session),
            compact=True,
            graph_agent_instance_id=OWNER["agent_instance_id"],
        )
    assert model.calls == []


@typed_node(_State)
async def _answer_then_pause(state: _State, context: GraphNodeContext) -> StepResult:
    response = await context.invoke_model(
        [HumanMessage(state.message)], include_conversation_history=True
    )
    await context.request_human_input(HumanInputRequest(stage="confirm"))
    return StepResult(state_update={"final_text": response.text})


class _AnswerThenPause(_CompactingAgent):
    workflow = GraphWorkflow(entry="answer", nodes={"answer": _answer_then_pause})


@pytest.mark.asyncio
async def test_compaction_replays_the_same_summary_after_hitl_on_another_pod(savers):
    writer, reader = savers
    session = f"session-{uuid4().hex}"
    prior = (
        ConversationTurn(
            user_message="remember evidence", agent_response="evidence " * 400
        ),
        ConversationTurn(user_message="latest", agent_response="exact answer"),
    )
    message = ' {"cell": 42}' * 220
    metadata = {REACT_INPUT_LIMIT_METADATA: 6000}
    first_model = Model(
        metadata=metadata, script=[_reply("Verified evidence."), _reply("draft")]
    )
    agent = _AnswerThenPause()
    first, events = await _turn(
        _executor(writer, session, first_model, agent), session, message, prior
    )
    pause = events[-1]
    assert isinstance(pause, AwaitingHumanRuntimeEvent)
    assert _total_usage(pause) == 80
    assert not first.context_compacted
    assert len(first_model.calls) == 2
    identity = {
        "thread_id": first.thread_id,
        "checkpoint_ns": "",
        "interrupt_id": pause.request.interrupt_id,
        "occurrence_id": pause.request.occurrence_id,
    }
    claim = await reader.aclaim_hitl_resume(**identity)
    assert claim is not None
    assert await reader.astart_hitl_resume(**identity, claim_token=claim)
    resumed_model = Model(metadata=metadata, script=[_reply("resumed answer")])
    resumed, events = await _turn(
        _executor(reader, session, resumed_model, agent), session, message, resume=pause
    )
    await reader.aconsume_hitl_resume(**identity, claim_token=claim)
    final = events[-1]
    assert isinstance(final, FinalRuntimeEvent)
    assert final.content == "resumed answer"
    assert _total_usage(final) == 40
    assert resumed.context_compacted
    assert len(resumed_model.calls) == 1
    assert any("Verified evidence." in msg.text for msg in resumed_model.calls[0])
    assert not any(
        isinstance(event, StatusRuntimeEvent)
        and event.status == "context_compaction_progress"
        for event in events
    )


class _Route(BaseModel):
    route: str


class _StructuredGraphModel(Model):
    structured_calls: list[list[BaseMessage]] = Field(default_factory=list)

    def with_structured_output(self, schema, *, include_raw=False, **kwargs):
        def route(messages):
            self.structured_calls.append(messages)
            return {
                "raw": _reply('{"route": "continue"}'),
                "parsed": _Route(route="continue"),
                "parsing_error": None,
            }

        return RunnableLambda(route)


@typed_node(_State)
async def _parallel_calls(state: _State, context: GraphNodeContext) -> StepResult:
    message: list[BaseMessage] = [HumanMessage(state.message)]
    response, routed = await asyncio.gather(
        context.invoke_model(message, include_conversation_history=True),
        context.invoke_structured_model(
            _Route, message, include_conversation_history=True
        ),
    )
    assert isinstance(routed, _Route)
    return StepResult(state_update={"final_text": response.text})


class _ParallelAgent(_CompactingAgent):
    workflow = GraphWorkflow(entry="parallel", nodes={"parallel": _parallel_calls})


@pytest.mark.asyncio
@pytest.mark.parametrize("summary_succeeds", [True, False])
async def test_parallel_graph_calls_share_one_summary_attempt(savers, summary_succeeds):
    writer, _ = savers
    session = f"session-{uuid4().hex}"
    prior = (
        ConversationTurn(
            user_message="remember evidence", agent_response="evidence " * 400
        ),
        ConversationTurn(user_message="latest", agent_response="exact answer"),
    )
    model = _StructuredGraphModel(
        metadata={REACT_INPUT_LIMIT_METADATA: 6000},
        script=[
            _reply("Verified evidence." if summary_succeeds else ""),
            _reply("done"),
        ],
    )
    observed, events = await _turn(
        _executor(writer, session, model, _ParallelAgent()),
        session,
        ' {"cell": 42}' * 220,
        prior,
    )
    assert _final(events).content == "done"
    assert _total_usage(_final(events)) == 120
    assert len(model.calls) == 2
    assert len(model.structured_calls) == 1
    assert observed.context_compacted is summary_succeeds
    for messages in (model.calls[1], model.structured_calls[0]):
        assert (
            any("Verified evidence." in message.text for message in messages)
            is summary_succeeds
        )


@pytest.mark.asyncio
async def test_graph_uses_a_bounded_projection_after_switching_to_a_smaller_model(
    savers,
):
    writer, reader = savers
    session = f"session-{uuid4().hex}"
    latest = ConversationTurn(
        user_message="keep exact evidence", agent_response="evidence " * 1500
    )
    model = Model(
        metadata={REACT_INPUT_LIMIT_METADATA: 6000}, script=[_reply("continued")]
    )
    obs, events = await _turn(
        _executor(writer, session, model), session, "continue", (latest,)
    )
    assert _final(events).content == "continued"
    assert len(model.calls) == 1
    assert any("Earlier message excerpt" in msg.text for msg in model.calls[0])
    assert all(msg.text != latest.agent_response for msg in model.calls[0])
    snapshot = await reader.aget_tuple(_config(obs.thread_id))
    assert snapshot is not None
    state = _State.model_validate(snapshot.checkpoint["channel_values"])
    assert state.conversation_history[0] == latest


@pytest.mark.asyncio
async def test_graph_turn_rebuilds_input_if_manual_compaction_wins_before_first_checkpoint(
    savers, monkeypatch
):
    writer, reader = savers
    session = f"session-{uuid4().hex}"
    prior = (ConversationTurn(user_message="audit", agent_response="evidence " * 250),)
    first, _ = await _turn(
        _executor(writer, session, Model(script=[_reply("first")])),
        session,
        "latest",
        prior,
    )
    history = PostgresHistoryStore(writer.store.engine)
    await history.save_managed_turn(
        session_id=session,
        **OWNER,
        fork_checkpoint_id=first.completed_checkpoint_id,
        messages=[make_assistant_final(session, "first", 0, "first")],
    )
    mark = partial(
        history.mark_context_compacted_after_reply,
        session_id=session,
        user_id=OWNER["user_id"],
        agent_instance_id=OWNER["agent_instance_id"],
    )
    model = Model(script=[_reply("continued")])
    executor = _executor(reader, session, model)
    stream = executor._compiled.astream
    waiting = asyncio.Event()
    proceed = asyncio.Event()

    async def delayed_stream(*args, **kwargs):
        if not waiting.is_set():
            waiting.set()
            await proceed.wait()
        async for event in stream(*args, **kwargs):
            yield event

    monkeypatch.setattr(executor._compiled, "astream", delayed_stream)
    continuation = asyncio.create_task(_turn(executor, session, "new question"))
    try:
        await asyncio.wait_for(waiting.wait(), timeout=5)
        manual = await operate_conversation_context(
            writer,
            Model(script=[_reply("Manual evidence summary.")]),
            _binding(session),
            compact=True,
            graph_agent_instance_id=OWNER["agent_instance_id"],
            mark_compacted=mark,
        )
        assert manual.outcome == "compacted"
    finally:
        proceed.set()
    observed, events = await asyncio.wait_for(continuation, timeout=10)
    assert _final(events).content == "continued"
    assert len(model.calls) == 1
    assert any("Manual evidence summary." in msg.text for msg in model.calls[0])
    assert not observed.context_compacted
    snapshot = await writer.aget_tuple(_config(observed.thread_id))
    state = _State.model_validate(snapshot.checkpoint["channel_values"])
    assert state.conversation_summary is not None
    assert state.conversation_summary.text == "Manual evidence summary."


@pytest.mark.asyncio
async def test_graph_refuses_unbounded_older_memory_when_summary_fails(savers):
    writer, reader = savers
    session = f"session-{uuid4().hex}"
    prior = (
        ConversationTurn(
            user_message="older question", agent_response="evidence " * 1000
        ),
        ConversationTurn(user_message="latest", agent_response="keep this"),
    )
    model = Model(metadata={REACT_INPUT_LIMIT_METADATA: 6000}, script=[_reply("")])
    executor = _executor(writer, session, model)
    config = ExecutionConfig(session_id=session, invocation_turns=prior)
    observation = CheckpointWriteObservation(thread_id=executor.thread_id(config))
    with pytest.raises(ChatTurnTooLargeError) as error:
        async for _ in observation.iterate(
            executor.stream(_Input(message="continue"), config)
        ):
            pass
    assert classify_terminal_failure(error.value, "execution").value == "context_limit"
    assert observation.failed
    assert not observation.context_compacted
    assert len(model.calls) == 1
    snapshot = await reader.aget_tuple(_config(observation.thread_id))
    assert snapshot is not None
    assert (
        _State.model_validate(
            snapshot.checkpoint["channel_values"]
        ).conversation_history
        == prior
    )


@typed_node(_State)
async def _fail_after_answer(state: _State, context: GraphNodeContext) -> StepResult:
    raise RuntimeError("workflow error")


class _FailingAgent(_CompactingAgent):
    workflow = GraphWorkflow(
        entry="answer",
        nodes={"answer": _answer, "fail": _fail_after_answer},
        edges={"answer": "fail"},
    )


@pytest.mark.asyncio
async def test_graph_reports_committed_compaction_even_if_a_later_node_fails(savers):
    writer, _ = savers
    session = f"session-{uuid4().hex}"
    prior = (
        ConversationTurn(
            user_message="remember evidence", agent_response="evidence " * 850
        ),
        ConversationTurn(user_message="latest", agent_response="exact answer"),
    )
    model = Model(
        metadata={REACT_INPUT_LIMIT_METADATA: 6000},
        script=[_reply("Verified evidence."), _reply("draft")],
    )
    observation, events = await _turn(
        _executor(writer, session, model, _FailingAgent()), session, "continue", prior
    )
    assert observation.context_compacted and observation.failed
    assert isinstance(events[-2], StatusRuntimeEvent)
    assert events[-2].status == "context_compacted"
    assert "workflow error" in _final(events).content
    assert _total_usage(_final(events)) == 80


@typed_node(_State)
async def _parallel_then_pause(state: _State, context: GraphNodeContext) -> StepResult:
    response, routed = await asyncio.gather(
        context.invoke_model(
            [HumanMessage("small")], include_conversation_history=True
        ),
        context.invoke_structured_model(
            _Route, [HumanMessage(state.message)], include_conversation_history=True
        ),
    )
    assert isinstance(routed, _Route)
    await context.request_human_input(HumanInputRequest(stage="confirm"))
    return StepResult(state_update={"final_text": response.text})


class _ParallelPauseAgent(_CompactingAgent):
    workflow = GraphWorkflow(entry="parallel", nodes={"parallel": _parallel_then_pause})


@pytest.mark.asyncio
async def test_parallel_replay_keeps_summary_decisions_in_the_same_order(
    savers, monkeypatch
):
    writer, reader = savers
    session = f"session-{uuid4().hex}"
    prior = (
        ConversationTurn(
            user_message="remember evidence", agent_response="evidence " * 400
        ),
        ConversationTurn(user_message="latest", agent_response="exact answer"),
    )
    message = ' {"cell": 42}' * 220
    metadata = {REACT_INPUT_LIMIT_METADATA: 6000}
    resuming = False
    original_inputs = NodeContext._raw_model_inputs

    async def delayed_inputs(self, messages, *args, **kwargs):
        small = messages[0].text == "small"
        if small != resuming:
            await asyncio.sleep(0.02)
        return await original_inputs(self, messages, *args, **kwargs)

    monkeypatch.setattr(NodeContext, "_raw_model_inputs", delayed_inputs)
    agent = _ParallelPauseAgent()
    model = _StructuredGraphModel(
        metadata=metadata,
        script=[_reply("Verified evidence."), _reply("Verified evidence.")],
    )
    observation, events = await _turn(
        _executor(writer, session, model, agent), session, message, prior
    )
    pause = events[-1]
    assert isinstance(pause, AwaitingHumanRuntimeEvent)
    assert _total_usage(pause) == 120
    assert len(model.calls) == 2
    identity = {
        "thread_id": observation.thread_id,
        "checkpoint_ns": "",
        "interrupt_id": pause.request.interrupt_id,
        "occurrence_id": pause.request.occurrence_id,
    }
    claim = await reader.aclaim_hitl_resume(**identity)
    assert claim is not None
    assert await reader.astart_hitl_resume(**identity, claim_token=claim)
    resuming = True
    second = _StructuredGraphModel(metadata=metadata, script=[_reply("continued")])
    resumed, events = await _turn(
        _executor(reader, session, second, agent), session, message, resume=pause
    )
    await reader.aconsume_hitl_resume(**identity, claim_token=claim)
    assert _final(events).content == "continued"
    assert resumed.context_compacted
    assert _total_usage(_final(events)) == 80
    assert len(second.calls) == 1
    for provider in (model, second):
        small_call = next(
            messages for messages in provider.calls if messages[-1].text == "small"
        )
        assert any("evidence evidence evidence" in msg.text for msg in small_call)
        assert any(
            "Verified evidence." in msg.text for msg in provider.structured_calls[0]
        )


@pytest.mark.asyncio
async def test_graph_input_waits_for_a_manual_checkpoint_transaction(
    savers, monkeypatch
):
    writer, reader = savers
    if writer.store.engine.dialect.name != "postgresql":
        pytest.skip("PostgreSQL parent row locks")
    session = f"session-{uuid4().hex}"
    prior = (ConversationTurn(user_message="audit", agent_response="evidence " * 250),)
    first, _ = await _turn(
        _executor(writer, session, Model(script=[_reply("first")])),
        session,
        "latest",
        prior,
    )
    history = PostgresHistoryStore(writer.store.engine)
    await history.save_managed_turn(
        session_id=session,
        **OWNER,
        fork_checkpoint_id=first.completed_checkpoint_id,
        messages=[make_assistant_final(session, "first", 0, "first")],
    )
    marking = asyncio.Event()
    graph_waiting = asyncio.Event()
    commit = asyncio.Event()

    async def delayed_mark(conn, reply_id):
        marking.set()
        await commit.wait()
        return await history.mark_context_compacted_after_reply(
            conn,
            reply_id,
            session_id=session,
            user_id=OWNER["user_id"],
            agent_instance_id=OWNER["agent_instance_id"],
        )

    original_lock = reader._lock_maintenance_head

    async def observe_input_lock(*args, **kwargs):
        if not kwargs.get("nowait", True):
            graph_waiting.set()
        return await original_lock(*args, **kwargs)

    monkeypatch.setattr(reader, "_lock_maintenance_head", observe_input_lock)
    compact = asyncio.create_task(
        operate_conversation_context(
            writer,
            Model(script=[_reply("Manual evidence summary.")]),
            _binding(session),
            compact=True,
            graph_agent_instance_id=OWNER["agent_instance_id"],
            mark_compacted=delayed_mark,
        )
    )
    model = Model(script=[_reply("continued")])
    turn = None
    try:
        await asyncio.wait_for(marking.wait(), timeout=5)
        turn = asyncio.create_task(
            _turn(_executor(reader, session, model), session, "new question")
        )
        await asyncio.wait_for(graph_waiting.wait(), timeout=5)
        assert model.calls == []
    finally:
        commit.set()
    assert (await asyncio.wait_for(compact, timeout=5)).outcome == "compacted"
    assert turn is not None
    observed, events = await asyncio.wait_for(turn, timeout=10)
    assert _final(events).content == "continued"
    assert len(model.calls) == 1
    assert any("Manual evidence summary." in msg.text for msg in model.calls[0])
    assert not observed.context_compacted


@pytest.mark.asyncio
async def test_mixed_model_and_tool_replay_cannot_repeat_the_tool_effect(
    savers, monkeypatch
):
    writer, reader = savers
    session = f"session-{uuid4().hex}"
    prior = (
        ConversationTurn(
            user_message="remember evidence", agent_response="evidence " * 400
        ),
        ConversationTurn(user_message="latest", agent_response="exact answer"),
    )
    message = ' {"cell": 42}' * 220
    metadata = {REACT_INPUT_LIMIT_METADATA: 6000}
    executions: list[str] = []
    resuming = False

    @tool
    def counted_tool(value: str) -> str:
        """Record one side effect."""
        executions.append(value)
        return "ok"

    @typed_node(_State)
    async def mixed(state: _State, context: GraphNodeContext) -> StepResult:
        async def delayed_tool():
            if not resuming:
                await asyncio.sleep(0.05)
            return await context.invoke_runtime_tool("counted_tool", {"value": "once"})

        response, _ = await asyncio.gather(
            context.invoke_model(
                [HumanMessage(state.message)], include_conversation_history=True
            ),
            delayed_tool(),
        )
        await context.request_human_input(HumanInputRequest(stage="confirm"))
        return StepResult(state_update={"final_text": response.text})

    class MixedAgent(_CompactingAgent):
        workflow = GraphWorkflow(entry="mixed", nodes={"mixed": mixed})

    raw_inputs = NodeContext._raw_model_inputs

    async def delayed_inputs(self, *args, **kwargs):
        if resuming:
            await asyncio.sleep(0.03)
        return await raw_inputs(self, *args, **kwargs)

    monkeypatch.setattr(NodeContext, "_raw_model_inputs", delayed_inputs)
    first_model = Model(
        metadata=metadata, script=[_reply("Verified evidence."), _reply("draft")]
    )
    definition = MixedAgent()
    observed, events = await _turn(
        _executor(
            writer, session, first_model, definition, runtime_tools=(counted_tool,)
        ),
        session,
        message,
        prior,
    )
    pause = events[-1]
    assert isinstance(pause, AwaitingHumanRuntimeEvent)
    assert executions == ["once"]
    assert len(first_model.calls) == 2
    identity = {
        "thread_id": observed.thread_id,
        "checkpoint_ns": "",
        "interrupt_id": pause.request.interrupt_id,
        "occurrence_id": pause.request.occurrence_id,
    }
    claim = await reader.aclaim_hitl_resume(**identity)
    assert claim is not None
    assert await reader.astart_hitl_resume(**identity, claim_token=claim)
    resuming = True
    second_model = Model(metadata=metadata, script=[_reply("continued")])
    resumed, events = await _turn(
        _executor(
            reader, session, second_model, definition, runtime_tools=(counted_tool,)
        ),
        session,
        message,
        resume=pause,
    )
    await reader.aconsume_hitl_resume(**identity, claim_token=claim)
    assert _final(events).content == "continued"
    assert resumed.context_compacted
    assert executions == ["once"]
    assert len(second_model.calls) == 1
    assert any("Verified evidence." in msg.text for msg in second_model.calls[0])
