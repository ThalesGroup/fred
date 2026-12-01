---
schema: 1
title: "Agents offer up to three starter prompts, written by the creation assistant or by their author"
impact: none
configuration: none
configuration_reason: "Starter prompts live in the existing agent tuning and reuse the creation assistant's model setting; no configuration key, default or chart value changes."
no_action_reason: "No migration: agents saved before this release read as having no starter prompts, in automatic mode, and get them at their next save."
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

Edit an agent whose system prompt is filled, change its system prompt and save: a progress dialog appears, then a new conversation with that agent shows up to three starter prompt tiles under the composer. Clicking a tile fills the message box without sending it.

## Rollback

Use the normal rollback procedure; this change introduces no data migration. Saved starter prompts stay in the agent tuning and are ignored by the previous release.

## Limitations

Starter prompts are written only for templates that support the creation assistant and when the system prompt is not empty. A failed generation is not retried until the next save that changes the system prompt or the capabilities.
