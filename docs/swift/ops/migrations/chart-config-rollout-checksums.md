---
schema: 1
title: "Roll Deployments when Helm configuration changes"
impact: minor
configuration: none
configuration_reason: "The chart calculates pod-template checksums from existing ConfigMaps and Secrets. No new values are required."
---

## Applicability

Fred Helm deployments upgrading to this release.

## Prerequisites

Apply configuration changes through the Helm or Helmfile release workflow.

## Configuration

No configuration changes are required.

## Upgrade

Deploy with the usual Helm or Helmfile workflow. The new pod-template
checksums can roll existing Deployments on the first upgrade.

## Validation

On a later Helm upgrade that changes a chart-managed ConfigMap or Secret,
check that the Deployments consuming that resource roll their pods.

## Rollback

Use the normal chart rollback procedure. No data migration is involved.

## Limitations

ConfigMaps and Secrets updated independently of Helm do not recalculate
the pod-template checksums.
