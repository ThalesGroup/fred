---
schema: 1
title: "Use one SQLite database for the development stack"
impact: minor
configuration: local
configuration_reason: "The three development configuration.yaml files now select ~/.fred/fred.sqlite3. Existing workstations require an offline copy before startup. PostgreSQL and Helm settings are unchanged."
---

## Applicability

Control Plane, Knowledge Flow and fred-agents running on the same development
machine with the default SQLite settings. Keep vector indexes, object storage
and generated files in their existing directories. Tests with disposable
databases and deployments using PostgreSQL need no action.

## Prerequisites

Stop all three services, workers and other writers. Back up the entire
`~/.fred` directory. Allow space for a second copy of the SQL data. Use the
same OS user, a private home, Python 3 and a local disk supporting hard links.
Only import trusted local files. The tool replays their schema definitions.

## Configuration

Each service sets `storage.postgres.sqlite_path` to `~/.fred/fred.sqlite3`.
Remove unrelated `DATABASE_URL` and `ALEMBIC_CONFIG_FILE` overrides. In each
terminal, run `export CONFIG_FILE=./config/configuration.yaml` before using
Make. This selects SQLite even when a service's `.env` selects the Docker
Compose configuration. Set `OPENSEARCH_PASSWORD` in the Knowledge Flow
`.env` file for its configured OpenSearch block. For custom locations, use
the same absolute SQLite path in all three configurations. The copy command handles the former defaults only.

## Upgrade

1. On an existing workstation, run `make db-merge-local` once from the root.
   It copies the available files below, including their Alembic stamps,
   indexes and triggers, then checks integrity and foreign keys before
   publishing the result. It leaves the originals in place.

   - `~/.fred/control-plane/control_plane.sqlite3`
   - `~/.fred/knowledge-flow/knowledge-flow.db`
   - `~/.fred/fred-agents/runtime.sqlite3`

   Skip this step on a new installation or if the shared file already
   contains all your data. The command refuses an existing destination
   and duplicate schema objects. If the check fails, keep all files and
   resolve the conflicting paths or data before retrying. For a foreign key
   error, inspect the reported child table and parent in your backups with
   `sqlite3 -readonly FILE 'PRAGMA foreign_key_check;'`. Restore missing
   parent records from a consistent backup before retrying. Cross-service
   references can only be checked in the combined database.
2. Run `make db-upgrade` at the root before starting individual services.
   Alternatively, `make run HOST=127.0.0.1` performs these upgrades in order before
   starting any API. Each service still owns its migrations.

## Validation

Check that all three services start. Open an existing conversation, verify
its history and download a document. On a fresh installation, create a
conversation and verify it after restarting.

## Rollback

Stop the services. Restore the previous checkout, configuration and the
pre-upgrade backup together. Keep a separate copy of the new database and
files if you need changes made after the switch. There is no reverse sync.

## Limitations

SQLite serializes writers. Use PostgreSQL for replicated deployments. The
offline copy needs all writers stopped throughout the operation. Changing the
SQL path does not move files or convert Chroma's own index.
