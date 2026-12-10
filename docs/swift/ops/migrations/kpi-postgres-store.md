---
schema: 1
title: "KPI events can be stored in PostgreSQL instead of OpenSearch"
impact: minor
after:
  - ppt-builder-checkpoint-references
  - spreadsheet-checkpoint-specs
  - word-template-checkpoint-assets
  - writable-document-checkpoint-references
configuration: production
configuration_reason: "New optional observability.kpi.postgres block in every backend and chart schema; it defaults to disabled, so OpenSearch stays the KPI event store."
---
## Applicability

Enabling the PostgreSQL KPI store is optional after the shared upgrade.
The Control Plane upgrade applies the new schema revision even when the
PostgreSQL store stays disabled.

## Prerequisites

The Control Plane migrations run as usual (`alembic upgrade head`). The revision
`cd9f29e40d86` creates the empty `kpi_events` table, used only if the PostgreSQL
KPI store is enabled.

## Configuration

`observability.kpi.postgres` takes the fields of `storage.postgres` (host, port,
database, username, pool) plus `enabled` (default `false`). The password comes
from `FRED_POSTGRES_PASSWORD`, as for `storage.postgres`. At most one event store
may be enabled: a configuration enabling both `opensearch` and `postgres` is
rejected at startup.

To switch a deployment, configure every KPI writer: the Control Plane API and
worker, Knowledge Flow backend and worker, Fred Agents, and agent pods.

```yaml
observability:
  kpi:
    opensearch:
      enabled: false
    postgres:
      enabled: true
      host: <control-plane database host>
      database: <control-plane database>
      username: <KPI database role>  # password: FRED_POSTGRES_PASSWORD
```

The table lives in the Control Plane database, so every service must point there.
A dedicated KPI user is possible only if it shares the `FRED_POSTGRES_PASSWORD`
password with `storage.postgres`: there is no separate KPI password yet.
Grant every writer `INSERT` on `kpi_events` and `USAGE` on
`kpi_events_id_seq`. The Control Plane also needs `SELECT` and `UPDATE` on
`kpi_events` for analytics and session erasure.

## Upgrade

1. Complete the shared upgrade and Control Plane migrations while the
   PostgreSQL KPI store is disabled. To switch stores, configure the
   PostgreSQL connection on the upgraded Control Plane API and erasure workers
   with the KPI store still disabled. Wait for their rollout before enabling
   any PostgreSQL writers.
2. Switch the KPI writers using the configuration above. Keep the OpenSearch
   connection and index settings on the Control Plane API and erasure workers
   for as long as that history retains identifiers.

During a rolling restart, older pods can still write to the previous store.
Both histories stay in scope for erasure throughout the switch. To avoid any
overlap in KPI writes, pause and drain writers before changing stores, then
resume after all writers use the new store.

## Validation

With PostgreSQL enabled, open a conversation, then check that rows appear in
`kpi_events` and that Admin > Analytics and the home dashboard show the activity.

## Rollback

Re-enable `opensearch` and disable `postgres` in the same release, then roll out
the change to the writers. Retain the PostgreSQL KPI connection on the Control
Plane API and erasure workers while `kpi_events` still holds identifiable
history. Keep the upgraded Control Plane API and erasure workers until that
history is removed or anonymised if rolling back the application version as
well. Downgrading the revision drops `kpi_events` and its rows.

## Limitations

Existing OpenSearch KPI history is not copied to PostgreSQL: dashboards start
empty after the switch, and the KPI backfill command still writes to OpenSearch
only. PostgreSQL counts distinct users exactly where OpenSearch approximates
them, so small differences between the two stores are expected.
