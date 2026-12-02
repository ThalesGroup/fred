# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

"""Offline feasibility tests for isolating an old, completed checkpoint.

Uses a temporary SQLite file by default. Set FRED_TEST_POSTGRES_URL to a
disposable PostgreSQL database to repeat the tests with the deployment dialect.
"""

import os
from collections.abc import AsyncGenerator, AsyncIterator, Mapping
from pathlib import Path
from types import SimpleNamespace
from typing import cast
from uuid import uuid4

import pytest
import pytest_asyncio
from fred_core.history.history_models import SessionHistoryRow
from fred_core.history.postgres_history_store import (
    PostgresHistoryStore,
    create_history_schema,
)
from fred_runtime.app import agent_app
from fred_runtime.app.context import PodApplicationContext
from fred_runtime.graph.graph_runtime import GraphRuntime
from fred_runtime.runtime_support.checkpoints import graph_thread_id
from fred_runtime.runtime_support.sql_checkpointer import FredSqlCheckpointer
from fred_runtime.skills.catalog import PlatformSkills
from fred_sdk.contracts.context import BoundRuntimeContext
from fred_sdk.contracts.models import ReActAgentDefinition
from fred_sdk.contracts.runtime import ExecutionConfig, RuntimeServices
from fred_sdk.graph.runtime import GraphNodeResult
from langchain_core.messages import AIMessage, HumanMessage, ToolMessage
from langchain_core.runnables import RunnableConfig
from langgraph.checkpoint.base import empty_checkpoint
from pydantic import BaseModel
from sqlalchemy import func, insert, literal, select, tuple_
from sqlalchemy.ext.asyncio import create_async_engine
from sqlalchemy.sql import ColumnElement
from sqlalchemy.sql.dml import Insert
from sqlalchemy.sql.schema import Table
from test_graph_checkpoint_namespace import _binding, _GraphAgent, _Input, _State
from test_platform_skills import Model, binding, call, compiled


class _ForkGraphState(_State):
    incoming: str = ""


class _ForkGraphAgent(_GraphAgent):
    def state_model(self) -> type[BaseModel]:
        return _ForkGraphState

    def build_initial_state(
        self, input_model: BaseModel, binding: BoundRuntimeContext
    ) -> BaseModel:
        del binding
        assert isinstance(input_model, _Input)
        return _ForkGraphState(incoming=input_model.message)

    def node_handlers(self) -> Mapping[str, object]:
        async def node(state: BaseModel, ctx: object) -> GraphNodeResult:
            del ctx
            assert isinstance(state, _ForkGraphState)
            if state.incoming == "fail":
                raise RuntimeError("Node failed")
            if state.incoming == "read":
                return GraphNodeResult()
            return GraphNodeResult(state_update={"remembered": state.incoming})

        return {"n": node}


def _config(thread: str, checkpoint_id: str | None = None) -> RunnableConfig:
    value: dict[str, object] = {"thread_id": thread}
    if checkpoint_id is not None:
        value["checkpoint_id"] = checkpoint_id
    return {"configurable": value}


async def _copy_root_checkpoint(
    checkpointer: FredSqlCheckpointer,
    source: str,
    target: str,
    head: str,
    *,
    ancestors: bool,
) -> int:
    """Test-only SQL copy to compare a terminal row with its state dependencies."""
    c = checkpointer.checkpoints_table
    b = checkpointer.blobs_table
    w = checkpointer.writes_table
    async with checkpointer.store.begin() as conn:
        old = await conn.scalar(
            select(c.c.checkpoint_id).where(c.c.thread_id == target).limit(1)
        )
        if old is not None:
            return 0
        ids = []
        versions = set()
        cursor = head
        while cursor is not None:
            row = (
                await conn.execute(
                    select(c).where(
                        c.c.thread_id == source,
                        c.c.checkpoint_ns == "",
                        c.c.checkpoint_id == cursor,
                    )
                )
            ).one()
            ids.append(cursor)
            raw = checkpointer.serde.loads_typed(
                (row.checkpoint_type, row.checkpoint_blob)
            )
            versions.update(raw["channel_versions"].items())
            cursor = row.parent_checkpoint_id if ancestors else None

        def destination(
            table: Table,
            predicate: ColumnElement[bool],
            **changes: ColumnElement[None],
        ) -> Insert:
            fields = changes | {"thread_id": literal(target)}
            cols = list(table.c)
            return insert(table).from_select(
                cols,
                select(*(fields.get(col.name, col) for col in cols)).where(
                    table.c.thread_id == source, table.c.checkpoint_ns == "", predicate
                ),
            )

        await conn.execute(
            destination(
                c,
                c.c.checkpoint_id.in_(ids),
                **({} if ancestors else {"parent_checkpoint_id": literal(None)}),
            )
        )
        if versions:
            await conn.execute(
                destination(b, tuple_(b.c.channel, b.c.version).in_(versions))
            )
        if len(ids) > 1:
            await conn.execute(destination(w, w.c.checkpoint_id.in_(ids[1:])))
        return len(ids)


@pytest_asyncio.fixture(
    params=[
        "sqlite",
        pytest.param(
            "postgres",
            marks=[pytest.mark.integration, pytest.mark.integration_postgres],
        ),
    ]
)
async def savers(
    tmp_path: Path,
    request: pytest.FixtureRequest,
) -> AsyncIterator[tuple[FredSqlCheckpointer, FredSqlCheckpointer]]:
    if request.param == "postgres":
        url = os.environ.get("FRED_TEST_POSTGRES_URL")
        if not url:
            pytest.skip("FRED_TEST_POSTGRES_URL is required")
    else:
        url = f"sqlite+aiosqlite:///{tmp_path / 'runtime.sqlite'}"
    a = create_async_engine(url)
    b = create_async_engine(url)
    prefix = f"fork_probe_{uuid4().hex[:8]}_"
    writer = FredSqlCheckpointer(a, prefix=prefix)
    reader = FredSqlCheckpointer(b, prefix=prefix)
    try:
        await writer._ensure_tables()
        await reader._ensure_tables()
        yield writer, reader
    finally:
        try:
            async with a.begin() as conn:
                await conn.run_sync(writer._metadata.drop_all)
        finally:
            await a.dispose()
            await b.dispose()


@pytest.mark.asyncio
@pytest.mark.parametrize("deep", [False, True], ids=["react", "deep"])
async def test_resume_earlier_reply_after_source_erasure(
    savers: tuple[FredSqlCheckpointer, FredSqlCheckpointer], tmp_path: Path, deep: bool
) -> None:
    writer, reader = savers
    source = "source"
    model = Model(
        script=(
            [
                call(
                    "task",
                    {"description": "help now", "subagent_type": "general-purpose"},
                    "delegate",
                ),
                AIMessage(content="child result"),
            ]
            if deep
            else []
        )
        + [
            AIMessage(content="clean answer"),
            AIMessage(content="later answer"),
        ]
    )
    skills = PlatformSkills.from_directory(str(tmp_path))
    graph = compiled(model, skills, binding(), deep, checkpointer=writer)
    result = await graph.ainvoke(
        {"messages": [HumanMessage(content="clean question")]}, config=_config(source)
    )
    expected = [(m.type, m.content) for m in result["messages"]]
    assert expected[-1] == ("ai", "clean answer")
    if deep:
        assert any(
            isinstance(m, ToolMessage) and "child result" in str(m.content)
            for m in result["messages"]
        )
        c = writer.checkpoints_table
        async with writer.store.begin() as conn:
            assert await conn.scalar(
                select(func.count())
                .select_from(c)
                .where(c.c.thread_id == source, c.c.checkpoint_ns != "")
            )
    saved = await graph.aget_state(_config(source))
    assert not saved.next
    head = saved.config["configurable"]["checkpoint_id"]
    result = await graph.ainvoke(
        {"messages": [HumanMessage(content="polluted question")]},
        config=_config(source),
    )
    assert [m.content for m in result["messages"]][-2:] == [
        "polluted question",
        "later answer",
    ]

    target = "branch"
    assert await _copy_root_checkpoint(reader, source, target, head, ancestors=deep) > 0
    assert (
        await _copy_root_checkpoint(reader, source, target, head, ancestors=deep) == 0
    )
    if deep:
        assert (
            await _copy_root_checkpoint(
                reader, source, "root-row-only", head, ancestors=False
            )
            == 1
        )
    assert await writer.adelete_thread(source) > 0
    assert await reader.aget_tuple(_config(source)) is None

    target_model = Model(script=[AIMessage(content="branch answer")])
    target_graph = compiled(target_model, skills, binding(), deep, checkpointer=reader)
    if deep:
        incomplete = await target_graph.aget_state(_config("root-row-only"))
        assert not incomplete.values.get("messages")
    fork = await target_graph.aget_state(_config(target))
    assert not fork.next
    assert fork.values == saved.values
    assert not target_model.calls
    result = await target_graph.ainvoke(
        {"messages": [HumanMessage(content="branch question")]}, config=_config(target)
    )
    assert len(target_model.calls) == 1
    assert [(m.type, m.content) for m in result["messages"]] == expected + [
        ("human", "branch question"),
        ("ai", "branch answer"),
    ]
    if deep:
        branch_head = await reader.aget_tuple(_config(target))
        assert branch_head is not None
        assert await _copy_root_checkpoint(
            writer,
            target,
            "second-branch",
            branch_head.checkpoint["id"],
            ancestors=True,
        )
        assert await reader.adelete_thread(target) > 0
        next_branch = await graph.aget_state(_config("second-branch"))
        assert [(m.type, m.content) for m in next_branch.values["messages"]] == [
            (m.type, m.content) for m in result["messages"]
        ]


async def _run_graph(
    checkpointer: FredSqlCheckpointer, session_id: str, message: str
) -> str:
    bound = _binding(agent_instance_id="instance")
    bound = bound.model_copy(
        update={
            "runtime_context": bound.runtime_context.model_copy(
                update={"session_id": session_id}
            ),
            "portable_context": bound.portable_context.model_copy(
                update={"session_id": session_id}
            ),
        }
    )
    runtime = GraphRuntime(
        definition=_ForkGraphAgent(),
        services=RuntimeServices(checkpointer=checkpointer),
    )
    executor = await runtime.build_executor(bound)
    result = await executor.invoke(
        _Input(message=message), ExecutionConfig(session_id=session_id)
    )
    assert isinstance(result, _Input)
    return result.message


@pytest.mark.asyncio
async def test_graph_fork_isolates_agent_scoped_carry_state(
    savers: tuple[FredSqlCheckpointer, FredSqlCheckpointer],
) -> None:
    writer, reader = savers
    source = graph_thread_id("graph", "instance")
    target = graph_thread_id("graph-branch", "instance")
    assert await _run_graph(writer, "graph", "clean") == "clean"
    saved = await writer.aget_tuple(_config(source))
    assert saved is not None
    assert await _run_graph(writer, "graph", "polluted") == "polluted"
    assert (
        await _copy_root_checkpoint(
            reader, source, target, saved.checkpoint["id"], ancestors=False
        )
        == 1
    )
    assert await writer.adelete_thread(source) > 0
    assert await reader.aget_tuple(_config(source)) is None
    assert await _run_graph(reader, "graph-branch", "read") == "clean"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "outcome", ["completed", "paused", "failed", "disconnected", "graph_failed"]
)
async def test_managed_stream_records_only_its_completed_checkpoint(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, outcome: str
) -> None:
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'history.sqlite'}")
    try:
        await create_history_schema(engine)
        writer = FredSqlCheckpointer(engine)
        history = PostgresHistoryStore(engine)
        monkeypatch.setattr(
            agent_app,
            "get_runtime_context",
            lambda: SimpleNamespace(
                config=SimpleNamespace(checkpointer=writer, history_store=history)
            ),
        )
        monkeypatch.setattr(agent_app, "_emit_turn_completed", lambda *a, **kw: None)
        final = empty_checkpoint()
        definition = (
            _ForkGraphAgent()
            if outcome == "graph_failed"
            else cast(ReActAgentDefinition, SimpleNamespace(agent_id="template"))
        )

        async def execute(
            *args: object, **kwargs: object
        ) -> AsyncGenerator[dict[str, object], None]:
            if isinstance(definition, _ForkGraphAgent):
                runtime = GraphRuntime(
                    definition=definition, services=RuntimeServices(checkpointer=writer)
                )
                executor = await runtime.build_executor(
                    _binding(agent_instance_id="agent")
                )
                async for event in executor.stream(
                    _Input(message="fail"), ExecutionConfig(session_id="session")
                ):
                    yield event.model_dump(mode="json")
                return
            await writer.aput(_config("session"), final, {}, {})
            if outcome == "paused":
                yield {"kind": "awaiting_human", "request": {"question": "Continue?"}}
            yield {"kind": "final", "content": "Completed answer"}
            if outcome == "failed":
                yield {"kind": "execution_error", "message": "Execution failed"}

        monkeypatch.setattr(agent_app, "_iterate_runtime_event_payloads", execute)
        stream = agent_app._stream(
            definition,
            agent_app._AgentExecuteRequest(
                agent_instance_id="agent",
                message="Question",
                context={"session_id": "session", "user_id": "owner"},
            ),
            container=cast(
                PodApplicationContext, SimpleNamespace(conversation_trace_client=None)
            ),
            exchange_id="exchange",
        )
        assert await anext(stream)
        # A separate invocation can commit another checkpoint before history is saved.
        later = empty_checkpoint()
        await writer.aput(_config("session"), later, {}, {})
        if outcome == "disconnected":
            await stream.aclose()
        else:
            async for _ in stream:
                pass

        async with engine.connect() as conn:
            saved = (
                await conn.execute(
                    select(
                        SessionHistoryRow.exchange_id,
                        SessionHistoryRow.fork_checkpoint_id,
                    ).where(
                        SessionHistoryRow.role == "assistant",
                        SessionHistoryRow.channel == "final",
                    )
                )
            ).one()
        assert saved == ("exchange", final["id"] if outcome == "completed" else None)
        if outcome == "graph_failed":
            assert (
                await writer.aget_tuple(_config(graph_thread_id("session", "agent")))
                is not None
            )
        messages = await history.get("session", "owner")
        assert messages[-1].channel == "final"
        assert final["id"] not in messages[-1].model_dump_json()
    finally:
        await engine.dispose()
