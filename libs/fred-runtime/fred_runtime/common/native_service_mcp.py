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
from langchain_core.tools import BaseTool, StructuredTool
from langgraph.config import get_config
from langgraph.types import interrupt

from fred_runtime.runtime_support.conversation_drafts import (
    DRAFTS_META_KEY,
    READS_DRAFTS_META_KEY,
)
from fred_runtime.runtime_support.tool_approval import (
    PROPOSES_ACTION_META_KEY,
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

# The MCP `_meta` keys of a native call: the model's tool call and the graph task
# that runs it, which a replay after a pause repeats, so they identify an agent
# action the call proposed; once the person answered its card, the proposal the
# call reads.
TOOL_CALL_META_KEY = "fred/tool_call_id"
GRAPH_TASK_META_KEY = "fred/graph_task"
AGENT_ACTION_META_KEY = "fred/agent_action_id"

_answered_action: ContextVar[str | None] = ContextVar(
    "native_answered_action", default=None
)
_drafts: ContextVar[dict[str, list[str]] | None] = ContextVar(
    "native_drafts", default=None
)

# The conversation's drafts in this pod, by kind; None when unknown.
DraftsManifest = Callable[[], Awaitable[dict[str, list[str]] | None]]


def _graph_task() -> str | None:
    """The graph task running the current tool call, stable across its resumes."""

    try:
        namespace = get_config().get("configurable", {}).get("checkpoint_ns")
    except RuntimeError:  # Outside a graph run.
        return None
    return namespace if isinstance(namespace, str) and namespace else None


class _NativeServiceClient(Client):
    """Names the executing tool call and its graph task in each call's `_meta`,
    and the conversation's drafts for a call of a tool that reads them."""

    async def call_tool(  # type: ignore[override]
        self, name: str, arguments: dict[str, Any] | None = None, **kwargs: Any
    ):
        meta = dict(kwargs.get("meta") or {})
        for key, value in (
            (TOOL_CALL_META_KEY, active_tool_call_id.get()),
            (GRAPH_TASK_META_KEY, _graph_task()),
            (AGENT_ACTION_META_KEY, _answered_action.get()),
            (DRAFTS_META_KEY, _drafts.get()),
        ):
            if value:
                meta[key] = value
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
    call: Callable[..., Awaitable[Any]],
    *,
    tool_name: str,
    language: str | None,
    drafts: DraftsManifest | None,
) -> Callable[..., Awaitable[Any]]:
    """Pause a tool that proposed an agent action until the person decides.

    The call only proposes: Control Plane validates it and stores the proposal,
    which the person accepts or refuses on its card with their own token. The run
    then resumes and LangGraph replays this call in the same graph task: proposing
    again finds the same proposal, and the call answered after the pause reads it
    by id, closing it if the person never decided. The answer to the pause decides
    nothing. Where nobody can approve, the approval gate stops the call first.
    With `drafts`, each call names the conversation's drafts, so that no card
    offers one this pod does not hold.
    """

    async def propose(**arguments: Any) -> Any:
        reported = _drafts.set(await drafts() if drafts is not None else None)
        try:
            result = await call(**arguments)
            action = _awaiting_action(result)
            if action is None:
                return result
            action_id = str(action.get("id"))
            interrupt(
                build_agent_action_request(
                    language=language,
                    action_id=action_id,
                    tool_call_id=active_tool_call_id.get(),
                    tool_name=tool_name,
                    tool_args=arguments,
                ).model_dump(mode="json")
            )
            answered = _answered_action.set(action_id)
            try:
                return await call(**arguments)
            finally:
                _answered_action.reset(answered)
        finally:
            _drafts.reset(reported)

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
    language: str | None = None,
    drafts: DraftsManifest | None = None,
) -> tuple[BaseTool, ...]:
    """Use the server's schema, without a second Python business model or catalog.

    `service` names the native Control Plane surface (`business-process`,
    `process-assistant` for the process editor's assistant, `project-process`
    for agents working on their project's process, or `documents` for agents
    organizing the space's documents) and `server_id` the trusted service its
    tools are tagged with. A tool declaring `fred/proposes_action` pauses on the
    agent action it proposes until the person decides; `drafts` lists the
    conversation's drafts, sent with each call of a tool declaring
    `fred/reads_drafts`.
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
            declared = candidate.meta or {}
            proposes = bool(declared.get(PROPOSES_ACTION_META_KEY))
            # The pause propagates outside the guard, which turns any other
            # exception into a generic tool failure.
            coroutine = _guard_call(
                tool.coroutine,
                trusted_tool=candidate.name,
                preserve_tool_errors=True,
            )
            if proposes:
                coroutine = _proposing(
                    coroutine,
                    tool_name=candidate.name,
                    language=language,
                    drafts=drafts if declared.get(READS_DRAFTS_META_KEY) else None,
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
                            PROPOSES_ACTION_META_KEY: proposes,
                        },
                    }
                )
            )
    return tuple(tools)
