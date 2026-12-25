# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
import json
from collections.abc import Sequence
from dataclasses import replace
from datetime import UTC, datetime
from typing import Any, cast
from unittest.mock import AsyncMock
from uuid import UUID, uuid4

import pytest
from fred_capability_agent_delegation.capability import (
    AgentDelegationCapability,
    AgentDelegationConfig,
    CallableAgentsMiddleware,
)
from fred_core.documents.selection import DocumentScope
from fred_core.documents.tree import DocumentTreeDocument, DocumentTreeResult
from fred_runtime.capabilities.registry import CapabilityRegistry
from fred_sdk.contracts.agent_delegation import (
    AgentDelegationPort,
    CallableAgentProfile,
    DelegationBrief,
    DelegationResult,
    DelegationSource,
)
from fred_sdk.contracts.capability import (
    CapabilityContext,
    CapabilityIdentity,
    EmptyModel,
    SaveContext,
)
from fred_sdk.contracts.runtime import DocumentTreePort, RuntimeServices
from langchain.agents.middleware import ModelRequest
from langchain_core.messages import AIMessage, HumanMessage
from langchain_core.tools import BaseTool
from pydantic import BaseModel

LEGAL, LATER = str(uuid4()), str(uuid4())


PROFILES = {
    LEGAL: CallableAgentProfile(
        agent_instance_id=LEGAL, name="Legal", description="Checks clauses."
    ),
    LATER: CallableAgentProfile(agent_instance_id=LATER, name="Later"),
}


class Port(AgentDelegationPort):
    def __init__(self, status: str = "done", mentioned: Sequence[str] = ()) -> None:
        self.status = status
        self.mentioned = tuple(mentioned)
        self.calls: list[tuple[str, DelegationBrief, str]] = []
        self.described: list[Sequence[str]] = []

    @property
    def mentioned_agent_ids(self) -> tuple[str, ...]:
        return self.mentioned

    async def profiles(self, agent_instance_ids):
        self.described.append(agent_instance_ids)
        return [PROFILES[i] for i in agent_instance_ids if i in PROFILES]

    async def available(self):
        # Every agent of the space: the same read, so a subclass changes both.
        return await self.profiles(tuple(PROFILES))

    async def delegate(self, *, agent_instance_id, brief, call_id):
        self.calls.append((agent_instance_id, brief, call_id))
        return DelegationResult(
            status=cast(Any, self.status),
            agent_instance_id=agent_instance_id,
            agent_name="Legal",
            answer="Clause 4 is fine.",
            child_session_id="child-1",
        )


def config() -> AgentDelegationConfig:
    return AgentDelegationConfig.model_validate(
        {
            "scope": "selected",
            "callable_agents": [
                {"agent_instance_id": LEGAL},
                {"agent_instance_id": LATER, "invocation_mode": "on_request"},
            ],
        }
    )


ON_REQUEST_ONLY = AgentDelegationConfig.model_validate(
    {
        "scope": "selected",
        "callable_agents": [
            {"agent_instance_id": LATER, "invocation_mode": "on_request"}
        ],
    }
)


def context(
    port: AgentDelegationPort | None, stored: AgentDelegationConfig | None = None
) -> CapabilityContext:
    return CapabilityContext(
        identity=CapabilityIdentity(user_id="alice"),
        config=stored or config(),
        turn_options=EmptyModel(),
        services=RuntimeServices(agent_delegation=port),
    )


def call(agent: str = LEGAL) -> dict[str, Any]:
    return {
        "type": "tool_call",
        "name": "delegate",
        "id": "call-7",
        "args": {
            "agent": agent,
            "objective": "Check clause 4.",
            "expected_output": "A verdict.",
        },
    }


def test_registered_capability_offers_one_tool_to_a_top_level_run():
    registry = CapabilityRegistry()
    registry.register(AgentDelegationCapability())
    registry.validate()
    capability = registry.capability("agent_delegation")
    assert capability.manifest.available_to_subagents is False
    tools = capability.tools(context(Port()))
    assert [tool.name for tool in tools] == ["delegate"]
    properties = cast(type[BaseModel], tools[0].tool_call_schema).model_json_schema()[
        "properties"
    ]
    assert set(properties) == {
        "agent",
        "objective",
        "context",
        "documents",
        "expected_output",
        "constraints",
    }


def test_a_delegated_callee_never_gets_the_tool():
    # The runtime gives no port to a nested run: depth 1 holds whatever the config says.
    capability = AgentDelegationCapability()
    assert capability.tools(context(None)) == ()
    assert capability.middleware(context(None)) == []


@pytest.mark.asyncio
async def test_the_tool_sends_the_brief_and_returns_the_structured_result():
    port = Port()
    tool = AgentDelegationCapability().tools(context(port))[0]
    message = await tool.ainvoke(call())
    assert port.calls[0][0] == LEGAL
    assert port.calls[0][1].objective == "Check clause 4."
    # The call id is the child conversation's idempotency key.
    assert port.calls[0][2] == "call-7"
    result = json.loads(message.content)
    assert result["status"] == "done"
    assert result["child_session_id"] == "child-1"
    assert result["agent_name"] == "Legal"
    assert result["artifacts"] == []
    assert message.artifact.failure is None


@pytest.mark.asyncio
async def test_a_stopped_callee_is_a_tool_failure_not_a_caller_error():
    tool = AgentDelegationCapability().tools(context(Port(status="timed_out")))[0]
    message = await tool.ainvoke(call())
    assert json.loads(message.content)["status"] == "timed_out"
    assert message.artifact.failure.code == "timeout"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("status", "reason", "code", "says"),
    [
        ("failed", "call_limit_reached", "rate_limited", "will be refused"),
        ("failed", "agent_not_callable", "invalid_arguments", "not one you can call"),
        ("failed", "agent_instance_disabled", "service_error", "is disabled"),
        ("failed", "callee_unavailable", "service_busy", "could not be reached"),
        ("busy", "pod_saturated", "service_busy", "was not started"),
        ("timed_out", "timeout", "timeout", "time limit"),
        ("failed", "something_new", "service_error", "could not complete"),
        # A transient callee failure tells the caller it may call again.
        ("failed", "callee_rate_limited", "rate_limited", "may call it again"),
        ("failed", "callee_connection_failed", "service_busy", "may call it again"),
    ],
)
async def test_a_stop_states_its_actual_reason(status, reason, code, says):
    class Stopped(Port):
        async def delegate(self, *, agent_instance_id, brief, call_id):
            return DelegationResult(
                status=status, agent_instance_id=agent_instance_id, reason=reason
            )

    message = (
        await AgentDelegationCapability().tools(context(Stopped()))[0].ainvoke(call())
    )
    result = json.loads(message.content)
    assert result["reason"] == reason
    assert says in result["note"]
    # Never the "document not found" of a resource failure.
    assert message.artifact.failure.code == code
    # The person reads the limit, not "try again in a moment".
    expected = "delegation_limit_reached" if reason == "call_limit_reached" else None
    assert message.artifact.failure.reason == expected


@pytest.mark.asyncio
async def test_only_autonomous_allowlisted_agents_can_be_called(caplog):
    port = Port()
    tool = AgentDelegationCapability().tools(context(port))[0]
    with caplog.at_level("INFO"):
        for agent in (LATER, str(uuid4())):
            message = await tool.ainvoke(call(agent))
            assert json.loads(message.content)["reason"] == "agent_not_callable"
    assert port.calls == []
    # Refused before the port, still logged like every delegation outcome.
    refusals = [r for r in caplog.messages if "reason=agent_not_callable" in r]
    assert len(refusals) == 2 and f"callee_agent_id={LATER}" in refusals[0]


@pytest.mark.asyncio
async def test_callable_agents_are_described_once_per_turn_in_the_schema():
    port = Port()
    tool = AgentDelegationCapability().tools(context(port))[0]
    middleware = CallableAgentsMiddleware(port, config())
    seen: list[ModelRequest] = []

    async def handler(request):
        seen.append(request)
        return cast(Any, None)

    request = ModelRequest(model=cast(Any, None), messages=[], tools=[tool])
    await middleware.awrap_model_call(request, handler)
    await middleware.awrap_model_call(request, handler)
    assert port.described == [(LEGAL, LATER)]
    described = cast(BaseTool, seen[0].tools[0])
    assert "Legal. Checks clauses." in described.description
    schema = cast(type[BaseModel], described.tool_call_schema).model_json_schema()
    assert schema["properties"]["agent"]["enum"] == [LEGAL]
    # The system prompt names the callable agents so the model links a name to the tool.
    assert seen[0].system_prompt is not None
    assert "can ask with the delegate tool: Legal." in seen[0].system_prompt


@pytest.mark.asyncio
async def test_the_model_reads_a_mentioned_agent_without_its_at_sign():
    port = Port(mentioned=[LEGAL])
    tool = AgentDelegationCapability().tools(context(port))[0]
    seen: list[ModelRequest] = []

    async def handler(request):
        seen.append(request)
        return cast(Any, None)

    messages = [
        HumanMessage(content="What does @Legal think? Mail me at a@Legal.org"),
        HumanMessage(content=[{"type": "text", "text": "@Legal, and @Legality?"}]),
        AIMessage(content="@Legal stays as the model wrote it."),
    ]
    await CallableAgentsMiddleware(port, config()).awrap_model_call(
        ModelRequest(model=cast(Any, None), messages=messages, tools=[tool]), handler
    )
    sent = seen[0].messages
    assert sent[0].content == "What does Legal think? Mail me at a@Legal.org"
    assert sent[1].content == [{"type": "text", "text": "Legal, and @Legality?"}]
    assert sent[2].content == "@Legal stays as the model wrote it."
    # The stored conversation is untouched: only the model call changes.
    assert messages[0].content.startswith("What does @Legal")


@pytest.mark.asyncio
async def test_no_usable_callable_agent_hides_the_tool():
    class Empty(Port):
        async def profiles(self, agent_instance_ids):
            return []

    port = Empty()
    tool = AgentDelegationCapability().tools(context(port))[0]
    seen: list[ModelRequest] = []

    async def handler(request):
        seen.append(request)
        return cast(Any, None)

    await CallableAgentsMiddleware(port, config()).awrap_model_call(
        ModelRequest(model=cast(Any, None), messages=[], tools=[tool]), handler
    )
    assert seen[0].tools == []
    assert not seen[0].system_prompt


@pytest.mark.asyncio
async def test_configuration_rejects_self_and_duplicate_agents():
    capability = AgentDelegationCapability()
    save = SaveContext(
        identity=CapabilityIdentity(user_id="alice", agent_instance_id=LEGAL),
        services=RuntimeServices(),
    )
    with pytest.raises(ValueError):
        await capability.validate_config(config(), {}, save)
    with pytest.raises(ValueError):
        AgentDelegationConfig.model_validate(
            {"callable_agents": [{"agent_instance_id": LEGAL}] * 2}
        )


@pytest.mark.asyncio
async def test_save_checks_only_new_agents_and_preserves_unavailable_saved_agents():
    capability = AgentDelegationCapability()
    lookup = AsyncMock(return_value=[LEGAL])
    save = SaveContext(
        identity=CapabilityIdentity(user_id="alice", agent_instance_id=str(uuid4())),
        services=RuntimeServices(),
        previous_config={"callable_agents": [{"agent_instance_id": LATER}]},
        callable_agents=lookup,
    )
    selected = AgentDelegationConfig.model_validate(
        {
            "callable_agents": [
                {"agent_instance_id": LATER},
                {"agent_instance_id": LEGAL},
            ]
        }
    )
    assert await capability.validate_config(selected, {}, save) == selected
    lookup.assert_awaited_once_with([LEGAL])
    lookup.reset_mock()
    assert (
        await capability.validate_config(
            selected, {}, replace(save, previous_config=selected.model_dump())
        )
        == selected
    )
    lookup.assert_not_awaited()
    with pytest.raises(ValueError, match=LATER):
        await capability.validate_config(
            selected, {}, replace(save, previous_config={})
        )
    # A saved reference is no exception to the self-delegation invariant.
    with pytest.raises(ValueError, match="itself"):
        await capability.validate_config(
            selected,
            {},
            replace(
                save,
                identity=CapabilityIdentity(user_id="alice", agent_instance_id=LATER),
            ),
        )


@pytest.mark.asyncio
async def test_save_without_callability_context_fails_closed_for_new_agents():
    save = SaveContext(
        identity=CapabilityIdentity(user_id="alice"), services=RuntimeServices()
    )
    capability = AgentDelegationCapability()
    assert (
        await capability.validate_config(AgentDelegationConfig(), {}, save)
        == AgentDelegationConfig()
    )
    with pytest.raises(ValueError, match="unavailable"):
        await capability.validate_config(config(), {}, save)


async def described_request(
    port: Port, stored: AgentDelegationConfig | None = None
) -> ModelRequest:
    """The model request one turn produces through the capability's own hooks."""
    capability = AgentDelegationCapability()
    tools = capability.tools(context(port, stored))
    (middleware,) = capability.middleware(context(port, stored))
    seen: list[ModelRequest] = []

    async def handler(request):
        seen.append(request)
        return cast(Any, None)

    await middleware.awrap_model_call(
        ModelRequest(model=cast(Any, None), messages=[], tools=list(tools)), handler
    )
    return seen[0]


def enum_of(request: ModelRequest) -> list[str]:
    tool = cast(BaseTool, request.tools[0])
    schema = cast(type[BaseModel], tool.tool_call_schema).model_json_schema()
    return schema["properties"]["agent"]["enum"]


@pytest.mark.asyncio
async def test_an_on_request_agent_joins_the_turn_only_when_mentioned():
    request = await described_request(Port())
    assert enum_of(request) == [LEGAL]
    # Not callable, but named so the model can tell the user to mention it.
    assert "can ask with the delegate tool: Legal." in (request.system_prompt or "")
    assert "only when the user mentions them with @: Later." in (
        request.system_prompt or ""
    )
    assert "explicitly asked" not in (request.system_prompt or "")

    request = await described_request(Port(mentioned=[LATER]))
    assert enum_of(request) == [LEGAL, LATER]
    assert request.system_prompt is not None
    assert "can ask with the delegate tool: Legal, Later." in request.system_prompt
    assert (
        f"the user explicitly asked to consult Later (agent: {LATER}): call that agent"
        in request.system_prompt
    )


@pytest.mark.asyncio
async def test_a_mentioned_on_request_agent_can_be_called_that_turn():
    port = Port(mentioned=[LATER])
    tool = AgentDelegationCapability().tools(context(port))[0]
    message = await tool.ainvoke(call(LATER))
    assert json.loads(message.content)["status"] == "done"
    assert port.calls[0][0] == LATER


@pytest.mark.asyncio
async def test_same_name_agents_keep_the_selected_identity_in_model_guidance(
    monkeypatch,
):
    monkeypatch.setitem(
        PROFILES, LATER, PROFILES[LATER].model_copy(update={"name": "Legal"})
    )
    both = AgentDelegationConfig.model_validate(
        {
            "callable_agents": [
                {"agent_instance_id": LEGAL},
                {"agent_instance_id": LATER},
            ]
        }
    )
    first = await described_request(Port(mentioned=[LEGAL]), both)
    second = await described_request(Port(mentioned=[LATER]), both)
    assert enum_of(first) == enum_of(second) == [LEGAL, LATER]
    assert first.system_prompt != second.system_prompt
    assert f"explicitly asked to consult Legal (agent: {LEGAL})" in (
        first.system_prompt or ""
    )
    assert f"explicitly asked to consult Legal (agent: {LATER})" in (
        second.system_prompt or ""
    )


@pytest.mark.asyncio
async def test_a_mentioned_autonomous_agent_is_marked_as_requested():
    request = await described_request(Port(mentioned=[LEGAL]))
    assert enum_of(request) == [LEGAL]
    assert "explicitly asked to consult Legal" in (request.system_prompt or "")


@pytest.mark.asyncio
async def test_only_on_request_agents_and_no_mention_hide_the_tool_not_the_agents():
    request = await described_request(Port(), ON_REQUEST_ONLY)
    assert request.tools == []
    prompt = request.system_prompt or ""
    assert "only when the user mentions them with @: Later." in prompt
    assert "delegate tool" not in prompt


@pytest.mark.asyncio
async def test_only_on_request_agents_and_a_mention_offer_the_tool():
    request = await described_request(Port(mentioned=[LATER]), ON_REQUEST_ONLY)
    assert enum_of(request) == [LATER]


@pytest.mark.asyncio
async def test_mentions_outside_the_allowlist_are_ignored():
    foreign = str(uuid4())
    port = Port(mentioned=[foreign, "not-an-id"])
    request = await described_request(port)
    assert enum_of(request) == [LEGAL]
    assert "explicitly asked" not in (request.system_prompt or "")
    tool = AgentDelegationCapability().tools(context(port))[0]
    for agent in (foreign, LATER):
        message = await tool.ainvoke(call(agent))
        assert json.loads(message.content)["reason"] == "agent_not_callable"
    assert port.calls == []


@pytest.mark.asyncio
async def test_needs_input_tells_the_caller_to_look_before_asking_the_user():
    tool = AgentDelegationCapability().tools(context(Port(status="needs_input")))[0]
    result = json.loads((await tool.ainvoke(call())).content)
    assert result["status"] == "needs_input"
    assert "your own tools" in result["note"]


@pytest.mark.asyncio
async def test_the_tool_passes_known_documents_in_the_brief():
    port = Port()
    tool = AgentDelegationCapability().tools(context(port))[0]
    tool_call = call()
    tool_call["args"]["documents"] = "images-stats-1.png (uid 42)"
    await tool.ainvoke(tool_call)
    assert port.calls[0][1].documents == "images-stats-1.png (uid 42)"


class Tree(DocumentTreePort):
    def __init__(self) -> None:
        self.calls = 0
        self.scope: DocumentScope | None = None

    async def tree(self, *, folder_id=None, document_scope=None, limit=1000):
        self.calls += 1
        self.scope = document_scope
        return DocumentTreeResult(
            documents=(
                DocumentTreeDocument(
                    document_uid=UUID(VIDEO),
                    space_id=uuid4(),
                    folder_id=None,
                    name="harness.mp4",
                    mime="video/mp4",
                    added_at=datetime.now(UTC),
                ),
            )
        )


VIDEO = str(uuid4())


class Sourced(Port):
    async def delegate(self, *, agent_instance_id, brief, call_id):
        return DelegationResult(
            status="done",
            agent_instance_id=agent_instance_id,
            answer="A short summary.",
            sources=(
                DelegationSource(uid=VIDEO),
                DelegationSource(uid="pdf", title="Report", page=3),
                DelegationSource(uid="unknown"),
            ),
        )


@pytest.mark.asyncio
async def test_the_caller_cites_what_the_callee_read():
    tree = Tree()
    ctx = CapabilityContext(
        identity=CapabilityIdentity(user_id="alice"),
        config=config(),
        turn_options=EmptyModel(),
        services=RuntimeServices(agent_delegation=Sourced(), document_tree=tree),
    )
    message = await AgentDelegationCapability().tools(ctx)[0].ainvoke(call())
    cited = [(hit.uid, hit.title, hit.page) for hit in message.artifact.sources]
    # The tree names a document read by uid; an unnamed one is never cited.
    assert cited == [(VIDEO, "harness.mp4", None), ("pdf", "Report", 3)]
    assert tree.calls == 1
    # Only the unnamed documents are looked up, not the whole corpus.
    assert tree.scope is not None
    assert [
        str(uid)
        for selection in tree.scope.selections
        for uid in selection.document_ids
    ] == [VIDEO]
    result = json.loads(message.content)
    # The caller's model reads the resolved name too.
    assert [source["title"] for source in result["sources"]] == [
        "harness.mp4",
        "Report",
        None,
    ]


@pytest.mark.asyncio
async def test_by_default_every_agent_of_the_space_is_callable():
    # An agent added to the space is callable at once: no list to update.
    request = await described_request(Port(), AgentDelegationConfig())
    assert enum_of(request) == [LEGAL, LATER]
    assert "only when the user mentions" not in (request.system_prompt or "")


@pytest.mark.asyncio
async def test_all_agents_ignore_a_kept_selection():
    # A selection kept from the specific mode neither limits nor sets modes.
    kept = config().model_copy(update={"scope": "all"})
    request = await described_request(Port(), kept)
    assert enum_of(request) == [LEGAL, LATER]


@pytest.mark.asyncio
async def test_specific_agents_limit_the_calls_to_the_picks():
    picked = AgentDelegationConfig.model_validate(
        {"scope": "selected", "callable_agents": [{"agent_instance_id": LEGAL}]}
    )
    port = Port()
    request = await described_request(port, picked)
    assert enum_of(request) == [LEGAL]
    tool = AgentDelegationCapability().tools(context(port, picked))[0]
    message = await tool.ainvoke(call(LATER))
    assert json.loads(message.content)["reason"] == "agent_not_callable"


@pytest.mark.asyncio
@pytest.mark.parametrize("agent", ["private business detail\nforged log", "x" * 10000])
async def test_refused_free_text_target_never_enters_logs(caplog, agent):
    port = Port()
    tool = AgentDelegationCapability().tools(context(port))[0]
    with caplog.at_level("INFO"):
        message = await tool.ainvoke(call(agent))
    assert json.loads(message.content)["reason"] == "agent_not_callable"
    assert port.calls == []
    refusal = next(r for r in caplog.messages if "reason=agent_not_callable" in r)
    assert "callee_agent_id=None" in refusal
    assert agent not in caplog.text
