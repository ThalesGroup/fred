# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

import pytest
from fred_capability_business_process.capability import BusinessProcessCapability
from fred_sdk.contracts.capability import (
    CapabilityContext,
    CapabilityIdentity,
    EmptyModel,
)
from fred_sdk.contracts.runtime import RuntimeServices
from langchain.agents.middleware.types import ModelRequest, ModelResponse
from langchain_core.language_models.fake_chat_models import FakeMessagesListChatModel
from langchain_core.messages import AIMessage, HumanMessage, SystemMessage


@pytest.mark.asyncio
async def test_guidance_stays_in_tools_without_mutating_the_turn():
    capability = BusinessProcessCapability()
    context = CapabilityContext(
        identity=CapabilityIdentity(user_id="person", session_id="conversation"),
        config=EmptyModel(),
        turn_options=EmptyModel(),
        services=RuntimeServices(),
    )
    (middleware,) = capability.middleware(context)
    before = "<platform_prompt>\nOrganization rules\n</platform_prompt>\n\n"
    after = (
        "\n\n<business_context>\nProject context\n</business_context>"
        "\n\n<agent_instructions>\nAgent rules\n</agent_instructions>"
    )
    prompt = before + "<tools>\nNative MCP tools\n</tools>" + after
    messages = [HumanMessage(content="Organize my project")]
    request = ModelRequest(
        model=FakeMessagesListChatModel(responses=[]),
        messages=messages,
        tools=[],
        system_message=SystemMessage(content=prompt),
    )
    calls = []

    async def handler(received: ModelRequest) -> ModelResponse:
        calls.append(received)
        return ModelResponse(result=[AIMessage(content="Preview")])

    for _ in range(2):
        response = await middleware.awrap_model_call(request, handler)
        assert response.result[0].content == "Preview"
    assert calls[0].system_prompt == calls[1].system_prompt
    effective = calls[0].system_prompt
    assert effective is not None
    assert effective.startswith(before)
    assert effective.endswith(after)
    tools = effective.split("<tools>", 1)[1].split("</tools>", 1)[0]
    assert "Native MCP tools" in tools
    assert "validate_workspace" in tools
    assert "preview_workspace" in tools
    assert "human confirmation" in tools
    assert calls[0].messages == messages
    assert calls[0].tools == request.tools
    assert request.system_prompt == prompt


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
async def test_project_process_contract_names_activities_by_number():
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
    request = ModelRequest(
        model=FakeMessagesListChatModel(responses=[]),
        messages=[HumanMessage(content="File my report")],
        tools=[],
        system_message=SystemMessage(content="<tools>\nNative MCP tools\n</tools>"),
    )
    received = []

    async def handler(seen: ModelRequest) -> ModelResponse:
        received.append(seen)
        return ModelResponse(result=[AIMessage(content="Done")])

    await middleware.awrap_model_call(request, handler)
    tools = received[0].system_prompt.split("<tools>", 1)[1]
    assert '"1.2" is the second' in tools
    # Guidance lives in the element tool, read before working on an activity.
    assert "read_process_element" in tools and "It holds no guidance." in tools
    assert "never a lock" in tools
    assert "save_to_folder" in tools and "propose_deliverable_link" in tools
    assert "file_deliverable" not in tools
