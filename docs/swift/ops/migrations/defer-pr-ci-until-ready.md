---
schema: 1
title: "Run pull request CI jobs only when ready for review"
impact: none
configuration: none
configuration_reason: "Only GitHub Actions triggers and job conditions change. Deployment settings are unchanged."
no_action_reason: "The checks run before merge and do not change deployed services, database migrations or release artifacts."
---
## Applicability

This change affects pull request checks in GitHub Actions.

## Prerequisites

No additional prerequisites are required.

## Configuration

No deployment configuration changes are required.

## Upgrade

Use the normal deployment procedure.

## Validation

Open a draft PR that changes a backend migration and confirm all CI jobs are skipped. Mark it ready for review without pushing another commit and confirm the schema, Alembic and migration note checks start.

## Rollback

Revert the workflow changes to restore the previous CI triggers. No data rollback is required.

## Limitations

GitHub may display skipped checks on drafts. Base branch pushes, merge queue checks and manual runs keep their existing behavior.
