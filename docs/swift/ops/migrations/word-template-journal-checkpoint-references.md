---
schema: 1
title: "Store Word template checkpoint journal references"
impact: minor
configuration: none
configuration_reason: "The journal uses the existing Word template asset table and Runtime database connection."
---

## Applicability

Runtimes with the Word template capability installed.

## Prerequisites

Back up the Runtime database. Install Word template in the Runtime migration job.

## Configuration

Use the existing Runtime database connection.

## Upgrade

Pause Word template editing and fork preparation and drain Runtime replicas.
Run the Runtime migration, then start the updated replicas. Revision
`4f7bdce039a1` moves active operation batches into existing Word template
assets and preserves their order, author, and text.

## Validation

Open a template document with an existing edit history. Edit text and replace
an image, then fork before and after the edit. Download both DOCX versions
and confirm that their contents match the selected checkpoints.

## Rollback

Drain the Runtime again before downgrading. The revision restores the active
operation batches. Restore the backup to recover older checkpoint formats
and their matching schema.

## Limitations

Use a fresh conversation when testing native snapshots from earlier fork
drafts. Distinct journal batches are retained until their conversation is
erased.
