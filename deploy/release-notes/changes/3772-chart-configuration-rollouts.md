---
schema: 1
title: "Roll consumers when chart-managed configuration changes"
impact: none
configuration: none
configuration_reason: "Existing ConfigMap, Secret and workload references are reused; no configuration setting or schema changes."
no_action_reason: "Normal Helm deployment updates consumer pod templates automatically; no additional operator action is required for chart-managed resources."
---
## Applicability

Fresh Fred v5 installations using the main Fred chart.

## Prerequisites

Use the chart's normal rollout procedure and readiness checks.

## Configuration

No values changes are required. The chart hashes its rendered ConfigMaps and
Secrets and associates them with referencing Deployments, including inherited
workers and shared backend credentials. Volume, projected-volume, environment
variable and `envFrom` references are covered. Control Plane retains the checksum
for the processing contract exported from the Knowledge Flow worker.

## Upgrade

Deploy the chart normally. The checksum annotation change can trigger a rollout
even when configuration content is unchanged. Subsequent chart-managed content
changes roll only referencing Deployments.

## Validation

Render the same values twice and confirm stable pod templates. Change a
chart-managed catalog or Secret and confirm only its consumers' pod templates
change. After deployment, verify new replicas become ready and consume the new
configuration, including workers sharing a backend's Secret.

## Rollback

Restore the previous chart and values using the normal Helm rollback procedure.
Pod-template changes can trigger another rollout. No data migration is introduced.

## Limitations

Helm rendering tests do not prove a live rollout or application reload. Secrets
and ConfigMaps managed outside this release require an explicit rollout when
their content changes; the chart does not read live cluster state.
