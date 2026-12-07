---
schema: 1
title: "Persist conversation fork preparation"
impact: minor
configuration: production
configuration_reason: "Fork preparation requires the existing Control Plane worker deployment, with the API's Runtime catalog and workload credentials. The chart shares the default catalog."
---
## Applicability

Existing deployments upgrading the Control Plane after the Runtime fork
checkpoint migration.

## Prerequisites

Upgrade the Runtime and its database first. Enable the existing
`control-plane-worker` deployment and the Temporal scheduler backend. The API
and worker need Control Plane workload credentials with platform management
authorization. Mirror the API's Runtime catalog in the worker when
overriding the chart defaults.

## Configuration

No new configuration keys are required.

## Upgrade

Run the packaged Control Plane Alembic upgrade before rolling out its pods.
It adds nullable fork metadata and preparation scheduling fields to the
session table. Existing conversations keep their current data.

If testing an earlier build of this draft, stop its API fork pollers before
starting the Temporal worker. The new worker can dispatch pending draft rows
once the previous pollers have stopped.

For local testing after the rebase, use a fresh database or a snapshot taken
before applying the draft fork migrations. A database stamped by an earlier
draft can skip the upstream content policy and stream index migrations.

## Validation

Check that the migration succeeds. Reserve a fork of a completed managed
reply and verify that the owned session details and list transition from
preparing to ready. In Temporal, look for `ConversationForkWorkflow` on the
lifecycle task queue name with `-forks` appended (default
`control-plane-lifecycle-forks`). The source and target remain independent.

## Rollback

Roll back the Control Plane API and worker before downgrading the schema.
Finish or remove preparing branches before the downgrade. It discards fork
provenance and preparation state.

## Limitations

Fork creation requires the upgraded backends and a Temporal-backed Control
Plane. Reservations expire after five minutes and can be retried if the worker
was unavailable.
