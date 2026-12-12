# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

import json

import pytest
from fred_capability_document_access.organization import (
    CREATE_TOOL,
    LIST_TOOL,
    SAVE_TOOL,
    DocumentOrganizationCapability,
)
from fred_sdk.contracts.capability import (
    CapabilityContext,
    CapabilityIdentity,
    EmptyModel,
    HitlGateRequest,
)
from fred_sdk.contracts.runtime import RuntimeServices
from langchain.agents.middleware.types import ModelRequest, ModelResponse
from langchain_core.language_models.fake_chat_models import FakeMessagesListChatModel
from langchain_core.messages import AIMessage, SystemMessage, ToolMessage

FOLDER = "00000000-0000-0000-0000-000000000001"
ATTACHMENT = "00000000-0000-0000-0000-000000000002"


def _context() -> CapabilityContext[EmptyModel, EmptyModel]:
    return CapabilityContext(
        identity=CapabilityIdentity(user_id="person", session_id="conversation"),
        config=EmptyModel(),
        turn_options=EmptyModel(),
        services=RuntimeServices(),
    )


def _listing(can_write: bool) -> ToolMessage:
    return ToolMessage(
        name=LIST_TOOL,
        tool_call_id="list",
        content=json.dumps(
            {
                "can_write": can_write,
                "folders": [{"id": FOLDER, "name": "Réunions"}],
                "documents": [],
                "conversation_files": [
                    {"id": ATTACHMENT, "name": "cr.txt", "kind": "attachment"}
                ],
            }
        ),
    )


def _gate(tool: str, args: dict, messages: list) -> HitlGateRequest:
    return HitlGateRequest(
        tool_call={"name": tool, "args": args, "id": "call"},
        tool=None,
        context=_context(),
        messages=messages,
    )


def test_every_write_waits_for_the_person_and_reads_do_not():
    specs = {spec.tool: spec for spec in DocumentOrganizationCapability().hitl_specs()}
    assert set(specs) == {CREATE_TOOL, SAVE_TOOL}
    assert all(spec.require for spec in specs.values())
    save = specs[SAVE_TOOL]
    args = {"folder_id": FOLDER, "document_id": ATTACHMENT}
    assert save.when is not None and save.metadata is not None
    # Without a listing, ask; a listing saying the person can write, ask too.
    assert save.when(_gate(SAVE_TOOL, args, []))
    assert save.when(_gate(SAVE_TOOL, args, [_listing(True)]))
    # A read-only person: the tool refuses by itself, so no card is shown.
    assert not save.when(_gate(SAVE_TOOL, args, [_listing(False)]))
    assert save.metadata(_gate(SAVE_TOOL, args, [_listing(True)])) == {
        "folder_name": "Réunions",
        "source_name": "cr.txt",
    }
    assert save.metadata(_gate(SAVE_TOOL, args, [])) == {}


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
    assert "save_to_folder" in tools and "confirm" in tools
    assert effective.endswith("<agent_instructions>\nRules\n</agent_instructions>")
