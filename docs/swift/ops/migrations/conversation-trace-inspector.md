---
schema: 1
title: "Redesign the conversation trace inspector"
impact: none
configuration: none
configuration_reason: "The inspector uses the existing capture settings and access checks."
no_action_reason: "SSE relay data uses an optional field in the existing trace metadata. Existing captures remain usable after a normal deployment."
---
## Applicability

Existing deployments with conversation trace inspection available to administrators.

## Prerequisites

No additional prerequisites beyond the normal deployment procedure.

## Configuration

No configuration changes are required.

## Upgrade

Deploy the runtime, control plane, and frontend through the normal upgrade process.

## Validation

Open a conversation with a captured tool call and provider stream. Check the recorded conversation, the tool inputs and outputs, and the turn and SSE timelines.
Run a newly captured OpenAI-compatible Chat Completions turn with streamed text and check the relay P95 and sample count.

## Rollback

Use the normal rollback procedure for the affected components.

## Limitations

The display depends on recorded evidence and the existing content access rules. Relay P95 requires a new managed ReAct or Deep capture with correlated OpenAI-compatible Chat Completions fragments.
