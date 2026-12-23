---
schema: 1
title: "Show ongoing reasoning in chat with a single wave across the preview"
impact: none
configuration: none
configuration_reason: "The frontend uses the existing chat events and theme colors. No configuration keys or defaults change."
no_action_reason: "The change affects only chat presentation and works with existing conversation history and runtime versions."
---
## Applicability

Deployments using managed chat.

## Prerequisites

No additional prerequisites.

## Configuration

No configuration changes are required.

## Upgrade

Deploy the frontend normally.

## Validation

Start a task that streams reasoning and uses tools. Check that the preview
opens the side panel and a single wave crosses its lines while reasoning
streams. After the reply, open Work steps and expand the activity to find
View reasoning above the aligned tool rows. Earlier tool calls should stay
above the next progress message. With a file preview open, start another
conversation and check that the new chat opens with the panel closed.

## Rollback

Use the normal frontend rollback procedure. No stored data changes.

## Limitations

The preview stays still with reduced motion or forced colors enabled.
