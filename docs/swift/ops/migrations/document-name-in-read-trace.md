---
schema: 1
title: "Show document names in reading steps"
impact: none
configuration: none
configuration_reason: "The trace uses file names from the existing attachment inventory and recorded messages."
no_action_reason: "The chat already loads the attachment inventory and the recorded tool calls contain document references."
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

Ask an agent with document reading enabled to read an attachment. Expand the
trace and check the attachment name in the reading step. Open the step and
check the same name under Request. Reopen the conversation and check both views.

## Rollback

Deploy the previous frontend through the normal rollback procedure.

## Limitations

The trace uses a generic reading label when the available conversation data
cannot identify the file. The administrator replay uses its authorized transcript.
