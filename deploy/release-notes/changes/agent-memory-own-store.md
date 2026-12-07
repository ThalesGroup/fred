---
schema: 1
title: "Agent memory moves to its own store, with member proposals"
impact: minor
configuration: none
configuration_reason: "The change is a Control Plane migration and application code shipped in the existing images; no environment variable, secret or chart value is added or changed."
---
## Applicability

Weaver deployments that already ran the governed agent notes migration (0064)
and upgrade Control Plane, fred-agents and frontend.

## Prerequisites

None beyond the usual Control Plane schema-owner identity.

## Configuration

No configuration change.

## Upgrade

Run `control-plane initialize-schema` with the normal schema-owner identity to
apply migration 0066 before starting the new Control Plane. It deletes the
agent notes Wiki pages and their revisions created by 0064, restores the
previous Wiki constraints, and creates the `agent_memory_note` and
`agent_memory_proposal` tables. Agent notes written with 0064 are not carried
over. Then deploy fred-agents and the frontend.

## Validation

`control-plane initialize-schema` reports migration 0066 applied and the
Control Plane starts. On an agent with the Memory capability, an editor's
"remember" shows in the Memory tab; a member's request shows under "To review"
until an editor approves it.

## Rollback

Roll back Control Plane, fred-agents and frontend together. An older Control
Plane binary rejects the newer SQLx migration history; restore a matching
pre-upgrade database backup with the prior binaries. Do not remove migration
receipts manually.

## Limitations

Agent notes written as Wiki pages before this upgrade are deleted, not migrated.
