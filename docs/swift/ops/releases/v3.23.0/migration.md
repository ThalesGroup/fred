# Migration guide - v3.23.0

Upgrade from: `code/v3.22.0`
Operational impact: **minor** (minimum version: `3.23.0`).

Review these procedures together in the listed dependency order before deployment. Customer-specific values remain in their private repositories; Fred chart values are the production reference. Configuration files named configuration_prod.yaml are for local development only.

No-operation declarations describe ordinary deployment only. Conditional activation steps still require preparation. Validate combined upgrade and rollback in staging before production.

## Classify local model-input budget rejections as context limits

Impact: **none** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.23.0/docs/swift/ops/migrations/context-limit-turn-classification.md)

Normal deployment applies the classification to new failures without changing stored traces or metric schemas.

See the source note for applicability, validation and rollback.

## Start the document extraction subprocess about 7 seconds faster

Impact: **none** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.23.0/docs/swift/ops/migrations/extraction-subprocess-lazy-imports.md)

Heavy libraries (torch, paddleocr, docling) are now imported when the processor that needs them runs instead of at subprocess startup; behaviour and outputs are unchanged, so a normal deployment is enough.

See the source note for applicability, validation and rollback.

## Format badly cased OIDC user names in the interface

Impact: **none** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.23.0/docs/swift/ops/migrations/format-oidc-user-names.md)

Operators deploy the new frontend as usual; nothing to configure, migrate or enable.

See the source note for applicability, validation and rollback.

## Prepare the Swift v3.23.0 release

Impact: **none** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.23.0/docs/swift/ops/migrations/fred-v3.23.0-preparation.md)

The coordinated rollout and optional activation steps are covered by the feature notes. Release preparation adds no deployment step or data change.

See the source note for applicability, validation and rollback.

## Group consecutive tool attempts in chat

Impact: **none** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.23.0/docs/swift/ops/migrations/group-chat-tool-attempts.md)

Saved conversations and live responses display the groups after a normal frontend upgrade.

See the source note for applicability, validation and rollback.

## Use per-person OAuth with external MCP servers

Impact: **minor** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.23.0/docs/swift/ops/migrations/mcp-oauth.md)

### Applicability

The Runtime database migration applies to Swift upgrades. The remaining setup
applies when enabling OAuth for external Streamable HTTP MCP entries. Configure
the external gateway when it supplies the MCP routes.

### Prerequisites

To enable OAuth, use an HTTPS Runtime public URL on the frontend origin and
shared PostgreSQL across Runtime replicas. If you use a fixed client, register Fred with the
authorization server for that resource. The redirect URI is the public runtime
base URL followed by `/agents/mcp-oauth/callback`. For compatible personal OAuth
servers, follow the [discovery procedure](https://github.com/ThalesGroup/fred/blob/code/v3.23.0/docs/swift/ops/migrations/mcp-oauth-discovery.md). For
enterprise SSO, register a separate confidential OIDC client with the workforce issuer used by Fred. Enable the ID-JAG grant with
both the workforce issuer and the resource authorization server. Configure an
identity claim stable across both Fred client registrations.

### Configuration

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

### Upgrade

Apply Runtime revision `91d2e70fa9c4` before starting the new Runtime. Use the
Fred Agents migration job if enabled by your Helm values, or run the usual
`python -m fred_runtime migrate` command with the new image and the deployment's
Runtime database configuration. The revision creates the encrypted MCP OAuth
credential store. Complete the Control Plane and preparation worker rollout
before routing traffic to the new Runtime.

### Validation

Enable the configured MCP on an agent, open its chat as a normal user and use
the connection action. Confirm that the chat can discover and call the MCP.
For ID-JAG, sign in with corporate SSO and call two gateway routes from the
same chat. Use a second person to verify independent resource permissions.
Verify that the callback path reaches the configured runtime and that
application and ingress logs redact its query string.

### Rollback

Remove OAuth entries from the external catalog before rolling back the runtime.
Back up the runtime database before downgrading the OAuth migration because a
downgrade removes stored connections.

### Limitations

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

## Presentation builder image library: upload status, MiB wording and load failures

Impact: **none** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.23.0/docs/swift/ops/migrations/ppt-builder-image-library-followups.md)

Normal deployment of the frontend and fred-agents images applies the fixes; nothing is migrated.

See the source note for applicability, validation and rollback.

## Publish Python and npm packages on stable Fred releases

Impact: **none** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.23.0/docs/swift/ops/migrations/publish-release-packages.md)

Existing deployments keep their installed versions. Release maintainers manage registry access independently of platform upgrades.

See the source note for applicability, validation and rollback.

## Remove the Conversation traces tutorial from Discover

Impact: **none** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.23.0/docs/swift/ops/migrations/remove-conversation-traces-tour.md)

The guide ignores saved progress for the removed tour. Existing preferences require no migration.

See the source note for applicability, validation and rollback.

## Identify Word templates blocked during analysis

Impact: **none** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.23.0/docs/swift/ops/migrations/word-template-policy-blocks.md)

The optional status fields use existing preparation storage. No schema change or reprocessing is required.

See the source note for applicability, validation and rollback.

## Prepare and run Fred development worktrees from Codex

Impact: **none** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.23.0/docs/swift/ops/migrations/worktree-dev-workflow.md)

The worker now honors its configured log format through the existing console collection. Normal deployment needs no extra steps.

See the source note for applicability, validation and rollback.

## Add the administration compliance inventory export

Impact: **minor** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.23.0/docs/swift/ops/migrations/3932-compliance-export.md)

### Applicability

Existing Fred deployments upgrading to this release. Compliance requires
enforced ReBAC.

### Prerequisites

For a control plane with `sync_schema_on_init: false`, publish
`libs/fred-core/fred_core/security/rebac/schema.fga.json` to the shared store
before deploying the new control plane. Record the new model ID.

### Configuration

Update existing `authorization_model_id` pins to the new model ID. For a
control plane that reads the latest model, ensure the new model remains the
latest throughout the rollout. Pin the new ID if older replicas can still
publish models to the shared store. With `sync_schema_on_init: true`, each new
control-plane replica publishes and selects its bundled model at startup.
The export uses the existing KPI store.

### Upgrade

Roll out the Control Plane with the new model. Follow the
[presentation preparation rollout](https://github.com/ThalesGroup/fred/blob/code/v3.23.0/docs/swift/ops/migrations/ppt-builder-image-library.md) before routing
agent requests to the new Runtime. After all Control Plane replicas are upgraded,
a platform administrator can optionally grant **Compliance officer** from
Platform roles.
Existing platform administrators already inherit the permission.

### Validation

Grant `compliance_officer` to a test user. Confirm Administration opens
Compliance, the ZIP contains three workbooks, and other administrative pages
remain restricted. Check that each inventory has one filterable row per entity
with its name first. A team member with administrator and editor roles appears
in both role columns. Verify the lowercase filename with a custom agent label
and check that the agent inventory lists assigned capabilities and active tools.
Download a custom period ending now and check the English headers, the agent
inventory totals, the **Period** and **By month** sheets in `usage.xlsx`, and the
cutoff in **About**. Check that a user active in two months counts once in each
month on **By month** and once across those two months on **Period**. Revoke the
role and check the direct export returns 403.

### Rollback

Revoke direct `compliance_officer` grants before rolling back the control
plane so older replicas can read organization role tuples. Roll back the
application before restoring a previous pinned model ID. No SQL migration
is involved.

### Limitations

Monthly activity follows the configured KPI store and its retained coverage.
The workbooks use names and email addresses from the selected directory.

## Show assistant progress messages between chat activity sections

Impact: **none** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.23.0/docs/swift/ops/migrations/3982-chat-progress-messages.md)

The existing runtime events and conversation history carry progress text. A normal runtime and frontend upgrade enables its display and search without changing stored data.

See the source note for applicability, validation and rollback.

## Add an image library to the presentation builder

Impact: **minor** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.23.0/docs/swift/ops/migrations/ppt-builder-image-library.md)

### Applicability

Follow the coordinated rollout for deployments with capability preparation
enabled on the Runtime serving `ppt_builder`. Uploading a library is optional.

### Prerequisites

The `fred-agents` image ships a new Python dependency, `resvg-py` (self-contained
wheel, no system library), used to rasterise SVG files.

### Configuration

No configuration changes are required. When the preparation's vision model is
available, preparing a library makes one vision call per image (four at a time)
to describe it; an agent saved with `use_vision` off skips it. A refused call is
retried after 5, 15, 30 then 60 seconds, within 15 minutes for the whole library:
a provider quota per minute slows the preparation down instead of leaving images
undescribed. Knowledge Flow's vision endpoint now answers `429` when the provider
rate-limits it (it answered `503`).

### Upgrade

The platform library is a separate slot (`ppt_builder` / `images`) next to the
template. The runtime declares a new preparation rules version. Update the
Control Plane and finish rolling out the preparation workers before routing
agent requests to the new runtime. The updated workers can finish work
created under the previous numeric template rules version. If a preparation
was rejected during a mixed rollout, retry after the workers are current.
Existing successful preparations remain readable.

### Validation

In Features > Generate a presentation > Platform settings, upload a ZIP of
images: the card shows the image count once prepared. In a chat with an agent
that has no template of its own, ask for a deck that needs one of those images,
worded differently from its file name: the agent finds it with
`search_presentation_images`. Then try a second ZIP with only an invalid entry.
The replacement shows its ignored-file report. Discarding it keeps the original
catalogue available to agents that inherit the platform library. In the agent
form, save and remove a private ZIP, then verify the effective library in chat.

### Rollback

Use the normal rollback procedure. Uploaded libraries stay in the asset store
and are ignored by the previous version.

### Limitations

Without a vision model, images are searched by their file name only, like the
images still undescribed when the 15-minute budget runs out. The agent
searches with English words; a picture matches on whole words (or their
plural) and must score at least half of the best match. SVG sources are
sanitised (no script, embedded or external image) and rasterised to fit within
1,024 pixels. The ZIP can be up to 64 MiB. An agent's PPTX and ZIP share the
existing 64 MiB total preparation limit.

## Connect external MCP servers using OAuth discovery

Impact: **minor** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.23.0/docs/swift/ops/migrations/mcp-oauth-discovery.md)

### Applicability

Swift runtimes using external Streamable HTTP MCP servers with personal OAuth.
Existing pre-registered clients and enterprise ID-JAG settings can stay in place.

### Prerequisites

Keep the [runtime OAuth configuration](https://github.com/ThalesGroup/fred/blob/code/v3.23.0/docs/swift/ops/migrations/mcp-oauth.md), shared SQL database and
Fernet key. Use a public HTTPS runtime base on the frontend origin. The MCP
must advertise its resource URL, an authorization server and support for PKCE
S256. The authorization server must accept a public client through one of the
[MCP registration methods](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/client-registration).

### Configuration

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

### Upgrade

Roll out the updated runtime and charts to all replicas before simplifying a
catalog entry. Changing from a fixed client to discovery requires a new sign-in.
The existing `runtime_mcp_oauth` table stores registrations and per-user grants.

### Validation

Enable the capability for the team, select it on a test agent and connect in
the chat's external tool menu. Verify that only the connected account can call
the tool. The local Compose example `oauth-ping` uses DCR over loopback HTTP.
Expect `oauth_ping` to return `mcp-oauth-pong` before and after the 60-second
access token lifetime. The separate `oauth-ping-keycloak` entry uses a fixed client.

### Rollback

Restore `settings.oauth.issuer` and `settings.oauth.client_id` or remove the
discovered entries before rolling back. Keep the existing OAuth table and key.

### Limitations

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

## Presentation builder image library: review fixes

Impact: **none** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.23.0/docs/swift/ops/migrations/ppt-builder-image-library-review-fixes.md)

The fixes ship with the fred-agents image and need no operator step beyond the image library rollout in this release.

See the source note for applicability, validation and rollback.
