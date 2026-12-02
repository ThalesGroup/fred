---
schema: 1
title: "Record checkpoint links for completed managed replies"
impact: minor
configuration: none
configuration_reason: "The runtime history migration changes the database schema and requires no configuration keys or defaults."
---
## Applicability

Existing Fred deployments upgrading to this release.

## Prerequisites

Confirm the runtime migration job can alter the `session_history` table.

## Configuration

Use the existing deployment configuration.

## Upgrade

Run the packaged runtime Alembic upgrade before rolling out the updated
runtime pods. The migration adds nullable checkpoint, composer selection and
fork receipt columns and leaves old rows empty.

## Validation

Confirm the runtime Alembic upgrade succeeds, then complete a managed chat
exchange and reload its history.

## Rollback

Roll back the runtime pods first. Keep the nullable columns for an application
rollback. A schema downgrade drops the stored checkpoint links, selections,
and fork receipts.

## Limitations

Older replies have empty checkpoint links. The fork action requires the
Control Plane preparation workflow and the chat integration.
