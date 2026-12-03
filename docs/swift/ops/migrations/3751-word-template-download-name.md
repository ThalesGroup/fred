---
schema: 1
title: "Name Word-template downloads after the document and attribute them to the downloader"
impact: none
configuration: none
configuration_reason: "The Word editor receives the suggested file name in its content response, and the download sets the outgoing document's author."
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
Title-based file names take effect once the agent pods and frontend have both
been upgraded. During the rollout, downloads can use `document.docx`.

## Validation

Fill a Word template whose title contains accented letters, download it, and
check the saved file name and that File > Info shows the downloader as Author
and Last Modified By.

## Rollback

Use the normal rollback procedure; this change introduces no data migration.

## Limitations

A document without a Title paragraph or body heading is still saved as
`document.docx`.
