---
schema: 1
title: "Store PowerPoint Builder checkpoint references"
impact: minor
after: [conversation-fork-file-inheritance]
configuration: none
configuration_reason: "Plan payloads use the existing Runtime database connection."
---

## Applicability

Runtimes with PowerPoint Builder installed.

## Prerequisites

Back up the Runtime database. Install PowerPoint Builder in the Runtime migration job.

## Configuration

Use the existing Runtime database connection.

## Upgrade

Include PowerPoint Builder in the Runtime migration job during the shared
conversation maintenance window. Revision `2a2fcfdc91db` moves active Builder
plans into the capability's payload table.

## Validation

Edit an existing Builder presentation, then fork before and after the edit.
Check that both copies reopen at their respective versions and that either
can be edited independently.

## Rollback

Drain the Runtime again before downgrading. The revision restores the active
plan to each conversation. Restore the backup to recover older checkpoint
formats and their matching schema.

## Limitations

Use a fresh conversation to validate checkpoints created from earlier fork
drafts. Distinct Builder plans are retained until their conversation is erased.
