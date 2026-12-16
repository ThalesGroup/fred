"""Staged capability writes share the reply's checkpoint, lease and SQL commit."""

import asyncio
import json
from dataclasses import replace
from types import SimpleNamespace
from typing import Any

import pytest
from _tracer_capability import TracerEchoCapability
from conftest import StaticChatModelFactory, ToolFriendlyFakeChatModel
from fastapi.testclient import TestClient
from fred_core.history.history_models import SessionHistoryRow
from fred_runtime.app import agent_app
from fred_runtime.app.dependencies import get_pod_container_from_app
from fred_runtime.capabilities import CapabilityRegistry
from fred_runtime.runtime_support.active_turn import ActiveTurnLost, ActiveTurnStore
from fred_runtime.runtime_support.checkpoints import CheckpointWriteObservation
from fred_runtime.runtime_support.conversation_fork_capabilities import (
    TurnPublicationFailed,
)
from fred_sdk.contracts.capability.fork import CapabilityForkState
from langchain_core.messages import AIMessage
from sqlalchemy import select, text
from test_conversation_fork import ASSOCIATION, SESSION, seed
from test_history import _build_config, _PingAgent
from weaver_fixtures import create_managed_app, managed_payload

pytest_plugins = ["test_conversation_fork"]


class Publisher(TracerEchoCapability):
    prepared = 0
    published = 0
    fail = False

    async def prepare_turn_publication(self, identity, exchange_id):
        self.prepared += 1
        return CapabilityForkState(state={"exchange": exchange_id}, objects={})

    async def capture_fork_state(self, session_id, user_id, agent_instance_id):
        pytest.fail("Publication must use its prepared snapshot, not mutable state")

    async def publish_turn(self, session, identity, exchange_id, prepared, parts):
        assert session.in_transaction()
        assert prepared.state == {"exchange": exchange_id}
        self.published += 1
        await session.execute(
            text("INSERT INTO published VALUES ('first'), ('second')")
        )
        if self.fail:
            raise ValueError("untrusted internal details")
        return [*parts, {"type": "link", "title": "Published", "href": "/published"}]


async def setup(engine, monkeypatch):
    cp, history, target_lease, configs, thread = await seed(engine)
    await target_lease.release()
    lease = await ActiveTurnStore(engine).take(SESSION)
    assert lease is not None
    publisher, registry = Publisher(), CapabilityRegistry()
    registry.register(publisher)
    async with engine.begin() as conn:
        await conn.execute(text("CREATE TABLE published (name text)"))
    monkeypatch.setattr(
        agent_app,
        "get_runtime_context",
        lambda: SimpleNamespace(config=SimpleNamespace(checkpointer=cp)),
    )
    observation = CheckpointWriteObservation(thread, settings={})
    observation.committed(configs[-1]["configurable"]["checkpoint_id"], 2)
    args: dict[str, Any] = dict(
        session_id=SESSION,
        user_id=ASSOCIATION["subject_id"],
        agent_instance_id=ASSOCIATION["instance_id"],
        space_id=ASSOCIATION["space_id"],
        request_message="edit two diagrams",
        exchange_id="publication",
        base_rank=3,
        history_store=history,
        active_turn=lease,
        capability_registry=registry,
    )
    return publisher, observation, args


async def observe(observation, events, stop=None):
    async def payloads():
        for item in events:
            yield item
        if stop == "cancel":
            raise asyncio.CancelledError()
        if stop == "exception":
            raise RuntimeError("crashed after final")

    result = []
    try:
        async for payload in observation.iterate(payloads()):
            result.append(payload)
    except (asyncio.CancelledError, RuntimeError):
        pass
    return result


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "failure", [None, "publication", "history", "rank", "takeover", "checkpoint"]
)
async def test_publication_history_and_fork_share_commit(sqlite, monkeypatch, failure):
    publisher, observation, args = await setup(sqlite, monkeypatch)
    payloads = await observe(observation, [{"kind": "final", "content": "done"}])
    publisher.fail = failure == "publication"
    if failure == "history":

        async def fail_save(**kwargs):
            raise ValueError("history unavailable")

        monkeypatch.setattr(args["history_store"], "save", fail_save)
    if failure == "rank":

        async def fail_rank(*args):
            raise ValueError("history unavailable")

        args["base_rank"] = None
        monkeypatch.setattr(args["history_store"], "next_rank", fail_rank)
    if failure == "takeover":
        await args["active_turn"].release()
    anchor = observation.fork_anchor()
    assert anchor is not None
    if failure == "checkpoint":
        anchor = replace(anchor, checkpoint_id="missing")
    write = agent_app._write_turn_history(
        **args,
        payloads=payloads,
        turn_completed=observation.completed,
        fork_anchor=anchor,
    )
    if failure:
        with pytest.raises(
            ActiveTurnLost if failure == "takeover" else TurnPublicationFailed
        ):
            await write
    else:
        await write
    async with sqlite.connect() as conn:
        assert await conn.scalar(text("SELECT count(*) FROM published")) == (
            0 if failure else 2
        )
        row = (
            (
                await conn.execute(
                    select(SessionHistoryRow.__table__).where(
                        SessionHistoryRow.session_id == SESSION,
                        SessionHistoryRow.rank == 4,
                    )
                )
            )
            .mappings()
            .one_or_none()
        )
    if failure:
        assert row is None
        assert "ui_parts" not in payloads[-1]
    else:
        assert row["fork_capabilities_json"] == {
            "tracer_echo": {"state": {"exchange": "publication"}, "objects": {}}
        }
        stored = await args["history_store"].get(SESSION, ASSOCIATION["subject_id"])
        assert stored[-1].metadata.ui_parts == payloads[-1]["ui_parts"]
        assert payloads[-1]["ui_parts"][0]["title"] == "Published"
    await args["active_turn"].release()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "failure",
    [
        "node_error",
        "execution_error",
        "execution_interrupted",
        "awaiting_human",
        "cancel",
        "exception",
        "length",
    ],
)
async def test_incomplete_execution_never_prepares_or_publishes(
    sqlite, monkeypatch, failure
):
    publisher, observation, args = await setup(sqlite, monkeypatch)
    events = [
        {
            "kind": "final",
            "content": "partial",
            "finish_reason": "length" if failure == "length" else "stop",
        }
    ]
    if failure not in {"cancel", "exception", "length"}:
        events.insert(0, {"kind": failure})
    await observe(observation, events, stop=failure)
    assert not observation.completed
    await agent_app._write_turn_history(
        **args,
        payloads=[events[-1]],
        turn_completed=observation.completed,
        fork_anchor=observation.fork_anchor(),
    )
    assert publisher.prepared == publisher.published == 0
    await args["active_turn"].release()


@pytest.mark.usefixtures("offline_pod_infrastructure")
@pytest.mark.parametrize("route", ["execute", "execute/stream"])
@pytest.mark.parametrize("failure", [False, True])
def test_response_exposes_only_committed_parts(monkeypatch, tmp_path, route, failure):
    monkeypatch.setattr(
        agent_app,
        "_build_chat_model_factory",
        lambda _: StaticChatModelFactory(
            ToolFriendlyFakeChatModel(responses=[AIMessage(content="done")])
        ),
    )
    definition = _PingAgent()
    app = create_managed_app(
        monkeypatch,
        registry={definition.agent_id: definition},
        config=_build_config(tmp_path),
    )
    publisher = Publisher()
    publisher.fail = failure
    with TestClient(
        app, headers={"Authorization": "Bearer test-person-token"}
    ) as client:
        app.state.capability_registry.register(publisher)
        engine = get_pod_container_from_app(app).get_sql_engine()
        assert engine is not None

        async def create_table():
            async with engine.begin() as conn:
                await conn.execute(text("CREATE TABLE published (name text)"))

        asyncio.run(create_table())
        response = client.post(
            f"/pod/v1/agents/{route}",
            json=managed_payload(
                {"input": "edit", "session_id": "publication-session"}
            ),
        )
        assert response.status_code == 200, response.text
        terminal = (
            response.json()
            if route == "execute"
            else [
                json.loads(line[6:])
                for line in response.text.splitlines()
                if line.startswith("data: ")
            ][-1]
        )
        if failure:
            assert terminal["kind"] == "execution_error"
            assert "Published" not in response.text
            assert "untrusted internal details" not in response.text
        else:
            assert terminal["kind"] == "final"
            assert terminal["ui_parts"][0]["title"] == "Published"


@pytest.mark.asyncio
@pytest.mark.integration_postgres
@pytest.mark.parametrize(
    "failure", [None, "publication", "history", "rank", "takeover", "checkpoint"]
)
async def test_publication_boundary_postgres(database, monkeypatch, failure):
    _, engine = database
    await test_publication_history_and_fork_share_commit(engine, monkeypatch, failure)
