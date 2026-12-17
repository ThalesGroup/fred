# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

"""Offline feasibility tests for isolating an old, completed checkpoint.

Uses a temporary SQLite file by default. Set FRED_TEST_POSTGRES_URL to a
disposable PostgreSQL database to repeat the tests with the deployment dialect.
"""

import asyncio
import json
import os
from collections.abc import AsyncGenerator, AsyncIterator, Mapping
from pathlib import Path
from types import SimpleNamespace
from typing import TypedDict, cast
from unittest.mock import AsyncMock, MagicMock
from uuid import NAMESPACE_URL, uuid4, uuid5

import httpx
import pytest
import pytest_asyncio
from fastapi import FastAPI
from fred_core import KeycloakUser
from fred_core.history.history_models import SessionEditingVersionRow, SessionHistoryRow
from fred_core.history.history_schema import make_assistant_final, make_user_text
from fred_core.history.postgres_history_store import (
    PostgresHistoryStore,
    create_history_schema,
)
from fred_core.security.fork_workload import ForkWorkload
from fred_core.security.oidc import require_own_credential_or_service
from fred_runtime.app import agent_app
from fred_runtime.app.context import PodApplicationContext
from fred_runtime.graph.graph_runtime import GraphRuntime
from fred_runtime.react.react_runtime import _TransportBackedReActExecutor
from fred_runtime.runtime_support import conversation_fork
from fred_runtime.runtime_support.checkpoints import graph_thread_id
from fred_runtime.runtime_support.conversation_fork import (
    ConversationForkUnavailable,
    copy_managed_runtime_fork,
)
from fred_runtime.runtime_support.sql_checkpointer import FredSqlCheckpointer
from fred_runtime.skills.catalog import PlatformSkills
from fred_sdk.contracts.context import BoundRuntimeContext
from fred_sdk.contracts.models import ReActAgentDefinition
from fred_sdk.contracts.react_contract import (
    ReActInput,
    ReActMessage,
    ReActMessageRole,
)
from fred_sdk.contracts.runtime import ExecutionConfig, RuntimeServices
from fred_sdk.graph.runtime import GraphNodeResult
from langchain_core.messages import AIMessage, HumanMessage, ToolMessage
from langchain_core.runnables import RunnableConfig
from langgraph.checkpoint.base import empty_checkpoint
from langgraph.graph.state import CompiledStateGraph
from langgraph.types import Command
from pydantic import BaseModel, JsonValue
from sqlalchemy import func, insert, literal, select, text, tuple_
from sqlalchemy.ext.asyncio import create_async_engine
from sqlalchemy.schema import CreateSchema, DropSchema
from sqlalchemy.sql import ColumnElement
from sqlalchemy.sql.dml import Insert
from sqlalchemy.sql.schema import Table
from test_graph_checkpoint_namespace import _binding, _GraphAgent, _Input, _State
from test_platform_skills import Model, binding, call, compiled
from test_react_loop_regressions_1972 import _compile_agent


class _ForkGraphState(_State):
    incoming: str = ""


class _ForkOwner(TypedDict):
    user_id: str
    team_id: str
    agent_instance_id: str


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
    scratch = f"fork_probe_{uuid4().hex[:12]}"
    admin = create_async_engine(url) if request.param == "postgres" else None
    if admin is not None:
        async with admin.begin() as conn:
            await conn.execute(CreateSchema(scratch))
    connect_args = {"server_settings": {"search_path": scratch}} if admin else {}
    a = create_async_engine(url, connect_args=connect_args)
    b = create_async_engine(url, connect_args=connect_args)
    prefix = "probe_"
    writer = FredSqlCheckpointer(a, prefix=prefix)
    reader = FredSqlCheckpointer(b, prefix=prefix)
    try:
        await create_history_schema(a)
        await writer._ensure_tables()
        await reader._ensure_tables()
        yield writer, reader
    finally:
        await a.dispose()
        await b.dispose()
        if admin is not None:
            try:
                async with admin.begin() as conn:
                    await conn.execute(DropSchema(scratch, cascade=True))
            finally:
                await admin.dispose()


@pytest.mark.asyncio
async def test_react_fork_rebuilds_its_summary_from_the_selected_checkpoint(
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
    skills = PlatformSkills.from_directory(str(tmp_path))
    model = Model(
        profile={"max_input_tokens": 12_000},
        script=[
            AIMessage("first answer"),
            AIMessage("workbook plan"),
            AIMessage(
                "SOURCE SUMMARY",
                usage_metadata={
                    "input_tokens": 22,
                    "output_tokens": 5,
                    "total_tokens": 27,
                },
            ),
            AIMessage("selected answer"),
        ],
    )
    graph = compiled(model, skills, binding(), False, checkpointer=writer)

    async def save(
        graph: CompiledStateGraph,
        thread: str,
        exchange: str,
        rank: int,
        question: str,
        answer: str,
    ) -> None:
        snapshot = await graph.aget_state(_config(thread))
        checkpoint_id = (snapshot.config.get("configurable") or {}).get("checkpoint_id")
        assert isinstance(checkpoint_id, str)
        await history.save_managed_turn(
            session_id=thread,
            **owner,
            fork_checkpoint_id=checkpoint_id,
            messages=[
                make_user_text(thread, exchange, rank, question),
                make_assistant_final(thread, exchange, rank + 1, answer),
            ],
        )

    await graph.ainvoke(
        {"messages": [HumanMessage("first question")]}, config=_config(source)
    )
    await save(graph, source, "before", 0, "first question", "first answer")
    large_output = "x" * 25_000
    await graph.ainvoke(
        {
            "messages": [
                HumanMessage("read the CSV"),
                call("read_csv", {}, "csv"),
                ToolMessage(content=large_output, tool_call_id="csv", id="csv-result"),
            ]
        },
        config=_config(source),
    )
    await save(graph, source, "workbook", 2, "read the CSV", "workbook plan")
    executor = _TransportBackedReActExecutor(
        compiled_agent=graph,
        binding=binding(),
        services=RuntimeServices(checkpointer=writer),
        runtime_class_name="ReActRuntime",
    )

    async def execute(
        *args: object, **kwargs: object
    ) -> AsyncIterator[dict[str, object]]:
        async for event in executor.stream(
            ReActInput(
                messages=(ReActMessage(role=ReActMessageRole.USER, content="continue"),)
            ),
            ExecutionConfig(session_id=source),
        ):
            yield event.model_dump(mode="json")

    monkeypatch.setattr(agent_app, "_iterate_runtime_event_payloads", execute)
    monkeypatch.setattr(agent_app, "_emit_turn_completed", lambda *a, **kw: None)
    monkeypatch.setattr(
        agent_app,
        "get_runtime_context",
        lambda: SimpleNamespace(
            config=SimpleNamespace(checkpointer=writer, history_store=history)
        ),
    )
    wire = [
        chunk
        async for chunk in agent_app._stream(
            cast(ReActAgentDefinition, SimpleNamespace(agent_id="template")),
            agent_app._AgentExecuteRequest(
                agent_instance_id=owner["agent_instance_id"],
                message="continue",
                context={"session_id": source, "user_id": owner["user_id"]},
            ),
            team_id=owner["team_id"],
            container=cast(
                PodApplicationContext, SimpleNamespace(conversation_trace_client=None)
            ),
            exchange_id="after",
        )
        if isinstance(chunk, str) and chunk.startswith("data: ")
    ]
    assert all("SOURCE SUMMARY" not in chunk for chunk in wire)
    events = [json.loads(chunk.removeprefix("data: ")) for chunk in wire]
    notices = [event for event in events if event.get("status") == "context_compacted"]
    assert len(notices) == 1
    final = next(event for event in events if event["kind"] == "final")
    assert final["token_usage"]["total_tokens"] == 27
    assert notices[0]["sequence"] < final["sequence"]
    assert notices[0]["rank"] < final["rank"]
    saved = await history.get(source, owner["user_id"], rank=notices[0]["rank"])
    assert saved[0].metadata.context_compaction == "automatic"
    assert saved[0].parts == []
    selected = await graph.aget_state(_config(source))
    assert selected.values["context_summary"]["text"] == "SOURCE SUMMARY"
    await graph.ainvoke(
        {"messages": [HumanMessage("SOURCE LATER")]}, config=_config(source)
    )

    for exchange, target in (("before", before), ("after", after)):
        await copy_managed_runtime_fork(
            reader,
            source=source,
            target=target,
            exchange_id=exchange,
            graph=False,
            **owner,
        )
    await history.fence_managed_session_erasure(source)
    assert await writer.adelete_thread(source) > 0
    await history.delete_session(source)

    before_model = Model(profile={"max_input_tokens": 10_000})
    before_graph = compiled(before_model, skills, binding(), False, checkpointer=reader)
    await before_graph.ainvoke(
        {"messages": [HumanMessage("older branch")]}, config=_config(before)
    )
    assert [
        m.text
        for m in before_model.calls[0]
        if isinstance(m, (HumanMessage, AIMessage))
    ] == ["first question", "first answer", "older branch"]

    after_model = Model(
        profile={"max_input_tokens": 10_000},
        script=[AIMessage("TARGET SUMMARY"), AIMessage("branch answer")],
    )
    after_graph = compiled(after_model, skills, binding(), False, checkpointer=reader)
    copied = await after_graph.aget_state(_config(after))
    assert copied.values["messages"] == selected.values["messages"]
    await after_graph.ainvoke(
        {"messages": [HumanMessage("new branch")]}, config=_config(after)
    )
    assert all(
        "SOURCE SUMMARY" not in msg.text and "SOURCE LATER" not in msg.text
        for messages in after_model.calls
        for msg in messages
    )
    assert "TARGET SUMMARY" in after_model.calls[-1][1].text
    after_snapshot = await after_graph.aget_state(_config(after))
    assert after_snapshot.values["context_summary"]["thread_id"] == after
    assert any(
        m.id == "csv-result" and m.text == large_output
        for m in after_snapshot.values["messages"]
    )

    await save(
        after_graph,
        after,
        "branch-reply",
        await history.next_rank(after),
        "new branch",
        "branch answer",
    )
    descendant = f"session-{uuid4().hex}"
    await copy_managed_runtime_fork(
        writer,
        source=after,
        target=descendant,
        exchange_id="branch-reply",
        graph=False,
        **owner,
    )
    descendant_model = Model(profile={"max_input_tokens": 30_000})
    descendant_graph = compiled(
        descendant_model, skills, binding(), False, checkpointer=writer
    )
    await descendant_graph.ainvoke(
        {"messages": [HumanMessage("recursive fork")]}, config=_config(descendant)
    )
    assert len(descendant_model.calls) == 1
    assert all("TARGET SUMMARY" not in msg.text for msg in descendant_model.calls[0])


@pytest.mark.asyncio
async def test_react_resumes_tool_approval_with_a_checkpointed_summary(
    savers: tuple[FredSqlCheckpointer, FredSqlCheckpointer],
) -> None:
    writer, reader = savers
    thread = f"session-{uuid4().hex}"
    source = Model(
        profile={"max_input_tokens": 12_000},
        script=[
            AIMessage("remember the original request"),
            call("update_ticket", {"ticket_id": "ticket-5"}, "approved-call"),
        ],
    )
    initial = _compile_agent(
        source, checkpointer=writer, always_require_tools=("update_ticket",)
    )
    result = await initial.ainvoke(
        {
            "messages": [
                HumanMessage("original request"),
                AIMessage("first answer"),
                HumanMessage("get the latest information"),
                call("read_csv", {}, "csv"),
                ToolMessage(content="x" * 25_000, tool_call_id="csv"),
                AIMessage("now update the ticket"),
                HumanMessage("go ahead"),
            ]
        },
        config=_config(thread),
        durability="sync",
    )
    (pending,) = result["__interrupt__"]
    snapshot = await reader.aget_tuple(_config(thread))
    assert snapshot is not None
    assert (
        snapshot.checkpoint["channel_values"]["context_summary"]["thread_id"] == thread
    )
    model = Model(script=[AIMessage("resumed")], profile={"max_input_tokens": 16_000})
    resumed_graph = _compile_agent(
        model, checkpointer=reader, always_require_tools=("update_ticket",)
    )
    resumed = await resumed_graph.ainvoke(
        Command(resume={pending.id: {"choice_id": "proceed"}}),
        config=_config(thread),
        durability="sync",
    )
    assert "remember the original request" in model.calls[-1][1].text
    completed = [
        message
        for message in resumed["messages"]
        if isinstance(message, ToolMessage) and message.tool_call_id == "approved-call"
    ]
    assert len(completed) == 1
    assert completed[0].text == "updated ticket-5"
    assert len(model.calls) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("deep", [False, True], ids=["react", "deep"])
async def test_resume_earlier_reply_after_source_erasure(
    savers: tuple[FredSqlCheckpointer, FredSqlCheckpointer],
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    deep: bool,
) -> None:
    writer, reader = savers
    source, target = f"source-{uuid4().hex}", f"branch-{uuid4().hex}"
    history = PostgresHistoryStore(writer.store.engine)
    owner: _ForkOwner = {
        "user_id": "owner",
        "team_id": "team",
        "agent_instance_id": "agent",
    }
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
        + [AIMessage(content="clean answer")]
        + (
            [
                call(
                    "task",
                    {"description": "help later", "subagent_type": "general-purpose"},
                    "delegate-later",
                ),
                AIMessage(content="later child result"),
            ]
            if deep
            else []
        )
        + [AIMessage(content="later answer")]
    )
    skills = PlatformSkills.from_directory(str(tmp_path))
    graph = compiled(model, skills, binding(), deep, checkpointer=writer)
    result = await graph.ainvoke(
        {"messages": [HumanMessage(content="clean question")]}, config=_config(source)
    )
    expected = [(m.type, m.content) for m in result["messages"]]
    assert expected[-1] == ("ai", "clean answer")
    child_names: set[str] = set()
    if deep:
        assert any(
            isinstance(m, ToolMessage) and "child result" in str(m.content)
            for m in result["messages"]
        )
        c = writer.checkpoints_table.c
        async with writer.store.begin() as conn:
            child_names = set(
                await conn.scalars(
                    select(c.checkpoint_ns).where(
                        c.thread_id == source, c.checkpoint_ns != ""
                    )
                )
            )
            assert child_names
    saved = await graph.aget_state(_config(source))
    assert not saved.next
    head = saved.config["configurable"]["checkpoint_id"]
    settings: dict[str, JsonValue] = {
        "chat_profile_id": "old-profile",
        "reasoning": True,
        "ask_user": False,
        "search_policy": "hybrid",
        "search_rag_scope": "corpus_only",
        "selected_document_libraries_ids": ["library-b", "library-a"],
        "selected_document_uids": ["document-a"],
    }
    opening = make_user_text(source, "selected", 0, "clean question")
    opening_extras = {
        "attachments": [{"attachment_id": "file-one", "name": "data.csv"}],
        "skill_invocations": [{"name": "analyze-data"}],
    }
    opening.metadata = opening.metadata.model_copy(update={"extras": opening_extras})
    retained_cards = [
        {
            "type": "chart",
            "chart_type": "table",
            "title": "Summary",
            "rows": [{"sales": 3}],
        },
        {
            "type": "html_artifact",
            "artifact_id": "html-one",
            "title": "Saved view",
            "html": "<h1>At the checkpoint</h1>",
            "css": "h1 { color: blue }",
            "version": "first",
        },
        {"type": "link", "kind": "citation", "href": "https://example.test/guide"},
    ]
    source_cards = [
        {"type": "writable_document", "document_id": "doc-one"},
        retained_cards[0],
        {"type": "spreadsheet_preview", "preview_id": "sheet-one"},
        {"type": "link", "kind": "download", "href": "/draft.docx"},
        {"type": "link", "href": "/legacy.docx"},
        retained_cards[1],
        {
            "type": "link",
            "kind": "external",
            "href": "/knowledge-flow/v1/fs/download/file",
        },
        retained_cards[2],
        {"type": "ppt_preview", "preview_id": "deck-one"},
    ]
    reply = make_assistant_final(
        source, "selected", 1, "clean answer", ui_parts=source_cards
    )
    reply.metadata = reply.metadata.model_copy(update={"extras": []})
    await history.save_managed_turn(
        session_id=source,
        **owner,
        fork_checkpoint_id=head,
        fork_settings=settings,
        messages=[opening, reply],
    )
    result = await graph.ainvoke(
        {"messages": [HumanMessage(content="polluted question")]},
        config=_config(source),
    )
    assert result["messages"][-1].content == "later answer"
    await history.save_managed_turn(
        session_id=source,
        **owner,
        messages=[make_user_text(source, "later", 2, "polluted question")],
    )
    await history.submit_steered_message(
        session_id=source, **owner, message_id="queued", content="queued question"
    )
    with monkeypatch.context() as limited:
        limited.setattr(conversation_fork, "_MAX_CHECKPOINTS", 1)
        with pytest.raises(
            ConversationForkUnavailable, match="checkpoint_chain_missing_or_too_large"
        ):
            await copy_managed_runtime_fork(
                reader,
                source=source,
                target=target,
                exchange_id="selected",
                graph=False,
                **owner,
            )
    assert not await history.get(target, "owner")
    assert await reader.aget_tuple(_config(target)) is None
    if writer.store.engine.dialect.name == "postgresql":
        async with writer.store.begin() as conn:
            await conn.execute(
                text("SELECT pg_advisory_xact_lock(hashtext(:session_id))"),
                {"session_id": target},
            )
            with pytest.raises(ConversationForkUnavailable, match="target_busy"):
                await copy_managed_runtime_fork(
                    reader,
                    source=source,
                    target=target,
                    exchange_id="selected",
                    graph=False,
                    **owner,
                )
    await copy_managed_runtime_fork(
        reader,
        source=source,
        target=target,
        exchange_id="selected",
        graph=False,
        **owner,
    )
    await copy_managed_runtime_fork(
        writer,
        source=source,
        target=target,
        exchange_id="selected",
        graph=False,
        **owner,
    )
    with pytest.raises(ConversationForkUnavailable, match="reply_unavailable"):
        await copy_managed_runtime_fork(
            reader,
            source=source,
            target=target,
            exchange_id="later",
            graph=False,
            **owner,
        )
    copied = await history.get(target, "owner")
    assert [message.rank for message in copied] == [0, 1]
    original = [
        message
        for message in await history.get(source, "owner")
        if message.exchange_id == "selected"
    ]
    assert [message.parts for message in copied] == [
        message.parts for message in original
    ]
    assert copied[0].metadata.model_dump()["extras"] == {
        "skill_invocations": [{"name": "analyze-data"}],
    }
    assert copied[1].metadata.ui_parts == retained_cards
    assert copied[1].metadata.model_dump()["extras"] == []
    assert original[0].metadata.model_dump()["extras"] == opening_extras
    assert original[1].metadata.ui_parts == source_cards
    async with reader.store.begin() as conn:
        h = SessionHistoryRow.__table__.c
        assert (
            await conn.scalar(
                select(h.fork_settings_json).where(h.session_id == target, h.rank == 1)
            )
            == settings
        )
        c = reader.checkpoints_table.c
        assert (
            set(
                await conn.scalars(
                    select(c.checkpoint_ns).where(
                        c.thread_id == target, c.checkpoint_ns != ""
                    )
                )
            )
            == child_names
        )
    assert await reader.session_thread_owners(target, derived_prefix=f"{target}:") == {
        target: "owner"
    }
    if deep:
        assert (
            await _copy_root_checkpoint(
                reader, source, "root-row-only", head, ancestors=False
            )
            == 1
        )
    await history.fence_managed_session_erasure(source)
    assert await writer.adelete_thread(source) > 0
    assert await history.delete_session(source) == 4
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
    receipt = await copy_managed_runtime_fork(
        reader,
        source=source,
        target=target,
        exchange_id="selected",
        graph=False,
        reconcile_only=True,
        **owner,
    )
    assert receipt.final_rank == 1
    with pytest.raises(ConversationForkUnavailable, match="source_erased"):
        await copy_managed_runtime_fork(
            reader,
            source=source,
            target=f"branch-{uuid4().hex}",
            exchange_id="selected",
            graph=False,
            **owner,
        )
    if deep:
        branch_head = await reader.aget_tuple(_config(target))
        assert branch_head is not None
        again = f"branch-{uuid4().hex}"
        await history.save_managed_turn(
            session_id=target,
            **owner,
            fork_checkpoint_id=branch_head.checkpoint["id"],
            messages=[
                make_user_text(target, "second", 2, "branch question"),
                make_assistant_final(target, "second", 3, "branch answer"),
            ],
        )
        await copy_managed_runtime_fork(
            writer,
            source=target,
            target=again,
            exchange_id="second",
            graph=False,
            **owner,
        )
        assert (await history.get(again, "owner"))[
            1
        ].metadata.ui_parts == retained_cards
        assert await reader.adelete_thread(target) > 0
        next_branch = await graph.aget_state(_config(again))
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
    source, target = f"graph-{uuid4().hex}", f"graph-branch-{uuid4().hex}"
    thread_id = graph_thread_id(source, "instance")
    history = PostgresHistoryStore(writer.store.engine)
    assert await _run_graph(writer, source, "clean") == "clean"
    saved = await writer.aget_tuple(_config(thread_id))
    assert saved is not None
    await history.save(
        source, [make_user_text(source, "selected", 0, "legacy question")], "owner"
    )
    await history.save_managed_turn(
        session_id=source,
        user_id="owner",
        team_id="team",
        agent_instance_id="instance",
        fork_checkpoint_id=saved.checkpoint["id"],
        fork_settings={"chat_profile_id": "invalid\0profile"},
        messages=[make_assistant_final(source, "selected", 1, "clean")],
    )
    async with writer.store.begin() as conn:
        h = SessionHistoryRow.__table__.c
        assert (
            await conn.scalar(
                select(h.fork_settings_json.is_(None)).where(
                    h.session_id == source, h.rank == 1
                )
            )
            is True
        )
    assert await _run_graph(writer, source, "polluted") == "polluted"
    with pytest.raises(ConversationForkUnavailable, match="reply_unavailable"):
        await copy_managed_runtime_fork(
            reader,
            source=source,
            target=target,
            exchange_id="selected",
            graph=True,
            user_id="other",
            team_id="team",
            agent_instance_id="instance",
        )
    await copy_managed_runtime_fork(
        reader,
        source=source,
        target=target,
        exchange_id="selected",
        graph=True,
        user_id="owner",
        team_id="team",
        agent_instance_id="instance",
    )
    assert await writer.adelete_thread(thread_id) > 0
    assert await reader.aget_tuple(_config(thread_id)) is None
    assert [row.rank for row in await history.get(target, "owner")] == [0, 1]
    assert await _run_graph(reader, target, "read") == "clean"


@pytest.mark.asyncio
@pytest.mark.parametrize("local", [False, True])
async def test_internal_fork_copy_requires_an_authorized_service(
    savers: tuple[FredSqlCheckpointer, FredSqlCheckpointer],
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    local: bool,
) -> None:
    monkeypatch.setenv("HOME", str(tmp_path))
    history_user = "unknown" if local else "owner"
    writer, reader = savers
    source = f"source-{uuid4().hex}"
    target = f"fork-{uuid5(NAMESPACE_URL, source)}"
    thread_id = graph_thread_id(source, "instance")
    assert await _run_graph(writer, source, "keep this state") == "keep this state"
    checkpoint = await writer.aget_tuple(_config(thread_id))
    assert checkpoint is not None
    history = PostgresHistoryStore(writer.store.engine)
    await history.save_managed_turn(
        session_id=source,
        user_id=history_user,
        team_id="team",
        agent_instance_id="instance",
        fork_checkpoint_id=checkpoint.checkpoint["id"],
        fork_settings={"reasoning": False},
        messages=[make_assistant_final(source, "completed", 0, "chosen reply")],
    )
    app = FastAPI()
    app.include_router(
        agent_app._build_agent_router(
            {"template": _ForkGraphAgent()},
            not local,
            100,
            fork_workload=ForkWorkload("local-cp", loopback_only=local),
        )
    )
    caller = KeycloakUser(
        uid="operator", username="operator", roles=[], client_id="local-cp"
    )
    app.dependency_overrides[require_own_credential_or_service] = lambda: caller
    monkeypatch.setattr(
        agent_app,
        "get_runtime_context",
        lambda: SimpleNamespace(config=SimpleNamespace(checkpointer=reader)),
    )
    body = {
        "source_session_id": source,
        "target_session_id": target,
        "exchange_id": "completed",
        "owner_user_id": "admin" if local else "owner",
        "team_id": "team",
        "agent_instance_id": "instance",
        "template_id": "template",
    }
    path = "/agents/internal/conversation-forks"
    assert path not in app.openapi()["paths"]
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://localhost"
    ) as client:
        assert (await client.post(path, json=body)).status_code == 403
        caller = caller.model_copy(
            update={"service_account": True, "client_id": "other-workload"}
        )
        assert (await client.post(path, json=body)).status_code == 403
        caller = caller.model_copy(update={"client_id": "local-cp"})
        if local:
            response = await client.post(path, json=body)
            assert response.status_code == 403
            client.headers["authorization"] = await ForkWorkload(
                loopback_only=True
            ).bearer("http://localhost", None)
        assert (
            await client.post(
                path, json=body | {"target_session_id": "ordinary-conversation"}
            )
        ).status_code == 422
        anchors = "/agents/internal/conversation-fork-anchors"
        assert (await client.post(anchors, json=body)).json() == ["completed"]
        assert (
            await client.post(anchors, json=body | {"exchange_id": "legacy"})
        ).json() == []
        assert (
            await client.post(path, json=body | {"owner_user_id": "other"})
        ).status_code == (403 if local else 409)
        assert not await history.get(target, history_user)
        response = await client.post(path, json=body)
        assert response.status_code == 200
        receipt = {
            "final_rank": 0,
            "composer_settings": {"reasoning": False},
            "attachment_ids": [],
        }
        assert response.json() == receipt
        caller = caller.model_copy(
            update={"service_account": False, "roles": ["service_agent"]}
        )
        await history.fence_managed_session_erasure(source)
        await history.delete_session(source)
        await writer.adelete_thread(thread_id)
        for retry in (body, body | {"reconcile_only": True}):
            response = await client.post(path, json=retry)
            assert response.status_code == 200
            assert response.json() == receipt
    assert [row.rank for row in await history.get(target, history_user)] == [0]
    assert await _run_graph(reader, target, "read") == "keep this state"


@pytest.mark.asyncio
@pytest.mark.parametrize("local", [False, True])
async def test_fork_erasure_workload_requires_control_plane_confirmation(
    monkeypatch, tmp_path, local
):
    monkeypatch.setenv("HOME", str(tmp_path))
    session_id = "fork-132b07c7-62c2-56bd-85ca-4897a560c003"
    confirmed = False
    store = SimpleNamespace(delete_session=AsyncMock(return_value=1))
    caller = KeycloakUser(
        uid="cp", username="cp", roles=["service_agent"], client_id="local-cp"
    )

    def control_plane(request: httpx.Request) -> httpx.Response:
        assert (
            request.url.path
            == f"/control-plane/v1/internal/sessions/{session_id}/fork-erasure"
        )
        assert request.url.params["runtime_id"] == "runtime"
        return httpx.Response(204 if confirmed else 404)

    app = FastAPI()
    app.include_router(
        agent_app._build_agent_router(
            {},
            not local,
            100,
            fork_workload=ForkWorkload("local-cp", loopback_only=local),
        )
    )
    app.dependency_overrides[require_own_credential_or_service] = lambda: caller
    monkeypatch.setattr(
        agent_app, "_caller_can_manage_platform", AsyncMock(return_value=False)
    )
    monkeypatch.setattr(
        agent_app,
        "get_runtime_context",
        lambda: SimpleNamespace(config=SimpleNamespace(history_store=store)),
    )
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(control_plane)
    ) as cp_client:
        app.dependency_overrides[agent_app.get_pod_container] = lambda: SimpleNamespace(
            configuration=SimpleNamespace(
                app=SimpleNamespace(runtime_id="runtime"),
                platform=SimpleNamespace(
                    control_plane_url="http://localhost/control-plane/v1"
                ),
            ),
            get_control_plane_http_client=lambda: cp_client,
        )
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://localhost"
        ) as client:
            if local:
                response = await client.delete(f"/agents/sessions/{session_id}")
                assert response.status_code == 403
                client.headers["authorization"] = await ForkWorkload(
                    loopback_only=True
                ).bearer("http://localhost", None)
            else:
                response = await client.delete("/agents/sessions/ordinary-conversation")
                assert response.status_code == 403
            response = await client.delete(f"/agents/sessions/{session_id}")
            assert response.status_code == 403
            store.delete_session.assert_not_awaited()
            confirmed = True
            response = await client.delete(f"/agents/sessions/{session_id}")
            assert response.json() == {"deleted": 1}
    store.delete_session.assert_awaited_once_with(session_id=session_id, user_id=None)


@pytest.mark.asyncio
async def test_inherited_editing_download_uses_the_local_history_owner(
    savers, monkeypatch
):
    writer, reader = savers
    target = f"fork-{uuid5(NAMESPACE_URL, uuid4().hex)}"
    async with writer.store.begin() as conn:
        await conn.execute(
            insert(SessionEditingVersionRow).values(
                session_id=target,
                version_id="v1",
                user_id="unknown",
                capability_id="word_template",
                state={"revision": 1},
            )
        )
    history = PostgresHistoryStore(reader.store.engine)
    monkeypatch.setattr(
        agent_app,
        "get_runtime_context",
        lambda: SimpleNamespace(config=SimpleNamespace(history_store=history)),
    )
    monkeypatch.setattr(
        agent_app, "hidden_managed_sessions", AsyncMock(return_value=set())
    )
    app = FastAPI()
    app.include_router(
        agent_app._build_agent_router(
            {}, False, 100, fork_workload=ForkWorkload(loopback_only=True)
        )
    )
    app.dependency_overrides[agent_app.get_pod_container] = lambda: SimpleNamespace()
    caller = KeycloakUser(uid="admin", username="admin", roles=[])
    app.dependency_overrides[require_own_credential_or_service] = lambda: caller
    render = AsyncMock(return_value=b"document")
    registry = MagicMock()
    registry.__contains__.return_value = True
    registry.capability.return_value = SimpleNamespace(
        conversation_export=("report.docx", "application/octet-stream"),
        render_conversation_version=render,
    )
    app.state.capability_registry = registry
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://localhost"
    ) as client:
        path = f"/agents/sessions/{target}/edition/v1"
        response = await client.get(path)
        assert response.content == b"document"
        caller = caller.model_copy(update={"uid": "other"})
        response = await client.get(path)
        assert response.status_code == 403
    render.assert_awaited_once_with(target, {"revision": 1})


@pytest.mark.asyncio
async def test_fork_deadline_includes_cold_checkpointer_initialization(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'cold.sqlite'}")

    async def initialize(_checkpointer: FredSqlCheckpointer) -> None:
        await asyncio.sleep(10)

    monkeypatch.setattr(FredSqlCheckpointer, "_ensure_tables", initialize)
    monkeypatch.setattr(conversation_fork, "_COPY_TIMEOUT_SECONDS", 0.01)
    try:
        with pytest.raises(TimeoutError):
            await copy_managed_runtime_fork(
                FredSqlCheckpointer(engine),
                source="source",
                target="target",
                exchange_id="reply",
                user_id="owner",
                team_id="team",
                agent_instance_id="agent",
                graph=False,
            )
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_fork_copies_only_live_attachment_entries_through_the_anchor(
    savers: tuple[FredSqlCheckpointer, FredSqlCheckpointer],
) -> None:
    from datetime import timedelta

    writer, reader = savers
    history = PostgresHistoryStore(writer.store.engine)
    source, target = f"source-{uuid4().hex}", f"branch-{uuid4().hex}"
    owner: _ForkOwner = {
        "user_id": "owner",
        "team_id": "team",
        "agent_instance_id": "agent",
    }
    checkpoint = await writer.aput(_config(source), empty_checkpoint(), {}, {})
    checkpoint_id = checkpoint.get("configurable", {}).get("checkpoint_id")
    assert isinstance(checkpoint_id, str)

    def question(exchange: str, rank: int, names: list[str]):
        message = make_user_text(source, exchange, rank, "Question")
        message.metadata = message.metadata.model_copy(
            update={
                "extras": {
                    "attachments": [
                        {"attachment_id": name, "name": name} for name in names
                    ]
                }
            }
        )
        return message

    legacy_question = make_user_text(source, "legacy", 0, "Question")
    sent_question = question("selected", 1, ["sent", "removed", "replaced"])
    sent_question.timestamp += timedelta(seconds=10)
    assert await history.save_managed_turn(
        session_id=source,
        **owner,
        fork_checkpoint_id=checkpoint_id,
        messages=[
            legacy_question,
            sent_question,
            make_assistant_final(source, "selected", 2, "Answer"),
        ],
    )
    assert await history.save_managed_turn(
        session_id=source,
        **owner,
        messages=[question("later", 3, ["later"])],
    )
    receipt = await copy_managed_runtime_fork(
        reader,
        source=source,
        target=target,
        exchange_id="selected",
        graph=False,
        attachment_ids=["sent", "later", "legacy", "replaced"],
        attachment_created_at={
            "legacy": legacy_question.timestamp - timedelta(seconds=1),
            "replaced": sent_question.timestamp + timedelta(seconds=1),
        },
        **owner,
    )
    assert receipt.attachment_ids == ["legacy", "sent"]
    retry = await copy_managed_runtime_fork(
        reader,
        source=source,
        target=target,
        exchange_id="selected",
        graph=False,
        reconcile_only=True,
        **owner,
    )
    assert retry == receipt
    rows = await history.get(target, "owner")
    extras = (rows[1].metadata.model_extra or {})["extras"]
    assert extras["attachments"] == [{"attachment_id": "sent", "name": "sent"}]


@pytest.mark.asyncio
async def test_fork_copies_full_legacy_prefix_at_history_limit(
    savers: tuple[FredSqlCheckpointer, FredSqlCheckpointer],
) -> None:
    writer, reader = savers
    history = PostgresHistoryStore(writer.store.engine)
    source = f"legacy-{uuid4().hex}"
    owner: _ForkOwner = {
        "user_id": "owner",
        "team_id": "team",
        "agent_instance_id": "agent",
    }
    old, selected, following = "legacy-reply", "selected-reply", "following-reply"
    limit = 10_000
    payload = "historical content " * 54
    for start in range(0, limit - 2, 500):
        await history.save(
            source,
            [
                make_user_text(source, f"legacy-{rank}", rank, f"{rank} {payload}")
                for rank in range(start, min(start + 500, limit - 2))
            ],
            "owner",
        )
    await history.save(
        source, [make_assistant_final(source, old, limit - 2, "Old answer")], "owner"
    )
    first = await writer.aput(_config(source), empty_checkpoint(), {}, {})
    second = await writer.aput(first, empty_checkpoint(), {}, {})
    for rank, exchange, checkpoint in (
        (limit - 1, selected, first),
        (limit, following, second),
    ):
        assert await history.save_managed_turn(
            session_id=source,
            **owner,
            fork_checkpoint_id=checkpoint.get("configurable", {})["checkpoint_id"],
            messages=[make_assistant_final(source, exchange, rank, exchange)],
        )
    await history.submit_steered_message(
        session_id=source, **owner, message_id="queued", content="Pending question"
    )

    target = f"branch-{uuid4().hex}"
    for exchange, error in (
        (old, "reply_unavailable"),
        (following, "history_copy_limit"),
    ):
        with pytest.raises(ConversationForkUnavailable, match=error):
            await copy_managed_runtime_fork(
                reader,
                source=source,
                target=target,
                exchange_id=exchange,
                graph=False,
                **owner,
            )
    assert not await history.get(target, "owner")
    assert await reader.aget_tuple(_config(target)) is None

    await copy_managed_runtime_fork(
        reader, source=source, target=target, exchange_id=selected, graph=False, **owner
    )
    h = SessionHistoryRow.__table__.c
    async with reader.store.begin() as conn:
        copied = (
            await conn.execute(
                select(func.count(), func.min(h.rank), func.max(h.rank)).where(
                    h.session_id == target
                )
            )
        ).one()
        assert tuple(copied) == (limit, 0, limit - 1)
        assert (
            await conn.scalar(
                select(h.exchange_id).where(h.session_id == target, h.rank == limit - 1)
            )
            == selected
        )
        assert f"0 {payload}" in str(
            await conn.scalar(
                select(h.parts_json).where(h.session_id == target, h.rank == 0)
            )
        )


@pytest.mark.asyncio
@pytest.mark.integration
@pytest.mark.integration_postgres
@pytest.mark.parametrize("savers", ["postgres"], indirect=True)
async def test_fork_rejects_oversized_transcript_by_bytes(
    savers: tuple[FredSqlCheckpointer, FredSqlCheckpointer],
) -> None:
    writer, reader = savers
    history = PostgresHistoryStore(writer.store.engine)
    source, target = f"source-{uuid4().hex}", f"branch-{uuid4().hex}"
    owner: _ForkOwner = {
        "user_id": "owner",
        "team_id": "team",
        "agent_instance_id": "agent",
    }
    first = await writer.aput(_config(source), empty_checkpoint(), {}, {})
    second = await writer.aput(first, empty_checkpoint(), {}, {})
    table = cast(Table, SessionHistoryRow.__table__)
    async with writer.store.begin() as conn:
        for rank, mib in ((0, 64), (1, 63), (3, 2)):
            await conn.execute(
                insert(table).values(
                    session_id=source,
                    rank=rank,
                    exchange_id=f"large-{rank}",
                    timestamp=func.now(),
                    role="user",
                    channel="final",
                    **owner,
                    parts_json=func.jsonb_build_array(
                        func.jsonb_build_object(
                            literal("type"),
                            literal("text"),
                            literal("text"),
                            func.repeat(literal("x"), mib * 1024 * 1024),
                        )
                    ),
                )
            )
    for rank, exchange, checkpoint in ((2, "inside", first), (4, "outside", second)):
        assert await history.save_managed_turn(
            session_id=source,
            **owner,
            fork_checkpoint_id=checkpoint.get("configurable", {})["checkpoint_id"],
            messages=[make_assistant_final(source, exchange, rank, exchange)],
        )
    with pytest.raises(ConversationForkUnavailable, match="history_copy_limit"):
        await copy_managed_runtime_fork(
            reader,
            source=source,
            target=target,
            exchange_id="outside",
            graph=False,
            **owner,
        )
    assert not await history.get(target, "owner")
    assert await reader.aget_tuple(_config(target)) is None
    await copy_managed_runtime_fork(
        reader, source=source, target=target, exchange_id="inside", graph=False, **owner
    )
    async with reader.store.begin() as conn:
        h = table.c
        assert list(
            await conn.scalars(
                select(h.rank).where(h.session_id == target).order_by(h.rank)
            )
        ) == [0, 1, 2]


@pytest.mark.asyncio
@pytest.mark.integration
@pytest.mark.integration_postgres
@pytest.mark.parametrize("savers", ["postgres"], indirect=True)
async def test_fork_respects_root_checkpoint_count_limit(
    savers: tuple[FredSqlCheckpointer, FredSqlCheckpointer],
) -> None:
    writer, reader = savers
    history = PostgresHistoryStore(writer.store.engine)
    source, target = f"source-{uuid4().hex}", f"branch-{uuid4().hex}"
    owner: _ForkOwner = {
        "user_id": "owner",
        "team_id": "team",
        "agent_instance_id": "agent",
    }
    config = _config(source)
    for _ in range(2_000):
        config = await writer.aput(config, empty_checkpoint(), {}, {})
    next_config = await writer.aput(config, empty_checkpoint(), {}, {})
    for rank, exchange, checkpoint in (
        (0, "inside", config),
        (1, "outside", next_config),
    ):
        assert await history.save_managed_turn(
            session_id=source,
            **owner,
            fork_checkpoint_id=checkpoint.get("configurable", {})["checkpoint_id"],
            messages=[make_assistant_final(source, exchange, rank, exchange)],
        )
    with pytest.raises(
        ConversationForkUnavailable, match="checkpoint_chain_missing_or_too_large"
    ):
        await copy_managed_runtime_fork(
            reader,
            source=source,
            target=target,
            exchange_id="outside",
            graph=False,
            **owner,
        )
    assert not await history.get(target, "owner")
    assert await reader.aget_tuple(_config(target)) is None
    await copy_managed_runtime_fork(
        reader, source=source, target=target, exchange_id="inside", graph=False, **owner
    )
    async with reader.store.begin() as conn:
        assert (
            await conn.scalar(
                select(func.count())
                .select_from(reader.checkpoints_table)
                .where(reader.checkpoints_table.c.thread_id == target)
            )
            == 2_000
        )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "outcome",
    [
        "completed",
        "invalid_settings",
        "oversized_settings",
        "paused",
        "failed",
        "disconnected",
        "compacted_then_disconnected",
        "graph_failed",
    ],
)
async def test_managed_stream_records_only_its_completed_checkpoint(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, outcome: str
) -> None:
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'history.sqlite'}")
    composer = {
        "chat_profile_id": "profile",
        "reasoning": False,
        "ask_user": True,
        "search_policy": "hybrid",
        "search_rag_scope": "corpus_only",
        "selected_document_libraries_ids": ["library-b", "library-a"],
        "selected_document_uids": ["document-a"],
    }
    profile = {
        "invalid_settings": "bad\0profile",
        "oversized_settings": "x" * (64 * 1024),
    }.get(outcome, "profile")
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
            if outcome == "compacted_then_disconnected":
                final["channel_values"]["context_summary"] = {
                    "text": "summary",
                    "thread_id": "session",
                    "through_message_id": "old-reply",
                }
                final["channel_versions"]["context_summary"] = "1"
                await writer.aput(
                    _config("session"), final, {}, {"context_summary": "1"}
                )
                yield {
                    "kind": "tool_call",
                    "tool_name": "lookup",
                    "call_id": "lookup-1",
                }
            else:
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
                context={
                    "session_id": "session",
                    "user_id": "owner",
                    **composer,
                    "chat_profile_id": profile,
                    "access_token": "synthetic-token",
                    "context_prompt_text": "Synthetic resolved prompt",
                },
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
        if outcome in {"disconnected", "compacted_then_disconnected"}:
            await stream.aclose()
        else:
            async for _ in stream:
                pass

        if outcome == "compacted_then_disconnected":
            messages = await history.get("session", "owner")
            assert [message.channel for message in messages] == [
                "final",
                "tool_call",
                "system_note",
            ]
            assert messages[-1].metadata.context_compaction == "automatic"
            return

        async with engine.connect() as conn:
            saved = (
                await conn.execute(
                    select(
                        SessionHistoryRow.exchange_id,
                        SessionHistoryRow.fork_checkpoint_id,
                        SessionHistoryRow.fork_settings_json,
                    ).where(
                        SessionHistoryRow.role == "assistant",
                        SessionHistoryRow.channel == "final",
                    )
                )
            ).one()
        assert saved == (
            "exchange",
            final["id"]
            if outcome in ("completed", "invalid_settings", "oversized_settings")
            else None,
            composer if outcome == "completed" else None,
        )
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


@pytest.mark.asyncio
@pytest.mark.parametrize("local", [False, True])
async def test_office_proxy_policy_follows_workload_even_on_localhost(
    monkeypatch, local
):
    from fred_runtime.runtime_support import conversation_exports as exports

    monkeypatch.setattr(
        exports,
        "get_runtime_context",
        lambda: SimpleNamespace(
            get_knowledge_flow_base_url=lambda: (
                "http://localhost:8111/knowledge-flow/v1"
            )
        ),
    )
    client = httpx.AsyncClient
    policies = []

    def make_client(*, timeout, trust_env):
        policies.append(trust_env)
        return client(
            transport=httpx.MockTransport(lambda _: httpx.Response(200, json={})),
            trust_env=trust_env,
            timeout=timeout,
        )

    monkeypatch.setattr(exports.httpx, "AsyncClient", make_client)
    workload = ForkWorkload(loopback_only=local)
    history = AsyncMock(spec=PostgresHistoryStore)
    history.office_export_paths.return_value = None
    history.office_file_parts.return_value = [
        {
            "type": "spreadsheet_preview",
            "xlsx_download_url": "/fs/download/teams/t/agents/a/users/u/spreadsheets/source/report-12345678.xlsx",
        }
    ]
    await exports.prepare_office_copies(
        history, "source", "branch", "u", "t", "a", 0, "Bearer test", workload=workload
    )
    await exports.erase_office_copies("branch", "Bearer test", workload=workload)
    assert policies == [not local, not local]
