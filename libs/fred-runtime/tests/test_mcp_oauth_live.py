# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

import asyncio
import json
import socket
import subprocess
from collections.abc import AsyncIterator, Sequence
from http.cookiejar import DefaultCookiePolicy
from pathlib import Path
from typing import Self
from uuid import uuid4

import httpx
import httpx2
import pytest
import pytest_asyncio
import uvicorn
from conftest import StaticChatModelFactory, migrate_test_config
from cryptography.fernet import Fernet
from fastapi import FastAPI, HTTPException, Request
from fastmcp import FastMCP
from fastmcp.server.auth.providers.in_memory import InMemoryOAuthProvider
from fred_core.security.oidc import get_current_user
from fred_core.security.structure import KeycloakUser
from fred_runtime.app import agent_app
from fred_runtime.app.config import AgentPodConfig, LocalRuntimeFilesystemConfig
from fred_runtime.app.context import PodApplicationContext
from fred_runtime.common.mcp_oauth import MCPOAuthSettings
from fred_runtime.common.outbound_credentials import (
    get_delegation_runtime,
    set_delegation_runtime,
)
from fred_runtime.runtime_context import (
    get_runtime_context_or_none,
    set_runtime_context,
)
from fred_sdk.authoring import ReActAgent
from fred_sdk.resources.mcp import McpCatalog
from langchain_core.callbacks import CallbackManagerForLLMRun
from langchain_core.language_models import BaseChatModel
from langchain_core.messages import AIMessage, BaseMessage, ToolMessage
from langchain_core.outputs import ChatGeneration, ChatResult
from langchain_core.tools import BaseTool
from mcp.server.auth.settings import ClientRegistrationOptions
from mcp.shared.auth import OAuthClientInformationFull
from pydantic import AnyUrl

FRED_URL = "https://fred.example"
RUNTIME_PATH = "/pod/v1"
CONNECTIONS = f"{RUNTIME_PATH}/agents/mcp-oauth/connections"
CLIENT_ID = "fred-local-mcp"
SERVER_ID = "oauth-ping"
INSTANCE = {"team_id": "lab", "agent_instance_id": "ping-instance"}


@pytest_asyncio.fixture(params=["https", "http"])
async def local_mcp(
    request: pytest.FixtureRequest, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> AsyncIterator[tuple[str, str, InMemoryOAuthProvider]]:
    scheme = str(request.param)
    fred_url = FRED_URL if scheme == "https" else "http://localhost:5173"
    cert = key = None
    if scheme == "https":
        cert, key = tmp_path / "cert.pem", tmp_path / "key.pem"
        subprocess.run(
            [
                "openssl",
                "req",
                "-x509",
                "-newkey",
                "rsa:2048",
                "-nodes",
                "-days",
                "1",
                "-subj",
                "/CN=127.0.0.1",
                "-addext",
                "subjectAltName=IP:127.0.0.1",
                "-keyout",
                str(key),
                "-out",
                str(cert),
            ],
            check=True,
            capture_output=True,
        )
        monkeypatch.setenv("SSL_CERT_FILE", str(cert))
    else:
        # The local OAuth back channel and MCP tool request must bypass proxies.
        monkeypatch.setenv("http_proxy", "http://127.0.0.1:1")
        monkeypatch.setenv("no_proxy", "")
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        issuer = f"{scheme}://127.0.0.1:{listener.getsockname()[1]}/"
        provider = InMemoryOAuthProvider(
            base_url=issuer,
            required_scopes=["read"],
            client_registration_options=ClientRegistrationOptions(
                enabled=True,
                valid_scopes=["read", "offline_access"],
            ),
        )
        await provider.register_client(
            OAuthClientInformationFull(
                client_id=CLIENT_ID,
                redirect_uris=[
                    AnyUrl(f"{fred_url}{RUNTIME_PATH}/agents/mcp-oauth/callback")
                ],
                token_endpoint_auth_method="none",
                grant_types=["authorization_code", "refresh_token"],
                scope="read offline_access",
            )
        )
        mcp = FastMCP("Local OAuth test MCP", auth=provider)

        @mcp.tool
        def oauth_ping() -> str:
            """Check that the MCP accepted a user access token."""
            return "mcp-oauth-pong"

        server = uvicorn.Server(
            uvicorn.Config(
                mcp.http_app(path="/mcp", stateless_http=True),
                ssl_certfile=cert,
                ssl_keyfile=key,
                access_log=False,
                log_level="warning",
            )
        )
        task = asyncio.create_task(server.serve(sockets=[listener]))
        try:
            async with asyncio.timeout(5):
                while not server.started:
                    if task.done():
                        task.result()
                        raise RuntimeError(
                            "The local MCP server exited during startup."
                        )
                    await asyncio.sleep(0.01)
            yield fred_url, issuer, provider
        finally:
            server.should_exit = True
            await asyncio.wait_for(task, timeout=5)


def _control_plane(request: httpx.Request) -> httpx.Response:
    assert request.url.path == "/teams/lab/agent-instances/ping-instance/runtime"
    return httpx.Response(
        200,
        json={
            "agent_instance_id": "ping-instance",
            "template_agent_id": "ping-agent",
            "owner_scope": "team",
            "owner_team_id": "lab",
            "tuning": {
                "role": "Ping agent",
                "description": "Uses the local ping tool",
                "selected_capability_ids": [SERVER_ID],
            },
        },
    )


def _signed_in_person(request: Request) -> KeycloakUser:
    bearer = request.headers.get("Authorization")
    if bearer not in {"Bearer alice", "Bearer bob"}:
        raise HTTPException(401)
    name = bearer.removeprefix("Bearer ")
    return KeycloakUser(uid=name, username=name, roles=[], token_issuer=FRED_URL)


def _initialize_control_plane(container: PodApplicationContext) -> None:
    container._control_plane_http_client = httpx.AsyncClient(
        transport=httpx.MockTransport(_control_plane)
    )


class PingModel(BaseChatModel):
    ping_available: bool = False

    @property
    def _llm_type(self) -> str:
        return "ping-test"

    def bind_tools(self, tools: Sequence[object], **kwargs: object) -> Self:
        return self.model_copy(
            update={
                "ping_available": any(
                    isinstance(tool, BaseTool) and tool.name == "oauth_ping"
                    for tool in tools
                ),
            }
        )

    def _generate(
        self,
        messages: list[BaseMessage],
        stop: list[str] | None = None,
        run_manager: CallbackManagerForLLMRun | None = None,
        **kwargs: object,
    ) -> ChatResult:
        if isinstance(messages[-1], ToolMessage):
            message = AIMessage(content="Ping complete.")
        elif self.ping_available:
            message = AIMessage(
                content="",
                tool_calls=[{"id": "ping-call", "name": "oauth_ping", "args": {}}],
            )
        else:
            message = AIMessage(content="No authorized ping.")
        return ChatResult(generations=[ChatGeneration(message=message)])


@pytest.mark.integration
@pytest.mark.asyncio
@pytest.mark.parametrize("automatic", [True, False])
async def test_personal_mcp_oauth_round_trip(
    local_mcp: tuple[str, str, InMemoryOAuthProvider],
    automatic: bool,
    minimal_config: AgentPodConfig,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fred_url, issuer, provider = local_mcp
    settings = (
        {}
        if automatic
        else {
            "settings": {
                "oauth": {"issuer": issuer, "client_id": CLIENT_ID, "scopes": ["read"]}
            }
        }
    )
    catalog = McpCatalog.model_validate(
        {
            "servers": [
                {
                    "id": SERVER_ID,
                    "name": "OAuth Ping",
                    "url": f"{issuer}mcp",
                    "transport": "streamable_http",
                    "auth_mode": "oauth",
                    **settings,
                }
            ],
        }
    )
    config = minimal_config
    config.app.base_url = RUNTIME_PATH
    config.security.user.enabled = True
    config.storage.postgres.sqlite_path = str(tmp_path / "runtime.sqlite3")
    config.storage.object_store = LocalRuntimeFilesystemConfig(
        root=str(tmp_path / "files")
    )
    config.platform.control_plane_url = "https://control-plane.example"
    config.set_mcp_configuration(catalog)
    config.mcp_oauth = MCPOAuthSettings(
        public_runtime_url=f"{fred_url}{RUNTIME_PATH}",
        encryption_key_env="MCP_TEST_KEY",
    )
    migrate_test_config(config)
    monkeypatch.setenv("MCP_TEST_KEY", Fernet.generate_key().decode())
    monkeypatch.setattr(
        "fred_core.security.oidc.initialize_user_security", lambda _: None
    )
    monkeypatch.setattr(
        "fred_core.security.oidc.apply_security_profile", lambda _: None
    )
    monkeypatch.setattr(
        PodApplicationContext,
        "initialize_control_plane_client",
        _initialize_control_plane,
    )
    model = PingModel()
    monkeypatch.setattr(
        agent_app, "_build_chat_model_factory", lambda _: StaticChatModelFactory(model)
    )
    agent = ReActAgent(
        agent_id="ping-agent",
        role="Ping agent",
        description="Uses the local ping tool",
        system_prompt_template="Use the local ping tool when it is available.",
    )
    previous_runtime = get_runtime_context_or_none()
    previous_delegation = get_delegation_runtime()
    try:
        fred = agent_app.create_agent_app({agent.agent_id: agent}, config)
        fred.dependency_overrides[get_current_user] = _signed_in_person
        async with fred.router.lifespan_context(fred):
            await _exercise_connection(fred, fred_url, provider, automatic)
    finally:
        set_runtime_context(previous_runtime)
        set_delegation_runtime(previous_delegation)


async def _exercise_connection(
    fred: FastAPI, fred_url: str, provider: InMemoryOAuthProvider, automatic: bool
) -> None:
    alice = {"Authorization": "Bearer alice"}
    bob = {"Authorization": "Bearer bob"}
    tool_url = f"{CONNECTIONS}/{SERVER_ID}"

    async with (
        httpx2.AsyncClient(
            transport=httpx2.ASGITransport(app=fred), base_url=fred_url
        ) as first,
        httpx2.AsyncClient(
            transport=httpx2.ASGITransport(app=fred), base_url=fred_url
        ) as second,
        httpx2.AsyncClient(
            timeout=5, trust_env=fred_url.startswith("https:")
        ) as mcp_browser,
    ):
        document = await first.get(f"{RUNTIME_PATH}/agents/mcp-oauth/client.json")
        if fred_url.startswith("https:"):
            assert document.status_code == 200
            assert document.json() == {
                "client_id": str(document.request.url),
                "client_name": "Fred",
                "redirect_uris": [
                    f"{fred_url}{RUNTIME_PATH}/agents/mcp-oauth/callback"
                ],
                "token_endpoint_auth_method": "none",
                "grant_types": ["authorization_code", "refresh_token"],
                "response_types": ["code"],
            }
        else:
            assert document.status_code == 404
        initial = await first.get(CONNECTIONS, params=INSTANCE, headers=alice)
        assert initial.status_code == 200
        assert initial.json() == [
            {
                "server_id": SERVER_ID,
                "name": "OAuth Ping",
                "flow": "authorization_code",
                "connected": False,
            }
        ]
        assert await _run_ping_turn(first, alice) is False

        start = await first.post(
            tool_url, params=INSTANCE, headers=alice, json={"return_path": "/chat"}
        )
        assert start.status_code == 200
        assert "HttpOnly" in start.headers["set-cookie"]
        assert "Secure" in start.headers["set-cookie"]
        if fred_url.startswith("http:"):
            # Emulate browser handling of Secure cookies on http://localhost.
            first.cookies.jar.set_policy(
                DefaultCookiePolicy(secure_protocols=("http",))
            )
        authorization_url = httpx2.URL(start.json()["authorization_url"])
        client_id = authorization_url.params["client_id"]
        assert (client_id != CLIENT_ID) is automatic
        assert set(provider.clients) == {CLIENT_ID, client_id}
        assert authorization_url.params["scope"].split() == ["read", "offline_access"]
        assert authorization_url.params["prompt"] == "consent"
        authorization = await mcp_browser.get(authorization_url)
        assert authorization.status_code in {302, 303}
        callback = authorization.headers["location"]
        assert (await second.get(callback)).status_code == 400
        completed = await first.get(callback)
        assert completed.status_code == 303
        assert completed.headers["location"] == f"{fred_url}/chat"
        assert (await first.get(callback)).status_code == 400

        assert (await second.get(CONNECTIONS, params=INSTANCE, headers=alice)).json()[
            0
        ]["connected"] is True
        assert (await second.get(CONNECTIONS, params=INSTANCE, headers=bob)).json()[0][
            "connected"
        ] is False
        assert await _run_ping_turn(second, bob) is False
        assert await _run_ping_turn(first, alice) is True

        # Reject the access token while leaving its refresh grant usable.
        issued = set(provider.access_tokens)
        provider.access_tokens.clear()
        assert await _run_ping_turn(second, alice) is True
        assert provider.access_tokens and issued.isdisjoint(provider.access_tokens)

        disconnect = await first.delete(tool_url, params=INSTANCE, headers=alice)
        assert disconnect.status_code == 204
        assert (await first.get(CONNECTIONS, params=INSTANCE, headers=alice)).json()[0][
            "connected"
        ] is False
        assert await _run_ping_turn(first, alice) is False


async def _run_ping_turn(client: httpx2.AsyncClient, headers: dict[str, str]) -> bool:
    async with asyncio.timeout(10):
        response = await client.post(
            f"{RUNTIME_PATH}/agents/execute/stream",
            headers=headers,
            json={
                "input": "Can you ping the MCP?",
                "agent_instance_id": INSTANCE["agent_instance_id"],
                "session_id": str(uuid4()),
                "runtime_context": {"team_id": INSTANCE["team_id"]},
            },
        )
    assert response.status_code == 200
    events = [
        json.loads(line[6:])
        for line in response.text.splitlines()
        if line.startswith("data: ")
    ]
    assert events[-1]["kind"] == "final"
    results = [event for event in events if event["kind"] == "tool_result"]
    if results:
        assert len(results) == 1
        assert "mcp-oauth-pong" in json.dumps(results[0])
    return bool(results)
