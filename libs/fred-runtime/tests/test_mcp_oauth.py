# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

import asyncio
import json
import time
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import httpx2
import jwt
import pytest
import pytest_asyncio
from cryptography.fernet import Fernet
from cryptography.hazmat.primitives.asymmetric import rsa
from fred_runtime.app.mcp_oauth_api import _new_oauth_client
from fred_runtime.common.mcp_http_auth import MCPOAuthHTTPAuth
from fred_runtime.common.mcp_oauth import (
    MCPOAuthService,
    MCPOAuthSettings,
    OAuthConnectionRequired,
)
from fred_runtime.common.mcp_oauth_protocol import (
    ID_JAG_PROFILE,
    ID_JAG_TYPE,
    JWT_BEARER,
    TOKEN_EXCHANGE,
    MCPOAuthProtocol,
    OAuthDenied,
    OAuthInvalidGrant,
    OAuthUnavailable,
)
from fred_runtime.common.mcp_oauth_store import MCPOAuthStore, records
from fred_runtime.common.outbound_credentials import static_person_provider
from fred_sdk.contracts.models import MCPServerConfiguration
from jwt.algorithms import RSAAlgorithm
from sqlalchemy.ext.asyncio import create_async_engine

GATEWAY = "https://gateway.example"
ISSUER = "https://auth.example"
WORKFORCE = "https://enterprise.example"
GATEWAY_SECRET_VAR = "TEST_GATEWAY_SECRET"  # pragma: allowlist secret
WORKFORCE_SECRET_VAR = "TEST_ENTERPRISE_SECRET"  # pragma: allowlist secret


@pytest.mark.parametrize(
    ("issuer", "token_endpoint"),
    [
        (ISSUER, "http://localhost:8445/token"),
        ("http://localhost:8445/", "http://localhost:8446/token"),
    ],
)
@pytest.mark.asyncio
async def test_loopback_token_endpoint_requires_its_pinned_issuer(
    issuer: str, token_endpoint: str
) -> None:
    def metadata(_: httpx2.Request) -> httpx2.Response:
        return httpx2.Response(
            200, json={"issuer": issuer, "token_endpoint": token_endpoint}
        )

    async with _new_oauth_client(httpx2.MockTransport(metadata)) as client:
        protocol = MCPOAuthProtocol(client, allow_loopback_http=True)
        with pytest.raises(OAuthUnavailable):
            await protocol.issuer(issuer)


def _server(server_id: str, flow: str) -> MCPServerConfiguration:
    return MCPServerConfiguration.model_validate(
        {
            "id": server_id,
            "name": server_id,
            "url": f"{GATEWAY}/{server_id}/mcp",
            "transport": "streamable_http",
            "auth_mode": "oauth",
            "settings": {
                "oauth": {
                    "flow": flow,
                    "issuer": ISSUER,
                    "client_id": "fred-mcp",
                    **(
                        {"client_secret_env": GATEWAY_SECRET_VAR}
                        if flow == "id_jag"
                        else {}
                    ),
                }
            },
        }
    )


class OAuthEndpoints:
    def __init__(self) -> None:
        self.nonce: str | None = None
        self.refreshes = 0
        self.refresh_error: str | None = None
        self.issuer_scopes: list[str] | None = ["read", "write", "offline_access"]
        self.resource_scopes = ["read"]
        self.exchanges: list[tuple[str, str]] = []
        self.signing_key = rsa.generate_private_key(
            public_exponent=65537, key_size=2048
        )

    async def __call__(self, request: httpx2.Request) -> httpx2.Response:
        assert "cookie" not in request.headers
        path = request.url.path
        host = request.url.host
        if path.startswith("/.well-known/oauth-protected-resource/"):
            return httpx2.Response(
                200,
                json={
                    "resource": GATEWAY
                    + path.removeprefix("/.well-known/oauth-protected-resource"),
                    "authorization_servers": [ISSUER + "/"],
                    "scopes_supported": self.resource_scopes,
                },
            )
        if path.endswith("/mcp"):
            assert request.method == "POST"
            assert json.loads(request.content)["method"] == "initialize"
            metadata = f"{GATEWAY}/.well-known/oauth-protected-resource{path}"
            return httpx2.Response(
                401,
                headers={"WWW-Authenticate": f'Bearer resource_metadata="{metadata}"'},
            )
        if path == "/.well-known/oauth-authorization-server":
            issuer = WORKFORCE if host == "enterprise.example" else ISSUER
            return httpx2.Response(
                200,
                json={
                    "issuer": issuer,
                    "authorization_endpoint": issuer + "/authorize",
                    "token_endpoint": issuer + "/token",
                    "jwks_uri": issuer + "/jwks",
                    "code_challenge_methods_supported": ["S256"],
                    "authorization_grant_profiles_supported": [ID_JAG_PROFILE],
                    **(
                        {"scopes_supported": self.issuer_scopes}
                        if self.issuer_scopes is not None
                        else {}
                    ),
                },
            )
        if path == "/jwks":
            pub = json.loads(RSAAlgorithm.to_jwk(self.signing_key.public_key()))
            pub["kid"] = "test-key"
            return httpx2.Response(200, json={"keys": [pub]})
        assert path == "/token"
        fields = {
            name: values[0]
            for name, values in parse_qs(request.content.decode()).items()
        }
        grant = fields["grant_type"]
        if grant == "authorization_code":
            assert fields["code_verifier"]
            if host == "enterprise.example":
                assert request.headers["authorization"].startswith("Basic ")
                now = time.time()
                assertion = jwt.encode(
                    {
                        "sub": fields["code"],
                        "aud": "fred-sso",
                        "iss": WORKFORCE,
                        "exp": now + 600,
                        "iat": now,
                        "nonce": self.nonce,
                    },
                    self.signing_key,
                    algorithm="RS256",
                    headers={"kid": "test-key"},
                )
                return _token(
                    "workforce-login",
                    id_token=assertion,
                    refresh_token="workforce-refresh",
                )
            assert fields["resource"] == GATEWAY + "/tickets/mcp"
            return _token(fields["code"], refresh_token="interact-refresh")
        if grant == "refresh_token":
            if host == "enterprise.example":
                assert fields["refresh_token"] == "workforce-refresh"
                return _token("workforce-renewed")
            assert fields["resource"] == GATEWAY + "/tickets/mcp"
            self.refreshes += 1
            if self.refresh_error:
                return httpx2.Response(
                    401 if self.refresh_error == "invalid_client" else 400,
                    json={"error": self.refresh_error},
                )
            await asyncio.sleep(0.05)
            return _token("alice-renewed")
        if grant == TOKEN_EXCHANGE:
            assert fields["audience"] == ISSUER
            assert fields["requested_token_type"] == ID_JAG_TYPE
            assert request.headers["authorization"].startswith("Basic ")
            identity = jwt.decode(
                fields["subject_token"], options={"verify_signature": False}
            )
            resource = fields["resource"]
            self.exchanges.append((identity["sub"], resource))
            return _token(
                f"{identity['sub']}:{resource}",
                issued_token_type=ID_JAG_TYPE,
                token_type="N_A",
            )
        assert grant == JWT_BEARER
        assert request.headers["authorization"].startswith("Basic ")
        return _token(fields["assertion"])


def _token(value: str, **fields: str) -> httpx2.Response:
    return httpx2.Response(
        200,
        headers={"Set-Cookie": "mcp-test-session=fixture; Path=/; Secure"},
        json={
            "access_token": value,
            "token_type": "Bearer",
            "expires_in": 600,
            **fields,
        },
    )


@pytest_asyncio.fixture
async def oauth_pods(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv(WORKFORCE_SECRET_VAR, "test-client")
    monkeypatch.setenv(GATEWAY_SECRET_VAR, "gateway-test-client")
    settings = MCPOAuthSettings.model_validate(
        {
            "public_runtime_url": "https://fred.example/runtime",
            "encryption_key_env": "TEST_ENCRYPTION_KEY",
            "enterprise": {
                "issuer": WORKFORCE,
                "client_id": "fred-sso",
                "client_secret_env": WORKFORCE_SECRET_VAR,
            },
        }
    )
    cipher = Fernet(Fernet.generate_key())
    url = f"sqlite+aiosqlite:///{tmp_path / 'oauth.db'}"
    engine_a, engine_b = create_async_engine(url), create_async_engine(url)
    async with engine_a.begin() as conn:
        await conn.run_sync(records.metadata.create_all)
    servers = [
        _server("tickets", "authorization_code"),
        _server("docs", "id_jag"),
        _server("files", "id_jag"),
    ]
    endpoints = OAuthEndpoints()
    async with _new_oauth_client(httpx2.MockTransport(endpoints)) as client:
        pods = [
            MCPOAuthService(
                settings,
                servers,
                MCPOAuthStore(engine, cipher),
                client,
                uid_claim="sub",
                generic_oidc=False,
            )
            for engine in (engine_a, engine_b)
        ]
        yield pods[0], pods[1], endpoints
    await engine_a.dispose()
    await engine_b.dispose()


@pytest.mark.asyncio
async def test_interactive_callback_and_refresh_cross_replicas(oauth_pods):
    first, second, endpoints = oauth_pods
    tickets = first.servers["tickets"]
    redirect, state, browser = await first.start("alice", WORKFORCE, tickets, "/chat")
    query = parse_qs(urlsplit(redirect).query)
    assert query["resource"] == [tickets.url]
    assert query["scope"] == ["read offline_access"]
    assert query["prompt"] == ["consent"]
    with pytest.raises(OAuthDenied):
        await second.finish(state, "different-browser", "alice", None)
    assert (
        await second.finish(state, browser, "alice", None)
        == "https://fred.example/chat"
    )
    with pytest.raises(OAuthDenied):
        await first.finish(state, browser, "alice", None)
    with pytest.raises(OAuthConnectionRequired):
        await first.token("bob", tickets)
    assert await first.token("alice", tickets) == "alice"
    assert await asyncio.gather(
        first.token("alice", tickets, rejected="alice"),
        second.token("alice", tickets, rejected="alice"),
    ) == ["alice-renewed", "alice-renewed"]
    assert endpoints.refreshes == 1

    redirect, state, browser = await first.start("alice", WORKFORCE, tickets, "/chat")
    await second.disconnect("alice", tickets)
    with pytest.raises(OAuthDenied):
        await first.finish(state, browser, "alice", None)
    with pytest.raises(OAuthConnectionRequired):
        await second.token("alice", tickets)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("server_id", "issuer", "expected_token"),
    [("tickets", None, "alice"), ("docs", WORKFORCE, f"alice:{GATEWAY}/docs/mcp")],
)
async def test_key_change_offers_reauthorization(
    oauth_pods, tmp_path: Path, server_id: str, issuer: str | None, expected_token: str
):
    original, _, endpoints = oauth_pods
    server = original.servers[server_id]

    async def authorize(pod: MCPOAuthService) -> None:
        redirect, state, browser = await pod.start("alice", WORKFORCE, server, "/chat")
        endpoints.nonce = parse_qs(urlsplit(redirect).query).get("nonce", [None])[0]
        await pod.finish(state, browser, "alice", issuer)

    await authorize(original)
    assert await original.token("alice", server) == expected_token
    _, pending_state, pending_browser = await original.start(
        "alice", WORKFORCE, server, "/chat"
    )

    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'oauth.db'}")
    rotated = MCPOAuthService(
        original.settings,
        [server],
        MCPOAuthStore(engine, Fernet(Fernet.generate_key())),
        original.protocol.client,
        uid_claim=original.uid_claim,
        generic_oidc=original.generic_oidc,
    )
    try:
        assert not await rotated.connected("alice", server)
        with pytest.raises(OAuthConnectionRequired):
            await rotated.token("alice", server)
        with pytest.raises(OAuthDenied, match="The OAuth callback expired"):
            await rotated.finish(pending_state, pending_browser, "alice", issuer)
        assert await original.connected("alice", server)

        await authorize(rotated)
        assert await rotated.connected("alice", server)
        assert await rotated.token("alice", server) == expected_token
        assert not await original.connected("alice", server)
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_interactive_scope_without_issuer_advertisement(oauth_pods):
    first, _, endpoints = oauth_pods
    endpoints.issuer_scopes = None
    redirect, _, _ = await first.start(
        "alice", WORKFORCE, first.servers["tickets"], "/chat"
    )
    query = parse_qs(urlsplit(redirect).query)
    assert query["scope"] == ["read"]
    assert "prompt" not in query


@pytest.mark.asyncio
async def test_interactive_preserves_issuer_default_scopes(oauth_pods):
    first, _, endpoints = oauth_pods
    endpoints.resource_scopes = []
    redirect, _, _ = await first.start(
        "alice", WORKFORCE, first.servers["tickets"], "/chat"
    )
    query = parse_qs(urlsplit(redirect).query)
    assert "scope" not in query
    assert "prompt" not in query


@pytest.mark.asyncio
async def test_interactive_refresh_only_discards_an_invalid_grant(oauth_pods):
    first, second, endpoints = oauth_pods
    tickets = first.servers["tickets"]
    _, state, browser = await first.start("alice", WORKFORCE, tickets, "/chat")
    await second.finish(state, browser, "alice", None)

    endpoints.refresh_error = "invalid_client"
    with pytest.raises(OAuthDenied):
        await second.token("alice", tickets, rejected="alice")
    assert await first.connected("alice", tickets)

    endpoints.refresh_error = None
    assert await first.token("alice", tickets, rejected="alice") == "alice-renewed"

    endpoints.refresh_error = "invalid_grant"
    with pytest.raises(OAuthInvalidGrant):
        await second.token("alice", tickets, rejected="alice-renewed")
    assert not await first.connected("alice", tickets)


@pytest.mark.asyncio
async def test_enterprise_sso_is_personal_and_tokens_are_resource_bound(oauth_pods):
    first, second, endpoints = oauth_pods
    docs = first.servers["docs"]
    files = first.servers["files"]
    for person in ("alice", "bob"):
        redirect, state, browser = await first.start(person, WORKFORCE, docs, "/chat")
        query = parse_qs(urlsplit(redirect).query)
        assert query["scope"] == ["openid"]
        assert "prompt" not in query
        endpoints.nonce = query["nonce"][0]
        await second.finish(state, browser, person, WORKFORCE)
    assert await first.token("alice", docs) == f"alice:{docs.url}"
    assert await second.token("alice", files) == f"alice:{files.url}"
    assert await first.token("bob", docs) == f"bob:{docs.url}"
    assert endpoints.exchanges == [
        ("alice", docs.url),
        ("alice", files.url),
        ("bob", docs.url),
    ]
    assert await second.token("alice", docs) == f"alice:{docs.url}"
    await first.disconnect("alice", files)
    with pytest.raises(OAuthConnectionRequired):
        await second.token("alice", docs)
    assert await second.token("bob", docs) == f"bob:{docs.url}"


@pytest.mark.asyncio
async def test_enterprise_refresh_requires_a_valid_identity_assertion(oauth_pods):
    first, second, endpoints = oauth_pods
    docs = first.servers["docs"]
    redirect, state, browser = await first.start("alice", WORKFORCE, docs, "/chat")
    endpoints.nonce = parse_qs(urlsplit(redirect).query)["nonce"][0]
    await second.finish(state, browser, "alice", WORKFORCE)

    key = first._sso_key("alice")
    record = await first.store.get(key)
    assert record and record.payload
    grant = json.loads(record.payload)
    grant["expires_at"] = time.time() - 1
    assert await first.store.replace(key, record.revision, json.dumps(grant).encode())
    assert await second.connected("alice", docs)

    with pytest.raises(OAuthDenied, match="identity assertion"):
        await second.token("alice", docs)
    assert not await first.connected("alice", docs)


@pytest.mark.asyncio
async def test_mcp_http_only_sends_the_resource_bearer(oauth_pods):
    first, _, _ = oauth_pods
    tickets = first.servers["tickets"]
    _, state, browser = await first.start("alice", WORKFORCE, tickets, "/chat")
    await first.finish(state, browser, "alice", None)
    requests: list[str] = []

    async def mcp(request: httpx2.Request) -> httpx2.Response:
        requests.append(request.headers["Authorization"])
        return httpx2.Response(401 if len(requests) == 1 else 200)

    auth = MCPOAuthHTTPAuth(
        first, tickets, "alice", static_person_provider("fred-login")
    )
    async with httpx2.AsyncClient(
        auth=auth, transport=httpx2.MockTransport(mcp)
    ) as client:
        assert (await client.post(tickets.url or "")).status_code == 200
        with pytest.raises(OAuthConnectionRequired):
            await client.get(GATEWAY + "/files/mcp")
    assert requests == ["Bearer alice", "Bearer alice-renewed"]
