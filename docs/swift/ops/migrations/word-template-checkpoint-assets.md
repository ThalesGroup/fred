---
schema: 1
title: "Deduplicate Word template checkpoint assets"
impact: minor
configuration: none
configuration_reason: "The asset table uses the existing Runtime PostgreSQL connection and Word template settings."
---

## Applicability

Runtimes with the Word template capability installed.

## Prerequisites

Back up the Runtime database before the maintenance window. The migration
job needs to run with the Word template capability installed.

## Configuration

Use the Runtime PostgreSQL connection configured for Word template data.

## Upgrade

Pause Word template editing and conversation fork preparation, then drain the
running Runtime replicas before applying revision `bc31a0d4f7e9` with the
Runtime migration job. The revision moves the current Word bases and images
into `cap_word_template_assets`, preserving their bytes and metadata. Start
replicas with the new Runtime and capability before resuming activity.

## Validation

Open an existing Word template document and its images after migration.
Replace an inserted image, then fork before and after the edit. The historical
downloads should use their respective image. An edit in a fork should affect
its own document. After removing the source, open the forks and branch again
from an inherited checkpoint.

## Rollback

Pause the same activity. Downgrading restores the base and image bytes used by
the current document. Keep the upgraded schema for historical checkpoints
created with asset references, or restore a pre-upgrade database backup if
those checkpoints are required on the older build.

## Limitations

For local conversations with Word template checkpoints from a previous fork
draft, start a fresh test conversation to validate the new checkpoint format.
