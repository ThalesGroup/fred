# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Native MCP discovery uses the admitted space and trusted delegation."""

from types import SimpleNamespace
from unittest.mock import AsyncMock
from urllib.parse import parse_qs, urlsplit

import pytest
from fred_runtime.common import native_service_mcp
from fred_runtime.common.outbound_credentials import (
    DelegationRuntime,
    RunRecord,
    static_person_provider,
)
from langchain_core.tools import StructuredTool


@pytest.mark.asyncio
@pytest.mark.parametrize("delegated", [False, True])
async def test_native_service_uses_only_trusted_delegation(monkeypatch, delegated):
    transports = []

    def transport(url, **kwargs):
        transports.append(url)
        return SimpleNamespace(url=url)

    async def contribute() -> str:
        """Propose a draft."""
        return "ok"

    tool = StructuredTool.from_function(coroutine=contribute)
    candidate = SimpleNamespace(name="read_process_state", meta=None)
    inventory = SimpleNamespace(
        next_cursor=None, tools=[candidate], model_dump_json=lambda: "{}"
    )
    client = AsyncMock()
    client.__aenter__.return_value = client
    client.list_tools_mcp.return_value = inventory
    monkeypatch.setattr(
        native_service_mcp, "_NativeServiceClient", lambda *a, **k: client
    )
    monkeypatch.setattr(native_service_mcp, "StreamableHttpTransport", transport)
    monkeypatch.setattr(
        native_service_mcp, "as_langchain_tool", AsyncMock(return_value=tool)
    )
    runtime = DelegationRuntime()
    runtime.records.admit(
        RunRecord(run_id="turn", person_id="member", agent_id="agent")
    )
    credentials = (
        runtime.provider_for(run_id="turn", agent_id="agent")
        if delegated
        else static_person_provider("person-token")
    )
    await native_service_mcp.load_native_service_tools(
        control_plane_url="https://control-plane.invalid",
        space_id="project",
        session_id="conversation",
        credentials=credentials,
        service="project-process",
        server_id="project_process",
    )
    query = parse_qs(urlsplit(transports[0]).query)
    assert query["session_id"] == ["conversation"]
    if delegated:
        assert query["run"] == ["turn"]
    else:
        assert "person" not in query


@pytest.mark.asyncio
async def test_process_assistant_tools_come_from_their_own_service(monkeypatch):
    transports = []

    def transport(url, **kwargs):
        transports.append(url)
        return SimpleNamespace(url=url)

    async def read() -> str:
        """Read the draft."""
        return "ok"

    tool = StructuredTool.from_function(coroutine=read)
    inventory = SimpleNamespace(
        next_cursor=None,
        tools=[SimpleNamespace(name="read_process", meta=None)],
        model_dump_json=lambda: "{}",
    )
    client = AsyncMock()
    client.__aenter__.return_value = client
    client.list_tools_mcp.return_value = inventory
    monkeypatch.setattr(
        native_service_mcp, "_NativeServiceClient", lambda *a, **k: client
    )
    monkeypatch.setattr(native_service_mcp, "StreamableHttpTransport", transport)
    monkeypatch.setattr(
        native_service_mcp, "as_langchain_tool", AsyncMock(return_value=tool)
    )
    (loaded,) = await native_service_mcp.load_native_service_tools(
        control_plane_url="https://control-plane.invalid/control-plane/v1/",
        space_id="team",
        session_id="conversation",
        credentials=static_person_provider("person-token"),
        service="process-assistant",
        server_id="process_authoring",
    )
    assert urlsplit(transports[0]).path == (
        "/control-plane/v1/spaces/team/process-assistant/mcp"
    )
    assert loaded.metadata is not None
    assert loaded.metadata["mcp_trusted_service"] == "process_authoring"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "failure", [None, PermissionError("denied"), OSError("offline")]
)
async def test_native_discovery_accepts_absence_but_propagates_errors(
    monkeypatch, failure
):
    client = AsyncMock()
    client.__aenter__.return_value = client
    client.list_tools_mcp.return_value = SimpleNamespace(
        next_cursor=None, tools=[], model_dump_json=lambda: "{}"
    )
    client.list_tools_mcp.side_effect = failure
    monkeypatch.setattr(
        native_service_mcp, "_NativeServiceClient", lambda *a, **k: client
    )
    discover = native_service_mcp.load_native_service_tools(
        control_plane_url="https://control-plane.invalid",
        space_id="team",
        session_id="conversation",
        credentials=static_person_provider("person-token"),
        service="project-process",
        server_id="project_process",
    )
    if failure is None:
        assert await discover == ()
    else:
        with pytest.raises(type(failure)) as caught:
            await discover
        assert caught.value is failure
    client.list_tools_mcp.assert_awaited_once_with(cache_mode="bypass")


@pytest.mark.asyncio
async def test_native_calls_name_the_executing_tool_call(monkeypatch):
    from fred_runtime.runtime_support.tool_capture import active_tool_call_id

    seen: list[dict] = []

    async def call_tool(self, name, arguments=None, **kwargs):
        seen.append(kwargs)
        return "result"

    monkeypatch.setattr(native_service_mcp.Client, "call_tool", call_tool)
    client = native_service_mcp._NativeServiceClient.__new__(
        native_service_mcp._NativeServiceClient
    )
    await client.call_tool("list_folder", {})
    # The model's call identifies a proposed agent action (with its graph task
    # inside a run).
    token = active_tool_call_id.set("call_7")
    try:
        await client.call_tool("save_to_folder", {}, raise_on_error=False)
    finally:
        active_tool_call_id.reset(token)
    assert seen[0] == {}
    assert seen[1] == {
        "raise_on_error": False,
        "meta": {"fred/tool_call_id": "call_7"},
    }
