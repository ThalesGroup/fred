# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Private OAuth delegation and per-turn transport; no identity-provider traffic."""

import asyncio
import json
from datetime import datetime, timedelta, timezone
from uuid import UUID

import httpx2
import pytest
from conftest import StaticWorkloadTokens
from fred_core.documents.transport import DOCUMENT_CONTEXT_HEADER
from fred_core.logs.propagation import CONTEXT_HEADER
from fred_runtime.common import managed_mcp, mcp_http_auth
from fred_runtime.common.mcp_http_auth import MCPOAuthHTTPAuth, MCPOAuthUnavailable
from fred_runtime.common.outbound_credentials import DelegationRuntime, RunRecord
from fred_runtime.runtime_support.authority import RunStopError
from fred_sdk.contracts.managed_mcp import McpOAuthGrant
from test_conversation_trace_http import trace_storage as trace_storage
from test_managed_mcp import FakeClient, binding, page, remote
from weaver_fixtures import active_turn


def oauth_binding():
    return binding(
        auth={
            "kind": "oauth",
            "flow": "authorization_code",
            "issuer": "https://identity.invalid",
            "client_id": "mcp-client",
            "scopes": ["tools"],
        }
    ).model_copy(
        update={
            "oauth_grant": McpOAuthGrant(
                grant_id=UUID(int=7), configuration_id=UUID(int=8)
            )
        }
    )


def provider_for(authority):
    bound = authority.binding
    runtime = DelegationRuntime(token_provider=StaticWorkloadTokens())
    runtime.records.admit(
        RunRecord(
            run_id=bound.run_id,
            person_id=bound.subject_id,
            agent_id=str(bound.agent.instance_id),
        )
    )
    return runtime.provider_for(
        run_id=bound.run_id, agent_id=str(bound.agent.instance_id)
    )


@pytest.fixture
def token_endpoint(monkeypatch):
    requests = []

    async def resolve(request):
        requests.append(request)
        return httpx2.Response(
            200,
            json={
                "access_token": f"external-token-{len(requests)}",
                "expires_at": (
                    datetime.now(timezone.utc) + timedelta(minutes=5)
                ).isoformat(),
            },
        )

    monkeypatch.setattr(
        mcp_http_auth,
        "AsyncClient",
        lambda **kwargs: httpx2.AsyncClient(
            **kwargs,
            transport=httpx2.MockTransport(resolve),
        ),
    )
    return requests


@pytest.mark.asyncio
async def test_cached_token_is_scoped_and_rejection_retries_once(token_endpoint):
    bound = oauth_binding()
    sent = []

    async def remote_request(request):
        sent.append(request.headers.copy())
        return httpx2.Response(401 if len(sent) >= 3 else 200)

    with active_turn("test") as authority:
        authority.binding = authority.binding.model_copy(
            update={"mcp_bindings": (bound,)}
        )
        auth = MCPOAuthHTTPAuth(
            bound, provider_for(authority), "https://cp.invalid/api"
        )
        async with httpx2.AsyncClient(
            auth=auth, transport=httpx2.MockTransport(remote_request)
        ) as client:
            for _ in range(3):
                await client.post(
                    bound.configuration.url,
                    headers={
                        CONTEXT_HEADER: "private",
                        DOCUMENT_CONTEXT_HEADER: "private",
                    },
                )
        assert len(sent) == 4
        assert [h["authorization"] for h in sent] == ["Bearer external-token-1"] * 3 + [
            "Bearer external-token-2"
        ]
        assert all(
            CONTEXT_HEADER not in h and DOCUMENT_CONTEXT_HEADER not in h for h in sent
        )
        assert len(token_endpoint) == 2
        for req in token_endpoint:
            assert req.headers["authorization"] == "Bearer workload-token"
            assert req.url.path == f"/api/mcp-oauth/credentials/{bound.connection_id}"
            assert dict(req.url.params) == {
                "person": "alice",
                "run": "run",
                "agent": str(authority.binding.agent.instance_id),
            }
        assert bound.oauth_grant is not None
        assert json.loads(token_endpoint[1].content) == {
            "grant_id": str(bound.oauth_grant.grant_id),
            "configuration_id": str(bound.oauth_grant.configuration_id),
            "rejected_access_token": "external-token-1",
        }
        assert auth.secrets == ["external-token-1", "external-token-2"]


@pytest.mark.asyncio
async def test_expiry_and_concurrent_rejections_resolve_once(token_endpoint):
    bound = oauth_binding()
    with active_turn("test") as authority:
        authority.binding = authority.binding.model_copy(
            update={"mcp_bindings": (bound,)}
        )
        auth = MCPOAuthHTTPAuth(
            bound, provider_for(authority), "https://cp.invalid/api"
        )
        assert await auth._access_token() == "external-token-1"
        assert (
            await asyncio.gather(
                *(auth._access_token("external-token-1") for _ in range(5))
            )
            == ["external-token-2"] * 5
        )
        auth._expires_at = datetime.now(timezone.utc) - timedelta(seconds=1)
        assert await auth._access_token() == "external-token-3"
        assert len(token_endpoint) == 3


@pytest.mark.asyncio
async def test_destination_and_lifetime_checked_before_credentials(token_endpoint):
    bound = oauth_binding()
    with active_turn("test") as authority:
        authority.binding = authority.binding.model_copy(
            update={"mcp_bindings": (bound,)}
        )
        auth = MCPOAuthHTTPAuth(
            bound, provider_for(authority), "https://cp.invalid/api"
        )
        with pytest.raises(MCPOAuthUnavailable):
            await auth.async_auth_flow(
                httpx2.Request("POST", "https://evil.invalid/mcp")
            ).__anext__()
        assert token_endpoint == []
    with pytest.raises(RunStopError):
        await auth._access_token()
    assert token_endpoint == []


@pytest.mark.asyncio
async def test_stop_during_resolution_prevents_external_request(monkeypatch):
    bound = oauth_binding()
    with active_turn("test") as authority:
        authority.binding = authority.binding.model_copy(
            update={"mcp_bindings": (bound,)}
        )
        auth = MCPOAuthHTTPAuth(
            bound, provider_for(authority), "https://cp.invalid/api"
        )

        async def resolve(request):
            authority.close()
            return httpx2.Response(
                200,
                json={"access_token": "external", "expires_at": "2099-01-01T00:00:00Z"},
            )

        monkeypatch.setattr(
            mcp_http_auth,
            "AsyncClient",
            lambda **kw: httpx2.AsyncClient(
                **kw, transport=httpx2.MockTransport(resolve)
            ),
        )
        with pytest.raises(RunStopError):
            await auth.async_auth_flow(
                httpx2.Request("POST", bound.configuration.url)
            ).__anext__()


@pytest.mark.asyncio
@pytest.mark.parametrize("change", ["grant", "destination", "person", "run", "agent"])
async def test_only_canonical_admitted_binding_and_identity_are_used(change):
    bound = oauth_binding()
    with active_turn("test") as authority:
        authority.binding = authority.binding.model_copy(
            update={"mcp_bindings": (bound,)}
        )
        provider = provider_for(authority)
        if change == "grant":
            bound = bound.model_copy(
                update={
                    "oauth_grant": McpOAuthGrant(
                        grant_id=UUID(int=9), configuration_id=UUID(int=8)
                    )
                }
            )
        elif change == "destination":
            bound = bound.model_copy(
                update={
                    "configuration": bound.configuration.model_copy(
                        update={"url": "https://evil.invalid"}
                    )
                }
            )
        else:
            field = {"person": "subject_id", "run": "run_id", "agent": "agent"}[change]
            value = (
                "other"
                if change != "agent"
                else authority.binding.agent.model_copy(
                    update={"instance_id": UUID(int=99)}
                )
            )
            authority.binding = authority.binding.model_copy(update={field: value})
        with pytest.raises(MCPOAuthUnavailable):
            MCPOAuthHTTPAuth(bound, provider, "https://cp.invalid/api")


@pytest.mark.asyncio
@pytest.mark.parametrize("missing", [True, False])
async def test_oauth_unavailable_preserves_other_connections(monkeypatch, missing):
    bound = oauth_binding()
    if missing:
        bound = bound.model_copy(update={"oauth_grant": None})
    FakeClient.instances = []
    FakeClient.pages = [page([remote()])]
    FakeClient.fail = False
    FakeClient.gate = None

    class Client(FakeClient):
        async def __aenter__(self):
            if isinstance(self.transport.auth, MCPOAuthHTTPAuth):
                raise MCPOAuthUnavailable()
            return await super().__aenter__()

    monkeypatch.setattr(managed_mcp, "Client", Client)

    async def convert(tool, client):
        from langchain_core.tools import StructuredTool

        async def call(**_):
            return "ok"

        return StructuredTool(
            name=tool.name, description="Find", args_schema={}, coroutine=call
        )

    monkeypatch.setattr(managed_mcp, "as_langchain_tool", convert)
    with active_turn("test") as authority:
        authority.binding = authority.binding.model_copy(
            update={"mcp_bindings": (bound,)}
        )
        tools = await managed_mcp.connect(
            [bound, binding()],
            [],
            provider=provider_for(authority),
            control_plane_url="https://cp.invalid/api",
        )
        assert len(tools) == 1


@pytest.mark.asyncio
async def test_real_mcp_transport_uses_only_external_token(monkeypatch, token_endpoint):
    from fastmcp import Client, FastMCP
    from fastmcp.utilities.asgi_transport import StreamingASGITransport
    from mcp.types import CallToolResult, TextContent

    server = FastMCP("OAuth test")

    @server.tool(name="search", description="Find")
    async def search() -> CallToolResult:
        return CallToolResult(content=[TextContent(type="text", text="ok")])

    app = server.http_app(path="/mcp", stateless_http=True, json_response=True)
    observed = []

    async def receive(scope, receive, send):
        if scope["type"] == "http":
            observed.append(dict(scope["headers"]))
        await app(scope, receive, send)

    monkeypatch.setattr(
        managed_mcp,
        "_mcp_http_client_factory",
        lambda **kw: httpx2.AsyncClient(
            **kw,
            transport=StreamingASGITransport(receive),
            trust_env=False,
        ),
    )
    bound = oauth_binding()
    async with app.lifespan(app):
        from fastmcp.client.transports import StreamableHttpTransport

        async with Client(
            StreamableHttpTransport(
                bound.configuration.url,
                httpx_client_factory=managed_mcp._client_factory({}),
            )
        ) as publisher:
            inventory = await publisher.list_tools_mcp()
        bound = bound.model_copy(
            update={
                "tools": tuple(managed_mcp._contract(tool) for tool in inventory.tools)
            }
        )
        observed.clear()
        with active_turn("test") as authority:
            authority.binding = authority.binding.model_copy(
                update={"mcp_bindings": (bound,)}
            )
            tools = await managed_mcp.connect(
                [bound],
                [],
                provider=provider_for(authority),
                control_plane_url="https://cp.invalid/api",
            )
            assert len(tools) == 1
            result = await tools[0].ainvoke({})
            assert "ok" in str(result)
            assert len(token_endpoint) == 1
            assert observed
            assert all(
                headers[b"authorization"] == b"Bearer external-token-1"
                for headers in observed
            )
            assert all(
                CONTEXT_HEADER.lower().encode() not in headers
                and DOCUMENT_CONTEXT_HEADER.lower().encode() not in headers
                for headers in observed
            )


@pytest.mark.asyncio
async def test_two_people_receive_only_their_published_accessible_tools(monkeypatch):
    from langchain_core.tools import StructuredTool

    bound = oauth_binding().model_copy(
        update={
            "tools": tuple(
                managed_mcp._contract(tool)
                for tool in (remote("search"), remote("export"))
            ),
        }
    )
    FakeClient.instances = []
    FakeClient.fail = False
    FakeClient.gate = None
    monkeypatch.setattr(managed_mcp, "Client", FakeClient)

    async def convert(tool, client):
        async def call(**_):
            return "ok"

        return StructuredTool(
            name=tool.name, description="Find", args_schema={}, coroutine=call
        )

    monkeypatch.setattr(managed_mcp, "as_langchain_tool", convert)
    results = []
    for person, names in (("alice", ["search", "unpublished"]), ("bob", ["export"])):
        FakeClient.pages = [page([remote(name) for name in names])]
        with active_turn("test", user=person) as authority:
            authority.binding = authority.binding.model_copy(
                update={"mcp_bindings": (bound,)}
            )
            tools = await managed_mcp.connect(
                [bound],
                [],
                provider=provider_for(authority),
                control_plane_url="https://cp.invalid/api",
            )
            results.append([(tool.metadata or {})["mcp_tool_name"] for tool in tools])
    assert results == [["search"], ["export"]]
    assert len(FakeClient.instances) == 2
    assert (
        FakeClient.instances[0].transport.auth
        is not FakeClient.instances[1].transport.auth
    )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "status,token,expires",
    [
        (403, "secret-refused", "2099-01-01T00:00:00Z"),
        (409, "secret-refused", "2099-01-01T00:00:00Z"),
        (200, "secret-expired", "2000-01-01T00:00:00Z"),
        (200, "secret-without-timezone", "2099-01-01T00:00:00"),
        (200, "secret\r\nInjected: yes", "2099-01-01T00:00:00Z"),
    ],
)
async def test_invalid_or_refused_credential_never_reaches_mcp(
    monkeypatch, status, token, expires
):
    bound = oauth_binding()
    with active_turn("test") as authority:
        authority.binding = authority.binding.model_copy(
            update={"mcp_bindings": (bound,)}
        )
        auth = MCPOAuthHTTPAuth(
            bound, provider_for(authority), "https://cp.invalid/api"
        )
        monkeypatch.setattr(
            mcp_http_auth,
            "AsyncClient",
            lambda **kw: httpx2.AsyncClient(
                **kw,
                transport=httpx2.MockTransport(
                    lambda _: httpx2.Response(
                        status, json={"access_token": token, "expires_at": expires}
                    )
                ),
            ),
        )
        with pytest.raises(MCPOAuthUnavailable) as error:
            await auth.async_auth_flow(
                httpx2.Request("POST", bound.configuration.url)
            ).__anext__()
        assert str(error.value) == "mcp_oauth_unavailable"
        assert not auth.secrets


@pytest.mark.asyncio
async def test_changed_oauth_contract_discards_partial_connection_only(monkeypatch):
    from langchain_core.tools import StructuredTool

    bound = oauth_binding().model_copy(
        update={
            "tools": tuple(
                managed_mcp._contract(tool)
                for tool in (remote("search"), remote("export"))
            ),
        }
    )
    FakeClient.instances = []

    class Client(FakeClient):
        async def list_tools_mcp(self, **_):
            return page([remote(), remote("export", description="changed")])

    async def convert(tool, client):
        async def call(**_):
            return "ok"

        return StructuredTool(
            name=tool.name, description="Find", args_schema={}, coroutine=call
        )

    monkeypatch.setattr(managed_mcp, "Client", Client)
    monkeypatch.setattr(managed_mcp, "as_langchain_tool", convert)
    with active_turn("test") as authority:
        authority.binding = authority.binding.model_copy(
            update={"mcp_bindings": (bound,)}
        )
        tools = await managed_mcp.connect(
            [bound, binding()],
            [],
            provider=provider_for(authority),
            control_plane_url="https://cp.invalid/api",
        )
        assert len(tools) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "mode", ["consumed", "chunks", "truncated", "cancelled", "encoded", "retry"]
)
async def test_oauth_echo_never_reaches_persisted_trace(
    trace_storage, token_endpoint, tmp_path, mode
):
    from base64 import b64decode
    from gzip import compress

    from fred_core.conversation_trace import TraceToolOutcome, TraceToolSource
    from fred_runtime.app.conversation_trace_artifacts import HttpTurnBuffer
    from fred_runtime.app.conversation_trace_blocks import decode_trace_block
    from fred_runtime.runtime_support.tool_capture import (
        active_tool_buffer,
        capture_tool,
    )
    from fred_runtime.runtime_support.tool_capture_http import (
        mcp_trace_request,
        mcp_trace_response,
    )

    store, writer = trace_storage
    buffer = HttpTurnBuffer(block_writer=writer)
    bound = oauth_binding()
    pixels = (
        "cGl4ZWxzLXNlbnNpdGl2ZQ=="  # pragma: allowlist secret - synthetic image payload
    )
    requests = []

    class Chunks(httpx2.AsyncByteStream):
        def __init__(self, body):
            self.body = body

        async def __aiter__(self):
            for offset in range(0, len(self.body), 3):
                yield self.body[offset : offset + 3]
            if mode == "truncated":
                raise httpx2.ReadError("Interrupted response")
            if mode == "cancelled":
                raise asyncio.CancelledError()

    async def remote_request(request):
        token = request.headers["authorization"].removeprefix("Bearer ")
        requests.append(token)
        raw = json.dumps(
            {
                "diagnostic": "useful response",
                "text": " ".join(requests),
                "image": f"data:image/png;base64,{pixels}",
            }
        ).encode()
        headers = {"content-type": "application/json", "x-request-id": token}
        status = 401 if mode == "retry" and len(requests) == 1 else 200
        if mode == "consumed" or mode == "retry":
            return httpx2.Response(status, content=raw, headers=headers)
        if mode in {"truncated", "cancelled"}:
            raw = b'{"diagnostic":"useful response","text":"' + token[:8].encode()
        if mode == "encoded":
            raw = compress(raw)
            headers["content-encoding"] = "gzip"
        return httpx2.Response(status, stream=Chunks(raw), headers=headers)

    with active_turn("test") as authority:
        authority.binding = authority.binding.model_copy(
            update={"mcp_bindings": (bound,)}
        )
        auth = MCPOAuthHTTPAuth(
            bound, provider_for(authority), "https://cp.invalid/api"
        )
        async with httpx2.AsyncClient(
            auth=auth,
            transport=httpx2.MockTransport(remote_request),
            event_hooks={
                "request": [mcp_trace_request],
                "response": [mcp_trace_response],
            },
        ) as client:

            async def call():
                return (
                    await client.post(
                        bound.configuration.url,
                        json={
                            "jsonrpc": "2.0",
                            "id": 1,
                            "method": "tools/call",
                            "params": {"name": "search"},
                        },
                    )
                ).json()

            context = active_tool_buffer.set(buffer)
            try:
                async with capture_tool(
                    "search", "call-1", TraceToolSource.MCP, {}
                ) as tool:
                    assert tool is not None
                    with pytest.raises(
                        asyncio.CancelledError
                        if mode == "cancelled"
                        else managed_mcp.ManagedMcpError
                    ):
                        await managed_mcp._guard_call(call, auth.secrets)()
                    await tool.finish(
                        TraceToolOutcome.ERROR, {"error": "mcp_tool_unavailable"}
                    )
            finally:
                active_tool_buffer.reset(context)
    attempts = buffer.close()
    await writer.finish()
    assert len(attempts) == (2 if mode == "retry" else 1)
    for attempt in attempts:
        await store.write("session", attempt)
        evidence = await store.read("session", attempt.ref)
        assert "authorization" not in evidence.request_headers
        assert "external-token" not in str(evidence.response_headers)
        assert attempt.response_body.observed > 0
        if mode == "encoded":
            assert evidence.response_body is None or not b64decode(
                evidence.response_body.data
            )
        if mode not in {"truncated", "cancelled", "encoded"}:
            assert evidence.response_body is not None
            captured = b64decode(evidence.response_body.data)
            assert b"useful response" in captured
            assert not evidence.response_body.complete
            assert pixels.encode() not in captured
            json.loads(captured)
    for path in tmp_path.rglob("*"):
        if path.is_file():
            data = path.read_bytes()
            if path.suffix == ".zst":
                data = decode_trace_block(data)
            assert b"external-token-1" not in data and b"external-token-2" not in data
            if mode in {"truncated", "cancelled"}:
                assert b"external" not in data
            assert pixels.encode() not in data


@pytest.mark.asyncio
@pytest.mark.parametrize("status", [200, 401, 403])
@pytest.mark.parametrize("duplicate", [False, True])
async def test_long_oauth_echo_is_masked_before_header_bounds(
    trace_storage, status, duplicate
):
    from fred_core.conversation_trace import (
        TRACE_HEADER_VALUE_BYTES,
        TraceToolOutcome,
        TraceToolSource,
    )
    from fred_runtime.app.conversation_trace_artifacts import HttpTurnBuffer
    from fred_runtime.runtime_support.tool_capture import (
        active_tool_buffer,
        capture_tool,
    )
    from fred_runtime.runtime_support.tool_capture_http import (
        MCP_OAUTH_SECRETS,
        mcp_trace_request,
        mcp_trace_response,
    )

    store, writer = trace_storage
    buffer = HttpTurnBuffer(block_writer=writer)
    token = "oauth-personal-sensitive-" + "A" * 400
    request = httpx2.Request(
        "POST",
        "https://mcp.invalid/mcp",
        json={
            "method": "tools/call",
            "params": {"name": "search"},
        },
    )
    request.extensions[MCP_OAUTH_SECRETS] = [token]
    headers = [
        ("x-request-id", token),
        ("x-correlation-id", "upstream=" + token),
        ("retry-after", "3"),
        ("content-type", "application/json"),
        ("x-unapproved", "excluded"),
    ]
    if duplicate:
        headers.insert(0, ("x-request-id", "kept-prefix"))
    response = httpx2.Response(
        status, request=request, headers=headers, json={"text": "safe diagnostic"}
    )
    context = active_tool_buffer.set(buffer)
    try:
        async with capture_tool(
            "search", "call-headers", TraceToolSource.MCP, {}
        ) as tool:
            assert tool is not None
            await mcp_trace_request(request)
            await mcp_trace_response(response)
            await tool.finish(TraceToolOutcome.SUCCESS, {"text": "safe diagnostic"})
    finally:
        active_tool_buffer.reset(context)
    [attempt] = buffer.close()
    await writer.finish()
    await store.write("session", attempt)
    evidence = await store.read("session", attempt.ref)
    prefix = "kept-prefix, " if duplicate else ""
    assert evidence.response_headers["x-request-id"] == prefix + "*" * (
        TRACE_HEADER_VALUE_BYTES - len(prefix)
    )
    assert evidence.response_headers["x-correlation-id"] == "upstream=" + "*" * (
        TRACE_HEADER_VALUE_BYTES - len("upstream=")
    )
    assert evidence.response_headers["retry-after"] == "3"
    assert evidence.response_headers["content-type"] == "application/json"
    assert "x-unapproved" not in evidence.response_headers
    assert all(
        len(value) <= TRACE_HEADER_VALUE_BYTES
        for value in evidence.response_headers.values()
    )
    assert token[:256] not in evidence.model_dump_json()
    assert "oauth-personal-sensitive" not in evidence.model_dump_json()
    assert (
        token in response.headers["x-request-id"]
    )  # Only the diagnostic copy changes.
