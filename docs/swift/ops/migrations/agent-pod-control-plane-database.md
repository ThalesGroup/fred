---
schema: 1
title: "Let agent pods keep runtime data in their own database"
impact: minor
configuration: production
configuration_reason: "Adds the optional AgentPodConfig key storage.control_plane_database, unset by default; bundled chart values keep their current behavior and the regenerated schemas only accept the new key."
---
## Applicability

Fred deployments upgrading to this release. The optional activation concerns
agent pods built on the published fred-runtime packages, such as an
application's own agents, that keep their runtime data in a dedicated database
while user and M2M authentication and ReBAC are enabled. fred-agents and other
pods that already use the Control Plane database need no action.

## Prerequisites

For the optional activation: the pod's database and the Control Plane database
are on the same PostgreSQL server, reachable with the pod's `storage.postgres`
host, port, user and `FRED_POSTGRES_PASSWORD`. Back up both databases before
changing grants or moving data.

## Configuration

No change is required. To activate, set
`configuration.storage.control_plane_database` to the Control Plane database
name (for example `fred`) and keep `configuration.storage.postgres.database`
on the pod's own database. Unset, the pod reads Control Plane tables through
`storage.postgres`, as before.

## Upgrade

Deploy Fred normally. To activate for an agent pod:

1. Create or keep the pod's database on the Control Plane PostgreSQL server.
   A database on another server must first be moved there (dump and restore).
2. In the Control Plane database, grant the pod's role: `SELECT` on `users`,
   `teammetadata`, `platform_access_settings`, `platform_access_users`,
   `platform_access_removals`, `platform_access_links`,
   `platform_access_link_joiners` and `platform_access_pending_emails`;
   `INSERT, UPDATE` on `users`; `INSERT` on `platform_access_users`; `DELETE`
   on `platform_access_pending_emails`.
3. Run `python -m fred_runtime migrate` against the pod's own database.
4. Set `storage.control_plane_database` and restart the pod.

Each replica opens a second pool sized like `storage.postgres`; check
`max_connections` on the server.

## Validation

The pod starts without `[SCHEMA] platform-access` errors. An admitted user can
chat with its agents, and a user removed from the platform receives
`403 platform_access_denied`. Conversation history is written to the pod's own
database.

## Rollback

Unset `storage.control_plane_database` and restore the previous pod release.
Grants can stay or be revoked. A pod rolled back to an older package set may
not recognize newer runtime revisions recorded in its own database; validate
that transition before rolling back.

## Limitations

Both databases must be on one PostgreSQL server with the same credentials. The
pod keeps the Control Plane rights listed above, including writes needed by
admission.
