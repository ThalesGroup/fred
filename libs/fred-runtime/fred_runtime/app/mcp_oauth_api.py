# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""User authorization for external MCP servers selected by a managed agent."""

from __future__ import annotations

import asyncio
import re
from collections.abc import Mapping
from http.cookiejar import CookieJar, DefaultCookiePolicy
from typing import Annotated, Literal
from urllib.parse import urlsplit

import httpx
import httpx2
from cryptography.fernet import Fernet
from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from fastapi.responses import RedirectResponse
from fred_core.security.delegation import AssertedUser
from fred_core.security.oidc import get_current_user
from fred_core.security.structure import KeycloakUser
from fred_core.sql.schema_guard import require_tables
from fred_sdk.contracts.context import RuntimeContext
from fred_sdk.contracts.execution import RuntimeExecuteRequest
from fred_sdk.contracts.models import (
    GraphAgentDefinition,
    MCPServerConfiguration,
    ReActAgentDefinition,
)
from fred_sdk.contracts.web_research import WebResearchError
from pydantic import BaseModel, Field, ValidationError
from sqlalchemy.ext.asyncio import AsyncEngine

from fred_runtime.app.dependencies import get_pod_container
from fred_runtime.app.web_research_engine import PublicTransport
from fred_runtime.common.mcp_oauth import (
    STATE_LIFETIME,
    MCPOAuthService,
    MCPOAuthSettings,
    environment_secret,
)
from fred_runtime.common.mcp_oauth_protocol import (
    OAuthDenied,
    OAuthRegistrationRequired,
    OAuthUnavailable,
    client_metadata,
)
from fred_runtime.common.mcp_oauth_store import MCPOAuthStore, records
from fred_runtime.common.outbound_credentials import static_person_provider
from fred_runtime.runtime_context import McpConfigurationLike, get_runtime_context

_NO_STORE = {"Cache-Control": "no-store", "Referrer-Policy": "no-referrer"}


class _PublicOAuthTransport(PublicTransport):
    """Apply the existing public-address policy at TCP connect time, including on refresh."""

    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        try:
            return await super().handle_async_request(request)
        except WebResearchError:
            raise httpx.ConnectError("The OAuth issuer is not public.") from None


def _new_oauth_client(
    transport: httpx2.AsyncBaseTransport | None = None,
    *,
    allow_loopback_http: bool = False,
) -> httpx2.AsyncClient:
    # A pooled back-channel client serves multiple people and needs no cookies.
    return httpx2.AsyncClient(
        timeout=5,
        limits=httpx2.Limits(max_connections=32, max_keepalive_connections=8),
        cookies=CookieJar(policy=DefaultCookiePolicy(allowed_domains=())),
        follow_redirects=False,
        transport=transport,
        mounts={
            "http://localhost": None,
            "http://127.0.0.1": None,
            "http://[::1]": None,
        }
        if allow_loopback_http
        else None,
    )


class MCPOAuthConnection(BaseModel):
    server_id: str
    name: str
    flow: Literal["authorization_code", "id_jag"]
    connected: bool


class MCPOAuthStart(BaseModel):
    return_path: str = Field(max_length=2048)


class MCPOAuthRedirect(BaseModel):
    authorization_url: str


def _person(user: KeycloakUser | AssertedUser) -> KeycloakUser:
    if (
        not isinstance(user, KeycloakUser)
        or user.service_account
        or not user.token_issuer
    ):
        raise HTTPException(403, "MCP OAuth requires a signed-in person")
    return user


async def initialize_mcp_oauth(
    settings: MCPOAuthSettings | None,
    catalog: McpConfigurationLike | None,
    engine: AsyncEngine | None,
    *,
    security_enabled: bool,
    uid_claim: str,
    generic_oidc: bool,
) -> MCPOAuthService | None:
    """Create the OAuth service once after the pod's shared SQL pool is ready."""
    servers = [
        server
        for server in (catalog.servers if catalog else [])
        if server.enabled and server.settings.oauth
    ]
    if not servers:
        return None
    if settings is None or engine is None or not security_enabled:
        raise RuntimeError(
            "OAuth MCP entries require mcp_oauth, SQL storage and user authentication."
        )
    if settings.enterprise is None and any(
        server.settings.oauth and server.settings.oauth.flow == "id_jag"
        for server in servers
    ):
        raise RuntimeError("ID-JAG MCP entries require an enterprise OAuth client.")
    await require_tables(
        engine,
        [records.name],
        component="fred-runtime",
        migrate_command="python -m fred_runtime migrate",
        version_table="alembic_version_runtime",
    )
    store = MCPOAuthStore(
        engine, Fernet(environment_secret(settings.encryption_key_env))
    )
    client = _new_oauth_client(
        allow_loopback_http=urlsplit(settings.public_runtime_url).scheme == "http"
    )
    public_client = None
    try:
        if any(s.settings.oauth and not s.settings.oauth.issuer for s in servers):
            public_client = httpx.AsyncClient(
                timeout=5,
                transport=_PublicOAuthTransport(8),
                trust_env=False,
                cookies=CookieJar(policy=DefaultCookiePolicy(allowed_domains=())),
            )
        return MCPOAuthService(
            settings,
            servers,
            store,
            client,
            uid_claim=uid_claim,
            generic_oidc=generic_oidc,
            public_network_client=public_client,
        )
    except Exception:
        await client.aclose()
        if public_client:
            await public_client.aclose()
        raise


def build_mcp_oauth_router(
    registry: Mapping[str, ReActAgentDefinition | GraphAgentDefinition],
) -> APIRouter:
    """Expose persona-bound OAuth setup inside the managed agent's access policy."""
    router = APIRouter(prefix="/agents/mcp-oauth", tags=["MCPOAuth"])

    @router.get("/client.json", include_in_schema=False)
    @router.get("/client/{issuer_key}.json", include_in_schema=False)
    async def public_client_metadata(
        request: Request, response: Response
    ) -> dict[str, object]:
        service = get_runtime_context().config.mcp_oauth
        issuer_key = request.path_params.get("issuer_key")
        if (
            service is None
            or not service.callback_url.startswith("https://")
            or (
                issuer_key is not None and not re.fullmatch(r"[a-f0-9]{64}", issuer_key)
            )
        ):
            raise HTTPException(404, "MCP OAuth client metadata unavailable")
        document, callback = service.public_urls(issuer_key)
        response.headers["Cache-Control"] = "public, max-age=300"
        return {"client_id": document, **client_metadata(callback)}

    async def allowed(
        request: Request,
        team_id: str,
        agent_instance_id: str,
        user: KeycloakUser | AssertedUser,
        service: MCPOAuthService,
    ) -> list[MCPServerConfiguration]:
        from fred_runtime.app.agent_app import (
            _authorize_execution_or_raise,
            _resolve_agent_instance,
            _to_internal_request,
            _validate_resolved_team,
        )

        caller = _person(user)
        container = get_pod_container(request)
        call = RuntimeExecuteRequest(
            input="MCP connection settings",
            agent_instance_id=agent_instance_id,
            runtime_context=RuntimeContext(team_id=team_id),
        )
        await _authorize_execution_or_raise(call, caller, container)
        bearer = request.headers.get("Authorization", "").removeprefix("Bearer ")
        target = await _resolve_agent_instance(
            request=_to_internal_request(call),
            registry=registry,
            access_token=bearer,
            control_plane_url=get_runtime_context().config.control_plane_url,
            http_client=container.get_control_plane_http_client(),
            team_id=team_id,
            credentials=static_person_provider(bearer),
        )
        _validate_resolved_team(call, target.team_id, container)
        return [
            service.servers[ref.id]
            for ref in target.definition.default_mcp_servers
            if ref.id in service.servers
        ]

    async def selected(
        request: Request,
        team_id: str,
        agent_instance_id: str,
        user: KeycloakUser | AssertedUser,
        server_id: str,
    ) -> tuple[MCPOAuthService, MCPServerConfiguration]:
        service = get_runtime_context().config.mcp_oauth
        if service:
            for server in await allowed(
                request, team_id, agent_instance_id, user, service
            ):
                if server.id == server_id:
                    return service, server
        raise HTTPException(404, "MCP connection unavailable")

    @router.get("/connections", operation_id="list_mcp_oauth_connections")
    async def connections(
        request: Request,
        response: Response,
        team_id: str,
        agent_instance_id: str,
        user: Annotated[KeycloakUser | AssertedUser, Depends(get_current_user)],
    ) -> list[MCPOAuthConnection]:
        response.headers.update(_NO_STORE)
        service = get_runtime_context().config.mcp_oauth
        if service is None:
            return []
        servers = await allowed(request, team_id, agent_instance_id, user, service)

        async def status(server: MCPServerConfiguration) -> MCPOAuthConnection:
            oauth = server.settings.oauth
            assert oauth is not None
            return MCPOAuthConnection(
                server_id=server.id,
                name=server.name,
                flow=oauth.flow,
                connected=await service.connected(user.uid, server),
            )

        return list(await asyncio.gather(*(status(server) for server in servers)))

    @router.post("/connections/{server_id}", operation_id="start_mcp_oauth_connection")
    async def start(
        request: Request,
        response: Response,
        team_id: str,
        agent_instance_id: str,
        server_id: str,
        body: MCPOAuthStart,
        user: Annotated[KeycloakUser | AssertedUser, Depends(get_current_user)],
    ) -> MCPOAuthRedirect:
        service, server = await selected(
            request, team_id, agent_instance_id, user, server_id
        )
        try:
            async with asyncio.timeout(15):
                redirect, state, browser_secret = await service.start(
                    user.uid,
                    _person(user).token_issuer,
                    server,
                    body.return_path,
                )
        except OAuthRegistrationRequired:
            raise HTTPException(
                502, "Configure settings.oauth.issuer and client_id for this MCP server"
            ) from None
        except OAuthDenied:
            raise HTTPException(403, "MCP OAuth authorization was denied") from None
        except (OAuthUnavailable, ValidationError, TimeoutError):
            raise HTTPException(502, "MCP OAuth authorization is unavailable") from None
        response.headers.update(_NO_STORE)
        response.set_cookie(
            f"__Secure-mcp-oauth-{state}",
            browser_secret,
            max_age=STATE_LIFETIME,
            path=urlsplit(service.callback_url).path,
            secure=True,
            httponly=True,
            samesite="lax",
        )
        return MCPOAuthRedirect(authorization_url=redirect)

    @router.delete(
        "/connections/{server_id}",
        status_code=204,
        operation_id="disconnect_mcp_oauth_connection",
    )
    async def disconnect(
        request: Request,
        team_id: str,
        agent_instance_id: str,
        server_id: str,
        user: Annotated[KeycloakUser | AssertedUser, Depends(get_current_user)],
    ) -> Response:
        service, server = await selected(
            request, team_id, agent_instance_id, user, server_id
        )
        await service.disconnect(user.uid, server)
        return Response(status_code=204, headers=_NO_STORE)

    @router.get("/callback", include_in_schema=False)
    @router.get("/callback/{issuer_key}", include_in_schema=False)
    async def callback(
        request: Request,
        state: Annotated[str, Query(pattern=r"^[A-Za-z0-9_-]{43}$")],
        code: Annotated[str | None, Query(max_length=4096)] = None,
        iss: Annotated[str | None, Query(max_length=2048)] = None,
    ) -> Response:
        service = get_runtime_context().config.mcp_oauth
        cookie = f"__Secure-mcp-oauth-{state}"
        browser_secret = request.cookies.get(cookie)
        if service is None or browser_secret is None:
            return Response(
                "MCP connection expired.", status_code=400, headers=_NO_STORE
            )
        try:
            async with asyncio.timeout(15):
                destination = await service.finish(
                    state,
                    browser_secret,
                    code,
                    iss,
                    request.path_params.get("issuer_key"),
                )
            response = RedirectResponse(destination, status_code=303, headers=_NO_STORE)
        except (OAuthUnavailable, ValidationError, TimeoutError):
            response = Response(
                "MCP connection failed.", status_code=400, headers=_NO_STORE
            )
        response.delete_cookie(
            cookie,
            path=urlsplit(service.callback_url).path,
            secure=True,
            httponly=True,
            samesite="lax",
        )
        return response

    return router
