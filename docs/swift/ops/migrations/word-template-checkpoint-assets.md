---
schema: 1
title: "Deduplicate Word template checkpoint assets and edit batches"
impact: minor
after: [conversation-fork-file-inheritance]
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

Include the Word template capability in the Runtime migration job during the
shared conversation maintenance window. Revision `4f7bdce039a1` moves current
Word bases, images, and edit batches into `cap_word_template_assets`. It
preserves the document and image bytes and each batch's order, author, and text.

## Validation

Open an existing Word template document with images and edits. Change the
text and replace an image, then fork before and after the edit and compare
the DOCX downloads. Edit one fork, remove the source, and branch again from
an inherited checkpoint.

## Rollback

Pause the same activity. Downgrading restores the base, image bytes, and edit
batches used by the current document. Restore the pre-upgrade backup if
historical checkpoints must be used on the older build.

## Limitations

For local conversations with Word template checkpoints from a previous fork
draft, start a fresh test conversation to validate the new checkpoint format.
Distinct journal batches are retained until their conversation is erased.
