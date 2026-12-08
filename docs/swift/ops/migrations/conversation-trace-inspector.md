---
schema: 1
title: "Redesign the conversation trace inspector"
impact: none
configuration: none
configuration_reason: "The inspector uses the existing capture settings and access checks."
no_action_reason: "The frontend reads the existing conversation, trace, and stream APIs. Existing captures remain usable after a normal deployment."
---
## Applicability

Existing deployments with conversation trace inspection available to administrators.

## Prerequisites

No additional prerequisites beyond the normal deployment procedure.

## Configuration

No configuration changes are required.

## Upgrade

Deploy the frontend through the normal upgrade process.

## Validation

Open a conversation with a captured tool call and provider stream. Check the recorded conversation, the tool inputs and outputs, and the turn and SSE timelines.

## Rollback

Use the normal frontend rollback procedure.

## Limitations

The display depends on recorded evidence and the existing content access rules. Calculating relay P95 requires a provider-to-client correlation that current captures do not record.
