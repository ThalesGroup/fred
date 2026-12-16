---
schema: 1
title: "Control Plane integration tests pass on weaver again"
impact: none
configuration: none
configuration_reason: "Only Control Plane integration tests change; no configuration keys or defaults change."
no_action_reason: "No product code, schema or deployment artifact changes; deployments are unaffected."
---
## Applicability

Developers running the Control Plane integration suite. Deployments are unaffected.

## Prerequisites

No additional prerequisites beyond the normal deployment procedure.

## Configuration

No configuration changes are required.

## Upgrade

Deploy Fred normally; no additional operator or user action is required.

## Validation

Run `make test-integration` in `apps/control-plane`; every test binary passes.

## Rollback

Use the normal rollback procedure; this change introduces no data migration.

## Limitations

The email processor test runs only with `CONTROL_PLANE_IT_PROCESSING`, like the
other real-processor tests. No additional migration limitations are introduced.
