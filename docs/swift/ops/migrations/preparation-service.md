---
schema: 1
title: "Share capability preparation operations across executors"
impact: none
configuration: none
configuration_reason: "Worker entry point, Temporal activity and workflow signatures, queues, storage and deployment values stay unchanged."
no_action_reason: "The worker delegates existing operations to an internal service and consumes the same jobs and artifacts."
---
## Applicability

Agent pods with a Temporal capability preparation worker.

## Prerequisites

The existing worker, Control Plane and Knowledge Flow connections suffice.

## Configuration

Keep the deployed chart values, workload identities and worker command.

## Upgrade

Roll out the updated image through the usual deployment process.

## Validation

Prepare a single template and a multi-file library. Verify one result per
revision and check that a transient asset failure retries only that asset.

## Rollback

Restore the previous worker image. No schema, queue or artifact changes
need reversing.

## Limitations

This refactoring preserves the existing Temporal retry and cleanup policies.
