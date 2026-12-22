---
schema: 1
title: "Prepare conversation forks on a single-user SQLite workstation"
after: [shared-development-sqlite]
impact: minor
configuration: local
configuration_reason: "The development configuration.yaml files opt into local-dev forks and select the memory scheduler in Control Plane as in Knowledge Flow. All three applications use the shared development database. PostgreSQL uses its existing shared database. Production values and the Temporal worker are unchanged."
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

You can keep the `config/.delegation.local.json` files generated for Keycloak.
The single-user profile ignores files discovered by Make. If you also exported
`FRED_LOCAL_DELEGATION_FILE` explicitly, unset it before switching profiles.
See [local delegation](../../../../scripts/README-local-delegation.md).

## Upgrade

1. Use the same home directory and development `configuration.yaml` files.
   Knowledge Flow checks session ownership in the [shared SQLite database](shared-development-sqlite.md).
   The first launch creates it if missing. Old per-service data stays separate.
2. Run `CONFIG_FILE=./config/configuration.yaml make run HOST=127.0.0.1`. The root
   command upgrades all schemas before starting the services. For custom
   paths, use one database for all three services.

## Validation

Send a managed message with fred-agents. Use the branch button or send
`/fork`. Check the 202 response and the spinner in the chat during copying.
Verify that the composer becomes available when the branch is ready and send another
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
