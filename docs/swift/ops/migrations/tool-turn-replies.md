---
schema: 1
title: "Wait for completed replies in tool-enabled chat"
impact: none
configuration: none
configuration_reason: "The runtime uses the existing set of available tools to decide when to publish reply text."
no_action_reason: "The existing final event carries completed replies after the normal runtime upgrade."
---

## Applicability

ReAct and Deep agents with tools.

## Prerequisites

Use the normal deployment prerequisites.

## Configuration

The change takes effect with the agent's existing tool settings.

## Upgrade

Deploy Fred normally.

## Validation

Run a chat turn that calls a tool. Check that the reasoning trace and tool activity appear during the turn and the reply appears when the turn completes.

## Rollback

Use the normal rollback procedure.

## Limitations

For affected turns, the reply appears in full at completion. During generation, progress is visible through reasoning and tool events.
