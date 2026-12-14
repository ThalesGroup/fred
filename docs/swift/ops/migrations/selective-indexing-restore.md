---
schema: 1
title: "Restore only the files needed for indexing"
impact: none
configuration: none
configuration_reason: "Knowledge Flow selects indexing inputs from the existing document content store."
no_action_reason: "The stored document layout and Temporal activity inputs use the existing format."
---
## Applicability

Existing Fred deployments with Knowledge Flow ingestion.

## Prerequisites

Follow the normal deployment procedure.

## Configuration

Deploy with the existing content store and worker configuration.

## Upgrade

Deploy the Knowledge Flow API and workers as usual.

## Validation

Import a PDF and a CSV. Check that the PDF is searchable and that the CSV
dataset can be queried. For an import using object storage, check that indexing
reads the extracted text for the PDF and the original CSV for the dataset.

## Rollback

Use the normal rollback procedure.

## Limitations

This optimization applies during indexing. Uploads and extraction can still require temporary storage.
