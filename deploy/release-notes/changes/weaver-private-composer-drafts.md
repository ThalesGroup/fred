---
schema: 1
title: "Save private Weaver drafts and create conversations on Send"
impact: major
configuration: none
configuration_reason: "Draft ownership and acceptance use the existing PostgreSQL roles, runtime connections and document storage."
---
## Applicability

Fresh Weaver installations with Managed Chat, including embedded Ralph.

## Prerequisites

Use the matching Control Plane, runtime, Knowledge Flow worker and backend,
and web client. The runtime shares the PostgreSQL database with Control Plane.

## Configuration

No new environment variables, secrets or chart settings are required.

## Upgrade

Initialize Control Plane through SQLx migration 0002 before applying the
runtime Alembic migrations through h4d5e6f7a8b9. The runtime installs a trigger
on the submission table to write the opening message and claim the turn.
Use the release's clients together. The former create-session and direct
session attachment POST operations have been removed.

## Validation

Save text and a file on a new chat. Reopen it and confirm that the draft
returns without a history entry. Send once and verify one conversation,
the file on the user message and an empty new-chat composer.

## Rollback

Return to a matching previous set of services and its separate compatible
database. Preserve the current database and object storage for recovery.

## Limitations

There is no supported upgrade or backfill from Swift or earlier Weaver
installations. Unsent private files count towards storage until discarded.
