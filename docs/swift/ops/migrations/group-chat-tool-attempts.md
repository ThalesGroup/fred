---
schema: 1
title: "Group consecutive tool attempts in chat"
impact: none
configuration: none
configuration_reason: "The chat projects its recorded tool calls into groups using the existing trace data."
no_action_reason: "Saved conversations and live responses display the groups after a normal frontend upgrade."
---
## Applicability

Deployments upgrading to the grouped-tool presentation. For a target version
that includes [chat progress messages](3982-chat-progress-messages.md), use its
validation procedure for the flat activity trace and reasoning panel.

## Prerequisites

Use the normal deployment prerequisites.

## Configuration

This behavior uses the existing chat configuration.

## Upgrade

Deploy the frontend through the normal upgrade procedure.

## Validation

Start a turn where an agent calls the same tool more than once and then
switches tools. Verify that its timeline starts collapsed and the activity
label changes when the new tool starts. Open the timeline and check that it
stays open when the turn ends. Start another turn and check that it starts
collapsed. In a turn with an approval pause, verify the confirmation label.

With animations enabled, verify that Thinking and each new tool name appear
letter by letter, followed by a subtle repeating colour wave through the
visible group and running attempt. The completed
summary displays immediately. With reduced motion enabled, verify that every
label appears immediately.

Check that the beginning of the latest reasoning appears below the collapsed
activity line before the first tool. Its first three lines remain readable as
the block streams or awaits confirmation. Select it to open the full reasoning.
Open the activity to confirm that the preview moves
into the timeline. Expand a tool group to check that each recorded reasoning
block appears once in order among the attempts. Collapse the activity again
and check that the latest preview returns, then that the completed collapsed
activity presents its duration summary.
Check that the main tool rows omit step numbers, expanded attempts retain
their numbers, and inline outcomes and reasoning between tools remain visible.
Check that a completed group with all attempts failed has a red indicator.

## Rollback

Use the normal frontend rollback procedure. The saved trace can still be read
by the previous frontend.

## Limitations

Grouping applies within each turn of the managed conversation.
