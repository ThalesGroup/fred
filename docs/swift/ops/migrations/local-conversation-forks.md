---
schema: 1
title: "Prepare conversation forks on a single-user SQLite workstation"
impact: minor
configuration: local
configuration_reason: "The development configuration.yaml files opt into local-dev forks and select the memory scheduler in Control Plane as in Knowledge Flow. The default SQLite paths are unchanged. Knowledge Flow attaches the existing Control Plane SQLite file for local session and attachment access. PostgreSQL uses its existing shared database. Production values and the Temporal worker are unchanged."
---

## Applicability

For developers using Control Plane, fred-agents and Knowledge Flow on one
workstation. Shared deployments continue to follow the
[Temporal procedure](conversation-fork-file-inheritance.md).

## Prerequisites

Run the services on loopback under one OS user with a private home directory
and a filesystem supporting POSIX permissions and hard links. Use a disposable
home for a fresh demo. Keep the workstation services private.

## Configuration

Use the development `configuration.yaml` files. They select
`security.conversation_fork_client_id: local-dev`, SQLite and disabled user,
M2M and ReBAC security without a security profile. Control Plane must bind to
loopback. As in Knowledge Flow, the development config sets
`scheduler.enabled: true` and `scheduler.backend: memory`. This also enables
the existing in-process lifecycle pass after team member removal. Disabling
the scheduler disables branching. The Temporal worker requires M2M credentials.
The fred-agents catalog entry must use `preparation_client_id: local-dev`.
Keep the three service URLs on loopback. Control Plane creates
`~/.fred/local-fork.key` with owner-only permissions on first use.

## Upgrade

The three development SQLite paths stay unchanged. Knowledge Flow keeps
documents in its own database. Its development configuration sets
`storage.control_plane_sqlite_path` to the existing Control Plane file
(`~/.fred/control-plane/control_plane.sqlite3`). SQLite attaches that file
to each Knowledge Flow application connection. This lets the existing
attachment queries and Office checks use live session rows. The Runtime
keeps history and checkpoints in its own file. No data moves.

1. With the services stopped, use the usual development `configuration.yaml`
   files and the same home directory. Clear unrelated `DATABASE_URL`,
   `CONFIG_FILE` or `ALEMBIC_CONFIG_FILE` overrides. For custom paths, match
   the Knowledge Flow setting to Control Plane's `storage.postgres.sqlite_path`.
   Omit the new setting if the two services already use a combined database.
2. Run the existing migrations before starting the services. From the
   repository root, run these commands in order.

   ```sh
   make -C apps/control-plane-backend db-upgrade
   make -C apps/knowledge-flow-backend db-upgrade
   make -C apps/fred-agents db-upgrade
   ```

3. Start the development stack with `make run HOST=127.0.0.1`. Knowledge
   Flow refuses an absent or unmigrated Control Plane file and rejects
   local tables that would hide the attached ownership records. If it
   reports a conflict, verify the paths before restarting. Preserve both
   databases if they contain data. PostgreSQL requires no changes.

## Validation

Send a managed message with fred-agents. Use the branch button or send
`/fork`. Check the 202 response, then open the ready branch and send another
message. The source stays unchanged. With a queued message, check that the
branch includes the last completed reply. A browser credential alone must
receive 403 on the private copy route. For an Office export, verify that
the copy matches the source and that erasing the branch keeps the original.

## Rollback

Stop the services and restore the previous code and configuration together.
No database rollback is needed for this change.
Removing the local client ID disables local forks. Rotate the key by removing
it while all three services are stopped.

## Limitations

FastAPI runs a local copy after the HTTP response. A process stopped mid-copy
leaves a reservation that expires five minutes after the attempt started.
Open that branch and retry preparation. Unlinked replies and unsupported
runtimes remain ineligible. Use Temporal and workload identities for shared
or replicated deployments.
