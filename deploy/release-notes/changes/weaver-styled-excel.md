---
schema: 1
title: "Generate styled Excel workbooks with faithful, resizable previews"
impact: none
configuration: none
configuration_reason: "The existing spreadsheet capability, workspace publication and optional vision model configuration are reused."
no_action_reason: "Normal deployment provides the workbook and preview enhancements without a new service, schema or activation setting."
---
## Applicability

Fresh Weaver installations using the spreadsheet capability.

## Prerequisites

Deploy matching Agent Pod and frontend versions through the normal procedure.
The capability must already be available to the selected agent.

## Configuration

No additional configuration is required. Styled generation works without an
image; image-assisted generation uses the existing configured vision model.

## Upgrade

Deploy normally. Workbooks keep their bounded revision source inside the XLSX and
use the existing conversation document lifecycle. No separate workbook store or
data migration is introduced. Upgrades from Swift or earlier Weaver installations
remain unsupported.

## Validation

Generate a workbook with a free-form layout, merged cells, styles, formulas and
more than 500 rows. Compare the downloaded XLSX and preview; reveal more rows,
resize and auto-fit rows and columns, and switch between sheets. Check keyboard
controls and that preview resizing does not change the downloaded file.

Revise the exact generated workbook, then fork the conversation and revise the
copied workbook independently after deleting the source conversation. Verify that
styles, formulas and applied merges remain consistent with the embedded source.

## Rollback

Use the normal application rollback procedure. No SQL migration is introduced;
retain generated workbooks as conversation documents.

## Limitations

The preview displays up to 2,000 rows per sheet in groups of 500; the downloaded
workbook retains all generated rows within the existing generation limits.
Preview size adjustments are local to the open preview. Structural changes that
cannot safely preserve layouts or formulas are rejected rather than guessed.
Automated checks do not establish acceptance on a deployed platform.
