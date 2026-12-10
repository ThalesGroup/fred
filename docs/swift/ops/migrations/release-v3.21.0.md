---
schema: 1
title: "Prepare the Fred v3.21.0 release"
impact: none
configuration: none
configuration_reason: "This contribution prepares release documentation, Python package and capability versions, and lockfiles. The covered Dependabot changes update only the filelock dependency in uv.lock files."
no_action_reason: "The release preparation and the covered filelock updates introduce no extra operator action beyond the other procedures listed in this guide."
covers:
  - 3af5456097cb3037a9f0b6b0438640e9e8a42b8a
  - 9e632e0c5ce04e88f1d751e44e602b142a99b84b
  - a7ab881bbdfd9a13b03f1efcfe52eda85b62f6ce
---
## Applicability

Fred deployments upgrading from v3.20.0.

## Prerequisites

Follow the prerequisites for the applicable migration procedures in this guide.

## Configuration

Use the chart values and procedures described by the applicable migration notes.

## Upgrade

Use a single maintenance window for the conversation and Office migrations.
See the conversation fork procedure for the order of work.

## Validation

Check that the application displays v3.21.0 and complete the applicable
validation steps in this guide.

## Rollback

Follow the rollback procedures for the migrations applied during the upgrade.

## Limitations

Images attached before the upgrade retain their stored descriptions. Reattach
an older image when you need the new visual preview and analysis.
