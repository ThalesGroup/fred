# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

import asyncio
from functools import partial
from pathlib import Path
from typing import cast
from uuid import uuid4

import pytest
from deepagents.backends import CompositeBackend, FilesystemBackend
from deepagents.middleware.summarization import SUMMARIZATION_EVENT_KEY
from fred_core.history.history_schema import make_assistant_final, make_user_text
from fred_core.history.postgres_history_store import PostgresHistoryStore
from fred_runtime.conversation_filesystem import ConversationFilesystemService
from fred_runtime.deep.context_compaction import (
    build_child_summarization,
    load_deep_messages,
)
from fred_runtime.deep.deep_runtime import (
    _create_compiled_deep_agent,
    build_conversation_filesystem,
)
from fred_runtime.react.react_model_adapter import CompiledReActAgent
from fred_runtime.react.react_runtime import _TransportBackedReActExecutor
from fred_runtime.runtime_support import context_operations
from fred_runtime.runtime_support.checkpoints import (
    CheckpointWriteObservation,
    active_managed_checkpoint_session,
)
from fred_runtime.runtime_support.context_operations import (
    ContextReplyUnavailable,
    ContextSummaryUnavailable,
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
from fred_sdk.contracts.react_contract import ReActInput, ReActMessage, ReActMessageRole
from fred_sdk.contracts.runtime import (
    AssistantDeltaRuntimeEvent,
    ExecutionConfig,
    FinalRuntimeEvent,
    RuntimeServices,
    StatusRuntimeEvent,
)
from langchain.agents.middleware.types import ModelRequest
from langchain_core.language_models.model_profile import ModelProfile
from langchain_core.messages import AIMessage, HumanMessage, RemoveMessage, ToolMessage
from langchain_core.tools import BaseTool, tool
from langgraph.checkpoint.base import create_checkpoint, empty_checkpoint
from langgraph.graph.state import CompiledStateGraph
from test_conversation_fork_checkpoint_probe import _config, _ForkOwner
from test_conversation_fork_checkpoint_probe import savers as savers
from test_deep_internal_filesystem import _MemoryFilesystem
from test_platform_skills import Model, binding, call
from test_react_context_operations import _session_binding


def _backend(directory: Path) -> CompositeBackend:
    directory.mkdir()
    return CompositeBackend(
        FilesystemBackend(root_dir=directory, virtual_mode=True),
        {},
        artifacts_root="/.deep",
    )


def test_native_child_uses_routed_threshold_and_input_guard(tmp_path: Path) -> None:
    model = Model(
        profile={"max_input_tokens": 60_000},
        metadata={
            REACT_INPUT_LIMIT_METADATA: 30_000,
            CONTEXT_COMPACTION_THRESHOLD_METADATA: 40,
        },
    )
    middleware = build_child_summarization(model, _backend(tmp_path / "child"))
    assert middleware.name == "SummarizationMiddleware"
    assert middleware._input_budget(ModelRequest(model=model, messages=[])) == 28_500
    assert not middleware._should_summarize([], 11_999)
    assert middleware._should_summarize([], 12_001)


def _graph(
    model: Model,
    saver: FredSqlCheckpointer,
    backend: CompositeBackend,
    *tools: BaseTool,
) -> CompiledStateGraph:
    return cast(
        CompiledStateGraph,
        _create_compiled_deep_agent(
            model=model,
            tools=tools,
            system_prompt="Help the user with their questions.",
            checkpointer=saver,
            middleware=[],
            subagent_middleware=[],
            backend=backend,
            permissions=[],
        ),
    )


@pytest.mark.asyncio
async def test_manual_deep_compaction_preserves_the_latest_exchange_and_fork_anchors(
    savers: tuple[FredSqlCheckpointer, FredSqlCheckpointer],
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    writer, reader = savers
    source, before, after = [f"session-{uuid4().hex}" for _ in range(3)]
    owner: _ForkOwner = {
        "user_id": "owner",
        "team_id": "team",
        "agent_instance_id": "agent",
    }
    history = PostgresHistoryStore(writer.store.engine)
    storage = _MemoryFilesystem()
    backend, _ = build_conversation_filesystem(
        ConversationFilesystemService(
            storage,
            source,
            write_fence=partial(history.write_managed_file, source),
        )
    )
    profile: ModelProfile = {"max_input_tokens": 60_000}
    model = Model(profile=profile, script=[AIMessage("plan"), AIMessage("next reply")])
    graph = _graph(model, writer, backend)
    tool_result = ToolMessage("keep this tool result " * 100, tool_call_id="lookup")
    initial = await graph.ainvoke(
        {
            "messages": [
                HumanMessage("old request"),
                AIMessage("old evidence " * 160),
                HumanMessage("latest request"),
                call("lookup", {}, "lookup"),
                tool_result,
            ]
        },
        config=_config(source),
        durability="sync",
    )

    async def publish(exchange: str, rank: int, prompt: str, answer: str) -> None:
        snapshot = await graph.aget_state(_config(source))
        checkpoint_id = (snapshot.config.get("configurable") or {}).get("checkpoint_id")
        assert isinstance(checkpoint_id, str)
        await history.save_managed_turn(
            session_id=source,
            **owner,
            fork_checkpoint_id=checkpoint_id,
            messages=[
                make_user_text(source, exchange, rank, prompt),
                make_assistant_final(source, exchange, rank + 1, answer),
            ],
        )

    summary_model = Model(
        profile=profile,
        script=[
            AIMessage("Unpublished summary."),
            AIMessage("Expired summary."),
            AIMessage("Keep the audit evidence."),
        ],
    )
    mark_compacted = partial(
        history.mark_context_compacted_after_reply,
        session_id=source,
        user_id=owner["user_id"],
        agent_instance_id=owner["agent_instance_id"],
    )
    measured = await operate_conversation_context(
        reader,
        summary_model,
        _session_binding(source),
        compact=False,
        deep_backend=backend,
    )
    with pytest.raises(ContextReplyUnavailable):
        await operate_conversation_context(
            reader,
            summary_model,
            _session_binding(source),
            compact=True,
            deep_backend=backend,
            mark_compacted=mark_compacted,
        )
    assert not storage.files
    await publish("latest", 0, "latest request", "plan")
    clock = 0

    async def delayed_receipt(conn, checkpoint_id):
        nonlocal clock
        rank = await mark_compacted(conn, checkpoint_id)
        clock = 2
        return rank

    with monkeypatch.context() as scoped:
        scoped.setattr(context_operations, "monotonic", lambda: clock)
        with pytest.raises(ContextSummaryUnavailable):
            await operate_conversation_context(
                reader,
                summary_model,
                _session_binding(source),
                compact=True,
                deep_backend=backend,
                mark_compacted=delayed_receipt,
                commit_before=1,
            )
    assert not storage.files
    assert (await history.get(source, owner["user_id"], rank=1))[
        0
    ].metadata.context_compacted_after is None
    compacted = await operate_conversation_context(
        reader,
        summary_model,
        _session_binding(source),
        compact=True,
        deep_backend=backend,
        mark_compacted=mark_compacted,
    )
    assert compacted.outcome == "compacted", (
        measured,
        compacted,
        len(summary_model.calls),
    )
    assert compacted.compaction_after_rank == 1
    assert (
        compacted.used_tokens
        < measured.used_tokens
        < 0.85 * compacted.input_budget_tokens
    )
    updated = (await graph.aget_state(_config(source))).values
    assert updated["messages"] == initial["messages"]
    event = updated[SUMMARIZATION_EVENT_KEY]
    assert event["cutoff_index"] == 2
    path = event["file_path"]
    (archive,) = await backend.adownload_files([path])
    assert archive.content is not None
    assert b"old evidence" in archive.content
    assert b"keep this tool result" not in archive.content
    repeated = await operate_conversation_context(
        reader,
        summary_model,
        _session_binding(source),
        compact=True,
        deep_backend=backend,
        mark_compacted=mark_compacted,
    )
    assert repeated.outcome == "already_compact"
    assert len(summary_model.calls) == 3
    assert CONTEXT_SUMMARY_INSTRUCTIONS in summary_model.calls[-1][0].text
    assert "<messages>" in summary_model.calls[-1][0].text
    assert "old evidence" in summary_model.calls[-1][0].text

    await graph.ainvoke(
        {"messages": [HumanMessage("next question")]},
        config=_config(source),
        durability="sync",
    )
    assert "Keep the audit evidence." in model.calls[-1][1].text
    assert any(
        msg.type == "tool" and msg.text == tool_result.text for msg in model.calls[-1]
    )
    await publish("next", 2, "next question", "next reply")
    more = await operate_conversation_context(
        reader,
        Model(profile=profile, script=[AIMessage("Earlier sections are archived.")]),
        _session_binding(source),
        compact=True,
        deep_backend=backend,
        mark_compacted=mark_compacted,
    )
    assert more.outcome == "compacted"
    new_path = (await graph.aget_state(_config(source))).values[
        SUMMARIZATION_EVENT_KEY
    ]["file_path"]
    previous_archive, latest_archive = await backend.adownload_files([path, new_path])
    assert previous_archive.content == archive.content
    assert latest_archive.content is not None
    assert path.encode() in latest_archive.content
    assert b"keep this tool result" in latest_archive.content
    assert b"old evidence" not in latest_archive.content

    for exchange, target in (("latest", before), ("next", after)):
        await copy_managed_runtime_fork(
            reader,
            source=source,
            target=target,
            exchange_id=exchange,
            graph=False,
            **owner,
        )
    await writer.adelete_thread(source)
    await history.delete_session(source)
    assert not (await graph.aget_state(_config(before))).values.get(
        SUMMARIZATION_EVENT_KEY
    )
    assert (await history.get(before, owner["user_id"], rank=1))[
        0
    ].metadata.context_compacted_after is None
    assert (await history.get(after, owner["user_id"], rank=1))[
        0
    ].metadata.context_compacted_after is True
    branch_model = Model(profile=profile)
    branch = _graph(branch_model, reader, _backend(tmp_path / "fork"))
    inherited = (await branch.aget_state(_config(after))).values[
        SUMMARIZATION_EVENT_KEY
    ]
    assert inherited["cutoff_index"] == 2
    assert inherited["file_path"] is None
    await branch.ainvoke(
        {"messages": [HumanMessage("continue in fork")]}, config=_config(after)
    )
    assert "Keep the audit evidence." in branch_model.calls[-1][1].text
    assert path not in branch_model.calls[-1][1].text


@pytest.mark.asyncio
@pytest.mark.parametrize("input_budget,threshold", [(12000, 85), (35000, 30)])
async def test_native_auto_compaction_after_a_tool_reports_progress_and_committed_usage(
    savers: tuple[FredSqlCheckpointer, FredSqlCheckpointer],
    tmp_path: Path,
    input_budget: int,
    threshold: int,
) -> None:
    @tool
    async def read_export() -> str:
        """Return a large export."""
        return "large payload " * 5_000

    writer, reader = savers
    session = f"session-{uuid4().hex}"
    backend = _backend(tmp_path / "source")
    seed = _graph(Model(profile={"max_input_tokens": 60_000}), writer, backend)
    await seed.ainvoke(
        {
            "messages": [
                HumanMessage("old request"),
                AIMessage("earlier work"),
                HumanMessage("finish the audit"),
            ]
        },
        config=_config(session),
        durability="sync",
    )
    model = Model(
        profile={"max_input_tokens": 60_000},
        metadata={
            REACT_INPUT_LIMIT_METADATA: input_budget,
            CONTEXT_COMPACTION_THRESHOLD_METADATA: threshold,
        },
        script=[
            call("read_export", {}, "export"),
            AIMessage(
                "INTERNAL SUMMARY",
                usage_metadata={
                    "input_tokens": 35,
                    "output_tokens": 10,
                    "total_tokens": 45,
                },
            ),
            AIMessage(
                "FINAL REPLY",
                usage_metadata={
                    "input_tokens": 80,
                    "output_tokens": 5,
                    "total_tokens": 85,
                },
            ),
        ],
    )
    model = model.model_copy(update={"max_tokens": 12_000})
    graph = _graph(model, writer, backend, read_export)
    executor = _TransportBackedReActExecutor(
        compiled_agent=cast(CompiledReActAgent, graph),
        binding=binding(),
        services=RuntimeServices(checkpointer=writer),
        runtime_class_name="DeepAgentRuntime",
        collect_subgraph_artifacts=True,
    )
    observation = CheckpointWriteObservation(thread_id=session)
    events = [
        event
        async for event in observation.iterate(
            executor.stream(
                ReActInput(
                    messages=(
                        ReActMessage(
                            role=ReActMessageRole.USER, content="read the export"
                        ),
                    )
                ),
                ExecutionConfig(session_id=session),
            )
        )
    ]
    statuses = [
        (event.status, event.detail)
        for event in events
        if isinstance(event, StatusRuntimeEvent)
    ]
    assert [
        (status, detail)
        for status, detail in statuses
        if status.startswith("context_compact")
    ] == [
        ("context_compaction_progress", "started"),
        ("context_compaction_progress", "finished"),
        ("context_compacted", None),
    ]
    final = next(event for event in events if isinstance(event, FinalRuntimeEvent))
    assert final.token_usage is not None and final.token_usage["total_tokens"] == 130
    assert CONTEXT_SUMMARY_INSTRUCTIONS in model.calls[1][0].text
    assert not any(
        "INTERNAL SUMMARY" in event.model_dump_json()
        for event in events
        if isinstance(event, (AssistantDeltaRuntimeEvent, FinalRuntimeEvent))
    )
    snapshot = await reader.aget_tuple(_config(session))
    assert snapshot is not None
    assert observation.context_compacted
    assert (
        snapshot.checkpoint["channel_values"][SUMMARIZATION_EVENT_KEY]["cutoff_index"]
        > 0
    )


@pytest.mark.asyncio
async def test_deep_message_projection_replays_legacy_seed_across_sql_batches(
    savers: tuple[FredSqlCheckpointer, FredSqlCheckpointer],
) -> None:
    writer, reader = savers
    session = f"session-{uuid4().hex}"
    config = _config(session)
    checkpoint = empty_checkpoint()
    version = writer.get_next_version(None, None)
    checkpoint["channel_values"]["messages"] = [HumanMessage("old value", id="legacy")]
    checkpoint["channel_versions"]["messages"] = version
    config = await writer.aput(
        config, checkpoint, {"source": "input", "step": 0}, {"messages": version}
    )
    for step in range(1, 68):
        message = HumanMessage(f"message {step}", id=f"message-{step}")
        writes = [RemoveMessage(id="legacy"), message] if step == 1 else [message]
        await writer.aput_writes(config, [("messages", writes)], task_id="task")
        version = writer.get_next_version(version, None)
        checkpoint = create_checkpoint(checkpoint, None, step)
        checkpoint["channel_values"] = {}
        checkpoint["channel_versions"]["messages"] = version
        config = await writer.aput(
            config, checkpoint, {"source": "loop", "step": step}, {"messages": version}
        )
    await writer.aput_writes(
        config, [("messages", [HumanMessage("pending next step")])], task_id="task"
    )
    snapshot = await reader.aget_tuple(config, channels={"messages"})
    assert snapshot is not None
    messages = await load_deep_messages(reader, snapshot)
    assert [message.text for message in messages] == [
        f"message {step}" for step in range(1, 68)
    ]


@pytest.mark.asyncio
async def test_manual_compaction_conflicts_with_an_uncommitted_turn_checkpoint(
    savers: tuple[FredSqlCheckpointer, FredSqlCheckpointer],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    writer, reader = savers
    if writer.store.engine.dialect.name != "postgresql":
        pytest.skip("PostgreSQL parent row locks")

    session = f"session-{uuid4().hex}"
    root = empty_checkpoint()
    config = await writer.aput(
        _config(session), root, {"source": "input", "step": 0}, {}
    )
    started = asyncio.Event()
    release = asyncio.Event()
    upsert = writer.store.upsert

    async def pause_before_commit(conn, table, **kwargs):
        await upsert(conn, table, **kwargs)
        if table is writer.checkpoints_table:
            started.set()
            await release.wait()

    monkeypatch.setattr(writer.store, "upsert", pause_before_commit)
    guard = active_managed_checkpoint_session.set(session)
    next_turn = asyncio.create_task(
        writer.aput(
            config, create_checkpoint(root, None, 1), {"source": "loop", "step": 1}, {}
        )
    )
    try:
        await asyncio.wait_for(started.wait(), timeout=5)
        with pytest.raises(CheckpointHeadChanged):
            await reader.aput(
                config,
                create_checkpoint(root, None, 1),
                {"source": "update", "step": 1},
                {},
                expected_head=root["id"],
            )
    finally:
        release.set()
        active_managed_checkpoint_session.reset(guard)
        await next_turn
