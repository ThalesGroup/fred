---
schema: 1
title: "Show readable tool details in conversation traces"
impact: none
configuration: none
configuration_reason: "The frontend reads the recorded request keys and JSON results using the current configuration."
no_action_reason: "The new detail panels use existing conversation messages, and the extraction tool adds counts to its recorded text."
---
## Applicability

Existing Fred deployments upgrading to this release.

## Prerequisites

Use the normal deployment prerequisites.

## Configuration

Use the existing frontend configuration.

## Upgrade

Deploy the updated frontend and runtime through the normal procedure.

## Validation

Expand a tool trace and check the short request fields, result and preview.
If Technical details is present, check that it starts collapsed and reveals
the nested or long values on open. Reopen the saved conversation and check the
same call.

## Rollback

Deploy the previous frontend and runtime through the normal rollback procedure.

## Limitations

Previous extraction results may lack the counts used to display the extracted
items. Previous PowerPoint builds show slide details when the saved reply has a
matching preview for a single delivery.
