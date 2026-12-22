---
schema: 1
title: "Connect external MCP servers using OAuth discovery"
impact: minor
configuration: production
configuration_reason: "External catalogs can omit OAuth settings. Automatic registration may require public metadata and issuer-specific callback routes."
after: [mcp-oauth, ppt-builder-image-library]
---

## Applicability

Swift runtimes using external Streamable HTTP MCP servers with personal OAuth.
Existing pre-registered clients and enterprise ID-JAG settings can stay in place.

## Prerequisites

Keep the [runtime OAuth configuration](mcp-oauth.md), shared SQL database and
Fernet key. Use a public HTTPS runtime base on the frontend origin. The MCP
must advertise its resource URL, an authorization server and support for PKCE
S256. The authorization server must accept a public client through one of the
[MCP registration methods](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/client-registration).

## Configuration

Add the entry to `applications.fred-agents.mcp_catalog_external.servers` or
the external catalog file.

```yaml
- id: tickets
  name: Tickets
  enabled: true
  team_scope: admin_gated
  transport: streamable_http
  url: https://mcp.example.org/tickets/mcp
  auth_mode: oauth
```

The administrator enables this capability for each team. Each person grants
access from the chat. The runtime requests the scopes in the challenge, then
falls back to the protected resource metadata or the issuer defaults. Set
`settings.oauth.scopes` to override discovery. The existing `offline_access`
behavior applies when the issuer advertises it and resource scopes are known.

The runtime prefers an explicit `settings.oauth.client_id` with its `issuer`.
Otherwise it uses an HTTPS Client ID Metadata Document (CIMD) if supported,
then Dynamic Client Registration (DCR) when the issuer advertises a registration
endpoint. Allow the following paths under `mcp_oauth.public_runtime_url`.

- Allow public GET for `/agents/mcp-oauth/client.json` and
  `/agents/mcp-oauth/client/<issuer-key>.json` for CIMD. The issuer must be able
  to fetch these documents. They contain public client metadata only.
- Route `/agents/mcp-oauth/callback` and `/agents/mcp-oauth/callback/<issuer-key>`
  to Fred Agents. Redact query strings in access logs. Automatic clients use the
  issuer-specific path when the issuer does not advertise `iss` support.

## Upgrade

Roll out the updated runtime and charts to all replicas before simplifying a
catalog entry. Changing from a fixed client to discovery requires a new sign-in.
The existing `runtime_mcp_oauth` table stores registrations and per-user grants.

## Validation

Enable the capability for the team, select it on a test agent and connect in
the chat's external tool menu. Verify that only the connected account can call
the tool. The local Compose example `oauth-ping` uses DCR over loopback HTTP.
Expect `oauth_ping` to return `mcp-oauth-pong` before and after the 60-second
access token lifetime. The separate `oauth-ping-keycloak` entry uses a fixed client.

## Rollback

Restore `settings.oauth.issuer` and `settings.oauth.client_id` or remove the
discovered entries before rolling back. Keep the existing OAuth table and key.

## Limitations

Use `settings.oauth.issuer` to select among multiple issuers, reach a private
issuer on another origin, or use a deployment proxy for that origin.
Unpinned cross-origin discovery uses direct HTTPS connections to public
addresses. Discovered authorization and token endpoints must share the issuer
origin. The registration endpoint must also use that origin.

If automatic registration is unavailable, supply a pre-registered client
and its issuer. Set `client_secret_env` for confidential clients. DCR registrations
are shared across replicas for up to 24 hours. An invalid client at token
exchange clears that registration. A browser-only rejection can require waiting
for expiry or configuring a fixed client. Existing grants retain their original
client for refresh.
