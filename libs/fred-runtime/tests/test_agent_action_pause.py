# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""A native tool that proposes an agent action pauses inside its call.

The tools are mounted as the runtime mounts native Control Plane tools (guard,
ContextAwareTool, provider resolution and binding); only the MCP server is faked.
"""

from __future__ import annotations

import json
from types import SimpleNamespace
from typing import Any, cast

import pytest
from fastmcp import Client
from fred_runtime.common import native_service_mcp
from fred_runtime.common.context_aware_tool import ContextAwareTool
from fred_runtime.common.outbound_credentials import static_person_provider
from fred_runtime.react.middleware.hitl import (
    DeepChildHitlMiddleware,
    FredHitlMiddleware,
)
from fred_runtime.react.react_tool_binding import ReActToolBinder
from fred_runtime.react.react_tool_loop import build_tool_loop_compiled_react_agent
from fred_runtime.react.react_tool_resolution import ReActRuntimeToolResolver
from fred_runtime.runtime_support.tool_approval import (
    ToolApproval,
    proposes_action,
    proposing_tool_names,
)
from fred_sdk.contracts.models import ReActAgentDefinition, ToolApprovalPolicy
from fred_sdk.contracts.runtime import (
    AGENT_ACTION_STAGE,
    RuntimeServices,
    ToolProviderPort,
)
from langchain_core.messages import AIMessage, HumanMessage, ToolMessage
from langchain_core.tools import StructuredTool
from langgraph.checkpoint.memory import InMemorySaver
from langgraph.types import Checkpointer, Command
from mcp.types import ListToolsResult, Tool
from test_agent_question_integration import (
    _Definition,
    _drive,
    _Model,
    question_binding,
)

SCHEMA = {
    "type": "object",
    "properties": {"name": {"type": "string"}},
    "required": ["name"],
}


class _Server:
    """Control Plane's documents service, reduced to its proposal contract."""

    def __init__(self) -> None:
        self.calls: list[tuple[str, dict[str, Any], dict[str, Any]]] = []
        # (graph task, tool call, name) -> [proposal id, status]
        self.proposals: dict[tuple[str, str, str], list[str]] = {}

    def decide(self, name: str, status: str) -> None:
        for (_, _, wanted), proposal in self.proposals.items():
            if wanted == name:
                proposal[1] = status

    def _answered(self, action_id: str) -> list[str]:
        (proposal,) = [p for p in self.proposals.values() if p[0] == action_id]
        return proposal

    async def call(self, name: str, arguments: dict[str, Any], meta: dict[str, Any]):
        self.calls.append((name, arguments, meta))
        if name == "note":
            return {"noted": True}
        key = (meta["fred/graph_task"], meta["fred/tool_call_id"], arguments["name"])
        if meta.get("fred/agent_action_id"):
            # Read by id: the answered call names its proposal.
            proposal = self._answered(meta["fred/agent_action_id"])
            if proposal[1] == "proposed":
                proposal[1] = "abandoned"
            return {"status": proposal[1], "name": arguments["name"]}
        proposal = self.proposals.setdefault(
            key, [f"action-{arguments['name']}", "proposed"]
        )
        if proposal[1] == "proposed":
            return {
                "agent_action": {
                    "id": proposal[0],
                    "kind": "folder.create",
                    "status": "awaiting_approval",
                }
            }
        return {"status": proposal[1], "name": arguments["name"]}


async def _load(monkeypatch, server: _Server, drafts: Any = None) -> tuple[Any, ...]:
    """The native tools, loaded by the runtime's own loader."""

    async def call_tool(self, name, arguments=None, **kwargs):
        content = await server.call(name, arguments or {}, kwargs.get("meta") or {})
        return SimpleNamespace(content=content)

    monkeypatch.setattr(Client, "call_tool", call_tool)
    definitions = [
        Tool.model_validate({"name": "note", "inputSchema": SCHEMA}),
        Tool.model_validate(
            {
                "name": "create_folder",
                "inputSchema": SCHEMA,
                "_meta": {"fred/proposes_action": True},
            }
        ),
        Tool.model_validate(
            {
                "name": "save_to_folder",
                "inputSchema": SCHEMA,
                "_meta": {"fred/proposes_action": True, "fred/reads_drafts": True},
            }
        ),
    ]

    class _Client(native_service_mcp._NativeServiceClient):
        def __init__(self, *args: Any, **kwargs: Any):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc: object) -> None:
            return None

        async def list_tools_mcp(self, **kwargs: Any) -> ListToolsResult:
            return ListToolsResult(tools=definitions)

    async def as_langchain_tool(candidate: Tool, client: _Client) -> StructuredTool:
        async def call(**arguments: Any):
            result = await client.call_tool(candidate.name, arguments)
            text = json.dumps(result.content)
            return [{"type": "text", "text": text}], {
                "structured_content": result.content
            }

        return StructuredTool(
            name=candidate.name,
            description=candidate.name,
            args_schema=SCHEMA,
            coroutine=call,
            response_format="content_and_artifact",
        )

    monkeypatch.setattr(native_service_mcp, "_NativeServiceClient", _Client)
    monkeypatch.setattr(
        native_service_mcp, "StreamableHttpTransport", lambda *a, **k: SimpleNamespace()
    )
    monkeypatch.setattr(native_service_mcp, "as_langchain_tool", as_langchain_tool)
    binding = question_binding()
    tools = await native_service_mcp.load_native_service_tools(
        control_plane_url="https://control-plane.invalid",
        space_id="team",
        session_id="conversation",
        credentials=static_person_provider("person-token"),
        can_update_workspace=False,
        service="documents",
        server_id="document_organization",
        language="fr",
        drafts=drafts,
    )
    return tuple(
        ContextAwareTool(tool, lambda: binding.runtime_context, lambda: cast(Any, None))
        for tool in tools
    )


def _compile(tools: tuple[Any, ...], model: _Model) -> Any:
    binding = question_binding()
    provider = cast(ToolProviderPort, SimpleNamespace(get_tools=lambda: tools))
    specs = ReActRuntimeToolResolver(
        declared_tool_refs=(),
        toolset_key=None,
        services=RuntimeServices(tool_provider=provider),
        binding=binding,
    ).resolve_tools()
    bound = [
        item.tool
        for item in ReActToolBinder(
            runtime_tools=specs, tracer=None, binding=binding
        ).build_tools()
    ]
    return build_tool_loop_compiled_react_agent(
        model=model,
        tools=bound,
        system_prompt="Organize.",
        binding=binding,
        approval_policy=ToolApprovalPolicy(enabled=False),
        checkpointer=cast(Checkpointer, InMemorySaver()),
        definition=cast(ReActAgentDefinition, _Definition()),
        available_tool_names={"note", "create_folder", "save_to_folder"},
    )


def _call(tool: str, call_id: str, **args: Any) -> dict[str, Any]:
    return {"name": tool, "args": args, "id": call_id, "type": "tool_call"}


def _results(model: _Model) -> dict[str, Any]:
    return {
        message.tool_call_id: message.content
        for call in model.calls
        for message in call
        if isinstance(message, ToolMessage)
    }


@pytest.mark.asyncio
async def test_a_proposal_pauses_on_its_own_card_and_reads_its_outcome(monkeypatch):
    server = _Server()
    model = _Model(
        script=[
            AIMessage(
                content="", tool_calls=[_call("create_folder", "call-1", name="A")]
            ),
            AIMessage(content="done"),
        ]
    )
    agent = _compile(await _load(monkeypatch, server), model)
    (paused,) = await _drive(agent, {"messages": [HumanMessage("go")]}, "one")
    # The pause crossed the guard and ContextAwareTool: one card, keyed by the proposal.
    assert paused.value["stage"] == AGENT_ACTION_STAGE
    assert paused.value["occurrence_id"] == "action-A"
    assert paused.value["title"] == "Confirmer l'action de l'agent"
    assert [choice["id"] for choice in paused.value["choices"]] == ["proceed", "cancel"]
    (pending,) = paused.value["pending_calls"]
    assert (pending["tool_call_id"], pending["tool_name"]) == (
        "call-1",
        "create_folder",
    )
    first_meta = server.calls[0][2]
    assert first_meta["fred/tool_call_id"] == "call-1"
    assert first_meta["fred/graph_task"].startswith("tools:")

    # The person accepted on the card; the answer itself decides nothing.
    server.decide("A", "done")
    await _drive(agent, Command(resume={paused.id: {"choice_id": "cancel"}}), "one")
    assert json.loads(_results(model)["call-1"]) == {"status": "done", "name": "A"}
    # The replay ran in the same graph task and found the decided proposal by its
    # invocation: no second pause, and nothing to answer.
    assert [meta.get("fred/agent_action_id") for _, _, meta in server.calls] == [
        None,
        None,
    ]
    assert len({meta["fred/graph_task"] for _, _, meta in server.calls}) == 1


@pytest.mark.asyncio
async def test_only_a_tool_reading_drafts_names_the_conversations_drafts(monkeypatch):
    server = _Server()
    reported = {"writable_document": ["note-1"], "word_template": []}

    async def drafts() -> dict[str, list[str]]:
        return reported

    model = _Model(
        script=[
            AIMessage(content="", tool_calls=[_call("note", "call-1", name="A")]),
            AIMessage(
                content="",
                tool_calls=[
                    _call("create_folder", "call-2", name="B"),
                    _call("save_to_folder", "call-3", name="C"),
                ],
            ),
            AIMessage(content="done"),
        ]
    )
    agent = _compile(await _load(monkeypatch, server, drafts), model)
    await _drive(agent, {"messages": [HumanMessage("go")]}, "one")
    assert {name: meta.get("fred/drafts") for name, _, meta in server.calls} == {
        "note": None,
        "create_folder": None,
        "save_to_folder": reported,
    }


@pytest.mark.asyncio
async def test_an_undecided_proposal_is_closed_when_the_run_resumes(monkeypatch):
    server = _Server()
    model = _Model(
        script=[
            AIMessage(
                content="", tool_calls=[_call("create_folder", "call-1", name="A")]
            ),
            AIMessage(content="done"),
        ]
    )
    agent = _compile(await _load(monkeypatch, server), model)
    (paused,) = await _drive(agent, {"messages": [HumanMessage("go")]}, "close")
    await _drive(agent, Command(resume={paused.id: {"choice_id": "proceed"}}), "close")
    assert json.loads(_results(model)["call-1"]) == {"status": "abandoned", "name": "A"}
    # The answered call names its proposal: Control Plane reads it by id.
    assert server.calls[-1][2]["fred/agent_action_id"] == "action-A"


@pytest.mark.asyncio
async def test_each_proposal_of_a_response_has_its_card_and_replays_alone(monkeypatch):
    server = _Server()
    model = _Model(
        script=[
            AIMessage(
                content="",
                tool_calls=[
                    _call("note", "call-0", name="x"),
                    _call("create_folder", "call-1", name="A"),
                    _call("create_folder", "call-2", name="B"),
                ],
            ),
            AIMessage(content="done"),
        ]
    )
    agent = _compile(await _load(monkeypatch, server), model)
    first = await _drive(agent, {"messages": [HumanMessage("go")]}, "two")
    by_action = {item.value["occurrence_id"]: item for item in first}
    assert set(by_action) == {"action-A", "action-B"}

    server.decide("A", "refused")
    second = await _drive(
        agent,
        Command(resume={by_action["action-A"].id: {"choice_id": "cancel"}}),
        "two",
    )
    # The undecided sibling asks again; the completed call is not run again.
    assert [item.value["occurrence_id"] for item in second] == ["action-B"]
    assert [name for name, _, _ in server.calls].count("note") == 1

    server.decide("B", "done")
    assert (
        await _drive(
            agent, Command(resume={second[0].id: {"choice_id": "proceed"}}), "two"
        )
        == []
    )
    results = _results(model)
    assert json.loads(results["call-1"]) == {"status": "refused", "name": "A"}
    assert json.loads(results["call-2"]) == {"status": "done", "name": "B"}


@pytest.mark.asyncio
async def test_where_nobody_can_approve_the_gate_refuses_a_proposing_call(monkeypatch):
    server = _Server()
    tools = await _load(monkeypatch, server)
    middleware = DeepChildHitlMiddleware(
        binding=question_binding(),
        approval_policy=ToolApprovalPolicy(enabled=False),
        available_tool_names={"note", "create_folder"},
        proposing_tools=proposing_tool_names(tools),
    )
    state = {
        "messages": [
            AIMessage(
                content="",
                tool_calls=[
                    _call("note", "call-0", name="x"),
                    _call("create_folder", "call-1", name="A"),
                ],
            )
        ]
    }
    refused = await middleware.aafter_model(cast(Any, state), cast(Any, None))
    assert refused is not None
    (message,) = refused["messages"]
    assert (message.tool_call_id, message.status) == ("call-1", "error")
    # The proposing call never reached Control Plane; the plain one is left to run.
    assert server.calls == []


@pytest.mark.asyncio
async def test_proposing_tools_are_hidden_where_nobody_approves_and_never_gated_twice(
    monkeypatch,
):
    tools = await _load(monkeypatch, _Server())
    assert [proposes_action(tool) for tool in tools] == [False, True, True]
    proposing = proposing_tool_names(tools)
    policy = ToolApprovalPolicy(
        enabled=True, always_require_tools=("create_folder", "note")
    )
    approval = ToolApproval(approval_policy=policy, proposing_tools=proposing)
    assert approval.decision("create_folder", {"args": {}}) == (False, None)
    assert approval.decision("note", {"args": {}}) == (True, None)
    parent = FredHitlMiddleware(
        binding=question_binding(),
        approval_policy=policy,
        available_tool_names={"note", "create_folder"},
        proposing_tools=proposing,
    )
    state = {
        "messages": [
            AIMessage(content="", tool_calls=[_call("create_folder", "c", name="A")])
        ]
    }
    assert await parent.aafter_model(cast(Any, state), cast(Any, None)) is None

    middleware = DeepChildHitlMiddleware(
        binding=question_binding(),
        approval_policy=ToolApprovalPolicy(enabled=False),
        available_tool_names={"note", "create_folder"},
        proposing_tools=proposing,
    )
    seen: list[list[str]] = []

    async def handler(request: Any) -> Any:
        seen.append([tool.name for tool in request.tools])
        return None

    request = SimpleNamespace(
        tools=list(tools), override=lambda tools: SimpleNamespace(tools=tools)
    )
    await middleware.awrap_model_call(cast(Any, request), handler)
    assert seen == [["note"]]
