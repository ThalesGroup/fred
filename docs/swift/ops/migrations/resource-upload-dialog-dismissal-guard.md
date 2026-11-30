---
schema: 1
title: "Guard resource ingestion dialog selection after outside clicks"
impact: none
configuration: none
configuration_reason: "Only regression coverage and UX documentation change; no configuration keys or defaults change."
no_action_reason: "The dialog already ignores outside clicks; this PR changes no runtime behavior."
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

Drag two files from the OS file manager into a Resources folder. Click Fred
outside the ingestion dialog. Both files and the import action remain
available; Cancel closes the dialog.

## Rollback

No runtime rollback is needed. Revert the test and UX documentation if required.

## Limitations

This PR does not bring the browser to the foreground after an OS-file drop.
