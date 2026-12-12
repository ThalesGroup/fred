---
schema: 1
title: "Prepare conversation forks on a single-user SQLite workstation"
impact: minor
configuration: local
configuration_reason: "The development configuration.yaml files opt into local-dev forks and select the memory scheduler in Control Plane as in Knowledge Flow. The default SQLite paths are unchanged. The full local fork test uses a shared file selected in private configuration copies. Production values and the Temporal worker are unchanged."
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

The three development SQLite paths stay unchanged. No database merge,
schema change or data transfer is part of this feature.

Knowledge Flow needs the Control Plane session tables for attachment references
and to verify Office copy and erasure requests. Separate SQLite files do not
share these rows. Running the Knowledge Flow migrations alone on an empty
file also leaves its existing startup checks for Control Plane tables unsatisfied.
The Runtime can keep its own database.

To test all three services on one database, use a disposable home and private
copies of their development configurations. From the repository root, in a
test shell with the usual local dependencies and model settings available:

```sh
test_home="$(mktemp -d)" || exit 1
export HOME="$test_home"
unset DATABASE_URL ALEMBIC_CONFIG_FILE
for service in control-plane-backend knowledge-flow-backend fred-agents; do
    mkdir -p "$HOME/$service"
    sed 's@sqlite_path: .*@sqlite_path: "~/.fred/fred.sqlite3"@' \
        "apps/$service/config/configuration.yaml" > "$HOME/$service/configuration.yaml"
done
cp apps/control-plane-backend/config/conversation_policy_catalog.yaml "$HOME/control-plane-backend/"
cp apps/fred-agents/config/models_catalog.yaml apps/fred-agents/config/mcp_catalog_external.yaml \
    apps/fred-agents/config/platform_prompt.json "$HOME/fred-agents/"
for service in control-plane-backend knowledge-flow-backend fred-agents; do
    CONFIG_FILE="$HOME/$service/configuration.yaml" make -C "apps/$service" db-upgrade || break
done
```

After all three upgrades succeed, keep that same test home for each backend.
For each service, set `service` to its directory name and run
`CONFIG_FILE="$HOME/$service/configuration.yaml" make -C "apps/$service" run HOST=127.0.0.1`.
Start the frontend as usual. The test database starts empty. Existing local
documents, conversations and Office files stay in the original home.

## Validation

Send a managed message with fred-agents. Use the branch button or send
`/fork`. Check the 202 response, then open the ready branch and send another
message. The source stays unchanged. With a queued message, check that the
branch includes the last completed reply. A browser credential alone must
receive 403 on the private copy route. For an Office export, verify that
the copy matches the source and that erasing the branch keeps the original.

## Rollback

Stop the test services, leave the test shell and start with your original
home and development configurations. Preserve any test data you need.
Removing the local client ID disables local forks. Rotate the key by removing
it while all three services are stopped.

## Limitations

FastAPI runs a local copy after the HTTP response. A process stopped mid-copy
leaves a reservation that expires five minutes after the attempt started.
Open that branch and retry preparation. Unlinked replies and unsupported
runtimes remain ineligible. Use Temporal and workload identities for shared
or replicated deployments.
