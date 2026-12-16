---
schema: 1
title: "Start the document extraction subprocess about 7 seconds faster"
impact: none
configuration: none
configuration_reason: "Only module import timing changes inside Knowledge Flow; no configuration keys, defaults or chart values change."
no_action_reason: "Heavy libraries (torch, paddleocr, docling) are now imported when the processor that needs them runs instead of at subprocess startup; behaviour and outputs are unchanged, so a normal deployment is enough."
---
## Applicability

Existing Fred deployments upgrading to this release.

## Prerequisites

No additional prerequisites beyond the normal deployment procedure.

## Configuration

No configuration changes are required.

## Upgrade

Deploy Fred normally; no additional operator or user action is required.

## Validation

Ingest a DOCX and a PDF document: both complete as before, and the worker log
shows a shorter delay between the extraction subprocess start and the extraction itself.

## Rollback

Use the normal rollback procedure; this change introduces no data migration.

## Limitations

A PDF extracted with docling still pays the docling import (about 4 seconds) when
its extraction starts, since that processor genuinely needs it.
