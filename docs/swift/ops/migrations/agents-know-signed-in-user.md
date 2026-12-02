---
schema: 1
title: "Agents know the name and email of the signed-in user"
impact: none
configuration: none
configuration_reason: "The agent pod reads the name and email from the verified token it already receives; no configuration key or default changes."
no_action_reason: "No data, schema or API migration: the pod adds one sentence to each model call's system prompt after a normal deployment."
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

In a conversation, ask an agent "What is my name?": it answers with the first
and last name of the signed-in Keycloak account.

## Rollback

Use the normal rollback procedure; this change introduces no data migration.

## Limitations

The person's name (given and family name, or username) and email now reach the
configured model provider in the system prompt, and any trace capture that
records prompts. Service accounts and workload-asserted people are never named.
There is no switch to turn this off in this release.
