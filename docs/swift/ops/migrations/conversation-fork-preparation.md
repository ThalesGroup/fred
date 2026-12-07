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
and worker use the authenticated Control Plane workload credentials. Mirror
the API's Runtime catalog in the worker when
overriding the chart defaults.

## Configuration

The Runtime and Knowledge Flow trust `control-plane` as the fork workload
client ID. Set `security.conversation_fork_client_id` on both services if
the Control Plane uses a different client ID. Use `null` to disable these
private fork operations on a receiver.

## Authorization

- The user presents their own credential, owns the source conversation
  and needs `can_read_conversations` and `can_use_team_agents` on its team.
  Retrying a branch requires the same team permissions and branch ownership.
- The Control Plane API and worker use the configured workload identity for
  checkpoint lookup and fork preparation. The Runtime validates the source
  scope and only copies to a reserved fork identifier.
- Knowledge Flow checks the reserved branch before copying Office files. For
  cleanup by the workload it requires a released attachment reference in
  the requested session and refuses deletion while any reference is live.
- Before erasing a fork, the Runtime asks the Control Plane to confirm the
  stored branch is being erased and belongs to that Runtime.

The configured workload needs its normal authentication identity and any
`service_agent` marker required by the identity provider. These operations
require no OpenFGA platform administrator grant.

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
