---
schema: 1
title: "Private user context given to every agent"
impact: minor
configuration: none
configuration_reason: "The user context is personal data edited in the application; no environment variable, secret or chart value is added or changed."
---
## Applicability

Weaver deployments upgrading Control Plane, agent runtimes and frontend. This is
not a Swift database migration.

## Prerequisites

Use the normal backup and schema-owner procedure. Apply after the space
business contexts change (`0068_space_context.sql`).

## Configuration

No configuration changes are required.

## Upgrade

Run `control-plane init-schema` with the normal schema-owner identity to apply
SQLx migration `0069_user_context.sql`, then deploy matching Control Plane,
agent runtime and frontend versions. Nobody has a context after the upgrade, so
agent prompts are unchanged until a person writes one.

A person writes **My context** in their profile (at most 1,500 characters). It
is private and global to the account: every agent turn the person starts
receives it as turn context, after the system-prompt blocks, fixed at
admission. New routes: `GET`/`PUT /control-plane/v1/users/me/context`. The
runtime binding gains `user_context`, sent only when set; agent pods built on
an older `fred-sdk` reject a binding that carries it, so upgrade every agent pod
first.

## Validation

In your profile, write "I am a buyer and I prefer answers as tables." in **My
context** and save. In any conversation, ask a short comparison question: the
agent answers with a table.

## Rollback

Roll back Control Plane, agent runtimes and frontend together. An older Control
Plane binary rejects the newer SQLx migration history; restore a matching
pre-upgrade database backup with the prior binaries. Do not remove migration
receipts manually.

## Limitations

Agents called by another agent do not receive the person's context yet. Account
erasure, when implemented, must purge `user_context` with `users_preferences`.
