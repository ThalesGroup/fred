# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Per-person MCP OAuth lifecycle for browser callbacks and agent turns."""

from __future__ import annotations

import asyncio
import hashlib
import json
import os
import secrets
import time
from collections.abc import Awaitable, Callable, Sequence
from hmac import compare_digest
from urllib.parse import urlsplit
from uuid import NAMESPACE_URL, UUID, uuid5

import httpx
import httpx2
from fred_sdk.contracts.models import ClientAuthMode, MCPServerConfiguration
from mcp.client.auth.utils import is_valid_client_metadata_url
from pydantic import BaseModel, ConfigDict, Field

from .mcp_oauth_protocol import (
    ID_JAG_PROFILE,
    ID_JAG_TYPE,
    ID_TOKEN_TYPE,
    JWT_BEARER,
    TOKEN_EXCHANGE,
    MCPOAuthProtocol,
    OAuthDenied,
    OAuthInvalidClient,
    OAuthInvalidGrant,
    OAuthMetadata,
    OAuthRegistrationRequired,
    OAuthUnavailable,
    TokenReply,
    authorization_url,
    oauth_url,
)
from .mcp_oauth_store import MCPOAuthStore, OAuthRecord

STATE_LIFETIME = 600
TOKEN_RESOLUTION_TIMEOUT = 25


class OAuthConnectionRequired(OAuthUnavailable):
    """The person needs to connect or renew their SSO session."""


class MCPOAuthEnterpriseClient(BaseModel):
    """Confidential OIDC client that owns the workforce assertion."""

    model_config = ConfigDict(extra="forbid")
    issuer: str
    client_id: str = Field(min_length=1)
    client_secret_env: str = Field(pattern=r"^[A-Za-z_][A-Za-z0-9_]*$")


class MCPOAuthSettings(BaseModel):
    """Deployment settings shared across a runtime's MCP catalog entries."""

    model_config = ConfigDict(extra="forbid")
    public_runtime_url: str
    encryption_key_env: str = Field(pattern=r"^[A-Za-z_][A-Za-z0-9_]*$")
    enterprise: MCPOAuthEnterpriseClient | None = None


class _PublicClient(BaseModel):
    issuer: str
    client_id: str
    registration_key: str | None = None


class _Pending(BaseModel):
    person: str
    server_id: str
    binding: str
    revision: str
    metadata: OAuthMetadata
    verifier: str = Field(repr=False)
    nonce: str | None = None
    return_path: str
    public_client: _PublicClient | None = None
    callback_url: str | None = None


class _Grant(BaseModel):
    access_token: str | None = Field(default=None, repr=False)
    refresh_token: str | None = Field(default=None, repr=False)
    id_token: str | None = Field(default=None, repr=False)
    expires_at: float
    sso_revision: str | None = None
    public_client: _PublicClient | None = None


def _key(*parts: str) -> str:
    return hashlib.sha256(json.dumps(parts).encode()).hexdigest()


def environment_secret(name: str) -> str:
    value = os.getenv(name)
    if not value:
        raise OAuthUnavailable("The MCP OAuth deployment credential is missing.")
    return value


def _grant(record: OAuthRecord | None) -> _Grant | None:
    return (
        _Grant.model_validate_json(record.payload)
        if record and record.payload
        else None
    )


class MCPOAuthService:
    """Resolve one OAuth access token for a verified user and catalog resource."""

    def __init__(
        self,
        settings: MCPOAuthSettings,
        servers: Sequence[MCPServerConfiguration],
        store: MCPOAuthStore,
        client: httpx2.AsyncClient,
        *,
        uid_claim: str,
        generic_oidc: bool,
        public_network_client: httpx.AsyncClient | None = None,
    ) -> None:
        self.settings = settings
        self.store = store
        self.uid_claim = uid_claim
        self.generic_oidc = generic_oidc
        self.servers = {
            entry.id: entry
            for entry in servers
            if entry.enabled and entry.auth_mode is ClientAuthMode.OAUTH
        }
        public = oauth_url(settings.public_runtime_url, allow_loopback_http=True)
        if public.query:
            raise OAuthUnavailable("The public runtime URL must be an API base URL.")
        allow_loopback_http = public.scheme == "http"
        for server in self.servers.values():
            assert server.url is not None
            oauth_url(server.url, allow_loopback_http=allow_loopback_http)
        self.protocol = MCPOAuthProtocol(
            client,
            allow_loopback_http=allow_loopback_http,
            public_client=public_network_client,
        )
        self._oauth_base = str(public).rstrip("/") + "/agents/mcp-oauth"
        self.callback_url = self._oauth_base + "/callback"
        self.frontend_origin = str(public.copy_with(path="/", query=None)).rstrip("/")
        if settings.enterprise:
            oauth_url(settings.enterprise.issuer)

    def _enterprise(self) -> MCPOAuthEnterpriseClient:
        client = self.settings.enterprise
        if client is None:
            raise OAuthUnavailable("Enterprise MCP OAuth is not configured.")
        return client

    def _sso_key(self, person: str) -> str:
        client = self._enterprise()
        return _key("sso", person, client.issuer, client.client_id)

    def public_urls(self, issuer_key: str | None = None) -> tuple[str, str]:
        suffix = f"/{issuer_key}" if issuer_key else ""
        return f"{self._oauth_base}/client{suffix}.json", self.callback_url + suffix

    def _resource_key(self, person: str, server: MCPServerConfiguration) -> str:
        oauth = server.settings.oauth
        assert server.url is not None and oauth is not None
        parts = ("resource", person, server.id, server.url, oauth.model_dump_json())
        return _key(*parts) if oauth.client_id else _key(*parts, self.callback_url)

    def return_url(self, path: str) -> str:
        """Resolve the return route on the configured Fred origin."""
        if (
            not path.startswith("/")
            or path.startswith("//")
            or "\\" in path
            or any(ord(char) <= 32 or ord(char) == 127 for char in path)
            or urlsplit(path).netloc
        ):
            raise OAuthUnavailable("The OAuth return path is invalid.")
        return self.frontend_origin + path

    async def connected(self, person: str, server: MCPServerConfiguration) -> bool:
        """Report whether a resource grant or workforce session is present."""
        oauth = server.settings.oauth
        assert oauth is not None
        key = (
            self._sso_key(person)
            if oauth.flow == "id_jag"
            else self._resource_key(person, server)
        )
        grant = _grant(await self.store.get(key))
        return grant is not None and (
            grant.expires_at > time.time() or bool(grant.refresh_token)
        )

    async def _public_client(
        self,
        metadata: OAuthMetadata,
        resource: str,
        scope: str | None,
        document_url: str,
        callback: str,
    ) -> _PublicClient:
        if (
            not metadata.authorization_endpoint
            or "S256" not in metadata.code_challenge_methods_supported
        ):
            raise OAuthUnavailable("The issuer does not advertise OAuth PKCE S256.")
        if (
            metadata.client_id_metadata_document_supported
            and is_valid_client_metadata_url(document_url)
            and (
                "token_endpoint_auth_methods_supported" not in metadata.model_fields_set
                or "none" in metadata.token_endpoint_auth_methods_supported
            )
        ):
            return _PublicClient(issuer=metadata.issuer, client_id=document_url)
        if not metadata.registration_endpoint:
            raise OAuthRegistrationRequired("The issuer requires a registered client.")
        key = _key(
            "dcr",
            metadata.issuer,
            metadata.registration_endpoint,
            resource,
            callback,
            scope or "",
        )
        client_id = await self.store.registration(
            key, lambda: self.protocol.register(metadata, callback, scope)
        )
        return _PublicClient(
            issuer=metadata.issuer, client_id=client_id, registration_key=key
        )

    async def _interactive_exchange(
        self,
        server: MCPServerConfiguration,
        metadata: OAuthMetadata,
        public_client: _PublicClient | None,
        params: dict[str, str],
    ) -> TokenReply:
        oauth = server.settings.oauth
        assert oauth is not None and server.url is not None
        params = {**params, "resource": server.url}
        if oauth.issuer and metadata.issuer != oauth.issuer:
            raise OAuthDenied("The OAuth issuer differs from the catalog.")
        if oauth.client_id:
            return await self.protocol.exchange(
                metadata, oauth.client_id, self._client_secret(server), params
            )
        if not public_client or public_client.issuer != metadata.issuer:
            raise OAuthInvalidGrant("The MCP authorization server changed.")
        try:
            return await self.protocol.exchange(
                metadata, public_client.client_id, None, params
            )
        except OAuthInvalidClient:
            if public_client.registration_key:
                await self.store.forget_registration(
                    public_client.registration_key, public_client.client_id
                )
            raise OAuthInvalidGrant(
                "Reconnect to register the MCP client again."
            ) from None

    async def start(
        self,
        person: str,
        issuer: str | None,
        server: MCPServerConfiguration,
        return_path: str,
    ) -> tuple[str, str, str]:
        """Bind a browser authorization to the authenticated user and runtime callback."""
        self.return_url(return_path)
        oauth = server.settings.oauth
        assert server.url is not None and oauth is not None
        state, browser_secret, verifier = (secrets.token_urlsafe(32) for _ in range(3))
        nonce = None
        public_client = None
        callback = self.callback_url
        if oauth.flow == "id_jag":
            client = self._enterprise()
            if issuer != client.issuer:
                raise OAuthDenied(
                    "The signed-in account does not use the workforce issuer."
                )
            metadata = await self.protocol.issuer(client.issuer)
            client_id, scope, resource = client.client_id, "openid", None
            nonce = secrets.token_urlsafe(32)
            binding = self._sso_key(person)
        else:
            metadata, scope = await self.protocol.resource(server)
            scopes = (scope or "").split()
            # Keep the issuer's defaults when the resource scopes are unknown.
            if (
                scopes
                and "offline_access" in metadata.scopes_supported
                and "offline_access" not in scopes
            ):
                scopes.append("offline_access")
            scope = " ".join(scopes) or None
            client_id, resource = oauth.client_id, server.url
            if not client_id:
                # Without an iss response, bind the redirect URI to the issuer (RFC 9700).
                issuer_key = (
                    None
                    if metadata.authorization_response_iss_parameter_supported
                    else _key("issuer", metadata.issuer)
                )
                document_url, callback = self.public_urls(issuer_key)
                public_client = await self._public_client(
                    metadata, resource, scope, document_url, callback
                )
                client_id = public_client.client_id
            binding = self._resource_key(person, server)
        redirect = authorization_url(
            metadata,
            client_id=client_id,
            redirect_uri=callback,
            state=state,
            verifier=verifier,
            scope=scope,
            resource=resource,
            nonce=nonce,
        )
        current = await self.store.reserve(binding)
        pending = _Pending(
            person=person,
            server_id=server.id,
            binding=binding,
            revision=current.revision,
            metadata=metadata,
            public_client=public_client,
            callback_url=callback,
            verifier=verifier,
            nonce=nonce,
            return_path=return_path,
        )
        await self.store.save_state(
            _key("state", state, browser_secret),
            pending.model_dump_json().encode(),
            time.time() + STATE_LIFETIME,
        )
        return redirect, state, browser_secret

    async def finish(
        self,
        state: str,
        browser_secret: str,
        code: str | None,
        callback_issuer: str | None,
        issuer_key: str | None = None,
    ) -> str:
        """Consume the pending OAuth request and store the verified connection."""
        raw = await self.store.consume_state(_key("state", state, browser_secret))
        if raw is None:
            raise OAuthDenied(
                "The OAuth callback expired or was opened in another browser."
            )
        pending = _Pending.model_validate_json(raw)
        server = self.servers.get(pending.server_id)
        oauth = server.settings.oauth if server else None
        if not code or server is None or oauth is None or server.url is None:
            raise OAuthDenied("The connection was not authorized.")
        metadata = pending.metadata
        _, callback = self.public_urls(issuer_key)
        if (pending.callback_url or self.callback_url) != callback:
            raise OAuthDenied("The OAuth callback changed during sign-in.")
        if (
            callback_issuer is not None
            or metadata.authorization_response_iss_parameter_supported
        ) and callback_issuer != metadata.issuer:
            raise OAuthDenied("The authorization response has a different issuer.")
        params = {
            "grant_type": "authorization_code",
            "code": code,
            "code_verifier": pending.verifier,
            "redirect_uri": callback,
        }
        if pending.nonce is not None and oauth.flow == "id_jag":
            client = self._enterprise()
            if (
                pending.binding != self._sso_key(pending.person)
                or metadata.issuer != client.issuer
            ):
                raise OAuthDenied("The enterprise client changed during sign-in.")
            reply = await self.protocol.exchange(
                metadata,
                client.client_id,
                environment_secret(client.client_secret_env),
                params,
            )
            grant = await self._sso_grant(
                reply, metadata, pending.person, nonce=pending.nonce
            )
        elif pending.nonce is None and oauth.flow == "authorization_code":
            if pending.binding != self._resource_key(pending.person, server):
                raise OAuthDenied("The catalog entry changed during authorization.")
            reply = await self._interactive_exchange(
                server, metadata, pending.public_client, params
            )
            grant = self._access_grant(reply)
            grant.public_client = pending.public_client
        else:
            raise OAuthDenied("The MCP authorization flow changed.")
        if not await self.store.replace(
            pending.binding, pending.revision, grant.model_dump_json().encode()
        ):
            raise OAuthDenied("The connection changed during authorization.")
        return self.return_url(pending.return_path)

    async def disconnect(self, person: str, server: MCPServerConfiguration) -> None:
        """Revoke the local connection and fence its in-flight exchanges."""
        oauth = server.settings.oauth
        assert oauth is not None
        await self.store.delete(self._resource_key(person, server))
        if oauth.flow == "id_jag":
            await self.store.delete(self._sso_key(person))

    @staticmethod
    def _client_secret(server: MCPServerConfiguration) -> str | None:
        oauth = server.settings.oauth
        assert oauth is not None
        return (
            environment_secret(oauth.client_secret_env)
            if oauth.client_secret_env
            else None
        )

    @staticmethod
    def _access_grant(
        reply: TokenReply,
        previous: _Grant | None = None,
        sso_revision: str | None = None,
    ) -> _Grant:
        if reply.token_type.lower() != "bearer":
            raise OAuthDenied(
                "The MCP authorization server did not issue a bearer token."
            )
        return _Grant(
            access_token=reply.access_token,
            refresh_token=reply.refresh_token
            or (previous.refresh_token if previous else None),
            expires_at=time.time() + (reply.expires_in or 300),
            sso_revision=sso_revision,
            public_client=previous.public_client if previous else None,
        )

    async def _sso_grant(
        self,
        reply: TokenReply,
        metadata: OAuthMetadata,
        person: str,
        *,
        nonce: str | None = None,
        previous: _Grant | None = None,
    ) -> _Grant:
        if not reply.id_token:
            raise OAuthDenied(
                "The workforce issuer did not issue an identity assertion."
            )
        claims = await self.protocol.id_token_claims(
            metadata,
            reply.id_token,
            audience=self._enterprise().client_id,
            nonce=nonce,
        )
        identity = claims.get(self.uid_claim)
        if not isinstance(identity, str) or not identity:
            raise OAuthDenied(
                "The SSO assertion is missing the configured identity claim."
            )
        if self.generic_oidc:
            try:
                UUID(identity)
            except ValueError:
                identity = str(
                    uuid5(NAMESPACE_URL, f"{metadata.issuer.rstrip('/')}#{identity}")
                )
        if not compare_digest(identity.encode(), person.encode()):
            raise OAuthDenied(
                "SSO returned a different account from the signed-in person."
            )
        expires = claims.get("exp")
        if not isinstance(expires, (int, float)):
            raise OAuthDenied("The identity assertion is missing its expiry.")
        return _Grant(
            id_token=reply.id_token,
            expires_at=expires,
            refresh_token=reply.refresh_token
            or (previous.refresh_token if previous else None),
        )

    async def _renew(
        self,
        key: str,
        usable: Callable[[_Grant], bool],
        exchange: Callable[[_Grant | None], Awaitable[_Grant]],
        *,
        reserve: bool = False,
        invalidate_on_denial: bool = True,
    ) -> tuple[OAuthRecord, _Grant]:
        delay = 0.25
        while True:
            record = await self.store.get(key)
            if record is None and reserve:
                record = await self.store.reserve(key)
            grant = _grant(record)
            if record and grant and usable(grant):
                return record, grant
            if record is None:
                raise OAuthConnectionRequired(
                    "Connect your account to use this MCP server."
                )
            lease = await self.store.claim(key, record, TOKEN_RESOLUTION_TIMEOUT + 5)
            if lease is None:
                await asyncio.sleep(delay + secrets.randbelow(100) / 1000)
                delay = min(delay * 2, 1.0)
                continue
            try:
                updated = await exchange(grant)
                if not await self.store.replace(
                    key,
                    record.revision,
                    updated.model_dump_json().encode(),
                    lease=lease,
                ):
                    raise OAuthConnectionRequired("The MCP OAuth connection changed.")
                current = await self.store.get(key)
                stored = _grant(current)
                if current is None or stored is None or not usable(stored):
                    raise OAuthConnectionRequired("The MCP OAuth connection changed.")
                return current, stored
            except OAuthDenied as exc:
                if invalidate_on_denial or isinstance(exc, OAuthInvalidGrant):
                    await self.store.replace(key, record.revision, None, lease=lease)
                raise
            finally:
                await self.store.release(key, lease)

    async def _sso(self, person: str) -> tuple[OAuthRecord, _Grant]:
        client = self._enterprise()

        async def refresh(grant: _Grant | None) -> _Grant:
            if grant is None or not grant.refresh_token:
                raise OAuthConnectionRequired(
                    "Connect to the enterprise SSO to use this MCP server."
                )
            metadata = await self.protocol.issuer(client.issuer)
            reply = await self.protocol.exchange(
                metadata,
                client.client_id,
                environment_secret(client.client_secret_env),
                {
                    "grant_type": "refresh_token",
                    "refresh_token": grant.refresh_token,
                },
            )
            return await self._sso_grant(reply, metadata, person, previous=grant)

        return await self._renew(
            self._sso_key(person),
            lambda grant: bool(grant.id_token) and grant.expires_at > time.time() + 10,
            refresh,
        )

    async def _id_jag(self, server: MCPServerConfiguration, sso: _Grant) -> TokenReply:
        oauth = server.settings.oauth
        assert oauth is not None and server.url is not None and sso.id_token is not None
        assert oauth.client_id is not None
        client = self._enterprise()
        (target, scope), issuer = await asyncio.gather(
            self.protocol.resource(server),
            self.protocol.issuer(client.issuer),
        )
        if ID_JAG_PROFILE not in target.authorization_grant_profiles_supported:
            raise OAuthUnavailable(
                "The MCP authorization server does not advertise ID-JAG."
            )
        assertion = await self.protocol.exchange(
            issuer,
            client.client_id,
            environment_secret(client.client_secret_env),
            {
                "grant_type": TOKEN_EXCHANGE,
                "requested_token_type": ID_JAG_TYPE,
                "subject_token_type": ID_TOKEN_TYPE,
                "subject_token": sso.id_token,
                "audience": target.issuer,
                "resource": server.url,
                **({"scope": scope} if scope else {}),
            },
        )
        if assertion.issued_token_type != ID_JAG_TYPE:
            raise OAuthDenied("The workforce issuer did not issue an ID-JAG.")
        return await self.protocol.exchange(
            target,
            oauth.client_id,
            self._client_secret(server),
            {
                "grant_type": JWT_BEARER,
                "assertion": assertion.access_token,
            },
        )

    async def token(
        self,
        person: str,
        server: MCPServerConfiguration,
        *,
        rejected: str | None = None,
    ) -> str:
        """Acquire the person's OAuth token, renewing it across replicas when necessary."""
        if not person:
            raise OAuthConnectionRequired("Sign in to use MCP OAuth.")
        oauth = server.settings.oauth
        resource = server.url
        assert oauth is not None and resource is not None
        try:
            async with asyncio.timeout(TOKEN_RESOLUTION_TIMEOUT):
                sso_record, sso = (
                    await self._sso(person) if oauth.flow == "id_jag" else (None, None)
                )
                revision = sso_record.revision if sso_record else None

                async def refresh(grant: _Grant | None) -> _Grant:
                    if sso is not None:
                        reply = await self._id_jag(server, sso)
                        current_sso = await self.store.get(self._sso_key(person))
                        if current_sso is None or current_sso.revision != revision:
                            raise OAuthConnectionRequired(
                                "The enterprise SSO connection changed."
                            )
                    elif grant and grant.refresh_token:
                        if oauth.issuer:
                            metadata = await self.protocol.issuer(oauth.issuer)
                        else:
                            metadata, _ = await self.protocol.resource(server)
                        reply = await self._interactive_exchange(
                            server,
                            metadata,
                            grant.public_client,
                            {
                                "grant_type": "refresh_token",
                                "refresh_token": grant.refresh_token,
                            },
                        )
                    elif (
                        grant
                        and rejected is not None
                        and grant.access_token == rejected
                    ):
                        raise OAuthInvalidGrant("The MCP access token was rejected.")
                    else:
                        raise OAuthConnectionRequired(
                            "Connect your account to use this MCP server."
                        )
                    return self._access_grant(reply, grant, revision)

                _, grant = await self._renew(
                    self._resource_key(person, server),
                    lambda grant: (
                        grant.access_token is not None
                        and grant.access_token != rejected
                        and grant.expires_at > time.time() + 10
                        and grant.sso_revision == revision
                    ),
                    refresh,
                    reserve=sso is not None,
                    invalidate_on_denial=sso is not None,
                )
                assert grant.access_token is not None
                return grant.access_token
        except TimeoutError:
            raise OAuthUnavailable("MCP OAuth authorization timed out.") from None
