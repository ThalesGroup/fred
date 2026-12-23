---
schema: 1
title: "Plan npm package versions during release preparation"
impact: none
configuration: none
configuration_reason: "The release helper and public npm package versions do not change platform configuration or Helm values."
no_action_reason: "The npm packages are versioned independently. Platform upgrades do not install them or change existing consumer lockfiles."
---
## Applicability

Existing deployments can follow the normal upgrade procedure.

## Prerequisites

No additional deployment prerequisites.

## Configuration

No configuration changes are required.

## Upgrade

Deploy normally. External npm consumers choose when to update their dependencies.

## Validation

During release preparation, check the selected npm versions against the reviewed package plan.

## Rollback

Use the normal deployment rollback procedure. No data migration is involved.

## Limitations

The plan does not publish packages or change npm distribution tags.
