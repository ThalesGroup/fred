# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

import pytest
from fred_sdk.contracts.capability import (
    CapabilityContext,
    CapabilityIdentity,
    EmptyModel,
)
from fred_sdk.contracts.runtime import RuntimeServices
from langchain.agents.middleware.types import ModelRequest, ModelResponse
from langchain_core.language_models.fake_chat_models import FakeMessagesListChatModel
from langchain_core.messages import AIMessage, HumanMessage, SystemMessage
from langchain_core.tools import StructuredTool


@pytest.mark.asyncio
async def test_process_authoring_contract_stays_in_tools():
    from fred_capability_business_process.process_authoring import (
        ProcessAuthoringCapability,
    )

    capability = ProcessAuthoringCapability()
    assert capability.manifest.id == "process_authoring"
    context = CapabilityContext(
        identity=CapabilityIdentity(user_id="person", session_id="conversation"),
        config=EmptyModel(),
        turn_options=EmptyModel(),
        services=RuntimeServices(),
    )
    (middleware,) = capability.middleware(context)
    prompt = "<tools>\nNative MCP tools\n</tools>\n\n<agent_instructions>\nRules\n</agent_instructions>"
    request = ModelRequest(
        model=FakeMessagesListChatModel(responses=[]),
        messages=[HumanMessage(content="Add a phase")],
        tools=[],
        system_message=SystemMessage(content=prompt),
    )
    received = []

    async def handler(seen: ModelRequest) -> ModelResponse:
        received.append(seen)
        return ModelResponse(result=[AIMessage(content="Done")])

    await middleware.awrap_model_call(request, handler)
    effective = received[0].system_prompt
    assert effective is not None
    tools = effective.split("<tools>", 1)[1].split("</tools>", 1)[0]
    assert "read_process" in tools and "edit_process" in tools
    assert effective.endswith("<agent_instructions>\nRules\n</agent_instructions>")


@pytest.mark.asyncio
@pytest.mark.parametrize("available", [False, True])
@pytest.mark.parametrize("as_schema", [False, True])
async def test_project_process_contract_follows_the_offered_tools(available, as_schema):
    from fred_capability_business_process.project_process import (
        ProjectProcessCapability,
    )

    capability = ProjectProcessCapability()
    assert capability.manifest.id == "project_process"
    # The person decides on the agent action card: the capability gates no tool.
    assert not capability.hitl_specs()
    context = CapabilityContext(
        identity=CapabilityIdentity(user_id="person", session_id="conversation"),
        config=EmptyModel(),
        turn_options=EmptyModel(),
        services=RuntimeServices(),
    )
    (middleware,) = capability.middleware(context)

    def read_process_state() -> str:
        """Read the project's process."""
        return "ok"

    tool = (
        {"name": "read_process_state"}
        if as_schema
        else StructuredTool.from_function(read_process_state)
    )
    request = ModelRequest(
        model=FakeMessagesListChatModel(responses=[]),
        messages=[HumanMessage(content="File my report")],
        tools=[tool] if available else [],
        system_message=SystemMessage(content="<tools>\nNative MCP tools\n</tools>"),
    )
    received = []

    async def handler(seen: ModelRequest) -> ModelResponse:
        received.append(seen)
        return ModelResponse(result=[AIMessage(content="Done")])

    await middleware.awrap_model_call(request, handler)
    if not available:
        assert received == [request]
        assert received[0].system_prompt == request.system_prompt
        assert "PROJECT PROCESS TOOLS" not in received[0].system_prompt
        return
    tools = received[0].system_prompt.split("<tools>", 1)[1]
    assert '"1.2" is the second' in tools
    # Guidance lives in the element tool, read before working on an activity.
    assert "read_process_element" in tools and "It holds no guidance." in tools
    assert "never a lock" in tools
    assert "save_to_folder" in tools and "propose_deliverable_link" in tools
    assert "propose_process_change" in tools and "state_revision" in tools
    assert "file_deliverable" not in tools
