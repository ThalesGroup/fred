# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

import asyncio
import json
import time
from pathlib import Path
from types import SimpleNamespace
from urllib.parse import parse_qs, urlsplit

import httpx
import httpx2
import jwt
import pytest
import pytest_asyncio
from cryptography.fernet import Fernet
from cryptography.hazmat.primitives.asymmetric import rsa
from fred_runtime.app.mcp_oauth_api import _new_oauth_client, _PublicOAuthTransport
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
    OAuthRegistrationRequired,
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
        self.issuers = [ISSUER + "/"]
        self.metadata: dict[str, object] = {}
        self.registrations: list[dict[str, object]] = []
        self.client_ids: list[str] = []
        self.registration_response: dict[str, object] = {}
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
                    "authorization_servers": self.issuers,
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
            issuer = f"https://{host}"
            return httpx2.Response(
                200,
                json={
                    "issuer": issuer,
                    "authorization_endpoint": issuer + "/authorize",
                    "token_endpoint": issuer + "/token",
                    "jwks_uri": issuer + "/jwks",
                    "code_challenge_methods_supported": ["S256"],
                    "authorization_grant_profiles_supported": [ID_JAG_PROFILE],
                    **self.metadata,
                    **(
                        {"scopes_supported": self.issuer_scopes}
                        if self.issuer_scopes is not None
                        else {}
                    ),
                },
            )
        if path == "/register":
            assert request.method == "POST"
            body = json.loads(request.content)
            self.registrations.append(body)
            client_id = f"dynamic-{len(self.registrations)}"
            await asyncio.sleep(0.03)
            return httpx2.Response(
                201, json={**body, "client_id": client_id, **self.registration_response}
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
        if "client_id" in fields:
            self.client_ids.append(fields["client_id"])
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
@pytest.mark.parametrize("cimd", [True, False])
async def test_discovered_client_across_replicas_and_people(oauth_pods, cimd: bool):
    first, second, endpoints = oauth_pods
    server = _automatic_server(first, second)
    endpoints.issuers = [GATEWAY]
    endpoints.metadata = {
        "registration_endpoint": GATEWAY + "/register",
        "client_id_metadata_document_supported": cimd,
        "authorization_response_iss_parameter_supported": True,
        "token_endpoint_auth_methods_supported": ["none"],
    }
    client_id = first.public_urls()[0] if cimd else "dynamic-1"
    async with asyncio.timeout(10):
        attempts = await asyncio.gather(
            *(
                (first if i % 2 else second).start(
                    f"person-{i}", WORKFORCE, server, "/chat"
                )
                for i in range(12)
            )
        )
    assert len(endpoints.registrations) == (0 if cimd else 1)
    if not cimd:
        assert endpoints.registrations[0] == {
            "redirect_uris": [first.callback_url],
            "application_type": "web",
            "client_name": "Fred",
            "response_types": ["code"],
            "grant_types": ["authorization_code", "refresh_token"],
            "scope": "read offline_access",
            "token_endpoint_auth_method": "none",
        }
    for redirect, _, _ in attempts:
        assert parse_qs(urlsplit(redirect).query)["client_id"] == [client_id]
    for i, (_, state, cookie) in enumerate(attempts[:2]):
        await (first if i == 0 else second).finish(state, cookie, f"token-{i}", GATEWAY)
        assert await second.token(f"person-{i}", server) == f"token-{i}"
    assert not await first.connected("person-2", server)
    await second.token("person-0", server, rejected="token-0")
    assert endpoints.client_ids == [client_id] * 3
    assert len(endpoints.registrations) == (0 if cimd else 1)
    endpoints.refresh_error = "invalid_client"
    with pytest.raises(OAuthInvalidGrant):
        await first.token("person-0", server, rejected="alice-renewed")
    assert not await second.connected("person-0", server)
    assert await second.connected("person-1", server)
    await first.start("person-0", WORKFORCE, server, "/chat")
    assert len(endpoints.registrations) == (0 if cimd else 2)


def _automatic_server(*pods: MCPOAuthService) -> MCPServerConfiguration:
    server = MCPServerConfiguration.model_validate(
        pods[0].servers["tickets"].model_dump(exclude={"settings"})
    )
    for pod in pods:
        pod.servers[server.id] = server
    return server


@pytest.mark.asyncio
async def test_discovered_public_issuer_must_stay_bound_on_refresh(oauth_pods):
    first, second, endpoints = oauth_pods
    server = _automatic_server(first, second)
    requests = []

    def public(request: httpx.Request) -> httpx.Response:
        requests.append(request.url.path)
        assert request.url.host == "auth.example"
        if request.url.path == "/token":
            assert parse_qs(request.content.decode())["client_id"] == [
                first.public_urls()[0]
            ]
            return httpx.Response(
                200,
                json={
                    "access_token": "alice",
                    "token_type": "Bearer",
                    "refresh_token": "refresh",
                },
            )
        return httpx.Response(
            200,
            json={
                "issuer": ISSUER,
                "authorization_endpoint": ISSUER + "/authorize",
                "token_endpoint": ISSUER + "/token",
                "client_id_metadata_document_supported": True,
                "authorization_response_iss_parameter_supported": True,
                "code_challenge_methods_supported": ["S256"],
            },
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(public)) as client:
        first.protocol.public_client = second.protocol.public_client = client
        _, state, cookie = await first.start("alice", WORKFORCE, server, "/chat")
        await second.finish(state, cookie, "alice", ISSUER)
        endpoints.issuers = [GATEWAY]
        with pytest.raises(OAuthInvalidGrant):
            await first.token("alice", server, rejected="alice")
        assert requests == ["/.well-known/oauth-authorization-server", "/token"]
        assert not endpoints.client_ids
        assert not await second.connected("alice", server)


@pytest.mark.asyncio
async def test_registration_expires_independently_of_grants(oauth_pods, monkeypatch):
    first, second, endpoints = oauth_pods
    server = _automatic_server(first, second)
    endpoints.issuers = [GATEWAY]
    endpoints.metadata = {
        "registration_endpoint": GATEWAY + "/register",
        "authorization_response_iss_parameter_supported": True,
    }
    monkeypatch.setattr("fred_runtime.common.mcp_oauth_store.REGISTRATION_LIFETIME", -1)
    _, state, cookie = await first.start("alice", WORKFORCE, server, "/chat")
    await second.finish(state, cookie, "alice", GATEWAY)
    await first.start("bob", WORKFORCE, server, "/chat")
    assert len(endpoints.registrations) == 2
    assert await second.token("alice", server, rejected="alice") == "alice-renewed"
    assert endpoints.client_ids == ["dynamic-1", "dynamic-1"]


@pytest.mark.asyncio
async def test_replacement_registration_survives_old_expiry(oauth_pods, monkeypatch):
    first, second, _ = oauth_pods
    now = 100.0
    clock = SimpleNamespace(time=lambda: now)
    monkeypatch.setattr("fred_runtime.common.mcp_oauth_store.time", clock)
    monkeypatch.setattr("fred_runtime.common.mcp_oauth_store.REGISTRATION_LIFETIME", 60)
    attempts = 0

    async def register() -> str:
        nonlocal attempts, now
        attempts += 1
        now += 2
        await first.store.save_state(f"state-{attempts}", b"pending", now + 60)
        return f"client-{attempts}"

    key = "test-registration"
    assert await first.store.registration(key, register) == "client-1"
    await second.store.forget_registration(key, "client-1")
    now = 159.0
    assert await second.store.registration(key, register) == "client-2"
    assert await first.store.registration(key, register) == "client-2"
    assert attempts == 2


@pytest.mark.asyncio
async def test_cimd_without_iss_binds_callback_and_runtime(oauth_pods):
    first, second, endpoints = oauth_pods
    server = _automatic_server(first, second)
    endpoints.issuers = [GATEWAY]
    endpoints.metadata = {"client_id_metadata_document_supported": True}
    redirect, state, cookie = await first.start("alice", WORKFORCE, server, "/chat")
    query = parse_qs(urlsplit(redirect).query)
    key = query["redirect_uri"][0].removeprefix(first.callback_url + "/")
    assert len(key) == 64
    assert query["client_id"] == [first.public_urls(key)[0]]
    with pytest.raises(OAuthDenied, match="callback"):
        await second.finish(state, cookie, "alice", None)
    assert not endpoints.client_ids
    _, state, cookie = await first.start("alice", WORKFORCE, server, "/chat")
    await second.finish(state, cookie, "alice", None, key)
    other = MCPOAuthService(
        first.settings.model_copy(
            update={"public_runtime_url": "https://other.example/runtime"}
        ),
        [server],
        first.store,
        first.protocol.client,
        uid_claim="sub",
        generic_oidc=False,
    )
    assert not await other.connected("alice", server)
    with pytest.raises(OAuthConnectionRequired):
        await other.token("alice", server)
    await other.disconnect("alice", server)
    assert await first.connected("alice", server)


@pytest.mark.asyncio
async def test_automatic_discovery_rejects_private_and_ambiguous_issuers(oauth_pods):
    first, second, endpoints = oauth_pods
    server = _automatic_server(first, second)
    async with httpx.AsyncClient(transport=_PublicOAuthTransport(1)) as public:
        first.protocol.public_client = public
        for issuers in (
            [],
            [ISSUER, GATEWAY],
            ["https://127.0.0.1"],
            ["https://[broken"],
            ["http://localhost:9000"],
        ):
            endpoints.issuers = issuers
            with pytest.raises(OAuthUnavailable):
                await first.start("alice", WORKFORCE, server, "/chat")
    assert not endpoints.registrations


@pytest.mark.asyncio
async def test_auto_requires_supported_registration_and_rejects_bad_metadata(
    oauth_pods,
):
    first, second, endpoints = oauth_pods
    server = _automatic_server(first, second)
    endpoints.issuers = [GATEWAY]
    with pytest.raises(OAuthRegistrationRequired):
        await first.start("alice", WORKFORCE, server, "/chat")
    for field in ("token_endpoint", "registration_endpoint", "authorization_endpoint"):
        endpoints.metadata = {
            "registration_endpoint": GATEWAY + "/register",
            field: ISSUER + "/outside",
        }
        with pytest.raises(OAuthUnavailable):
            await first.start("alice", WORKFORCE, server, "/chat")
    assert not endpoints.registrations
    endpoints.metadata = {"registration_endpoint": GATEWAY + "/register"}
    for response in (
        {"client_id": " "},
        {"redirect_uris": [ISSUER + "/callback"]},
        {"token_endpoint_auth_method": "client_secret_basic"},
        {"scope": "other"},
    ):
        endpoints.registration_response = response
        with pytest.raises(OAuthRegistrationRequired):
            await first.start("alice", WORKFORCE, server, "/chat")
    assert not await second.connected("alice", server)


@pytest.mark.asyncio
async def test_interactive_callback_and_refresh_cross_replicas(oauth_pods):
    first, second, endpoints = oauth_pods
    endpoints.metadata = {
        "client_id_metadata_document_supported": True,
        "registration_endpoint": ISSUER + "/register",
    }
    tickets = first.servers["tickets"]
    redirect, state, browser = await first.start("alice", WORKFORCE, tickets, "/chat")
    query = parse_qs(urlsplit(redirect).query)
    assert query["resource"] == [tickets.url]
    assert query["client_id"] == ["fred-mcp"]
    assert not endpoints.registrations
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
