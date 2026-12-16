---
schema: 1
title: "Show document names and paginated reading progress in Weaver traces"
impact: none
configuration: none
configuration_reason: "The frontend derives names and reading cues from existing recorded messages."
no_action_reason: "No API, storage, deployment setting or migration changes are required."
---
## Applicability

Fresh Weaver installations deploying this frontend change.

## Prerequisites

No additional prerequisites beyond the normal deployment procedure.

## Configuration

No configuration changes are required.

## Upgrade

Deploy Fred normally. Upgrades from Swift or earlier Weaver installations remain unsupported.

## Validation

Expand an answer's execution trace. A completed document read shows its known
filename below the action. Paginated reads identify the start, another passage
or the exact same passage read again after an earlier completed read in that turn.
Reopening the conversation reconstructs the same cues from saved results.

## Rollback

Use the normal rollback procedure; this change introduces no data migration.

## Limitations

Unknown names retain a generic action. Pending and unapproved calls do not reveal
the target name. Partial admin history cannot establish an initial read. Cues
describe recorded passages, not a guarantee that the agent understood the document.
