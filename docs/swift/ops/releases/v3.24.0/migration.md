# Migration guide - v3.24.0

Upgrade from: `code/v3.23.0`
Operational impact: **minor** (minimum version: `3.24.0`).

Review these procedures together in the listed dependency order before deployment. Customer-specific values remain in their private repositories; Fred chart values are the production reference. Configuration files named configuration_prod.yaml are for local development only.

No-operation declarations describe ordinary deployment only. Conditional activation steps still require preparation. Validate combined upgrade and rollback in staging before production.

## Let agent pods keep runtime data in their own database

Impact: **minor** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.24.0/docs/swift/ops/migrations/agent-pod-control-plane-database.md)

### Applicability

Fred deployments upgrading to this release. The optional activation concerns
agent pods built on the published fred-runtime packages, such as an
application's own agents, that keep their runtime data in a dedicated database
while user and M2M authentication and ReBAC are enabled. fred-agents and other
pods that already use the Control Plane database need no action.

### Prerequisites

For the optional activation: the pod's database and the Control Plane database
are on the same PostgreSQL server, reachable with the pod's `storage.postgres`
host, port, user and `FRED_POSTGRES_PASSWORD`. Back up both databases before
changing grants or moving data.

### Configuration

No change is required. To activate, set
`configuration.storage.control_plane_database` to the Control Plane database
name (for example `fred`) and keep `configuration.storage.postgres.database`
on the pod's own database. Unset, the pod reads Control Plane tables through
`storage.postgres`, as before.

### Upgrade

Deploy Fred normally. To activate for an agent pod:

1. Create or keep the pod's database on the Control Plane PostgreSQL server.
   A database on another server must first be moved there (dump and restore).
2. Grant the pod's role `CONNECT` on the Control Plane database and `USAGE`
   on the schema. Grant the following table and column privileges there.
   Limit reads on the link tables to the listed columns to keep reusable
   link tokens private.

   - `SELECT` on `alembic_version_control_plane`, `users`, `teammetadata`,
     `platform_access_settings`, `platform_access_users` and
     `platform_access_pending_emails`.
   - `SELECT (id, team_id, kind)` on `platform_access_links` and
     `SELECT (link_id, user_id, deleted_at)` on `platform_access_link_joiners`.
   - `INSERT, UPDATE` on `users`, `INSERT` on `platform_access_users` and
     `DELETE` on `platform_access_pending_emails`.

3. Run `python -m fred_runtime migrate` against the pod's own database.
4. Set `storage.control_plane_database` and restart the pod.

Each replica opens a second pool sized like `storage.postgres`; check
`max_connections` on the server.

### Validation

The pod starts without `[SCHEMA] platform-access` errors. An admitted user can
chat with its agents and conversation history is written to the pod's own
database. If platform access filtering is enabled, verify that an authenticated
user with no admission source receives `403 platform_access_denied`.

### Rollback

Deployments that did not set `storage.control_plane_database` use the normal
rollback procedure. A pod that set it cannot simply unset it: with platform
access enabled, the previous release reads Control Plane tables through
`storage.postgres` and refuses to start on a database without them. Its
rollback requires pointing `storage.postgres` back at the Control Plane
database, with its runtime data, or keeping the pod stopped. A pod rolled back
to an older package set may also not recognize newer runtime revisions
recorded in its database; validate that transition first.

### Limitations

Both databases must be on one PostgreSQL server with the same credentials. The
pod keeps the Control Plane rights listed above, including writes needed by
admission.

## Roll Deployments when Helm configuration changes

Impact: **minor** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.24.0/docs/swift/ops/migrations/chart-config-rollout-checksums.md)

### Applicability

Fred Helm deployments upgrading to this release.

### Prerequisites

Apply configuration changes through the Helm or Helmfile release workflow.

### Configuration

No configuration changes are required.

### Upgrade

Deploy with the usual Helm or Helmfile workflow. The new pod-template
checksums can roll existing Deployments on the first upgrade.

### Validation

On a later Helm upgrade that changes a chart-managed ConfigMap or Secret,
check that the Deployments consuming that resource roll their pods.

### Rollback

Use the normal chart rollback procedure. No data migration is involved.

### Limitations

ConfigMaps and Secrets updated independently of Helm do not recalculate
the pod-template checksums.

## Cluster metrics bind addresses in Fred charts

Impact: **minor** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.24.0/docs/swift/ops/migrations/chart-metrics-bind-defaults.md)

### Applicability

Fred Helm deployments upgrading to this release.

### Prerequisites

The collector needs network access to the pods it scrapes. Check that it
discovers the pod IPs and the configured exporter ports.

### Configuration

The main chart defaults the configured Prometheus exporters to `0.0.0.0`.
Existing explicit addresses take precedence. The standalone agent-pod and
knowledge-base charts use that address when scraping is enabled and no
address is specified.

### Upgrade

Deploy with the usual Helm or Helmfile workflow. The new defaults can
roll existing Deployments on upgrade.

### Validation

Check that the configured scrape targets report `up = 1`. For a missing
target, check the collector's discovery settings and reachability of the
pod's `/metrics` endpoint on the exporter port.

### Rollback

Use the normal chart rollback procedure. No data migration is involved.

### Limitations

In the main chart, setting `metricsService.enabled` alone does not create
a metrics Service, a ServiceMonitor or scrape annotations for these exporters.
Use direct pod discovery or an independently managed scrape configuration.
The Control Plane worker and agent preparation worker need an exporter
startup hook before their metrics can be scraped.

## Show ongoing reasoning in chat with a single wave across the preview

Impact: **none** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.24.0/docs/swift/ops/migrations/chat-reasoning-preview-wave.md)

The change affects only chat presentation and works with existing conversation history and runtime versions.

See the source note for applicability, validation and rollback.

## Run pull request CI jobs only when ready for review

Impact: **none** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.24.0/docs/swift/ops/migrations/defer-pr-ci-until-ready.md)

The checks run before merge and do not change deployed services, database migrations or release artifacts.

See the source note for applicability, validation and rollback.

## Prepare Fred v3.24.0 and refresh file matching dependencies

Impact: **none** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.24.0/docs/swift/ops/migrations/fred-v3.24.0-preparation.md)

The lockfile updates to wcmatch 13.0 and bracex 3.4 retain the existing file permission patterns. No stored data, user settings or deployment procedures change.

See the source note for applicability, validation and rollback.

## Plan npm package versions during release preparation

Impact: **none** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.24.0/docs/swift/ops/migrations/npm-package-release-planning.md)

The npm packages are versioned independently. Platform upgrades do not install them or change existing consumer lockfiles.

See the source note for applicability, validation and rollback.

## Dismiss lists and tooltips before closing a side panel

Impact: **none** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.24.0/docs/swift/ops/migrations/side-panel-escape.md)

Only the frontend handles these key presses. Stored data and tour progress remain compatible.

See the source note for applicability, validation and rollback.

## Expose manual Weaver workflows in GitHub Actions

Impact: **none** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.24.0/docs/swift/ops/migrations/weaver-manual-actions.md)

The workflow changes apply in GitHub and require no changes to running services or stored data.

See the source note for applicability, validation and rollback.
