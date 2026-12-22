---
schema: 1
title: "Use per-person OAuth with external MCP servers"
impact: minor
configuration: production
configuration_reason: "External MCP entries can opt in to OAuth. OAuth callback and storage settings belong to the agent runtime configuration."
---

## Applicability

The Runtime database migration applies to Swift upgrades. The remaining setup
applies when enabling OAuth for external Streamable HTTP MCP entries. Configure
the external gateway when it supplies the MCP routes.

## Prerequisites

To enable OAuth, use an HTTPS Runtime public URL on the frontend origin and
shared PostgreSQL across Runtime replicas. If you use a fixed client, register Fred with the
authorization server for that resource. The redirect URI is the public runtime
base URL followed by `/agents/mcp-oauth/callback`. For compatible personal OAuth
servers, follow the [discovery procedure](mcp-oauth-discovery.md). For
enterprise SSO, register a separate confidential OIDC client with the workforce issuer used by Fred. Enable the ID-JAG grant with
both the workforce issuer and the resource authorization server. Configure an
identity claim stable across both Fred client registrations.

## Configuration

Set `applications.fred-agents.configuration.mcp_oauth` in the chart. The
standalone agent-pod chart accepts the same runtime configuration fields.

```yaml
public_runtime_url: https://fred.example.org/fred/agents/v2
encryption_key_env: FRED_MCP_OAUTH_ENCRYPTION_KEY
enterprise:
  issuer: https://workforce.example.org
  client_id: fred-mcp-sso
  client_secret_env: FRED_MCP_SSO_CLIENT_SECRET
```

Provide the encryption key and confidential client credentials as environment
variables from deployment secrets. All runtime replicas need the same
encryption key in Fernet format. The optional enterprise block is shared by
the MCP entries using `id_jag`.

When changing the key, restart all replicas that share the OAuth store with
the same new value before starting new authorization flows. The composer
offers authorization again for connections encrypted with the previous key.
The runtime replaces the credentials once authorization succeeds. Users
restart any authorization flow opened before the key change.

In `applications.fred-agents.mcp_catalog_external.servers`, set
`auth_mode: oauth`. For a fixed client, provide the issuer and client
registration for the URL.
For a directly launched runtime, use the same `mcp_catalog_external` block in
the runtime YAML. The default `config/mcp_catalog_external.yaml` also contributes
entries. An explicit `FRED_MCP_EXTERNAL_CATALOG_FILE` selects a single file.
Use `settings.oauth.flow: authorization_code` for personal consent, or
`settings.oauth.flow: id_jag` for enterprise SSO. Set `settings.oauth.client_secret_env`
for ID-JAG and for confidential clients in the personal flow. Use the exact
resource URL advertised by the MCP server. An explicit `settings.oauth.scopes`
list selects the resource scopes requested for that entry. With
`authorization_code`, Fred adds `offline_access` to known resource scopes when
the issuer advertises it in `scopes_supported`. The authorization request sends
`prompt=consent` whenever it includes `offline_access`.
[OpenID Connect offline access](https://openid.net/specs/openid-connect-core-1_0.html#OfflineAccess)

When there are no configured or discovered resource scopes, Fred uses the
issuer's defaults. Set `settings.oauth.scopes` to supply any missing resource
scopes for an issuer that advertises `offline_access`. Enable refresh token
issuance for the OAuth client at the issuer. The runtime keeps any refresh token
encrypted and uses it to renew the personal connection. A grant without a refresh
token needs a new authorization after its access token expires.

For Google Maps Experience agent tools, enable the API and billing in your
Google Cloud project. Use `https://mapstools.googleapis.com/mcp` and the
`authorization_code` flow, pin `https://accounts.google.com` as issuer, and use
the project's registered OAuth client. Google documents the required scope as
`https://www.googleapis.com/auth/maps-platform.mapstools`.
[Google Maps OAuth setup](https://developers.google.com/maps/ai/maps-experience-agent-tools#authenticate-using-oauth)

## Upgrade

Apply Runtime revision `91d2e70fa9c4` before starting the new Runtime. Use the
Fred Agents migration job if enabled by your Helm values, or run the usual
`python -m fred_runtime migrate` command with the new image and the deployment's
Runtime database configuration. The revision creates the encrypted MCP OAuth
credential store. Complete the Control Plane and preparation worker rollout
before routing traffic to the new Runtime.

## Validation

Enable the configured MCP on an agent, open its chat as a normal user and use
the connection action. Confirm that the chat can discover and call the MCP.
For ID-JAG, sign in with corporate SSO and call two gateway routes from the
same chat. Use a second person to verify independent resource permissions.
Verify that the callback path reaches the configured runtime and that
application and ingress logs redact its query string.

## Rollback

Remove OAuth entries from the external catalog before rolling back the runtime.
Back up the runtime database before downgrading the OAuth migration because a
downgrade removes stored connections.

## Limitations

Deployed OAuth connections use Streamable HTTP over HTTPS. For local Swift
development, the Vite frontend and the OAuth Ping mock can use HTTP on
`localhost`. HTTP resources and issuers are restricted to loopback addresses
and require a loopback HTTP callback. HTTP authorization and token endpoints
must use the configured issuer's origin.

Enterprise SSO requires an operator-provided gateway and authorization servers
that support the ID-JAG
grants. An issuer can require renewed consent when a personal grant has no
refresh token. Enterprise connections also require renewed sign-in when the
workforce assertion expires and the issuer supplies no refresh token.
