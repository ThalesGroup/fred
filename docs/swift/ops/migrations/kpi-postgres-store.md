---
schema: 1
title: "KPI events can be stored in PostgreSQL instead of OpenSearch"
impact: minor
configuration: production
configuration_reason: "New optional observability.kpi.postgres block in every backend and chart schema; it defaults to disabled, so OpenSearch stays the KPI event store."
---
## Applicability

Existing Fred deployments upgrading to this release. Nothing changes unless an
operator enables the new PostgreSQL KPI store; the upgrade itself is ordinary
apart from a new Control Plane Alembic revision.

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

To switch a deployment, set on every service that writes KPIs (Control Plane,
Knowledge Flow backend and worker, Fred Agents, agent pods):

```yaml
observability:
  kpi:
    opensearch:
      enabled: false
    postgres:
      enabled: true
      host: <control-plane database host>
      database: <control-plane database>
      username: <user allowed to insert into kpi_events>  # password: FRED_POSTGRES_PASSWORD
```

The table lives in the Control Plane database, so every service must point there.
A dedicated KPI user is possible only if it shares the `FRED_POSTGRES_PASSWORD`
password with `storage.postgres`: there is no separate KPI password yet.

## Upgrade

Deploy Fred normally. Optional activation: run the Control Plane migration, then
apply the configuration above to all KPI writers and restart them together, so
events do not split between two stores.

## Validation

With PostgreSQL enabled, open a conversation, then check that rows appear in
`kpi_events` and that Admin > Analytics and the home dashboard show the activity.

## Rollback

Re-enable `opensearch` and disable `postgres`, then restart. Events written to
PostgreSQL meanwhile stay in `kpi_events` and are not copied to OpenSearch. The
revision can be downgraded; it drops `kpi_events` and its rows.

## Limitations

Existing OpenSearch KPI history is not copied to PostgreSQL: dashboards start
empty after the switch, and the KPI backfill command still writes to OpenSearch
only. PostgreSQL counts distinct users exactly where OpenSearch approximates
them, so small differences between the two stores are expected.
