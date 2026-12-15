---
schema: 1
title: "Expand generated file panels in conversations"
impact: none
configuration: none
configuration_reason: "The generated file panel width is controlled in the browser."
no_action_reason: "The new control changes the conversation layout only."
---

## Applicability

Upgrades of Fred deployments with generated file previews in conversations.

## Prerequisites

No additional prerequisites beyond the normal deployment procedure.

## Configuration

The control is available by default.

## Upgrade

Deploy the frontend through the normal upgrade procedure.

## Validation

Open a generated file in a desktop window. Expand the panel beside the left
sidebar, then restore the split view and check that the same file stays open.

## Rollback

Use the normal frontend rollback procedure.

## Limitations

On narrow viewports, the panel already fills the screen.
