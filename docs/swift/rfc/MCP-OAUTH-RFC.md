# OAuth for external MCP servers

**Status** - Accepted for implementation

**Tracking** - [Fred #3869](https://github.com/ThalesGroup/fred/issues/3869)

## Outcome

A person can use an external HTTP MCP server in an agent turn under their own
external account. A deployment can publish several MCP resources through its
OAuth gateway. Fred integrates first on Swift, then on Weaver.

## Catalog contract

Add one `ClientAuthMode` value, `oauth`, next to `user_token`, `no_token` and
`delegated`. Define the grant in the typed `settings.oauth` block on the MCP catalog entry.
`authorization_code` is the default OAuth flow. An operator selects `id_jag`
on routes that require enterprise SSO. Two top-level values would put the grant
choice directly in `auth_mode`. The single value gives both flows the same HTTP
credential path and keeps OAuth settings together.

```yaml
servers:
  - id: knowledge-mcp
    name: Knowledge MCP
    url: https://mcp.example.org/knowledge/mcp
    transport: streamable_http
    auth_mode: oauth
    settings:
      oauth:
        flow: id_jag
        issuer: https://mcp.example.org/auth
        client_id: fred-knowledge
        client_secret_env: FRED_MCP_KNOWLEDGE_CLIENT_SECRET
  - id: tickets-mcp
    name: Tickets MCP
    url: https://mcp.example.org/tickets/mcp
    transport: streamable_http
    auth_mode: oauth
    settings:
      oauth:
        flow: authorization_code
        issuer: https://mcp.example.org/auth
        client_id: fred-tickets
```

Each entry represents one protected resource. Its trusted authorization server
and OAuth client registration come from deployment configuration and MCP
discovery. Credentials for a confidential client come from deployment secrets.
Use the protected resource identifier to request and scope each access token.
Restrict discovery to destinations trusted by the deployment for that entry.
The operator can use the same gateway origin on more than one entry.
[MCP authorization](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization)

## User grants

- `authorization_code` uses the MCP authorization server's browser flow with
  PKCE. The person using a configured agent can authorize or disconnect the
  entry from its chat before the first protected tool discovery. A callback is bound to
  the initiating Fred user, resource, issuer and one-time state. A missing grant
  makes that entry offer connection while the other tools remain available.
  Fred adds `offline_access` to known resource scopes when the issuer advertises
  it. When no resource scopes are known, the issuer can apply its defaults. The
  runtime keeps any refresh token encrypted for that user and MCP resource so it
  can renew the connection without a new browser redirect.
- `id_jag` uses the workforce IdP's SSO with a confidential Fred OAuth client.
  The proposed integration uses a dedicated OIDC redirect through the existing
  corporate browser session when the client needs its own identity assertion.
  Fred verifies that the assertion maps to the signed-in person. It requests an
  ID-JAG from the workforce IdP and exchanges it with the authorization server
  protecting the selected MCP resource. The IdP policies govern access. An
  incompatible issuer or policy denial yields an entry-specific error.
  [MCP Enterprise-Managed Authorization](https://modelcontextprotocol.io/extensions/auth/enterprise-managed-authorization)
  [IETF ID-JAG](https://datatracker.ietf.org/doc/draft-ietf-oauth-identity-assertion-authz-grant/)

The enterprise registration is a design decision because today's browser OIDC
client is public. The ID-JAG draft binds the assertion to the authenticated
client that requests the exchange. A server-side client registration on a
compatible IdP is a deployment prerequisite. Fred targets the gateway's
authorization server when a catalog URL points to a gateway. The gateway owns
its forwarding and downstream trust configuration.
[ID-JAG client binding](https://datatracker.ietf.org/doc/html/draft-ietf-oauth-identity-assertion-authz-grant-06#section-4.3.3)

## Component boundaries

- The agent runtime owns the OAuth callbacks and protected grant store so the
  catalog, credential use and issuer validation share one boundary. Swift and
  Weaver reuse this runtime service. Use the existing runtime Postgres
  connection and encrypt credentials at rest. Grants
  have resource-specific ownership and retention, separate from chat sessions.
  Key a binding by the verified person and the catalog resource, including its
  issuer. Guard concurrent refreshes and disconnects with a shared revision.
- The runtime checks the existing MCP admission and the live run authority,
  resolves the named resource's credential for the verified person, and binds
  it to that resource in the existing Streamable HTTP client. Apply the same
  isolation to tool discovery. The MCP request carries the OAuth access token
  issued for the resource. The gateway and issuer receive the credentials
  intended for their respective roles. Logs and model-visible errors carry
  status and identifiers suitable for diagnostics.
- The Swift change covers the SDK catalog, Helm validation, grant lifecycle,
  Streamable HTTP credential binding and the existing chat entry point. The
  Weaver port reuses the catalog and runtime behavior with its managed agent
  admission and reruns the same acceptance scenarios.

## Acceptance

1. Connect an interactive OAuth MCP entry and use it in a normal agent turn.
   Disconnecting it invalidates Fred's grant and triggers reconnection on use.
2. With one workforce SSO session, call two resource routes through the same
   gateway. Verify distinct audience-bound access tokens and demonstrate that
   two Fred users see their respective downstream permissions.
3. Use a provider that advertises the enterprise grant, then exercise denial,
   incompatible metadata and expired credentials. Confirm that an unavailable
   MCP entry leaves an independently authorized entry usable.
4. Complete a callback on a different replica. Exercise concurrent refresh,
   account isolation and a disconnect racing a refresh. Preserve existing
   first-party delegation and run-termination behavior.
5. Run the same scenarios on Swift and then Weaver. Validate the enterprise
   scenario with the target deployment's gateway and a compatible workforce IdP.
