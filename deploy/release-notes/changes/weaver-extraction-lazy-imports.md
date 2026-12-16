---
schema: 1
title: "Defer heavy libraries until document processing needs them"
impact: none
configuration: none
configuration_reason: "Only Python import timing changes in the Knowledge Flow worker; configuration keys, defaults and chart values are unchanged."
no_action_reason: "Extraction children defer text splitting, PaddleOCR and Docling imports until their respective processing paths run; normal deployment suffices."
---
## Applicability

Fresh Weaver installations using Knowledge Flow document ingestion.

## Prerequisites

No additional prerequisites beyond the normal deployment procedure.

## Configuration

No configuration changes are required.

## Upgrade

Deploy the worker normally. This change adds no operator action or migration.
Upgrades from Swift or earlier Weaver installations remain unsupported.

## Validation

Ingest a text document and a PDF with the configured processing profile; both
should produce their usual previews. Local regression checks exercise extraction
children with all three profiles and prohibit unused heavy imports and network access.

## Rollback

Revert the worker code change through the normal deployment procedure; it changes no stored data.

## Limitations

PDF extraction with Docling and image OCR still load their libraries when used.
No startup-time measurement or deployed ingestion acceptance is claimed here.
