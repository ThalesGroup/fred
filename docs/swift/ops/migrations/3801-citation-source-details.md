---
schema: 1
title: "Show folder paths and chat attachments in citations"
impact: none
configuration: none
configuration_reason: "Citation cards and the detail dialog read fields already returned by document search."
no_action_reason: "Stored citations with folder paths or the attachment marker show the new labels after a normal frontend upgrade."
---
## Applicability

Existing Fred deployments upgrading to this release.

## Prerequisites

The normal deployment prerequisites apply.

## Configuration

The citation views use the existing document search configuration.

## Upgrade

Deploy Fred normally.

## Validation

Check that a card for a document in nested library folders shows one full
folder path and that its detail dialog lists the available paths. Check the
"Attachment" label on both views for a text file attached to the chat.

## Rollback

Use the normal frontend rollback procedure.

## Limitations

Folder display requires a path in the saved citation.
