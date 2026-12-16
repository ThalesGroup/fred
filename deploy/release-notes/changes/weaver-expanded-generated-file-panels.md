---
schema: 1
title: "Expand generated-file panels within the conversation"
impact: none
configuration: none
configuration_reason: "The existing frontend drawer provides the expanded view without a new setting."
no_action_reason: "Normal frontend deployment adds the expand and restore controls; no data migration or operator action is required."
---
## Applicability

Weaver conversations with generated Word, PowerPoint, spreadsheet or HTML files.

## Prerequisites

No additional prerequisites beyond the existing capability requirements.

## Configuration

No configuration changes are required.

## Upgrade

Deploy the frontend normally.

## Validation

Open a generated file, expand its panel, then restore the split view. Verify
that the selected file and pending edits remain intact, the previous width
returns, and the navigation sidebar keeps its state. Check a narrow window too.

## Rollback

Restore the previous frontend version. This change introduces no data migration.

## Limitations

This changes the display of existing capabilities only. Local automated checks
do not establish acceptance on a deployed platform.
