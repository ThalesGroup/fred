# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Per-turn native MCP discovery, bound to Control Plane and the admitted space."""

from collections.abc import Awaitable, Callable
from contextvars import ContextVar
from typing import Any
from urllib.parse import quote

from fastmcp import Client
from fastmcp.client.transports import StreamableHttpTransport
from fred_sdk.contracts.services import FredService
from langchain.mcp import as_langchain_tool
from langchain_core.tools import BaseTool, StructuredTool, ToolException
from langgraph.types import interrupt

from fred_runtime.runtime_support.run_scope import in_nested_run
from fred_runtime.runtime_support.tool_approval import (
    DELEGATED_APPROVAL_REFUSAL,
    PROPOSES_ACTION_METADATA_KEY,
    build_agent_action_request,
)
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

# The MCP `_meta` keys of a native call: the model's tool call and the turn's
# exchange, which identify an agent action proposed by that call, and whether the
# person has answered its card (the call then only reads the outcome).
TOOL_CALL_META_KEY = "fred/tool_call_id"
EXCHANGE_META_KEY = "fred/exchange_id"
APPROVAL_ANSWERED_META_KEY = "fred/approval_answered"
# Declared in a tool definition's `_meta` by a tool that proposes an agent action.
PROPOSES_ACTION_META_KEY = "fred/proposes_action"

_approval_answered: ContextVar[bool] = ContextVar(
    "native_approval_answered", default=False
)


class _NativeServiceClient(Client):
    """Names the executing tool call and the turn's exchange in each call's `_meta`."""

    def __init__(self, *args: Any, exchange_id: str | None = None, **kwargs: Any):
        super().__init__(*args, **kwargs)
        self._exchange_id = exchange_id

    async def call_tool(  # type: ignore[override]
        self, name: str, arguments: dict[str, Any] | None = None, **kwargs: Any
    ):
        meta = dict(kwargs.get("meta") or {})
        call_id = active_tool_call_id.get()
        if call_id:
            meta[TOOL_CALL_META_KEY] = call_id
        if self._exchange_id:
            meta[EXCHANGE_META_KEY] = self._exchange_id
        if _approval_answered.get():
            meta[APPROVAL_ANSWERED_META_KEY] = True
        if meta:
            kwargs["meta"] = meta
        return await super().call_tool(name, arguments, **kwargs)


def _awaiting_action(result: object) -> dict[str, Any] | None:
    """The proposal a native call is waiting on, from its structured result."""

    if not (isinstance(result, tuple) and len(result) == 2):
        return None
    artifact = result[1]
    content = artifact.get("structured_content") if isinstance(artifact, dict) else None
    action = content.get("agent_action") if isinstance(content, dict) else None
    if isinstance(action, dict) and action.get("status") == "awaiting_approval":
        return action
    return None


def _proposing(
    call: Callable[..., Awaitable[Any]], *, tool_name: str, language: str | None
) -> Callable[..., Awaitable[Any]]:
    """Pause a tool that proposed an agent action until the person decides.

    The call only proposes: Control Plane validates it and stores the proposal,
    which the person accepts or refuses on its card with their own token. The run
    then resumes and LangGraph replays this call: proposing again finds the same
    proposal, and the call answered after the pause reads what became of it,
    closing it if the person never decided. The answer to the pause decides
    nothing. A run nobody can approve never proposes.
    """

    async def propose(**arguments: Any) -> Any:
        if in_nested_run():
            raise ToolException(DELEGATED_APPROVAL_REFUSAL)
        result = await call(**arguments)
        action = _awaiting_action(result)
        if action is None:
            return result
        interrupt(
            build_agent_action_request(
                language=language,
                action_id=str(action.get("id")),
                tool_call_id=active_tool_call_id.get(),
                tool_name=tool_name,
                tool_args=arguments,
            ).model_dump(mode="json")
        )
        answered = _approval_answered.set(True)
        try:
            return await call(**arguments)
        finally:
            _approval_answered.reset(answered)

    return propose


async def load_native_service_tools(
    *,
    control_plane_url: str,
    space_id: str,
    session_id: str,
    credentials: OutboundCredentialProvider,
    can_update_workspace: bool,
    service: str,
    server_id: str,
    exchange_id: str | None = None,
    language: str | None = None,
) -> tuple[BaseTool, ...]:
    """Use the server's schema, without a second Python business model or catalog.

    `service` names the native Control Plane surface (`business-process`,
    `process-assistant` for the process editor's assistant, `project-process`
    for agents working on their project's process, or `documents` for agents
    organizing the space's documents) and `server_id` the trusted service its
    tools are tagged with. A tool declaring `fred/proposes_action` pauses on the
    agent action it proposes until the person decides.
    """
    grant = await credentials.credentials()
    parameters = {**grant.parameters, "session_id": session_id}
    if grant.delegated:
        parameters["can_update_workspace"] = str(can_update_workspace).lower()
    url = grant_query_url(
        f"{control_plane_url.rstrip('/')}/spaces/{quote(space_id, safe='')}/{service}/mcp",
        parameters,
    )
    client = _NativeServiceClient(
        StreamableHttpTransport(
            url,
            auth=MCPHTTPAuth(credentials, destination=url),
            httpx_client_factory=_mcp_http_client_factory,
        ),
        init_timeout=5,
        exchange_id=exchange_id,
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
            if not isinstance(tool, StructuredTool) or tool.coroutine is None:
                raise ManagedMcpError("mcp_adapter_incompatible")
            proposes = bool((candidate.meta or {}).get(PROPOSES_ACTION_META_KEY))
            # The pause propagates outside the guard, which turns any other
            # exception into a generic tool failure.
            coroutine = _guard_call(
                tool.coroutine,
                trusted_tool=candidate.name,
                preserve_tool_errors=True,
            )
            if proposes:
                coroutine = _proposing(
                    coroutine, tool_name=candidate.name, language=language
                )
            tools.append(
                tool.model_copy(
                    update={
                        "coroutine": coroutine,
                        "metadata": {
                            **(tool.metadata or {}),
                            MCP_SERVER_ID_METADATA_KEY: server_id,
                            MCP_SERVICE_METADATA_KEY: FredService.CONTROL_PLANE,
                            MCP_DELEGATED_METADATA_KEY: grant.delegated,
                            "mcp_trusted_service": server_id,
                            "mcp_tool_name": candidate.name,
                            MCP_TOOL_DISPLAY_NAME_METADATA_KEY: candidate.name,
                            PROPOSES_ACTION_METADATA_KEY: proposes,
                        },
                    }
                )
            )
    return tuple(tools)
