---
schema: 1
title: "Support styled Excel sheets and matching previews"
impact: none
configuration: none
configuration_reason: "The existing spreadsheet capability writes the workbook and its preview through the same file store."
no_action_reason: "The updated runtime can read existing workbook specs and previews. The file store and database schema require no changes."
---

## Applicability

Deployments with the spreadsheet capability enabled.

## Upgrade

Deploy the runtime and frontend together through the normal upgrade procedure.
During a rolling upgrade, a revision of a newly styled workbook can fail if it
reaches an older runtime replica. Retry that revision once the rollout finishes.

## Validation

Ask an agent with the spreadsheet capability to generate a workbook with a
merged title, a colored header and a highlighted total. Compare those cells in
the read-only chat preview and the downloaded Excel file.

## Rollback

Use the normal rollback procedure. Workbooks already downloaded keep their
styles. The older runtime cannot revise the saved spec of a workbook with a
layout, and the older preview cannot render its layout. Reapply the update to
resume revisions from the saved styled spec.
