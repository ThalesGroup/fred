"""Per-request MCP HTTP credentials for FastMCP's public client transport."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncGenerator, Callable
from datetime import datetime, timezone

import httpx2
from fred_core.common.fastapi_handlers import (
    ACCOUNT_STATUS_UNAVAILABLE_CAUSE,
    DENIAL_CAUSE_HEADER,
)
from fred_core.documents.transport import DOCUMENT_CONTEXT_HEADER
from fred_core.logs.propagation import CONTEXT_HEADER, outbound_context_headers
from fred_sdk.contracts.managed_mcp import McpConnectionBinding
from httpx2 import AsyncClient

from fred_runtime.common.outbound_credentials import (
    DelegatedCredentialProvider,
    OutboundCredentialProvider,
    grant_query_url,
)
from fred_runtime.common.structures import TokenRefreshCallback, resolve_refresh_result
from fred_runtime.common.token_expiry import is_expired_httpx_response
from fred_runtime.runtime_support.authority import AuthorityLostError
from fred_runtime.runtime_support.run_scope import RunScope
from fred_runtime.runtime_support.tool_capture_http import MCP_OAUTH_SECRETS


class MCPHTTPAuth(httpx2.Auth):
    """Read the current bearer and grant before every MCP HTTP request."""

    requires_request_body = True

    def __init__(
        self,
        provider: OutboundCredentialProvider,
        *,
        refresh: TokenRefreshCallback | None = None,
        refresh_owner: object | None = None,
        document_context: Callable[[], str] | None = None,
        destination: str | None = None,
    ) -> None:
        self._provider = provider
        self._destination = httpx2.URL(destination) if destination else None
        self._document_context = document_context
        self._refresh = refresh
        self._refresh_owner = refresh_owner or self

    async def async_auth_flow(
        self, request: httpx2.Request
    ) -> AsyncGenerator[httpx2.Request, httpx2.Response]:
        # Check every request, including session operations, before obtaining credentials.
        if self._destination is not None and request.url != self._destination:
            raise AuthorityLostError() from None
        await request.aread()
        request.headers.pop(CONTEXT_HEADER, None)
        request.headers.pop(DOCUMENT_CONTEXT_HEADER, None)
        if isinstance(self._provider, DelegatedCredentialProvider):
            await self._provider.credentials()
            if self._document_context is not None:
                request.headers[DOCUMENT_CONTEXT_HEADER] = self._document_context()
            lease = await self._provider.get_token_lease()
            request.headers["Authorization"] = f"Bearer {lease.token}"
            request.headers.update(outbound_context_headers())
            response = yield request
            if response.status_code == 401:
                await response.aread()
                await response.aclose()
                replacement = await self._provider.refresh_rejected(lease)
                request.headers["Authorization"] = f"Bearer {replacement.token}"
                response = yield request
            if _authority_refused(response):
                raise AuthorityLostError() from None
            return

        credentials = await self._provider.credentials()
        if credentials.authorization:
            request.headers["Authorization"] = credentials.authorization
        else:
            request.headers.pop("Authorization", None)
        response = yield request
        if self._refresh is not None and response.status_code == 401:
            await response.aread()
            if is_expired_httpx_response(response):
                await response.aclose()
                new_token = await resolve_refresh_result(
                    self._refresh(), self._refresh_owner
                )
                if not new_token:
                    raise RuntimeError("MCP token refresh returned no token.")
                request.headers["Authorization"] = f"Bearer {new_token}"
                yield request


def _authority_refused(response: httpx2.Response) -> bool:
    return response.status_code == 401 or (
        response.status_code == 503
        and response.headers.get(DENIAL_CAUSE_HEADER)
        == ACCOUNT_STATUS_UNAVAILABLE_CAUSE
    )


class MCPOAuthUnavailable(RuntimeError):
    """One external connection needs authorization; other tools remain usable."""

    def __init__(self) -> None:
        super().__init__("mcp_oauth_unavailable")


class MCPOAuthHTTPAuth(httpx2.Auth):
    """Use only a short-lived access token for this admitted connection and turn."""

    requires_request_body = True

    def __init__(
        self,
        binding: McpConnectionBinding,
        provider: OutboundCredentialProvider | None,
        control_plane_url: str | None,
    ) -> None:
        scope = RunScope.current()
        authority = scope.turn_authority if scope else None
        if (
            scope is None
            or authority is None
            or not isinstance(provider, DelegatedCredentialProvider)
            or not control_plane_url
        ):
            raise MCPOAuthUnavailable()
        admitted = next(
            (item for item in authority.binding.mcp_bindings if item == binding), None
        )
        if (
            not isinstance(admitted, McpConnectionBinding)
            or admitted.oauth_grant is None
        ):
            raise MCPOAuthUnavailable()
        record = provider.record
        if (
            record.person_id != authority.binding.subject_id
            or provider.run_id != authority.binding.run_id
            or provider.agent_id != str(authority.binding.agent.instance_id)
        ):
            raise MCPOAuthUnavailable()
        self._authority = authority
        self._provider = provider
        self._binding = admitted
        self._endpoint = f"{control_plane_url.rstrip('/')}/mcp-oauth/credentials/{admitted.connection_id}"
        self._destination = httpx2.URL(admitted.configuration.url)
        self._token: str | None = None
        self._expires_at = datetime.min.replace(tzinfo=timezone.utc)
        self._lock = asyncio.Lock()
        # Shared with the output guard, including tokens replaced after a 401.
        self.secrets: list[str] = []

    async def _access_token(self, rejected: str | None = None) -> str:
        async with self._lock:
            self._authority.check()
            delegation = await self._provider.credentials()
            if (
                self._token is not None
                and self._token != rejected
                and self._expires_at > datetime.now(timezone.utc)
            ):
                return self._token
            grant = self._binding.oauth_grant
            if grant is None:
                raise MCPOAuthUnavailable()
            url = grant_query_url(self._endpoint, delegation.parameters)
            payload = grant.model_dump(mode="json")
            if rejected is not None:
                payload["rejected_access_token"] = rejected
            # Credential responses must never enter MCP tool-body capture.
            async with AsyncClient(
                auth=MCPHTTPAuth(self._provider, destination=url),
                timeout=httpx2.Timeout(10),
                follow_redirects=False,
            ) as client:
                self._authority.check()
                response = await client.post(url, json=payload)
            self._authority.check()
            await self._provider.credentials()
            if response.status_code != 200:
                raise MCPOAuthUnavailable()
            try:
                data = response.json()
                token = data["access_token"]
                expires = datetime.fromisoformat(
                    data["expires_at"].replace("Z", "+00:00")
                )
                if (
                    not isinstance(token, str)
                    or not 1 <= len(token) <= 16384
                    or any(ord(char) < 33 or ord(char) > 126 for char in token)
                    or expires.tzinfo is None
                    or expires <= datetime.now(timezone.utc)
                ):
                    raise ValueError()
            except (ValueError, KeyError, TypeError, AttributeError):
                raise MCPOAuthUnavailable() from None
            self._token, self._expires_at = token, expires
            if token not in self.secrets:
                self.secrets.append(token)
            return token

    async def async_auth_flow(
        self, request: httpx2.Request
    ) -> AsyncGenerator[httpx2.Request, httpx2.Response]:
        self._authority.check()
        if request.url != self._destination:
            raise MCPOAuthUnavailable()
        await request.aread()
        token = await self._access_token()
        self._authority.check()
        request.headers.pop(CONTEXT_HEADER, None)
        request.headers.pop(DOCUMENT_CONTEXT_HEADER, None)
        request.headers["Authorization"] = f"Bearer {token}"
        # Request extensions are local metadata, never HTTP headers or body.
        request.extensions[MCP_OAUTH_SECRETS] = self.secrets
        response = yield request
        if response.status_code == 401:
            await response.aread()
            await response.aclose()
            token = await self._access_token(rejected=token)
            self._authority.check()
            request.headers["Authorization"] = f"Bearer {token}"
            yield request
