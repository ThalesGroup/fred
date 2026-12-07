---
schema: 1
title: "Edit and delete queued chat messages"
impact: minor
configuration: none
configuration_reason: "The change adds columns to runtime session history and new runtime and frontend behavior, but no deployment values, secrets or permissions."
---
## Applicability

Deployments that use managed chat and allow people to queue messages while an
agent turn is running. Existing delivered messages are unaffected.

## Prerequisites

Use the normal database backup and migration procedure. All runtime replicas
must share the migrated session history database before the new frontend is
made available.

## Configuration

No configuration values, permissions or secrets change. The queued-message
actions are available from the updated frontend after the runtime rollout.

## Upgrade

1. Apply runtime Alembic migration `e4c927d618ab` with the normal migration job.
   It adds claim ownership and expiry columns to the existing session history
   table.
2. Roll out the updated runtime to every replica and wait until older replicas
   have stopped serving requests.
3. Roll out the updated frontend. Keep the frontend actions unavailable until
   step 2 is complete, including during a staggered or retried rollout.

## Validation

While a managed chat turn is active, queue messages and edit an accepted queued
message in the composer. Confirm that it retains its rank, is skipped while
editing, and is considered before later waiting messages after Save or Cancel.
Reload during an edit to confirm it resumes. Delete another queued message and
confirm it is not delivered. Confirm that an already taken message cannot be
edited or deleted.

## Rollback

Roll back the frontend first so it no longer offers the actions. Save or cancel
any edits still in progress before rolling back runtime replicas. Retain the
additive database columns during an application rollback; remove them only as
part of a coordinated database downgrade after the newer runtime is stopped.

## Limitations

Older runtime replicas do not record when a queued message has been taken, so
the frontend actions cannot safely be exposed while those replicas still serve
requests. An edit left in progress when reverting to an older runtime may stay
paused until it is resolved with the updated runtime.
