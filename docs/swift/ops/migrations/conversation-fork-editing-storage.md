---
schema: 1
title: "Prepare storage for conversation editing versions"
impact: minor
configuration: none
configuration_reason: "The Runtime stores editing versions in its existing PostgreSQL database."
---

## Upgrade

Apply the Runtime Alembic revision `af7b400b6b16`. It adds an empty table for
editing snapshots and requires no backfill of earlier conversation history.

## Validation

Check that the Runtime migration reports the new revision and that the
`session_editing_versions` table exists.

## Rollback

Before deploying file inheritance, downgrade the Runtime migration to remove
the empty table. After enabling file inheritance, keep the table while existing
branches use editing snapshots or historical Office download links.
