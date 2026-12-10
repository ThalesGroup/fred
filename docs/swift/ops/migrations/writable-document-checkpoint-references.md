---
schema: 1
title: "Store Word document checkpoint references"
impact: minor
after: [conversation-fork-file-inheritance]
configuration: none
configuration_reason: "Document content uses the existing Runtime database connection."
---

## Applicability

Runtimes with the writable document capability installed.

## Prerequisites

Back up the Runtime database. Install the writable document capability in the
Runtime migration job.

## Configuration

Use the existing Runtime database connection.

## Upgrade

Include the writable document capability in the Runtime migration job during
the shared conversation maintenance window. Revision `d4c807f6ab21` moves
active Markdown documents into the capability's content table and preserves
their metadata.

## Validation

Open and edit an existing report. Fork before and after the edit, verify
each DOCX export, then edit one fork and verify that the source and other
fork keep their content.

## Rollback

Drain the Runtime again before downgrading. The revision restores the active
Markdown on each document. Restore the backup to recover older checkpoint
formats and their matching schema.

## Limitations

Use a fresh conversation when testing native snapshots from earlier fork
drafts. Keep in mind that a fork reads the entire prefix up to the selected
checkpoint. Only the current content and Markdown revisions referenced by
checkpoints are retained.
