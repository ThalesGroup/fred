---
schema: 1
title: "Show document names in reading steps"
impact: none
configuration: none
configuration_reason: "The trace uses the existing attachment inventory, recorded messages and document metadata API."
no_action_reason: "The frontend uses the same conversation records and corpus metadata already available to authorized users."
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
Repeat with an ingested corpus document selected directly in the chat and check
the name after the read succeeds.

## Rollback

Deploy the previous frontend through the normal rollback procedure.

## Limitations

The trace uses a generic reading label when the available conversation data
cannot identify the file. The administrator replay uses its authorized transcript.
