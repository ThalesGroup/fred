---
schema: 1
title: "Remove the Conversation traces tutorial from Discover"
impact: none
configuration: none
configuration_reason: "Only the frontend tutorial catalogue changes. Trace permissions and onboarding settings are unchanged."
no_action_reason: "The guide ignores saved progress for the removed tour. Existing preferences require no migration."
---
## Applicability

Existing Fred deployments upgrading to this release.

## Prerequisites

No additional prerequisites beyond the normal deployment procedure.

## Configuration

No configuration changes are required.

## Upgrade

Deploy Fred normally.

## Validation

Sign in as a trace reader. Check that Discover omits Conversation traces
and that the technical console still opens the trace list and inspector.

## Rollback

Use the normal rollback procedure to restore the tutorial.

## Limitations

No additional migration limitations identified for this change.
