---
schema: 1
title: "Group consecutive tool attempts in chat"
impact: none
configuration: none
configuration_reason: "The chat projects its recorded tool calls into groups using the existing trace data."
no_action_reason: "Saved conversations and live responses display the groups after a normal frontend upgrade."
---
## Applicability

Deployments with the managed conversation interface.

## Prerequisites

Use the normal deployment prerequisites.

## Configuration

This behavior uses the existing chat configuration.

## Upgrade

Deploy the frontend through the normal upgrade procedure.

## Validation

Open a conversation where an agent calls the same tool more than once.
Check that the latest reasoning updates on the timeline while the group is
collapsed. Expand the group to check the order of its attempts and reasoning.
Check the inline outcomes and the reasoning between two different tools.
Check that a completed group with all attempts failed has a red indicator.

## Rollback

Use the normal frontend rollback procedure. The saved trace can still be read
by the previous frontend.

## Limitations

Grouping applies within each turn of the managed conversation.
