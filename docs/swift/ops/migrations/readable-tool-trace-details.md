---
schema: 1
title: "Show readable tool details in conversation traces"
impact: none
configuration: none
configuration_reason: "The frontend renders selected fields from existing tool messages using the current configuration."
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

Expand the trace in a conversation that read a document or built a PowerPoint
file. Check the character range or slide list, then reopen the saved conversation
and check the same call.

## Rollback

Deploy the previous frontend and runtime through the normal rollback procedure.

## Limitations

Previous extraction results may lack the counts used to display the extracted
items. Previous PowerPoint builds show slide details when the saved reply has a
matching preview for a single delivery.
