---
schema: 1
title: "Show readable tool details in conversation traces"
impact: none
configuration: none
configuration_reason: "The frontend renders selected fields from existing tool messages using the current configuration."
no_action_reason: "The new detail panels read existing conversation history and runtime events without any data or API migration."
---
## Applicability

Existing Fred deployments upgrading to this release.

## Prerequisites

Use the normal deployment prerequisites.

## Configuration

Use the existing frontend configuration.

## Upgrade

Deploy the updated frontend through the normal procedure.

## Validation

Expand the trace in a conversation that used a tool. Open a file search or a
document-producing call and check the requested input and recorded outcome.
Reopen the saved conversation and check the same call.

## Rollback

Deploy the previous frontend version through the normal rollback procedure.

## Limitations

The detail panel can only display fields recorded for the call.
