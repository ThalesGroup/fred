# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""MCP resource discovery and OAuth exchanges against trusted issuers."""

from __future__ import annotations

import base64
import hashlib
import json
from urllib.parse import quote_plus, urlsplit

import httpx
import httpx2
import jwt
from fred_sdk.contracts.models import MCP_OAUTH_LOOPBACK_HOSTS, MCPServerConfiguration
from mcp.client.auth.utils import (
    build_oauth_authorization_server_metadata_discovery_urls,
    build_protected_resource_metadata_discovery_urls,
    extract_resource_metadata_from_www_auth,
    extract_scope_from_www_auth,
    issuers_match,
)
from mcp.shared.auth import OAuthClientInformationFull
from mcp.types import LATEST_PROTOCOL_VERSION
from pydantic import BaseModel, Field, ValidationError

# Public protocol identifiers.
ID_JAG_TYPE = "urn:ietf:params:oauth:token-type:id-jag"
ID_JAG_PROFILE = "urn:ietf:params:oauth:grant-profile:id-jag"
ID_TOKEN_TYPE = "urn:ietf:params:oauth:token-type:id_token"  # nosec B105
TOKEN_EXCHANGE = "urn:ietf:params:oauth:grant-type:token-exchange"  # nosec B105
JWT_BEARER = "urn:ietf:params:oauth:grant-type:jwt-bearer"


class OAuthUnavailable(Exception):
    """Expose a bounded message instead of upstream authorization data."""


class OAuthDenied(OAuthUnavailable):
    """The issuer rejected a grant or an identity binding."""


class OAuthInvalidGrant(OAuthDenied):
    """The issuer reported that the grant is invalid, expired or revoked."""


class OAuthInvalidClient(OAuthDenied):
    """The issuer no longer recognizes the client registration."""


class OAuthRegistrationRequired(OAuthUnavailable):
    """An operator needs to supply a pre-registered client."""


class OAuthMetadata(BaseModel):
    issuer: str
    token_endpoint: str
    authorization_endpoint: str | None = None
    registration_endpoint: str | None = None
    client_id_metadata_document_supported: bool = False
    public_network: bool = False
    jwks_uri: str | None = None
    scopes_supported: list[str] = Field(default_factory=list)
    code_challenge_methods_supported: list[str] = Field(default_factory=list)
    authorization_response_iss_parameter_supported: bool = False
    token_endpoint_auth_methods_supported: list[str] = Field(
        default_factory=lambda: ["client_secret_basic"]
    )
    authorization_grant_profiles_supported: list[str] = Field(default_factory=list)


class ResourceMetadata(BaseModel):
    resource: str
    authorization_servers: list[str]
    scopes_supported: list[str] = Field(default_factory=list)


class TokenReply(BaseModel):
    access_token: str = Field(min_length=1, repr=False)
    token_type: str
    expires_in: int | None = Field(default=None, gt=0)
    refresh_token: str | None = Field(default=None, repr=False)
    id_token: str | None = Field(default=None, repr=False)
    issued_token_type: str | None = None


def oauth_url(value: str, *, allow_loopback_http: bool = False) -> httpx2.URL:
    """Keep OAuth URLs absolute and free of inline credentials or fragments."""
    try:
        # MCP discovery also parses the authority with urllib.
        _ = urlsplit(value).port
        url = httpx2.URL(value)
    except (httpx2.InvalidURL, ValueError):
        raise OAuthUnavailable("The MCP OAuth endpoint URL is invalid.") from None
    loopback_http = (
        allow_loopback_http
        and url.scheme == "http"
        and url.host in MCP_OAUTH_LOOPBACK_HOSTS
    )
    if (
        (url.scheme != "https" and not loopback_http)
        or not url.host
        or url.userinfo
        or "#" in value
        or "\\" in value
        or any(ord(char) <= 32 or ord(char) == 127 for char in value)
    ):
        raise OAuthUnavailable(
            "The MCP OAuth endpoint must use HTTPS or permitted loopback HTTP."
        )
    return url


def _origin(url: httpx2.URL) -> tuple[str, str, int]:
    port = url.port if url.port is not None else (443 if url.scheme == "https" else 80)
    return url.scheme, url.host, port


def _issuer_endpoint(issuer: httpx2.URL, value: str) -> httpx2.URL:
    endpoint = oauth_url(value, allow_loopback_http=issuer.scheme == "http")
    if issuer.scheme == "http" and _origin(endpoint) != _origin(issuer):
        raise OAuthUnavailable(
            "The local OAuth endpoint is outside the configured issuer origin."
        )
    return endpoint


def client_metadata(callback: str) -> dict[str, object]:
    """Public client metadata shared by CIMD and dynamic registration."""
    return {
        "client_name": "Fred",
        "redirect_uris": [callback],
        "grant_types": ["authorization_code", "refresh_token"],
        "response_types": ["code"],
        "token_endpoint_auth_method": "none",  # nosec B105 - public client method
    }


def _same_origin_endpoint(issuer: httpx2.URL, value: str) -> httpx2.URL:
    endpoint = _issuer_endpoint(issuer, value)
    if _origin(endpoint) != _origin(issuer):
        raise OAuthUnavailable(
            "The discovered OAuth endpoint is outside its issuer origin."
        )
    return endpoint


def authorization_url(
    metadata: OAuthMetadata,
    *,
    client_id: str,
    redirect_uri: str,
    state: str,
    verifier: str,
    scope: str | None,
    resource: str | None = None,
    nonce: str | None = None,
) -> str:
    """Prepare a browser authorization request with an S256 proof."""
    if (
        metadata.authorization_endpoint is None
        or "S256" not in metadata.code_challenge_methods_supported
    ):
        raise OAuthUnavailable("The issuer does not advertise OAuth PKCE S256.")
    issuer = oauth_url(metadata.issuer, allow_loopback_http=True)
    endpoint = _issuer_endpoint(issuer, metadata.authorization_endpoint)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest())
    params = {
        "response_type": "code",
        "client_id": client_id,
        "redirect_uri": redirect_uri,
        "state": state,
        "code_challenge": challenge.decode().rstrip("="),
        "code_challenge_method": "S256",
    }
    if scope:
        params["scope"] = scope
        if "offline_access" in scope.split():
            params["prompt"] = "consent"
    if resource:
        params["resource"] = resource
    if nonce:
        params["nonce"] = nonce
    return str(endpoint.copy_merge_params(params))


class MCPOAuthProtocol:
    """Keep operator-configured destinations separate from public discovery."""

    def __init__(
        self,
        client: httpx2.AsyncClient,
        *,
        allow_loopback_http: bool = False,
        public_client: httpx.AsyncClient | None = None,
    ) -> None:
        self.client = client
        self.public_client = public_client
        self.allow_loopback_http = allow_loopback_http

    async def aclose(self) -> None:
        try:
            await self.client.aclose()
        finally:
            if self.public_client:
                await self.public_client.aclose()

    async def _json_request(
        self,
        method: str,
        url: httpx2.URL,
        *,
        params: dict[str, str] | None = None,
        auth: httpx2.BasicAuth | None = None,
        registration: dict[str, object] | None = None,
        public_network: bool = False,
    ) -> dict[str, object] | None:
        headers = {"Accept": "application/json", "Accept-Encoding": "identity"}
        if public_network:
            if self.public_client is None or auth or url.scheme != "https":
                raise OAuthUnavailable("Public OAuth discovery is unavailable.")
            stream = self.public_client.stream(
                method,
                str(url),
                data=params,
                json=registration,
                follow_redirects=False,
                headers=headers,
            )
        else:
            stream = self.client.stream(
                method,
                url,
                data=params,
                json=registration,
                auth=auth,
                follow_redirects=False,
                headers=headers,
            )
        try:
            async with stream as response:
                if method == "GET" and response.status_code in {404, 405}:
                    return None
                denied = method == "POST" and response.status_code in {400, 401, 403}
                if (
                    response.status_code != 200
                    and not denied
                    and not (registration is not None and response.status_code == 201)
                ):
                    raise OAuthUnavailable("The OAuth endpoint is unavailable.")
                if response.headers.get("content-encoding", "identity") != "identity":
                    raise OAuthUnavailable("Unexpected OAuth response encoding.")
                content = bytearray()
                async for chunk in response.aiter_bytes(chunk_size=4096):
                    content.extend(chunk)
                    if len(content) > 65536:
                        raise OAuthUnavailable("The OAuth response is too large.")
            payload = json.loads(content)
        except (httpx2.HTTPError, httpx.HTTPError, ValueError):
            raise OAuthUnavailable(
                "The OAuth endpoint returned an invalid response."
            ) from None
        if not isinstance(payload, dict):
            raise OAuthUnavailable("The OAuth response is not a JSON object.")
        if denied:
            if payload.get("error") == "invalid_client":
                raise OAuthInvalidClient("The issuer rejected the OAuth client.")
            if payload.get("error") == "invalid_grant":
                raise OAuthInvalidGrant("The issuer rejected the OAuth grant.")
            raise OAuthDenied("The issuer denied the OAuth grant.")
        return payload

    async def issuer(
        self, issuer: str, *, discovered_for: str | None = None
    ) -> OAuthMetadata:
        """Only a catalog pin may direct discovery to a different private origin."""
        issuer_url = oauth_url(issuer, allow_loopback_http=self.allow_loopback_http)
        public = False
        if discovered_for:
            target = oauth_url(
                discovered_for, allow_loopback_http=self.allow_loopback_http
            )
            public = _origin(target) != _origin(issuer_url)
            if "?" in issuer or (
                public and (issuer_url.scheme != "https" or target.scheme != "https")
            ):
                raise OAuthUnavailable("The discovered OAuth issuer is not trusted.")
        for url in build_oauth_authorization_server_metadata_discovery_urls(
            issuer, issuer
        ):
            payload = await self._json_request(
                "GET", _same_origin_endpoint(issuer_url, url), public_network=public
            )
            if payload is None:
                continue
            try:
                metadata = OAuthMetadata.model_validate(
                    {**payload, "public_network": public}
                )
            except ValidationError:
                raise OAuthUnavailable(
                    "The issuer returned invalid OAuth metadata."
                ) from None
            oauth_url(metadata.issuer, allow_loopback_http=self.allow_loopback_http)
            if metadata.issuer != issuer and not (
                discovered_for and issuers_match(metadata.issuer, issuer)
            ):
                raise OAuthUnavailable(
                    "The OAuth metadata issuer differs from the catalog."
                )
            if discovered_for:
                _same_origin_endpoint(issuer_url, metadata.token_endpoint)
                if metadata.authorization_endpoint:
                    _same_origin_endpoint(issuer_url, metadata.authorization_endpoint)
            else:
                _issuer_endpoint(issuer_url, metadata.token_endpoint)
            return metadata
        raise OAuthUnavailable("OAuth issuer metadata is unavailable.")

    async def resource(
        self, server: MCPServerConfiguration
    ) -> tuple[OAuthMetadata, str | None]:
        """Prefer the pinned issuer, otherwise require an unambiguous resource owner."""
        oauth = server.settings.oauth
        assert server.url is not None and oauth is not None
        target = oauth_url(server.url, allow_loopback_http=self.allow_loopback_http)
        local = target.scheme == "http"
        origins = {_origin(target)}
        if oauth.issuer:
            origins.add(_origin(oauth_url(oauth.issuer, allow_loopback_http=local)))
        try:
            async with self.client.stream(
                "POST",
                target,
                headers={"Accept": "text/event-stream, application/json"},
                json={
                    "jsonrpc": "2.0",
                    "id": 0,
                    "method": "initialize",
                    "params": {
                        "protocolVersion": LATEST_PROTOCOL_VERSION,
                        "capabilities": {},
                        "clientInfo": {"name": "Fred", "version": "1"},
                    },
                },
                follow_redirects=False,
            ) as response:
                challenge = extract_resource_metadata_from_www_auth(response)
                challenged_scope = extract_scope_from_www_auth(response)
        except httpx2.HTTPError:
            raise OAuthUnavailable("The MCP resource is unavailable.") from None
        for url in build_protected_resource_metadata_discovery_urls(
            challenge, server.url
        ):
            endpoint = oauth_url(url, allow_loopback_http=local)
            if _origin(endpoint) not in origins:
                raise OAuthUnavailable("Unexpected MCP resource metadata origin.")
            payload = await self._json_request("GET", endpoint)
            if payload is None:
                continue
            try:
                resource = ResourceMetadata.model_validate(payload)
            except ValidationError:
                raise OAuthUnavailable("Invalid MCP resource metadata.") from None
            if resource.resource != server.url:
                raise OAuthUnavailable(
                    "The advertised MCP resource differs from the catalog."
                )
            for value in resource.authorization_servers:
                oauth_url(value, allow_loopback_http=local)
            issuer = oauth.issuer
            if issuer is None:
                if len(resource.authorization_servers) != 1:
                    raise OAuthUnavailable(
                        "Select an explicit issuer for this MCP resource."
                    )
                issuer = resource.authorization_servers[0]
            elif not any(
                issuers_match(value, issuer) for value in resource.authorization_servers
            ):
                raise OAuthUnavailable(
                    "The MCP resource does not advertise the configured issuer."
                )
            scope = (
                " ".join(oauth.scopes)
                or challenged_scope
                or " ".join(resource.scopes_supported)
            )
            return await self.issuer(
                issuer, discovered_for=server.url if not oauth.issuer else None
            ), scope or None
        raise OAuthUnavailable("The MCP resource did not advertise OAuth metadata.")

    async def register(
        self, metadata: OAuthMetadata, callback: str, scope: str | None
    ) -> str:
        """Register a public PKCE client only at the advertised endpoint."""
        if not metadata.registration_endpoint:
            raise OAuthRegistrationRequired("The issuer requires a registered client.")
        issuer = oauth_url(
            metadata.issuer, allow_loopback_http=self.allow_loopback_http
        )
        endpoint = _same_origin_endpoint(issuer, metadata.registration_endpoint)
        body = client_metadata(callback)
        body["application_type"] = (
            "native"
            if oauth_url(callback, allow_loopback_http=True).host
            in MCP_OAUTH_LOOPBACK_HOSTS
            else "web"
        )
        if scope:
            body["scope"] = scope
        try:
            payload = await self._json_request(
                "POST",
                endpoint,
                registration=body,
                public_network=metadata.public_network,
            )
            registered = OAuthClientInformationFull.model_validate(payload)
        except (OAuthDenied, ValidationError):
            raise OAuthRegistrationRequired(
                "The issuer refused public client registration."
            ) from None
        if (
            not registered.client_id.strip()
            or len(registered.client_id) > 1024
            or registered.client_secret
            or registered.token_endpoint_auth_method not in {None, "none"}
            or "authorization_code" not in registered.grant_types
            or "code" not in registered.response_types
            or (
                registered.redirect_uris is not None
                and [str(uri) for uri in registered.redirect_uris] != [callback]
            )
            or (
                registered.scope is not None
                and not set((scope or "").split()).issubset(registered.scope.split())
            )
        ):
            raise OAuthRegistrationRequired(
                "The issuer returned an incompatible client."
            )
        return registered.client_id

    async def exchange(
        self,
        metadata: OAuthMetadata,
        client_id: str,
        secret: str | None,
        params: dict[str, str],
    ) -> TokenReply:
        """Exchange a grant at the registered issuer's token endpoint."""
        auth = None
        if secret is None:
            params = {**params, "client_id": client_id}
        elif "client_secret_basic" in metadata.token_endpoint_auth_methods_supported:
            auth = httpx2.BasicAuth(quote_plus(client_id), quote_plus(secret))
        elif "client_secret_post" in metadata.token_endpoint_auth_methods_supported:
            params = {**params, "client_id": client_id, "client_secret": secret}
        else:
            raise OAuthUnavailable(
                "The issuer does not support a configured client secret."
            )
        issuer = oauth_url(
            metadata.issuer, allow_loopback_http=self.allow_loopback_http
        )
        endpoint = _issuer_endpoint(issuer, metadata.token_endpoint)
        payload = await self._json_request(
            "POST",
            endpoint,
            params=params,
            auth=auth,
            public_network=metadata.public_network,
        )
        try:
            return TokenReply.model_validate(payload)
        except ValidationError:
            raise OAuthUnavailable(
                "The issuer returned an invalid OAuth token response."
            ) from None

    async def id_token_claims(
        self,
        metadata: OAuthMetadata,
        token: str,
        *,
        audience: str,
        nonce: str | None,
    ) -> dict[str, object]:
        """Verify the signature, issuer, authorized client and original browser nonce."""
        if metadata.jwks_uri is None:
            raise OAuthUnavailable("The SSO issuer did not advertise signing keys.")
        payload = await self._json_request("GET", oauth_url(metadata.jwks_uri))
        if payload is None:
            raise OAuthUnavailable("The SSO signing keys are unavailable.")
        try:
            headers = jwt.get_unverified_header(token)
            algorithm = headers.get("alg")
            if algorithm not in {"RS256", "RS384", "RS512", "PS256", "ES256", "ES384"}:
                raise ValueError
            jwks = jwt.PyJWKSet.from_dict(payload)
            keys = [key for key in jwks.keys if key.key_id == headers.get("kid")]
            if len(keys) != 1:
                raise ValueError
            claims = jwt.decode(
                token,
                keys[0],
                algorithms=[algorithm],
                issuer=metadata.issuer,
                audience=audience,
                options={"require": ["iss", "aud", "iat", "exp", "sub"]},
            )
            authorized_party = claims.get("azp")
            audiences = claims.get("aud")
            if (
                (authorized_party is not None and authorized_party != audience)
                or (
                    isinstance(audiences, list)
                    and len(audiences) > 1
                    and authorized_party != audience
                )
                or (nonce is not None and claims.get("nonce") != nonce)
            ):
                raise ValueError
            return claims
        except (jwt.PyJWTError, KeyError, TypeError, ValueError):
            raise OAuthDenied("The SSO identity assertion was invalid.") from None
