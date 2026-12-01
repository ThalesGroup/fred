---
schema: 1
title: "Export all matching conversations as masked traces"
impact: none
configuration: none
configuration_reason: "The conversation trace catalog reuses the existing list and export endpoints."
no_action_reason: "Existing permissions, data and API contracts support the new action after a normal deployment."
---
## Applicability

Fred deployments using the conversation trace catalog.

## Prerequisites

The operator needs existing access to the conversation trace catalog.

## Configuration

No configuration changes are required.

## Upgrade

Deploy Fred normally.

## Validation

Filter the catalog to failed conversations across multiple pages, open **Export all**, and select **Masked export**. Verify that the ZIP includes matches from each page.

## Rollback

Use the normal rollback procedure. This change introduces no data migration.

## Limitations

The browser bundles compressed trace ZIPs up to 128 MiB in total. Narrow the filters for larger exports.
