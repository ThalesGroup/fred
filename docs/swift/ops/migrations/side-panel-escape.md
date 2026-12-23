---
schema: 1
title: "Dismiss lists and tooltips before closing a side panel"
impact: none
configuration: none
configuration_reason: "Keyboard handling uses existing browser events without any new settings."
no_action_reason: "Only the frontend handles these key presses. Stored data and tour progress remain compatible."
---
## Applicability

Fred side panels and applications using the shared UI components.

## Prerequisites

No additional prerequisites.

## Configuration

No configuration changes are required.

## Upgrade

Deploy the frontend normally. Applications that bundle the UI package
receive the fix when rebuilt with the updated package.

## Validation

With a list or tooltip open in a side panel, press Escape. Only the list
or tooltip should close. During a guided tour, closing the panel with
Escape should leave the current step open.

## Rollback

Restore the previous frontend build. No data restoration is required.

## Limitations

The fix applies to the shared Select and Tooltip components. Custom
keyboard handlers in hosted applications remain under their control.
