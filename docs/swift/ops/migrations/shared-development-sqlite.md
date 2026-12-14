---
schema: 1
title: "Use one SQLite database for the development stack"
impact: minor
configuration: local
configuration_reason: "The three development configuration.yaml files now select ~/.fred/fred.sqlite3. Existing data in separate local SQLite files is not imported. PostgreSQL and Helm settings are unchanged."
---

## Applicability

Control Plane, Knowledge Flow and fred-agents running on one workstation
with the default development configuration. PostgreSQL deployments are
unaffected.

## Prerequisites

Stop any older development services before switching checkouts. Keep the
old files if you need to return to the previous workspace.

## Configuration

Run all three services under the same OS user. Each development configuration
sets `storage.postgres.sqlite_path` to `~/.fred/fred.sqlite3`. Remove unrelated
`DATABASE_URL` and `ALEMBIC_CONFIG_FILE` overrides. Set `OPENSEARCH_PASSWORD`
in the Knowledge Flow `.env` file for its configured OpenSearch block.

## Upgrade

From the repository root, run:

```bash
export CONFIG_FILE=./config/configuration.yaml
make run HOST=127.0.0.1
```

The root command creates the shared database if missing and runs each
service's migrations in order before starting the APIs. An existing shared
database is upgraded in place. If starting services separately, run
`make db-upgrade` at the root first and export the same `CONFIG_FILE` in
every terminal.

In VS Code, **All Services** runs the root migrations with the development
configuration even if an application's `.env` selects production. The task
clears `DATABASE_URL` and `ALEMBIC_CONFIG_FILE` for this launch only. It
starts the APIs and frontend on loopback without Temporal workers.
**All Services PROD** keeps its existing configuration and workers.

**The first startup with no shared database starts a fresh SQL workspace.**
Previous conversations, agents and metadata in the following files are not
imported. Startup leaves these files untouched even if they contain
overlapping tables.

- `~/.fred/control-plane/control_plane.sqlite3`
- `~/.fred/knowledge-flow/knowledge-flow.db`
- `~/.fred/fred-agents/runtime.sqlite3`

## Validation

Check that all three services start. Create a conversation and check that
its history is available after restarting with the same configuration.

## Rollback

Stop the services and return to the previous checkout and configuration to
use the old databases. Changes made in the shared database stay there.

## Limitations

There is no synchronization between the old and new databases. Changing
the SQL path does not move or reset generated files, object storage or
vector indexes. Use PostgreSQL for replicated deployments.
