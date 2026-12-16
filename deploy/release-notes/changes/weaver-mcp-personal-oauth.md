---
schema: 1
title: "Add personal OAuth and workforce SSO to managed MCP connections"
impact: minor
configuration: production
configuration_reason: "Optional external MCP OAuth uses Control Plane client attestations and a dedicated Secret key; internal Knowledge Flow MCP is unchanged."
---
## Applicability

Fresh Weaver installations opting into personal OAuth for external managed MCP.
Internal MCP-only installations need no OAuth configuration or new sign-in step.

## Prerequisites

Use one public Control Plane callback on the frontend origin and shared PostgreSQL
across replicas. External client registrations and ID-JAG support, when selected,
are operator prerequisites; this change provisions no provider or registration.

## Configuration

Follow the [Control Plane reference](../../../apps/control-plane/README.md#personal-oauth-for-external-mcp-connections).
`platform.mcp_oauth` owns the public API base and confidential client attestations.
The chart supplies optional `MCP_OAUTH_ENCRYPTION_KEY` from `fred-secrets` to Control
Plane only. Supply a base64 32-byte key and client secrets with existing Secret
references. Do not copy this key to Agent Pods or Knowledge Flow.

## Upgrade

Apply the fresh-install SQLx migration chain, including `0010_mcp_oauth.sql`, before
starting the matching API. Existing Weaver/Swift upgrades remain unsupported.
No external OAuth configuration is required for internal-MCP-only installations.

## Validation

Local automated tests use disposable PostgreSQL, a loopback OAuth provider and
mock MCP endpoints. The administrator connects personally before inventory review
and publication; each user's runtime intersects that ceiling with their tools.
No external-provider reception is claimed or scheduled.

## Rollback

Disable OAuth connections before rolling back their application support. Do not
edit applied migration checksums or attempt an unsupported database downgrade.
Internal Knowledge Flow MCP requires no OAuth rollback action.

## Limitations

Changing OAuth destination/client/issuer/scopes invalidates local grants; labels
and publication do not. Rotation of the dedicated key requires coordinated replica
rollout and user reconnection, including restarted pending callbacks. Grants persist
until disconnect/invalidation/owner deletion; no general Fred account-erasure
journey exists. Ingress logs must redact callback query strings. Provider policies
can deny access independently for each resource; no shared-account fallback exists.
