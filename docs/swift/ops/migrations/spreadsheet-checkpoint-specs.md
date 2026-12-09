---
schema: 1
title: "Deduplicate Excel workbook specs used by conversation forks"
impact: minor
configuration: none
configuration_reason: "The workbook spec table uses the existing Runtime PostgreSQL connection."
---

## Applicability

Runtimes with the spreadsheet capability installed.

## Prerequisites

Back up the Runtime database. Run the migration job with the updated
spreadsheet capability installed.

## Configuration

Use the existing Runtime PostgreSQL connection.

## Upgrade

Pause spreadsheet editing and conversation fork preparation, then drain the
running Runtime replicas. Run the Runtime migration job. Spreadsheet revision
`9c62fb13ae70` moves the existing workbook specs into
`cap_spreadsheet_workbook_specs`, preserving the content and revision metadata
of each live workbook. Start updated Runtime replicas before resuming activity.

## Validation

Edit a workbook created before the upgrade. In a fork-enabled deployment,
create a conversation, generate a workbook, edit it and fork from the original
exchange. Edit the fork's workbook and confirm that it starts from the original
version. Erase the source conversation and repeat the edit in the fork.

## Rollback

Pause the same activity and drain Runtime replicas. Downgrading the spreadsheet
migration restores the current workbook specs to `cap_spreadsheet_workbook`.
Restore the pre-upgrade backup if you need to recover data from before the
migration. Checkpoints created after the upgrade require the upgraded schema
and capability to restore their workbook state.

## Limitations

For local conversations captured with an earlier conversation fork draft,
start a fresh test conversation to validate the new checkpoint format.
