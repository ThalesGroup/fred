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


def _gate(messages, args):
    from fred_capability_business_process.project_process import (
        ProjectProcessCapability,
    )
    from fred_sdk.contracts.capability import HitlGateRequest

    capability = ProjectProcessCapability()
    (spec,) = capability.hitl_specs()
    context = CapabilityContext(
        identity=CapabilityIdentity(user_id="person", session_id="conversation"),
        config=EmptyModel(),
        turn_options=EmptyModel(),
        services=RuntimeServices(),
    )
    request = HitlGateRequest(
        tool_call={"name": spec.tool, "args": args, "id": "call"},
        tool=None,
        context=context,
        messages=messages,
    )
    assert spec.tool == "propose_deliverable_link" and spec.require
    assert spec.when is not None and spec.metadata is not None
    return spec.when(request), spec.metadata(request)


def _read(can_write: bool, link_refused: str | None = None):
    import json

    from langchain_core.messages import ToolMessage

    deliverable: dict[str, object] = {"key": "summary", "document": None}
    if link_refused:
        deliverable["link_refused"] = link_refused
    state = {
        "can_write": can_write,
        "status": "running",
        "phases": [
            {
                "status": "ready",
                "activities": [
                    {
                        "number": "1.1",
                        "key": "read_rfp",
                        "deliverables": [deliverable],
                        "deliverables_folder": {
                            "documents": [{"id": "doc-1", "name": "rapport.docx"}]
                        },
                    }
                ],
            }
        ],
        "conversation_files": [
            {"id": "chat-file", "name": "brouillon.xlsx", "kind": "produced"}
        ],
    }
    return ToolMessage(
        content=json.dumps(state), name="read_process_state", tool_call_id="read"
    )


def test_link_proposal_asks_the_person_and_names_the_document():
    args = {"activity": "1.1", "deliverable": "summary", "document_id": "doc-1"}
    # Without a read, the person is always asked.
    assert _gate([], args) == (True, {})
    asks, facts = _gate([_read(True)], args)
    assert asks and facts == {"document_name": "rapport.docx"}
    assert _gate([_read(True)], {**args, "activity": "read_rfp"})[0]


def test_link_proposal_the_tool_refuses_skips_the_card():
    args = {"activity": "1.1", "deliverable": "summary", "document_id": "doc-1"}
    # Read-only person, unknown activity or deliverable: the tool explains itself.
    assert not _gate([_read(False)], args)[0]
    assert not _gate([_read(True)], {**args, "activity": "9.9"})[0]
    assert not _gate([_read(True)], {**args, "deliverable": "other"})[0]
    # A file of this conversation is not a project document: it must be filed first.
    assert not _gate([_read(True)], {**args, "document_id": "chat-file"})[0]
    # The server refuses the link now (its phase or a later gate requiring it is
    # decided, or the process is finished): its read says so, nothing to confirm.
    for reason in (
        'Phase "Review" is decided: reopen it before changing its deliverables.',
        "The process is finished: reopen one of its phases first.",
    ):
        assert not _gate([_read(True, link_refused=reason)], args)[0]


@pytest.mark.asyncio
async def test_project_process_contract_names_activities_by_number():
    from fred_capability_business_process.project_process import (
        ProjectProcessCapability,
    )

    capability = ProjectProcessCapability()
    assert capability.manifest.id == "project_process"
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
    assert "save_to_folder" in tools and "propose_deliverable_link" in tools
    assert "file_deliverable" not in tools
