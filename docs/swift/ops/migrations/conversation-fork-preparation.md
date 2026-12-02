---
schema: 1
title: "Persist conversation fork preparation"
impact: minor
configuration: none
configuration_reason: "The Control Plane uses the existing runtime catalog and service credentials. This change adds session metadata columns and a preparation index."
---
## Applicability

Existing deployments upgrading the Control Plane after the Runtime fork
checkpoint migration.

## Prerequisites

Upgrade the Runtime and its database first. The Control Plane needs its
existing workload credentials and platform management authorization to
prepare or erase a fork on the Runtime.

## Configuration

No new configuration keys are required.

## Upgrade

Run the packaged Control Plane Alembic upgrade before rolling out its pods.
It adds nullable fork metadata and preparation scheduling fields to the
session table. Existing conversations keep their current data.

## Validation

Check that the migration succeeds. Reserve a fork of a completed managed
reply and verify that the owned session details and list transition from
preparing to ready. The source and target remain independent.

## Rollback

Roll back the Control Plane pods before downgrading the schema. Finish or
remove preparing branches before a schema downgrade. The downgrade discards
fork provenance and preparation state.

## Limitations

The asynchronous worker uses the existing Control Plane workload credential.
The chat must wait until both backends have been upgraded before offering
fork creation.
