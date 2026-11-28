---
schema: 1
title: "Send edited documents and calling-agent turns as labelled context data, and escape data in platform notices"
impact: none
configuration: none
configuration_reason: "Only how the agent runtime builds model messages changes; no configuration key, default or chart value changes."
no_action_reason: "The change applies to new model calls after a normal deployment; it adds no migration, stored format or API change."
---
## Applicability

Existing Fred deployments upgrading to this release.

## Prerequisites

No additional prerequisites beyond the normal deployment procedure.

## Configuration

No configuration changes are required.

## Upgrade

Deploy Fred normally; no additional operator or user action is required.

## Validation

Edit a writable document by hand, then ask the agent about the change: its answer reflects the edited text and the conversation shows no extra user message.

## Rollback

Use the normal rollback procedure; this change introduces no data migration.

## Limitations

Text that capabilities add to the system prompt is not yet escaped; a later change of issue #3731 covers it.
