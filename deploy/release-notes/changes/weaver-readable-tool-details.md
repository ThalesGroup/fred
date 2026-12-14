---
schema: 1
title: "Show meaningful recorded tool details in conversation traces"
impact: none
configuration: none
configuration_reason: "The existing trace drawer projects recorded tool data without additional settings."
no_action_reason: "Normal deployment of matching frontend and document capability packages is sufficient; no migration or historical data rewrite is required."
---

## Applicability

Weaver's initial release. Upgrades from Swift or an older Weaver are unsupported.

## Prerequisites

The existing managed conversation trace and authorized history access.

## Configuration

No additional endpoint, storage or configuration.

## Upgrade

Use the normal fresh-install deployment procedure. Document extraction now retains
its available item and processed-chunk counts in the recorded result text.

## Validation

Open a document, search, table, web and generated-file tool step, including in a
saved conversation. Verify useful localized facts alongside the existing rich
views. Check pending, empty and failed calls and an unfamiliar external tool.
Unapproved inputs and raw provider failures must not appear. Repeat on a narrow
viewport and in both supported languages.

## Rollback

Redeploy the previous matching packages; stored conversation data is unchanged.

## Limitations

Only recorded information is displayed. Older extraction results without counts
do not gain invented statistics. Unknown tools use a safe status fallback.
Synthetic browser examples do not establish deployed end-to-end reception.
