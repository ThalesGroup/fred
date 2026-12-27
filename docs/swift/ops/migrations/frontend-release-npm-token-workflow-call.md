---
schema: 1
title: "Pass NPM_TOKEN through frontend release workflow_call"
impact: none
configuration: none
configuration_reason: "Only GitHub Actions frontend package release workflows and release documentation change; runtime Fred deployment configuration is unaffected."
no_action_reason: "This change only affects GitHub Actions CI publishing of frontend npm packages and requires no operator or runtime upgrade action."
---
## Applicability

Existing Fred deployments upgrading to this release.

## Prerequisites

No additional prerequisites beyond the normal deployment procedure.

## Configuration

No configuration changes are required.

## Upgrade

Deploy Fred normally; no additional operator or user action is required.

## Validation

Run `node --test libs/frontend/tests/ci-selection.test.mjs` and confirm all workflow contract assertions pass.

## Rollback

Use the normal rollback procedure; this change introduces no data migration.

## Limitations

No additional migration limitations identified for this change.
