# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Per-turn native MCP discovery, bound to Control Plane and the admitted space."""

from typing import Any
from urllib.parse import quote

from fastmcp import Client
from fastmcp.client.transports import StreamableHttpTransport
from fred_sdk.contracts.services import FredService
from langchain.mcp import as_langchain_tool
from langchain_core.tools import BaseTool, StructuredTool

from fred_runtime.runtime_support.tool_capture import active_tool_call_id

from .managed_mcp import ManagedMcpError, _guard_call
from .mcp_http_auth import MCPHTTPAuth
from .mcp_utils import (
    MCP_DELEGATED_METADATA_KEY,
    MCP_SERVER_ID_METADATA_KEY,
    MCP_SERVICE_METADATA_KEY,
    MCP_TOOL_DISPLAY_NAME_METADATA_KEY,
    _mcp_http_client_factory,
)
from .outbound_credentials import OutboundCredentialProvider, grant_query_url

# Where the server reads the id of the tool call it executes, to find what the
# person's approval card did for that call.
TOOL_CALL_META_KEY = "fred/tool_call_id"


class _NativeClient(Client):
    """Names the executing tool call in each call's MCP `_meta`."""

    async def call_tool(  # type: ignore[override]
        self, name: str, arguments: dict[str, Any] | None = None, **kwargs: Any
    ):
        call_id = active_tool_call_id.get()
        if call_id:
            kwargs["meta"] = {**(kwargs.get("meta") or {}), TOOL_CALL_META_KEY: call_id}
        return await super().call_tool(name, arguments, **kwargs)


async def load_business_process_tools(
    *,
    control_plane_url: str,
    space_id: str,
    session_id: str,
    credentials: OutboundCredentialProvider,
    can_update_workspace: bool,
    service: str = "business-process",
    server_id: str = "business_process",
) -> tuple[BaseTool, ...]:
    """Use the server's schema, without a second Python business model or catalog.

    `service` names the native Control Plane surface (`business-process`,
    `process-assistant` for the process editor's assistant, `project-process`
    for agents working on their project's process, or `documents` for agents
    organizing the space's documents) and `server_id` the trusted service its
    tools are tagged with.
    """
    grant = await credentials.credentials()
    parameters = {**grant.parameters, "session_id": session_id}
    if grant.delegated:
        parameters["can_update_workspace"] = str(can_update_workspace).lower()
    url = grant_query_url(
        f"{control_plane_url.rstrip('/')}/spaces/{quote(space_id, safe='')}/{service}/mcp",
        parameters,
    )
    client = _NativeClient(
        StreamableHttpTransport(
            url,
            auth=MCPHTTPAuth(credentials, destination=url),
            httpx_client_factory=_mcp_http_client_factory,
        ),
        init_timeout=5,
    )
    tools: list[BaseTool] = []
    async with client:
        inventory = await client.list_tools_mcp(cache_mode="bypass")
        # This native surface is deliberately bounded and never paginated.
        if inventory.next_cursor or not 1 <= len(inventory.tools) <= 16:
            raise ManagedMcpError("mcp_inventory_limit")
        if len(inventory.model_dump_json().encode()) > 1024 * 1024:
            raise ManagedMcpError("mcp_inventory_limit")
        names: set[str] = set()
        for candidate in inventory.tools:
            if candidate.name in names:
                raise ManagedMcpError("mcp_inventory_limit")
            names.add(candidate.name)
            tool = await as_langchain_tool(candidate, client)
            if not isinstance(tool, StructuredTool):
                raise ManagedMcpError("mcp_adapter_incompatible")
            tools.append(
                tool.model_copy(
                    update={
                        "coroutine": _guard_call(
                            tool.coroutine,
                            trusted_tool=candidate.name,
                            preserve_tool_errors=True,
                        ),
                        "metadata": {
                            **(tool.metadata or {}),
                            MCP_SERVER_ID_METADATA_KEY: server_id,
                            MCP_SERVICE_METADATA_KEY: FredService.CONTROL_PLANE,
                            MCP_DELEGATED_METADATA_KEY: grant.delegated,
                            "mcp_trusted_service": server_id,
                            "mcp_tool_name": candidate.name,
                            MCP_TOOL_DISPLAY_NAME_METADATA_KEY: candidate.name,
                        },
                    }
                )
            )
    return tuple(tools)
