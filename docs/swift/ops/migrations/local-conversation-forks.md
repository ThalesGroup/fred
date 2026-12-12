---
schema: 1
title: "Prepare conversation forks on a single-user SQLite workstation"
impact: minor
configuration: local
configuration_reason: "The development configuration.yaml files opt into local-dev forks and select the memory scheduler in Control Plane as in Knowledge Flow. Knowledge Flow now uses the Control Plane SQLite path for session and attachment access. Production values and the Temporal worker are unchanged."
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

1. Stop local services and back up existing databases before upgrading.
   Knowledge Flow previously used `~/.fred/knowledge-flow/knowledge-flow.db`.
   The default now shares `~/.fred/control-plane/control_plane.sqlite3` with
   Control Plane so it can check attachment ownership and Office reservations.
   The old file is untouched. Its data is **not imported**. If you already
   have a combined database, point both configurations at that same file.
   Keep separate data-bearing installations on their existing configurations
   until you have reconciled their data or set up a fresh local stack.
2. Run `make -C apps/control-plane-backend db-upgrade`, then
   `make -C apps/knowledge-flow-backend db-upgrade` with the same home and
   the intended development configuration for each service. Avoid an
   unrelated `DATABASE_URL` override. The Runtime keeps its own SQLite file.
3. Start the services with their usual local targets, including the Runtime
   migrations. No new tables, queue or worker are needed for local forks.

## Validation

Send a managed message with fred-agents. Use the branch button or send
`/fork`. Check the 202 response, then open the ready branch and send another
message. The source stays unchanged. With a queued message, check that the
branch includes the last completed reply. A browser credential alone must
receive 403 on the private copy route.

## Rollback

Stop the services and restore the previous development YAML files and
matching database backups together. Preserve newer data before restoring.
Removing the local client ID disables local forks. Rotate the key by removing
it while all three services are stopped.

## Limitations

FastAPI runs a local copy after the HTTP response. A process stopped mid-copy
leaves a reservation that expires five minutes after the attempt started.
Open that branch and retry preparation. Unlinked replies and unsupported
runtimes remain ineligible. Use Temporal and workload identities for shared
or replicated deployments.
