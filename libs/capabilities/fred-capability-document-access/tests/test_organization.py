# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

import pytest
from fred_capability_document_access.organization import DocumentOrganizationCapability
from fred_sdk.contracts.capability import (
    CapabilityContext,
    CapabilityIdentity,
    EmptyModel,
)
from fred_sdk.contracts.runtime import RuntimeServices
from langchain.agents.middleware.types import ModelRequest, ModelResponse
from langchain_core.language_models.fake_chat_models import FakeMessagesListChatModel
from langchain_core.messages import AIMessage, SystemMessage


def _context() -> CapabilityContext[EmptyModel, EmptyModel]:
    return CapabilityContext(
        identity=CapabilityIdentity(user_id="person", session_id="conversation"),
        config=EmptyModel(),
        turn_options=EmptyModel(),
        services=RuntimeServices(),
    )


def test_writes_are_proposed_by_control_plane_not_gated_here():
    # Control Plane declares the proposing tools; no pre-call gate duplicates them.
    assert list(DocumentOrganizationCapability().hitl_specs()) == []


@pytest.mark.asyncio
async def test_contract_stays_in_the_tools_block():
    capability = DocumentOrganizationCapability()
    assert capability.manifest.id == "document_organization"
    (middleware,) = capability.middleware(_context())
    prompt = "<tools>\nNative MCP tools\n</tools>\n\n<agent_instructions>\nRules\n</agent_instructions>"
    request = ModelRequest(
        model=FakeMessagesListChatModel(responses=[]),
        messages=[],
        tools=[],
        system_message=SystemMessage(content=prompt),
    )
    seen: list[ModelRequest] = []

    async def handler(received: ModelRequest) -> ModelResponse:
        seen.append(received)
        return ModelResponse(result=[AIMessage(content="ok")])

    await middleware.awrap_model_call(request, handler)
    effective = seen[0].system_prompt or ""
    tools = effective.split("<tools>", 1)[1].split("</tools>", 1)[0]
    assert "save_to_folder" in tools and "add_version" in tools and "accept" in tools
    assert "rename_document" in tools and "delete_folder" in tools
    assert "move_document" in tools and "move_folder" in tools
    assert effective.endswith("<agent_instructions>\nRules\n</agent_instructions>")
