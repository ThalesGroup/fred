# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
import json
from collections.abc import Sequence
from typing import Any, cast
from uuid import uuid4

import pytest
from fred_capability_agent_delegation.capability import (
    AgentDelegationCapability,
    AgentDelegationConfig,
    CallableAgentsMiddleware,
)
from fred_runtime.capabilities.registry import CapabilityRegistry
from fred_sdk.contracts.agent_delegation import (
    AgentDelegationPort,
    CallableAgentProfile,
    DelegationBrief,
    DelegationResult,
)
from fred_sdk.contracts.capability import (
    CapabilityContext,
    CapabilityIdentity,
    EmptyModel,
    SaveContext,
)
from fred_sdk.contracts.runtime import RuntimeServices
from langchain.agents.middleware import ModelRequest
from langchain_core.tools import BaseTool
from pydantic import BaseModel

LEGAL, LATER = str(uuid4()), str(uuid4())


class Port(AgentDelegationPort):
    def __init__(self, status: str = "done") -> None:
        self.status = status
        self.calls: list[tuple[str, DelegationBrief, str]] = []
        self.described: list[Sequence[str]] = []

    async def profiles(self, agent_instance_ids):
        self.described.append(agent_instance_ids)
        return [
            CallableAgentProfile(
                agent_instance_id=LEGAL, name="Legal", description="Checks clauses."
            )
        ]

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
            "callable_agents": [
                {"agent_instance_id": LEGAL},
                {"agent_instance_id": LATER, "invocation_mode": "on_request"},
            ]
        }
    )


def context(port: AgentDelegationPort | None) -> CapabilityContext:
    return CapabilityContext(
        identity=CapabilityIdentity(user_id="alice"),
        config=config(),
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
    assert set(properties) == {"agent", "objective", "expected_output", "constraints"}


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
async def test_only_autonomous_allowlisted_agents_can_be_called():
    port = Port()
    tool = AgentDelegationCapability().tools(context(port))[0]
    for agent in (LATER, str(uuid4())):
        message = await tool.ainvoke(call(agent))
        assert json.loads(message.content)["reason"] == "agent_not_callable"
    assert port.calls == []


@pytest.mark.asyncio
async def test_callable_agents_are_described_once_per_turn_in_the_schema():
    port = Port()
    tool = AgentDelegationCapability().tools(context(port))[0]
    middleware = CallableAgentsMiddleware(port, [LEGAL])
    seen: list[ModelRequest] = []

    async def handler(request):
        seen.append(request)
        return cast(Any, None)

    request = ModelRequest(model=cast(Any, None), messages=[], tools=[tool])
    await middleware.awrap_model_call(request, handler)
    await middleware.awrap_model_call(request, handler)
    assert port.described == [(LEGAL,)]
    described = cast(BaseTool, seen[0].tools[0])
    assert "Legal. Checks clauses." in described.description
    schema = cast(type[BaseModel], described.tool_call_schema).model_json_schema()
    assert schema["properties"]["agent"]["enum"] == [LEGAL]
    # The system prompt names the callable agents so the model links a name to the tool.
    assert seen[0].system_prompt is not None
    assert "can ask with the delegate tool: Legal." in seen[0].system_prompt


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

    await CallableAgentsMiddleware(port, [LEGAL]).awrap_model_call(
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
