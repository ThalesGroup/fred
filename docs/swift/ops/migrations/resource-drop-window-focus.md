---
schema: 1
title: "Bring Fred to the foreground after a resource file drop"
impact: none
configuration: none
configuration_reason: "Only frontend drop handling changes; no configuration keys or defaults change."
no_action_reason: "Existing data and APIs are unchanged; the focus request takes effect with normal deployment."
---
## Applicability

Existing Fred deployments upgrading to this release.

## Prerequisites

No additional prerequisites beyond the normal deployment procedure.

## Configuration

No configuration changes are required.

## Upgrade

Deploy Fred normally; no additional operator or user action is required.

## Validation

Drag multiple files from the OS file manager onto a Resources folder. Check that
Fred requests foreground focus and shows the ingestion dialog with those files.

## Rollback

Use the normal rollback procedure; this change introduces no data migration.

## Limitations

Browser or OS focus policy may deny the foreground request. The ingestion dialog
still retains the dropped files when the user clicks the page behind it.
