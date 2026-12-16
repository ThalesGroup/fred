"""Run with the fred-agents environment: real diagram options survive pod reloads."""

import asyncio
import json
from unittest.mock import AsyncMock, create_autospec
from uuid import uuid4

import pytest
from conftest import StaticChatModelFactory, ToolFriendlyFakeChatModel
from fastapi.testclient import TestClient
from fred_core.history.history_schema import make_user_text
from fred_core.history.postgres_history_store import PostgresHistoryStore
from fred_runtime.app import agent_app
from fred_runtime.capabilities import CapabilityRegistry
from fred_runtime.runtime_context import get_runtime_context
from fred_runtime.runtime_support.sql_checkpointer import FredSqlCheckpointer
from langchain_core.messages import AIMessage
from test_agent_app import _build_test_config, _EchoAgent
from weaver_fixtures import (
    INSTANCE_ID,
    SPACE_ID,
    conversation_provenance,
    create_managed_app,
    managed_payload,
)

# The composition belongs to the bundled pod; fred-runtime's bare venv has no
# dependency on a concrete capability. CI/local verification uses fred-agents.
diagrams = pytest.importorskip("fred_capability_technical_diagram.capability")
pytestmark = pytest.mark.usefixtures("offline_pod_infrastructure")
pytest_plugins = ["test_session_ownership"]


def target():
    return {"diagram_id": str(uuid4()), "revision_id": uuid4().hex * 2}


def events(response):
    assert response.status_code == 200, response.text
    return [
        json.loads(line[6:])
        for line in response.text.splitlines()
        if line.startswith("data: ")
    ]


@pytest.mark.parametrize(
    "opening", ["initial", "selected", "empty", "null", "promoted"]
)
def test_diagram_target_survives_hitl_before_first_tool_and_pod_reload(
    monkeypatch, tmp_path, opening
):
    model = ToolFriendlyFakeChatModel(
        responses=[
            AIMessage(
                content="",
                tool_calls=[
                    {
                        "id": "pause-call",
                        "name": "ask_user",
                        "args": {
                            "question": "Proceed?",
                            "choices": [{"id": "yes", "label": "Yes"}],
                        },
                    }
                ],
            ),
            AIMessage(
                content="",
                tool_calls=[
                    {
                        "id": "inspect-call",
                        "name": "inspect_technical_diagram",
                        "args": {},
                    }
                ],
            ),
            AIMessage(content="done"),
        ]
    )
    monkeypatch.setattr(
        agent_app, "_build_chat_model_factory", lambda _: StaticChatModelFactory(model)
    )
    store = create_autospec(diagrams.DiagramStore, instance=True)
    store.list.return_value = []
    monkeypatch.setattr(diagrams, "DiagramStore", lambda: store)
    # This journey pauses before any diagram write. Keep its unrelated SQL-only
    # publication/capture reads out of the SQLite runtime fixture.
    monkeypatch.setattr(
        diagrams.TechnicalDiagramCapability,
        "prepare_turn_publication",
        AsyncMock(return_value=None),
    )
    monkeypatch.setattr(
        diagrams.TechnicalDiagramCapability,
        "capture_fork_state",
        AsyncMock(return_value=None),
    )
    definition, config = _EchoAgent(), _build_test_config(tmp_path)
    selected, older, replacement = target(), target(), target()
    empty = {"diagram_id": None, "revision_id": None}
    supplied = {} if opening == "empty" else empty if opening == "null" else selected
    expected = empty if opening in {"empty", "null"} else selected
    session_id, pending_id = str(uuid4()), str(uuid4())

    def app():
        registry = CapabilityRegistry()
        registry.register(diagrams.TechnicalDiagramCapability())
        registry.validate()
        monkeypatch.setattr(
            agent_app, "boot_capability_registry", lambda **kwargs: registry
        )
        return create_managed_app(
            monkeypatch,
            registry={definition.agent_id: definition},
            config=config,
            tuning={
                "role": definition.role,
                "description": definition.description,
                "selected_capability_ids": ["technical_diagram"],
            },
        )

    with TestClient(app()) as client:
        history = get_runtime_context().config.history_store
        assert isinstance(history, PostgresHistoryStore)
        checkpointer = get_runtime_context().config.checkpointer
        assert isinstance(checkpointer, FredSqlCheckpointer)
        asyncio.run(
            checkpointer.abind_conversation(
                session_id,
                conversation_provenance(definition.agent_id),
                allow_create=True,
            )
        )
        if opening != "initial":
            previous = make_user_text(session_id, "older-exchange", 0, "old target")
            previous.metadata = previous.metadata.model_copy(
                update={
                    "extras": {
                        "conversation_target_options": {"technical_diagram": older}
                    }
                }
            )
            asyncio.run(
                history.save(session_id, [previous], "alice", SPACE_ID, INSTANCE_ID)
            )
        if opening == "promoted":
            asyncio.run(
                history.submit_steered_message(
                    session_id=session_id,
                    user_id="alice",
                    space_id=SPACE_ID,
                    agent_instance_id=INSTANCE_ID,
                    message_id=pending_id,
                    content="edit selected",
                )
            )
        response = client.post(
            "/pod/v1/agents/execute/stream",
            json=managed_payload(
                {
                    "input": "edit selected",
                    "session_id": session_id,
                    "pending_message_id": pending_id if opening == "promoted" else None,
                    "turn_options": {"technical_diagram": supplied},
                    "runtime_context": {"user_id": "alice", "ask_user": True},
                }
            ),
        )
        pause = next(
            event["request"]
            for event in events(response)
            if event["kind"] == "awaiting_human"
        )
        rows = asyncio.run(history.get(session_id, "alice"))
        current = next(
            row
            for row in rows
            if row.role == "user" and row.exchange_id != "older-exchange"
        )
        assert (current.metadata.model_extra or {})["extras"][
            "conversation_target_options"
        ] == {"technical_diagram": expected}
        # A delivered follow-up is not the opening, even when it shares exchange.
        followup_id = str(uuid4())
        asyncio.run(
            history.submit_steered_message(
                session_id=session_id,
                user_id="alice",
                space_id=SPACE_ID,
                agent_instance_id=INSTANCE_ID,
                message_id=followup_id,
                content="also explain",
            )
        )
        asyncio.run(
            history.deliver_steered_message(
                session_id=session_id,
                user_id="alice",
                message_id=followup_id,
                rank=asyncio.run(history.next_rank(session_id)),
                exchange_id=current.exchange_id,
            )
        )

    # Fresh pod and HTTP request: no remembered frontend selection or capability
    # instance remains. A newer client selection must not retarget the paused turn.
    with TestClient(app()) as reloaded:
        history = get_runtime_context().config.history_store
        assert isinstance(history, PostgresHistoryStore)
        response = reloaded.post(
            "/pod/v1/agents/execute",
            json=managed_payload(
                {
                    "input": "",
                    "session_id": session_id,
                    "resume_payload": {"choice_id": "yes"},
                    "interrupt_id": pause["interrupt_id"],
                    "occurrence_id": pause["occurrence_id"],
                    "turn_options": {"technical_diagram": replacement},
                    "runtime_context": {"user_id": "alice", "ask_user": True},
                }
            ),
        )
        assert response.status_code == 200, response.text
        assert response.json()["kind"] == "final", response.text
        rows = asyncio.run(history.get(session_id, "alice"))
        outputs = "\n".join(
            row.model_dump_json() for row in rows if row.channel == "tool_result"
        )
        if opening in {"empty", "null"}:
            assert "Displayed diagram:" not in outputs
        else:
            assert (
                f"Displayed diagram: {selected['diagram_id']}, revision {selected['revision_id']}"
                in outputs
            )
        assert replacement["diagram_id"] not in outputs
        assert older["diagram_id"] not in outputs


@pytest.mark.parametrize("selected", [True, False])
def test_graph_continue_restores_opening_target_after_pod_reload(
    monkeypatch, tmp_path, selected
):
    _graph_continue(monkeypatch, tmp_path, selected)


def _graph_continue(monkeypatch, tmp_path, selected, postgres=None):
    import test_graph_interrupted_execution as graph
    from fred_runtime.app.dependencies import get_pod_container_from_app
    from fred_runtime.model_routing.turn import current_turn
    from fred_runtime.runtime_support.run_scope import RunScope
    from fred_sdk import GraphWorkflow, StepResult, typed_node
    from fred_sdk.graph.runtime import GraphNodeContext, GraphNodeResult
    from sqlalchemy import select
    from sqlalchemy.ext.asyncio import async_sessionmaker

    native_store = pytest.importorskip("fred_capability_technical_diagram.store")
    graph.RUNS.clear()
    monkeypatch.setattr(graph, "BEHAVIOUR", {})
    unavailable = True
    authorities = []

    def authority():
        turn = current_turn()
        turn.check()
        scope = RunScope.current()
        assert scope is not None and scope.active_turn is not None
        authorities.append((turn.binding.run_id, scope.active_turn.token))

    @typed_node(graph._State)
    async def prepare(
        state: graph._State, context: GraphNodeContext
    ) -> GraphNodeResult:
        authority()
        if postgres is not None:
            await context.invoke_runtime_tool(
                "create_technical_diagram",
                {
                    "diagram": {
                        "title": "Before interruption",
                        "nodes": [{"id": "api", "label": "API"}],
                    }
                },
            )
        return await graph._prepare(state, context)

    @typed_node(graph._State)
    async def inspect(state: graph._State, context: GraphNodeContext) -> StepResult:
        nonlocal unavailable
        if unavailable:
            unavailable = False
            raise RuntimeError("temporary unavailable step")
        authority()
        await context.invoke_runtime_tool("inspect_technical_diagram", {})
        return StepResult(state_update={})

    class DiagramGraph(graph._Agent):
        supports_capabilities: bool = True
        workflow = GraphWorkflow(
            entry="prepare",
            nodes={
                "prepare": prepare,
                "publish": inspect,
                "finalize": graph._finalize,
            },
            edges={"prepare": "publish", "publish": "finalize"},
        )

    definition, config = DiagramGraph(), _build_test_config(tmp_path)
    initial = target() if selected else {}
    replacement, session_id = target(), str(uuid4())
    monkeypatch.setattr(
        agent_app,
        "_build_chat_model_factory",
        lambda _: StaticChatModelFactory(
            ToolFriendlyFakeChatModel(responses=[AIMessage(content="unused")])
        ),
    )
    if postgres is not None:
        from fred_core.filesystem.local_filesystem import LocalFilesystem
        from fred_pod.common.structures import PostgresStoreConfig
        from fred_runtime.app import filesystem_factory
        from test_session_ownership import SESSION

        # Only the object transport is local; SQL fences, publication and fork
        # snapshots use the real stores throughout both application lifespans.
        monkeypatch.setattr(
            filesystem_factory,
            "build_runtime_filesystem",
            AsyncMock(return_value=LocalFilesystem(root=str(tmp_path / "objects"))),
        )
        session_id = SESSION
        url = postgres.url
        monkeypatch.setenv("FRED_POSTGRES_PASSWORD", url.password)
        config.storage.postgres = PostgresStoreConfig(
            host=url.host,
            port=url.port,
            database=url.database,
            username=url.username,
            password=url.password,
            schema="runtime",
        )
    else:
        store = create_autospec(diagrams.DiagramStore, instance=True)
        store.list.return_value = []
        monkeypatch.setattr(diagrams, "DiagramStore", lambda: store)
        monkeypatch.setattr(
            diagrams.TechnicalDiagramCapability,
            "prepare_turn_publication",
            AsyncMock(return_value=None),
        )
        monkeypatch.setattr(
            diagrams.TechnicalDiagramCapability,
            "capture_fork_state",
            AsyncMock(return_value=None),
        )

    def app():
        registry = CapabilityRegistry()
        registry.register(diagrams.TechnicalDiagramCapability())
        registry.validate()
        monkeypatch.setattr(
            agent_app, "boot_capability_registry", lambda **kwargs: registry
        )
        return create_managed_app(
            monkeypatch,
            registry={definition.agent_id: definition},
            config=config,
            tuning={
                "role": definition.role,
                "description": definition.description,
                "selected_capability_ids": ["technical_diagram"],
            },
        )

    def post(client, **request):
        response = client.post(
            "/pod/v1/agents/execute",
            json=managed_payload(
                {
                    "session_id": session_id,
                    "runtime_context": {"user_id": "alice"},
                    **request,
                }
            ),
        )
        assert response.status_code == 200, response.text
        return response.json()

    def bind_store(client):
        engine = get_pod_container_from_app(client.app).get_sql_engine()
        assert engine is not None
        if postgres is not None:
            factory = async_sessionmaker(engine, expire_on_commit=False)
            monkeypatch.setattr(native_store, "sessions", lambda: factory)

    async def draft_state():
        async with native_store.sessions()() as sql:
            revision = (await sql.scalars(select(native_store.Revision))).one()
            head = (await sql.scalars(select(native_store.Head))).one()
            return (
                revision.ref().model_dump(),
                revision.published,
                revision.exchange_id,
                head.revision_id,
            )

    before = None
    with TestClient(app()) as client:
        assert client.portal is not None
        bind_store(client)
        post(client, input="edit original", turn_options={"technical_diagram": initial})
        assert graph.RUNS["prepare"] == 1
        if postgres is not None:
            before = client.portal.call(draft_state)
            assert before[1] is False and before[3] is None
    with TestClient(app()) as reloaded:
        assert reloaded.portal is not None
        bind_store(reloaded)
        reported = post(reloaded, input="ignored while interrupted")
        assert reported["kind"] == "execution_interrupted"
        final = post(
            reloaded,
            interrupted_action="continue",
            interruption_id=reported["interruption_id"],
            turn_options={"technical_diagram": replacement},
        )
        assert final["kind"] == "final", final
        history = get_runtime_context().config.history_store
        assert isinstance(history, PostgresHistoryStore)
        rows = reloaded.portal.call(history.get, session_id, "alice")
        if postgres is not None:
            assert before is not None
            after = reloaded.portal.call(draft_state)
            assert after[0] == before[0]
            assert after[1] is True and after[3] == before[0]["revision_id"]
            assert after[2] == before[2] == rows[0].exchange_id
            assert final["ui_parts"] == [{"type": "technical_diagram", **before[0]}]
    assert len(authorities) == 2
    assert authorities[0][0] != authorities[1][0]
    assert authorities[0][1] != authorities[1][1]
    assert graph.RUNS["prepare"] == 1
    assert len([row for row in rows if row.role == "user"]) == 1
    assert len({row.exchange_id for row in rows}) == 1
    output = "\n".join(
        row.model_dump_json() for row in rows if row.channel == "tool_result"
    )
    assert replacement["diagram_id"] not in output
    if selected:
        assert (
            f"Displayed diagram: {initial['diagram_id']}, revision {initial['revision_id']}"
            in output
        )
    else:
        assert "Displayed diagram:" not in output


@pytest.mark.integration
@pytest.mark.integration_postgres
@pytest.mark.asyncio
async def test_graph_continue_publishes_pre_interruption_draft_after_pod_reload(
    monkeypatch, tmp_path, database
):
    from alembic import command
    from alembic.config import Config

    def migrate():
        config = Config()
        config.set_main_option(
            "script_location", diagrams.TechnicalDiagramCapability.migrations_location()
        )
        command.upgrade(config, "head")

    await asyncio.to_thread(migrate)
    _graph_continue(monkeypatch, tmp_path, True, postgres=database[1])
