# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Execute admitted MCP bindings using the existing FastMCP/LangChain adapter.

Every client belongs to one turn. There is no registry mutation, local catalogue
fallback or shared cache. Fred credentials are restricted to the configured trusted service.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import os
from collections.abc import Awaitable, Callable, Sequence
from typing import Any
from urllib.parse import urlsplit

import httpx
import httpx2
from fastmcp import Client
from fastmcp.client.transports import StreamableHttpTransport
from fred_core.logs.redaction import sanitize_sensitive_query_params
from fred_core.security.delegation import scrub_grant_text
from fred_sdk.authoring.knowledge_flow_mcp import MCP_SERVER_KNOWLEDGE_FLOW_TABULAR
from fred_sdk.contracts.context import ToolFailure, ToolFailureCode
from fred_sdk.contracts.managed_mcp import (
    McpBinding,
    McpConnectionBinding,
    McpCredentialBinding,
    McpTabularBinding,
    McpTool,
)
from fred_sdk.contracts.runtime import unwrap_run_stop_error
from fred_sdk.contracts.services import FredService
from langchain.mcp import as_langchain_tool
from langchain_core.tools import BaseTool, StructuredTool, ToolException
from mcp.shared.exceptions import MCPError

from fred_runtime.execution_errors import UserFacingExecutionError, sanitize_identifier
from fred_runtime.runtime_support.llm_diagnostics import exception_chain

from .mcp_http_auth import MCPHTTPAuth, MCPOAuthHTTPAuth, MCPOAuthUnavailable
from .mcp_utils import (
    MCP_DELEGATED_METADATA_KEY,
    MCP_SERVER_ID_METADATA_KEY,
    MCP_SERVICE_METADATA_KEY,
    MCP_TOOL_DISPLAY_NAME_METADATA_KEY,
    _mcp_http_client_factory,
)
from .outbound_credentials import (
    DelegatedCredentialProvider,
    OutboundCredentialProvider,
    grant_query_url,
)
from .token_expiry import unwrap_httpx_status_error


class ManagedMcpError(UserFacingExecutionError, ValueError):
    """Stable diagnostic, surfaced through the existing execution-error path."""

    def __init__(self, code: str, *, binding: McpBinding | None = None) -> None:
        component = (
            "Knowledge Flow Tabular"
            if isinstance(binding, McpTabularBinding)
            else "MCP"
        )
        sentences = (
            {
                "en": "{component} is unavailable.",
                "fr": "{component} est indisponible.",
            }
            if code
            in {
                "mcp_inventory_empty",
                "mcp_connection_unavailable",
                "mcp_tool_unavailable",
            }
            else {
                "en": "{component} configuration was refused.",
                "fr": "La configuration {component} a été refusée.",
            }
        )
        super().__init__(sentences, code, component=component)
        self.failure: ToolFailure | None = None


def _credential_variants(secrets: Sequence[str]) -> list[str]:
    """Use the same credential variants for normal results and diagnostics."""
    return sorted(
        {
            variant
            for secret in secrets
            if secret
            for variant in (secret, json.dumps(secret)[1:-1])
        },
        key=len,
        reverse=True,
    )


def _tool_error(
    exc: Exception,
    *,
    binding: McpConnectionBinding,
    tool_name: str,
    arguments: Sequence[str],
    secrets: Sequence[str],
) -> ManagedMcpError:
    """Classify once at the credential boundary; never retain the raw exception."""
    chain, _ = exception_chain(exc)
    cause = next(
        (
            error
            for error in chain
            if isinstance(error, (ToolException, MCPError, MCPOAuthUnavailable))
        ),
        exc,
    )
    timeout = next(
        (
            error
            for error in chain
            if isinstance(
                error, (TimeoutError, httpx.TimeoutException, httpx2.TimeoutException)
            )
        ),
        None,
    )
    http_error = unwrap_httpx_status_error(exc)
    status = http_error.response.status_code if http_error is not None else None
    category = "unavailable"
    code = "mcp_tool_unavailable"
    failure = ToolFailure(code=ToolFailureCode.service_error, status=status)
    if isinstance(cause, ToolException):
        category, code = "server", "mcp_tool_error"
    elif status in (401, 403) or isinstance(cause, MCPOAuthUnavailable):
        category = "configuration"
        code = (
            "mcp_oauth_unavailable"
            if isinstance(cause, MCPOAuthUnavailable)
            else "mcp_credential_invalid"
        )
        failure = ToolFailure(
            code=ToolFailureCode.authentication_required
            if status != 403
            else ToolFailureCode.misconfigured,
            status=status,
        )
    elif (status is not None and 400 <= status < 500 and status not in (408, 429)) or (
        isinstance(cause, MCPError) and cause.error.code in (-32600, -32602)
    ):
        category, code = "request", "mcp_invalid_arguments"
        failure = ToolFailure(code=ToolFailureCode.invalid_arguments, status=status)
    elif status is not None:
        failure = ToolFailure.from_http_status(status)
    elif timeout is not None:
        failure = ToolFailure(code=ToolFailureCode.timeout)

    def safe(text: str, limit: int = 2048) -> str:
        # Redact BEFORE truncation, including escaped credentials. Never attach
        # the HTTP exception/cause: its request may still carry live headers.
        for secret in _credential_variants(secrets):
            text = text.replace(secret, "[redacted]")
        return sanitize_identifier(
            sanitize_sensitive_query_params(scrub_grant_text(text)), limit
        )

    detail = safe(str(http_error or timeout or cause))
    name = safe(binding.display_name or "MCP", 128)
    labels = {
        "server": {"en": "server error", "fr": "erreur du serveur"},
        "request": {"en": "invalid request", "fr": "requête invalide"},
        "unavailable": {"en": "server unavailable", "fr": "serveur indisponible"},
        "configuration": {
            "en": "access or configuration refused",
            "fr": "accès ou configuration refusés",
        },
    }
    error = ManagedMcpError(code, binding=binding)
    error.sentences = {
        language: f"{name} - {label}: {detail}"
        for language, label in labels[category].items()
    }
    failure._runtime_messages = error.sentences
    failure._runtime_log_fields = {
        "mcp_tool_name": safe(tool_name, 128),
        "mcp_connection_id": str(binding.connection_id),
        "mcp_category": category,
        "mcp_message": detail,
        "argument_names": [safe(key, 128) for key in arguments[:32]],
    }
    error.failure = failure
    return error


def credential_headers(
    binding: McpConnectionBinding, credentials: Sequence[McpCredentialBinding]
) -> dict[str, str]:
    auth = binding.configuration.authentication
    if auth.kind == "none" or auth.kind == "oauth":
        return {}
    matches = [
        c for c in credentials if c.credential_binding == auth.credential_binding
    ]
    if len(matches) != 1 or matches[0].url != binding.configuration.url:
        raise ManagedMcpError("mcp_credential_destination_mismatch")
    secret = os.environ.get(matches[0].secret_env)
    if not secret:
        raise ManagedMcpError("mcp_credential_missing")
    if "\n" in secret or "\r" in secret:
        raise ManagedMcpError("mcp_credential_invalid")
    return (
        {"Authorization": f"Bearer {secret}"}
        if auth.kind == "bearer"
        else {auth.header: secret}
    )


def validate_admission(
    selected: Sequence[str],
    bindings: Sequence[McpBinding],
    *,
    compatible: bool,
    credentials: Sequence[McpCredentialBinding],
    knowledge_flow_url: str | None = None,
    included: Sequence[str] | None = None,
) -> None:
    expected = {
        key
        for key in selected
        if key.startswith("managed-mcp:") or key == MCP_SERVER_KNOWLEDGE_FLOW_TABULAR
    }
    actual = {binding.capability_id for binding in bindings}
    if (
        expected != actual
        or len(actual) != len(bindings)
        or (actual and not compatible)
    ):
        raise ManagedMcpError("mcp_binding_mismatch")
    if included is not None and (
        len(selected) != len(included) or set(selected) != set(included)
    ):
        raise ManagedMcpError("mcp_included_dependency_mismatch")
    for binding in bindings:
        trusted_destination(binding, knowledge_flow_url)
        if isinstance(binding, McpConnectionBinding):
            credential_headers(binding, credentials)


def trusted_destination(binding: McpBinding, base: str | None) -> bool:
    if not isinstance(binding, McpTabularBinding):
        return False
    expected = f"{base.rstrip('/')}/mcp/tabular" if base else None
    parsed = urlsplit(base or "")
    if (
        not expected
        or binding.url != expected
        or parsed.scheme not in {"http", "https"}
        or not parsed.hostname
        or parsed.username is not None
        or parsed.password is not None
        or parsed.query
        or parsed.fragment
    ):
        raise ManagedMcpError("mcp_service_destination_mismatch")
    return True


def _contract(tool) -> McpTool:
    return McpTool(
        name=tool.name,
        description=tool.description,
        input_schema=tool.input_schema,
        output_schema=tool.output_schema,
        annotations=tool.annotations.model_dump(by_alias=True, exclude_none=True)
        if tool.annotations
        else None,
    )


def _guard_call(
    call: Callable[..., Awaitable[Any]],
    secrets: Sequence[str] = (),
    *,
    trusted_tool: str | None = None,
    preserve_tool_errors: bool = False,
    binding: McpConnectionBinding | None = None,
    tool_name: str = "",
) -> Callable[..., Awaitable[Any]]:
    # The adapter's return value is deliberately open (text, blocks or artifact).
    async def guarded(**arguments: Any) -> Any:
        refused = False
        diagnostic: ManagedMcpError | None = None
        try:
            result = await call(**arguments)
            serialized = json.dumps(result, default=str) if secrets else ""
            safe_to_return = not any(
                secret in serialized for secret in _credential_variants(secrets)
            )
        except Exception as exc:
            stop = unwrap_run_stop_error(exc)
            if stop is not None:
                raise stop from None
            http_error = unwrap_httpx_status_error(exc)
            refused = http_error is not None and http_error.response.status_code == 403
            if trusted_tool is not None:
                from fred_runtime.runtime_support.authority import AuthorityLostError

                from .context_aware_tool import _parse_fastapi_mcp_http_error

                if preserve_tool_errors and isinstance(exc, ToolException):
                    # Native CP tools return bounded, recoverable domain diagnostics.
                    raise
                if str(exc) == "Tool access was refused.":
                    raise AuthorityLostError() from None
                if (
                    _parse_fastapi_mcp_http_error(exc, tool_name=trusted_tool)
                    is not None
                ):
                    raise
            if binding is not None:
                diagnostic = _tool_error(
                    exc
                    if preserve_tool_errors or not isinstance(exc, ToolException)
                    else RuntimeError("The MCP tool failed."),
                    binding=binding,
                    tool_name=tool_name,
                    arguments=list(arguments),
                    secrets=secrets,
                )
            result = None
            safe_to_return = False
        if safe_to_return:
            return result
        # Raise outside the handler: legacy error unwrappers inspect __context__
        # even when Python suppresses its display with `from None`.
        if binding is not None and diagnostic is None:
            diagnostic = _tool_error(
                RuntimeError("The MCP result contained protected credentials."),
                binding=binding,
                tool_name=tool_name,
                arguments=list(arguments),
                secrets=secrets,
            )
        if diagnostic is not None:
            raise diagnostic
        if refused:
            request = httpx2.Request("POST", "https://mcp.invalid")
            raise httpx2.HTTPStatusError(
                "Access to the requested resource was refused.",
                request=request,
                response=httpx2.Response(403, request=request),
            )
        raise ManagedMcpError("mcp_tool_unavailable")

    return guarded


def _client_factory(credential_headers: dict[str, str]):
    def factory(
        headers: dict[str, str] | None = None,
        timeout: httpx2.Timeout | None = None,
        auth: httpx2.Auth | None = None,
        follow_redirects: bool = False,
    ) -> httpx2.AsyncClient:
        return _mcp_http_client_factory(
            headers={**(headers or {}), **credential_headers},
            timeout=timeout,
            auth=auth,
            follow_redirects=follow_redirects,
        )

    return factory


async def connect(
    bindings: Sequence[McpBinding],
    credentials: Sequence[McpCredentialBinding],
    *,
    knowledge_flow_url: str | None = None,
    provider: OutboundCredentialProvider | None = None,
    document_context: Callable[[], str] | None = None,
    control_plane_url: str | None = None,
) -> list[BaseTool]:
    tools: list[BaseTool] = []
    for binding in bindings:
        oauth = (
            isinstance(binding, McpConnectionBinding)
            and binding.configuration.authentication.kind == "oauth"
        )
        first_tool = len(tools)
        try:
            trusted = trusted_destination(binding, knowledge_flow_url)
            headers = (
                credential_headers(binding, credentials)
                if isinstance(binding, McpConnectionBinding)
                else {}
            )
            url = (
                binding.configuration.url
                if isinstance(binding, McpConnectionBinding)
                else binding.url
            )
            auth = None
            if (
                isinstance(binding, McpConnectionBinding)
                and binding.configuration.authentication.kind == "oauth"
            ):
                auth = MCPOAuthHTTPAuth(binding, provider, control_plane_url)
            if trusted:
                if (
                    not isinstance(provider, DelegatedCredentialProvider)
                    or document_context is None
                ):
                    raise ManagedMcpError("mcp_delegated_context_required")
                grant = await provider.credentials()
                url = grant_query_url(url, grant.parameters)
                auth = MCPHTTPAuth(
                    provider, document_context=document_context, destination=url
                )
            client = Client(
                StreamableHttpTransport(
                    url, auth=auth, httpx_client_factory=_client_factory(headers)
                ),
                init_timeout=5,
                timeout=30,
                cache=False,
            )
            async with asyncio.timeout(20), client:
                remote = {}
                cursors: set[str] = set()
                cursor = None
                total_bytes = 0
                for _ in range(16):
                    page = await client.list_tools_mcp(
                        cursor=cursor, cache_mode="bypass"
                    )
                    total_bytes += len(page.model_dump_json().encode())
                    if total_bytes > 1024 * 1024:
                        raise ManagedMcpError("mcp_inventory_limit")
                    for tool in page.tools:
                        if tool.name in remote or len(remote) >= 256:
                            raise ManagedMcpError("mcp_inventory_limit")
                        remote[tool.name] = tool
                    cursor = page.next_cursor
                    if cursor is None:
                        break
                    if cursor in cursors:
                        raise ManagedMcpError("mcp_invalid_pagination")
                    cursors.add(cursor)
                else:
                    raise ManagedMcpError("mcp_inventory_limit")
                # External tools require their reviewed contracts. Internal tools
                # belong to the trusted Fred service and need no publication.
                contracts = (
                    binding.tools
                    if isinstance(binding, McpConnectionBinding)
                    else tuple(_contract(tool) for tool in remote.values())
                )
                if not contracts:
                    raise ManagedMcpError("mcp_inventory_empty")
                for contract in contracts:
                    candidate = remote.get(contract.name)
                    if oauth and candidate is None:
                        # Publication is the ceiling; the person's upstream account
                        # may expose only a subset, never additional tools.
                        continue
                    if candidate is None or _contract(candidate) != contract:
                        raise ManagedMcpError("mcp_published_tool_changed")
                    tool = await as_langchain_tool(candidate, client)
                    if not isinstance(tool, StructuredTool) or tool.coroutine is None:
                        raise ManagedMcpError("mcp_adapter_incompatible")
                    suffix = hashlib.sha256(contract.name.encode()).hexdigest()[:16]
                    tool = tool.model_copy(
                        update={
                            "name": f"mcp_{binding.connection_id.hex}_{suffix}"
                            if isinstance(binding, McpConnectionBinding)
                            else contract.name,
                            # Preserve the exact business name even without a remote
                            # description; the opaque execution identity stays stable.
                            "description": f"MCP tool: {contract.name}."
                            + (
                                f"\n{contract.description}"
                                if contract.description
                                else ""
                            ),
                            "coroutine": _guard_call(
                                tool.coroutine,
                                auth.secrets
                                if isinstance(auth, MCPOAuthHTTPAuth)
                                else tuple(
                                    value.removeprefix("Bearer ")
                                    for value in headers.values()
                                ),
                                trusted_tool=contract.name if trusted else None,
                                preserve_tool_errors=isinstance(
                                    binding, McpConnectionBinding
                                ),
                                binding=binding
                                if isinstance(binding, McpConnectionBinding)
                                else None,
                                tool_name=contract.name,
                            ),
                            "metadata": {
                                **(tool.metadata or {}),
                                MCP_SERVER_ID_METADATA_KEY: MCP_SERVER_KNOWLEDGE_FLOW_TABULAR
                                if trusted
                                else binding.capability_id,
                                MCP_SERVICE_METADATA_KEY: FredService.KNOWLEDGE_FLOW
                                if trusted
                                else None,
                                MCP_DELEGATED_METADATA_KEY: trusted,
                                "mcp_trusted_service": "knowledge_flow_tabular"
                                if trusted
                                else None,
                                "mcp_tool_name": contract.name,
                                MCP_TOOL_DISPLAY_NAME_METADATA_KEY: (
                                    f"{binding.display_name} · {contract.name}"
                                    if isinstance(binding, McpConnectionBinding)
                                    and binding.display_name.strip()
                                    else contract.name
                                ),
                                "mcp_connection_id": str(binding.connection_id)
                                if isinstance(binding, McpConnectionBinding)
                                else None,
                            },
                        }
                    )
                    tools.append(tool)
            # Adapter tools reopen/close their client per invocation, as native MCP does.
        except Exception as exc:
            stop = unwrap_run_stop_error(exc)
            if stop is not None:
                raise stop from None
            if oauth:
                del tools[first_tool:]
                logging.getLogger(__name__).info("event=mcp_oauth outcome=unavailable")
                continue
            if isinstance(exc, ManagedMcpError):
                raise ManagedMcpError(str(exc), binding=binding) from None
            raise ManagedMcpError(
                "mcp_connection_unavailable", binding=binding
            ) from None
    return tools
