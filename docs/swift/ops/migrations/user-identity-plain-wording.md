---
schema: 1
title: "Agents use the signed-in user's name when asked"
impact: none
configuration: none
configuration_reason: "Only the sentence the agent pod adds to each model call changes; no configuration key or default changes."
no_action_reason: "No data, schema or API change: the new wording ships with a normal deployment."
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

In a new conversation, ask an agent running on a small model "What is my name?":
it answers with the first and last name of the signed-in account instead of
saying it does not know.

## Rollback

Use the normal rollback procedure; this change introduces no data migration.

## Limitations

The same name and email as before reach the model provider; only the wording of
the sentence changes.
