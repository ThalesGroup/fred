---
schema: 1
title: "Require Help Center maintenance alongside behavior changes"
impact: none
configuration: none
configuration_reason: "Only repository agent instructions and this migration note change; runtime configuration is unaffected."
no_action_reason: "This documentation-only workflow rule changes no runtime behavior, APIs or data and requires no deployment action."
---
## Applicability

Contributors and coding agents working on user-facing behavior changes.

## Prerequisites

No additional prerequisites beyond the normal contribution workflow.

## Configuration

No configuration changes are required.

## Upgrade

No operator or user action is required.

## Validation

Read the Help Center maintenance section in root AGENTS.md. Confirm that it
requires affected French and English articles to be maintained in the same PR
as user-facing behavior changes, alongside guided tours.

## Rollback

Revert the documentation change if needed; no data migration is involved.

## Limitations

This rule does not retroactively audit existing Help Center articles.
