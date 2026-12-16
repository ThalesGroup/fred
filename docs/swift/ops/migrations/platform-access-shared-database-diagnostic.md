---
schema: 1
title: "Clarify that platform-access readers need the shared Control Plane database"
impact: none
configuration: none
configuration_reason: "Only the startup error text and documentation change; no configuration keys or defaults change."
no_action_reason: "Deployments that start today are unaffected; the shared-database requirement for platform-access readers already applies since platform admission shipped, and this change only states it in the startup error and the database migration guide."
---
## Applicability

Existing Fred deployments upgrading to this release. Most relevant to external
agent pods built on the published fred-runtime packages with user and M2M
authentication and ReBAC enabled.

## Prerequisites

No additional prerequisites beyond the normal deployment procedure.

## Configuration

No configuration changes are required. An agent pod that enforces platform
access must already point `storage.postgres` at the shared Control Plane
database, as described in `docs/swift/ops/DATABASE_MIGRATIONS.md`.

## Upgrade

Deploy Fred normally; no additional operator or user action is required.

## Validation

Start a pod with platform access enabled against a database without the
Control Plane tables: the `[SCHEMA] platform-access` error now states that
every platform-access reader must use the shared Control Plane database.

## Rollback

Use the normal rollback procedure; this change introduces no data migration.

## Limitations

This change does not add support for a dedicated runtime-only database while
platform access is enabled.
