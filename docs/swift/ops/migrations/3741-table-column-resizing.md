---
schema: 1
title: "Clarify and bound resource table column resizing"
impact: none
configuration: none
configuration_reason: "Only frontend table interactions and help text change; no configuration keys or defaults change."
no_action_reason: "Normal deployment is sufficient. Column widths remain local UI state, with no stored data, API, permission or database changes."
---
## Applicability

Fred deployments using the resource table in the Documents workspace.

## Prerequisites

No additional prerequisites beyond the normal deployment procedure.

## Configuration

No configuration changes are required.

## Upgrade

Deploy Fred normally; no additional operator or user action is required.

## Validation

Drag a separator between two labeled columns. Their shared boundary should move
while their combined width and right edge remain fixed. Double-click the
separator to restore the left column's initial proportion within the neighboring
column's minimum width. Check that the header and rows stay aligned.

## Rollback

Use the normal rollback procedure; this change introduces no data migration.

## Limitations

Resized widths are not persisted. The last labeled column has no trailing resize
handle because status and action columns retain their fixed widths.
