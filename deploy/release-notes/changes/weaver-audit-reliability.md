---
schema: 1
title: "Preserve Wiki decisions and recover completed filesystem acknowledgements"
impact: minor
configuration: none
configuration_reason: "The fixes reuse existing Wiki, filesystem, projection and logging configuration."
---
## Applicability

Fred v5 Weaver fresh installations. Upgrades from Swift or earlier Weaver installations are not supported.

## Prerequisites

Deploy matching frontend, Control Plane, Agent Pod and Knowledge Flow components.

## Configuration

No environment variable, secret or Helm value is added.

## Upgrade

Use the normal fresh-install deployment procedure. Role audit events now distinguish
an uncommitted SQL write from a committed change: `authz.relation.grant_written`
and `authz.relation.revoke_written` carry `outcome: uncommitted`.
Update security-log searches that use the former `granted` / `revoked` event
names or assume that these events prove a committed role change.

## Validation

- Confirm two Wiki proposals with one stale revision. Keep the published result,
  withdraw the conflicting proposal and continue the chat; each result must remain truthful.
- Retry a chat continuation after publication. Refusing the batch must not claim
  that already published content was cancelled.
- Check that agent edits cannot empty a typed page, and that moving a section
  preserves fenced code blocks and the page's existing type.
- After a temporary SQL outage following a successful conversation-file write,
  restore SQL and verify that acknowledgement completes without replaying the write.
- Check document ingestion and ordered chunk retrieval with the configured vector backend.

These are functional acceptance steps, not a record of completed deployed validation.

## Rollback

Restore the matching previous component versions through the normal deployment
procedure. This change introduces no data migration.

## Limitations

A process crash before filesystem acknowledgement, or an uncertain remote write,
still blocks erasure. Elapsed time is not proof that a late write is impossible.
Pre-commit role audit events do not prove that the surrounding SQL transaction committed.
End-to-end and integration-platform acceptance remain required.
