---
schema: 1
title: "Clarify the signed-in person in agent prompts"
impact: none
configuration: none
configuration_reason: "The agent pod reads the name and email from the verified token it already receives; no configuration key or default changes."
no_action_reason: "Only the existing identity instruction wording changes; normal deployment suffices, with no data, schema or API migration."
---
## Applicability

Weaver deployments whose agents already receive the signed-in person's name
and email from the verified token. The instruction now states these as plain
facts so small models do not mistake them for an account identity to keep secret.

## Prerequisites

No additional prerequisites beyond the normal deployment procedure.

## Configuration

No configuration changes are required.

## Upgrade

Deploy Fred normally; no additional operator or user action is required.

## Validation

In a new conversation, ask an agent "What is my name?": it should answer with
the signed-in Keycloak account's given and family name, or its username when
no name is available. Verify this with the deployed model.

## Rollback

Use the normal rollback procedure; this change introduces no data migration.

## Limitations

The person's name (given and family name, or username) and email still reach the
configured model provider in the system prompt, and any trace capture that
records prompts. Service accounts and workload-asserted people are never named.
There is no switch to turn this off in this release.
