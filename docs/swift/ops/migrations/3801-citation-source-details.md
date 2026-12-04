---
schema: 1
title: "Show folder paths and chat attachments in citation details"
impact: none
configuration: none
configuration_reason: "The citation dialog reads fields already returned by document search."
no_action_reason: "Stored citations with folder paths or the attachment marker show the new labels after a normal frontend upgrade."
---
## Applicability

Existing Fred deployments upgrading to this release.

## Prerequisites

The normal deployment prerequisites apply.

## Configuration

The dialog uses the existing document search configuration.

## Upgrade

Deploy Fred normally.

## Validation

Open a citation from a document in a nested library folder and check its full
folder path. Open a citation from a text file attached to the chat and check
the "Attachment" label.

## Rollback

Use the normal frontend rollback procedure.

## Limitations

The folder row requires a folder path in the saved citation.
