---
schema: 1
title: "Name Word-template downloads after the document and attribute them to the downloader"
impact: none
configuration: none
configuration_reason: "Only the download response (file name header, document properties) and the runtime's exposed CORS headers change; no configuration keys or defaults change."
no_action_reason: "The outgoing copy is changed at download time; stored templates and snapshots are untouched, so normal deployment applies it."
---
## Applicability

Existing Fred deployments upgrading to this release.

## Prerequisites

No additional prerequisites beyond the normal deployment procedure.

## Configuration

No configuration changes are required.

## Upgrade

Deploy Fred normally; no additional operator or user action is required.
Deploy the agent pods and the frontend together: an older frontend keeps saving
the file as `document.docx`.

## Validation

Fill a Word template whose title contains accented letters, download it, and
check the saved file name and that File > Info shows the downloader as Author
and Last Modified By.

## Rollback

Use the normal rollback procedure; this change introduces no data migration.

## Limitations

A document without a Title paragraph or body heading is still saved as
`document.docx`.
