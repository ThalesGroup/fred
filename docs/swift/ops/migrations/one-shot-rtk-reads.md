---
schema: 1
title: "Fix admin self-test reads resolving with a cached or missing answer"
impact: none
configuration: none
configuration_reason: "Only frontend query handling and an ESLint rule change; no configuration keys or defaults change."
no_action_reason: "Frontend-only fix; APIs and data are unchanged, so normal deployment applies it."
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

Run the team self-test from the admin console: the "Delete the team prompt" step passes.

## Rollback

Use the normal rollback procedure; this change introduces no data migration.

## Limitations

No additional migration limitations identified for this change.
