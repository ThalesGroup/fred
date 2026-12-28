"""Private reply positions survive later turns without trusting a latest lookup."""

import asyncio
import json
from uuid import uuid4

import pytest
from conftest import StaticChatModelFactory, ToolFriendlyFakeChatModel
from fastapi.testclient import TestClient
from fred_core.history.history_models import SessionHistoryRow
from fred_runtime.app import agent_app as agent_app_module
from fred_runtime.app.config import LocalRuntimeFilesystemConfig
from fred_runtime.app.dependencies import get_pod_container_from_app
from fred_runtime.runtime_context import get_runtime_context
from fred_runtime.runtime_support.active_turn import ActiveTurnStore
from fred_runtime.runtime_support.checkpoints import CheckpointWriteObservation
from fred_runtime.runtime_support.conversation_fork import copy_runtime_fork
from fred_runtime.runtime_support.sql_checkpointer import FredSqlCheckpointer
from fred_sdk.contracts.models import DeepAgentDefinition, ReActPolicy
from langchain_core.messages import AIMessage
from langgraph.checkpoint.base import empty_checkpoint
from sqlalchemy import select
from sqlalchemy.ext.asyncio import create_async_engine
from test_graph_checkpoint_namespace import _GraphAgent
from test_history import _build_config, _PingAgent
from weaver_fixtures import INSTANCE_ID, create_managed_app, managed_payload

pytestmark = pytest.mark.usefixtures("offline_pod_infrastructure")


class _DeepAgent(DeepAgentDefinition):
    agent_id: str = "test.anchor.deep"
    role: str = "assistant"
    description: str = "Reply checkpoint test"

    def policy(self) -> ReActPolicy:
        return ReActPolicy(system_prompt_template="Reply briefly.")


class _BrokenGraph(_GraphAgent):
    def node_handlers(self):
        async def fail(*args):
            raise RuntimeError("graph failed")

        return {"n": fail}


async def _anchors(app):
    engine = get_pod_container_from_app(app).get_sql_engine()
    assert engine is not None
    async with engine.connect() as conn:
        return (
            (
                await conn.execute(
                    select(SessionHistoryRow.__table__)
                    .where(SessionHistoryRow.fork_checkpoint_id.is_not(None))
                    .order_by(SessionHistoryRow.rank)
                )
            )
            .mappings()
            .all()
        )


@pytest.mark.parametrize("definition", [_PingAgent(), _DeepAgent(), _GraphAgent()])
@pytest.mark.parametrize("route", ["execute", "execute/stream", "evaluate"])
@pytest.mark.parametrize(
    "enabled,scheduler", [(False, True), (True, False), (True, True)]
)
def test_managed_reply_anchors_exact_checkpoint_without_diagnostics(
    monkeypatch, tmp_path, definition, route, enabled, scheduler
):
    model = ToolFriendlyFakeChatModel(
        responses=[
            AIMessage(content="first answer"),
            AIMessage(content="second answer"),
        ]
    )
    monkeypatch.setattr(
        agent_app_module,
        "_build_chat_model_factory",
        lambda _: StaticChatModelFactory(model),
    )
    config = _build_config(tmp_path)
    config.scheduler.enabled = scheduler
    config.storage.object_store = LocalRuntimeFilesystemConfig(
        root=str(tmp_path / "files")
    )
    app = create_managed_app(
        monkeypatch,
        registry={definition.agent_id: definition},
        config=config,
        supports_conversation_fork=enabled,
    )
    with TestClient(
        app, headers={"Authorization": "Bearer test-person-token"}
    ) as client:
        get_pod_container_from_app(app).conversation_trace_client = None
        request = managed_payload(
            {
                "input": "first",
                "session_id": "anchor-session",
                "runtime_context": {
                    "user_id": "alice",
                    "ask_user": False,
                    "reasoning": False,
                },
            }
        )
        response = client.post(f"/pod/v1/agents/{route}", json=request)
        assert response.status_code == 200, response.text
        terminal = None
        if route != "evaluate":
            terminal = (
                response.json()
                if route == "execute"
                else next(
                    json.loads(line[6:])
                    for line in response.text.splitlines()
                    if line.startswith("data: ")
                    and json.loads(line[6:]).get("kind") == "final"
                )
            )
            assert terminal["forkable"] is (enabled and scheduler)
        rows = asyncio.run(_anchors(app))
        assert len(rows) == 1, response.text
        first = dict(rows[0])
        expected_thread = "anchor-session"
        if isinstance(definition, _GraphAgent):
            expected_thread += f":{INSTANCE_ID}"
        assert first["fork_checkpoint_thread_id"] == expected_thread
        assert first["fork_checkpoint_ns"] == ""
        assert first["fork_files_json"] == []
        assert first["fork_capabilities_json"] == {}
        assert first["fork_settings_json"]["ask_user"] is False
        assert set(first["fork_settings_json"]["model_choice"]) == {
            "source_id",
            "upstream_model_id",
        }
        choice = first["fork_settings_json"]["model_choice"]
        if terminal is not None:
            assert terminal["model_choice"] == choice
        assert "token" not in json.dumps(first["fork_settings_json"])
        cp = get_runtime_context().config.checkpointer
        assert cp is not None
        checkpoint_config = {
            "configurable": {
                "thread_id": expected_thread,
                "checkpoint_ns": "",
                "checkpoint_id": first["fork_checkpoint_id"],
            }
        }
        saved = asyncio.run(cp.aget_tuple(checkpoint_config))
        assert saved is not None
        assert saved.checkpoint["id"] == first["fork_checkpoint_id"]
        latest = asyncio.run(
            cp.aget_tuple({"configurable": {"thread_id": expected_thread}})
        )
        assert latest.checkpoint["id"] == saved.checkpoint["id"]
        request["input"] = "second"
        response = client.post(f"/pod/v1/agents/{route}", json=request)
        assert response.status_code == 200, response.text
        rows = asyncio.run(_anchors(app))
        assert len(rows) == 2, response.text
        assert dict(rows[0]) == first
        assert rows[1]["fork_checkpoint_id"] != first["fork_checkpoint_id"]
        history_store = get_runtime_context().config.history_store
        assert history_store is not None
        history = asyncio.run(history_store.get("anchor-session", "alice"))
        public = json.dumps([message.model_dump(mode="json") for message in history])
        assert first["fork_checkpoint_id"] not in public
        assert history[-1].metadata.forkable
        assert history[-1].metadata.fork_settings.ask_user is False
        response = client.get("/pod/v1/agents/sessions/anchor-session/messages")
        assert response.status_code == 200, response.text
        reply = next(row for row in response.json() if row["rank"] == first["rank"])
        assert reply["metadata"]["model_choice"] == choice
        assert response.json()[-1]["metadata"]["forkable"] is (enabled and scheduler)
        templates = client.get("/pod/v1/agents/templates").json()
        assert templates[0]["supports_conversation_fork"] is (enabled and scheduler)
        assert response.json()[-1]["metadata"]["fork_settings"]["ask_user"] is False


def test_graph_error_final_has_no_anchor(monkeypatch, tmp_path):
    monkeypatch.setattr(
        agent_app_module,
        "_build_chat_model_factory",
        lambda _: StaticChatModelFactory(ToolFriendlyFakeChatModel(responses=[])),
    )
    definition = _BrokenGraph()
    app = create_managed_app(
        monkeypatch,
        registry={definition.agent_id: definition},
        config=_build_config(tmp_path),
    )
    with TestClient(
        app, headers={"Authorization": "Bearer test-person-token"}
    ) as client:
        response = client.post(
            "/pod/v1/agents/execute",
            json=managed_payload({"input": "fail", "session_id": "graph-error"}),
        )
        assert response.status_code == 200, response.text
        assert response.json()["kind"] == "final"
        assert response.json()["finish_reason"] == "error"
        assert response.json()["forkable"] is False
        assert asyncio.run(_anchors(app)) == []


@pytest.mark.parametrize("definition", [_PingAgent(), _DeepAgent(), _GraphAgent()])
def test_internal_fork_continues_in_its_own_thread(monkeypatch, tmp_path, definition):
    from test_platform_skills import Model

    model = Model(
        script=[
            AIMessage(content="selected answer"),
            AIMessage(content="later source answer"),
            AIMessage(content="branch answer"),
        ]
    )
    monkeypatch.setattr(
        agent_app_module,
        "_build_chat_model_factory",
        lambda _: StaticChatModelFactory(model),
    )
    config = _build_config(tmp_path)
    config.storage.object_store = LocalRuntimeFilesystemConfig(
        root=str(tmp_path / "files")
    )
    app = create_managed_app(
        monkeypatch, registry={definition.agent_id: definition}, config=config
    )
    source, target = str(uuid4()), str(uuid4())
    with TestClient(
        app, headers={"Authorization": "Bearer test-person-token"}
    ) as client:

        def turn(session, value):
            response = client.post(
                "/pod/v1/agents/execute",
                json=managed_payload(
                    {
                        "session_id": session,
                        "input": value,
                        "runtime_context": {"user_id": "alice"},
                    }
                ),
            )
            assert response.status_code == 200, response.text

        turn(source, "selected question")
        selected = asyncio.run(_anchors(app))[0]
        turn(source, "later source question")
        before = [dict(row) for row in asyncio.run(_anchors(app))]
        runtime = get_runtime_context().config
        cp, history = runtime.checkpointer, runtime.history_store
        assert cp is not None and history is not None

        async def materialize():
            lease = await ActiveTurnStore(cp.store.engine).take(target)
            assert lease is not None
            association = await cp.aget_conversation_binding(source)
            assert association is not None
            try:
                # Trusted fixture stands in for the future CP reservation; this
                # does not enable a product fork route or copy any resources.
                return await copy_runtime_fork(
                    cp,
                    history,
                    source=source,
                    target=target,
                    exchange_id=selected["exchange_id"],
                    association=association,
                    active_turn=lease,
                )
            finally:
                await lease.release()

        receipt = asyncio.run(materialize())
        assert receipt.anchor is not None
        assert receipt.anchor.thread_id.startswith(target)
        original_state = asyncio.run(
            cp.aget_tuple(
                {
                    "configurable": {
                        "thread_id": selected["fork_checkpoint_thread_id"],
                        "checkpoint_id": selected["fork_checkpoint_id"],
                    }
                }
            )
        )
        copied_state = asyncio.run(
            cp.aget_tuple({"configurable": {"thread_id": receipt.anchor.thread_id}})
        )
        assert original_state is not None and copied_state is not None
        assert (
            copied_state.checkpoint["channel_values"]
            == original_state.checkpoint["channel_values"]
        )
    second_app = create_managed_app(
        monkeypatch, registry={definition.agent_id: definition}, config=config
    )
    with TestClient(
        second_app, headers={"Authorization": "Bearer test-person-token"}
    ) as client:
        assert get_runtime_context().config.checkpointer is not cp
        turn(target, "branch question")
        after = [dict(row) for row in asyncio.run(_anchors(second_app))]
        assert [row for row in after if row["session_id"] == source] == before
        target_rows = [row for row in after if row["session_id"] == target]
        assert len(target_rows) == 2
        assert all(
            row["fork_checkpoint_thread_id"].startswith(target) for row in target_rows
        )
        if not isinstance(definition, _GraphAgent):
            messages = str(model.calls[-1])
            assert "selected answer" in messages and "branch question" in messages
            assert (
                "later source answer" not in messages
                and "later source question" not in messages
            )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "terminal",
    [
        {"kind": "execution_error"},
        {"kind": "awaiting_human"},
        {"kind": "execution_interrupted"},
        {"kind": "final", "finish_reason": "error"},
        {"kind": "final", "finish_reason": "length"},
        {"kind": "final", "finish_reason": "content_filter"},
        {"kind": "final", "content_notice": "blocked"},
    ],
)
async def test_failed_or_paused_turn_never_anchors(terminal):
    observation = CheckpointWriteObservation("s", settings={})

    async def events():
        observation.committed("checkpoint", 2)
        yield terminal
        yield {"kind": "final", "content": "fallback"}

    assert [payload async for payload in observation.iterate(events())]
    assert observation.persisted
    assert observation.fork_anchor() is None


@pytest.mark.asyncio
async def test_observation_requires_exhaustion_and_uses_logical_checkpoint_order(
    tmp_path,
):
    engine = create_async_engine(
        f"sqlite+aiosqlite:///{tmp_path / 'checkpoint.sqlite'}"
    )
    cp = FredSqlCheckpointer(engine)
    files = [{"document_id": "document", "content_id": "immutable-version"}]
    observation = CheckpointWriteObservation("root", settings={}, files=files)
    final = empty_checkpoint()

    async def events():
        await cp.aput({"configurable": {"thread_id": "root"}}, final, {"step": 5}, {})
        await cp.aput(
            {"configurable": {"thread_id": "root"}}, empty_checkpoint(), {"step": 4}, {}
        )
        await cp.aput(
            {"configurable": {"thread_id": "root", "checkpoint_ns": "child"}},
            empty_checkpoint(),
            {"step": 6},
            {},
        )
        await cp.aput(
            {"configurable": {"thread_id": "child"}},
            empty_checkpoint(),
            {"step": 7},
            {},
        )
        yield {"kind": "final", "content": "answer"}

    try:
        stream = observation.iterate(events())
        await anext(stream)
        assert observation.fork_anchor() is None
        with pytest.raises(StopAsyncIteration):
            await anext(stream)
        anchor = observation.fork_anchor()
        assert anchor is not None and anchor.checkpoint_id == final["id"]
        assert anchor.files == files
        aborted = CheckpointWriteObservation("root", settings={})
        stream = aborted.iterate(events())
        await anext(stream)
        await stream.aclose()
        assert aborted.fork_anchor() is None
    finally:
        await engine.dispose()


@pytest.mark.parametrize("empty", [False, True])
def test_missing_checkpoint_or_empty_final_preserves_turn_history(
    monkeypatch, tmp_path, empty
):
    from fred_sdk.graph.runtime import GraphExecutionOutput

    class EmptyGraph(_GraphAgent):
        def output_model(self):
            return GraphExecutionOutput

        def build_output(self, state):
            return GraphExecutionOutput(content="")

    monkeypatch.setattr(
        agent_app_module,
        "_build_chat_model_factory",
        lambda _: StaticChatModelFactory(
            ToolFriendlyFakeChatModel(responses=[AIMessage(content="answer")])
        ),
    )
    definition = EmptyGraph() if empty else _PingAgent()
    config = _build_config(tmp_path)
    config.scheduler.enabled = True
    app = create_managed_app(
        monkeypatch,
        registry={definition.agent_id: definition},
        config=config,
        supports_conversation_fork=True,
    )
    original = agent_app_module._write_turn_history

    async def delete_before_history(**kwargs):
        cp = get_runtime_context().config.checkpointer
        assert isinstance(cp, FredSqlCheckpointer)
        assert kwargs["fork_anchor"] is not None
        await cp.adelete_thread(kwargs["fork_anchor"].thread_id)
        return await original(**kwargs)

    if not empty:
        monkeypatch.setattr(
            agent_app_module, "_write_turn_history", delete_before_history
        )
    with TestClient(
        app, headers={"Authorization": "Bearer test-person-token"}
    ) as client:
        response = client.post(
            "/pod/v1/agents/execute",
            json=managed_payload({"input": "question", "session_id": "anchor-race"}),
        )
        assert response.status_code == 200, response.text
        assert response.json()["kind"] == "final", response.text
        assert response.json()["forkable"] is False
        history_store = get_runtime_context().config.history_store
        assert history_store is not None
        history = asyncio.run(history_store.get("anchor-race", "alice"))
        assert history[0].parts[0].model_dump()["text"] == "question"
        if not empty:
            assert history[-1].parts[0].model_dump()["text"] == "answer"
        assert asyncio.run(_anchors(app)) == []
        assert not any(message.metadata.forkable for message in history)


@pytest.mark.parametrize("route", ["execute", "execute/stream", "evaluate"])
def test_failed_capability_capture_keeps_reply_without_anchor(
    monkeypatch, tmp_path, route
):
    from fred_runtime.runtime_support import conversation_fork_capabilities

    async def unavailable(*args):
        raise OSError("private object storage unavailable")

    monkeypatch.setattr(
        conversation_fork_capabilities, "capture_capability_fork", unavailable
    )
    monkeypatch.setattr(
        agent_app_module,
        "_build_chat_model_factory",
        lambda _: StaticChatModelFactory(
            ToolFriendlyFakeChatModel(responses=[AIMessage(content="answer")])
        ),
    )
    definition = _PingAgent()
    config = _build_config(tmp_path)
    config.scheduler.enabled = True
    app = create_managed_app(
        monkeypatch,
        registry={definition.agent_id: definition},
        config=config,
        supports_conversation_fork=True,
    )
    with TestClient(
        app, headers={"Authorization": "Bearer test-person-token"}
    ) as client:
        response = client.post(
            f"/pod/v1/agents/{route}",
            json=managed_payload({"input": "question", "session_id": "capture-failed"}),
        )
        assert response.status_code == 200, response.text
        history_store = get_runtime_context().config.history_store
        assert history_store is not None
        history = asyncio.run(history_store.get("capture-failed", "alice"))
        assert history[-1].parts[0].model_dump()["text"] == "answer"
        assert asyncio.run(_anchors(app)) == []
        assert not any(message.metadata.forkable for message in history)


def test_failed_history_commit_does_not_advertise_live_fork(monkeypatch, tmp_path):
    monkeypatch.setattr(
        agent_app_module,
        "_build_chat_model_factory",
        lambda _: StaticChatModelFactory(
            ToolFriendlyFakeChatModel(responses=[AIMessage(content="answer")])
        ),
    )
    config = _build_config(tmp_path)
    config.scheduler.enabled = True
    definition = _PingAgent()
    app = create_managed_app(
        monkeypatch,
        registry={definition.agent_id: definition},
        config=config,
        supports_conversation_fork=True,
    )
    with TestClient(
        app, headers={"Authorization": "Bearer test-person-token"}
    ) as client:
        history = get_runtime_context().config.history_store

        async def fail_commit(*args, **kwargs):
            raise OSError("history unavailable")

        monkeypatch.setattr(history, "save", fail_commit)
        response = client.post(
            "/pod/v1/agents/execute/stream",
            json=managed_payload({"input": "question", "session_id": "write-failed"}),
        )
        assert response.status_code == 200, response.text
        terminal = next(
            json.loads(line[6:])
            for line in response.text.splitlines()
            if line.startswith("data: ") and json.loads(line[6:]).get("kind") == "final"
        )
        assert terminal["forkable"] is False
        assert asyncio.run(_anchors(app)) == []
