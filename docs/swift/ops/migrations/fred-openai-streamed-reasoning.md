---
schema: 1
title: "Restore streamed model reasoning in managed chat"
impact: none
configuration: none
configuration_reason: "The existing OpenAI-compatible client now preserves the reasoning fields it receives using the current model profiles."
no_action_reason: "The updated agent pod emits the existing thought events with the same history schema during new turns."
---

## Applicability

Agent pods serving managed chat with OpenAI-compatible models that stream reasoning.

## Prerequisites

Use a model profile that already supports reasoning.

## Configuration

Keep the existing model profile and reasoning settings.

## Upgrade

Deploy the updated agent pods with the normal rollout procedure.

## Validation

Send a new message with reasoning enabled and check that thinking appears during
streaming and remains visible when you reopen the conversation.

## Rollback

Use the normal agent pod image rollback procedure.

## Limitations

The fix applies to new turns. Earlier turns that omitted reasoning have no
stored thought to display.
