---
schema: 1
title: "Prepare the Swift v3.23.0 release"
impact: none
configuration: none
configuration_reason: "The release preparation updates package coordinates, lockfiles, pod chart appVersions and release notes."
no_action_reason: "The coordinated rollout and optional activation steps are covered by the feature notes. Release preparation adds no deployment step or data change."
---
## Applicability

Operators deploying Fred Swift v3.23.0 and maintainers publishing its packages.

## Prerequisites

Review the operator guide and published component versions.

## Configuration

Use the configuration described in the component notes.

## Upgrade

Apply the Runtime migration, review OpenFGA model selection, and roll out the
Control Plane and any presentation preparation workers before routing requests
to the new Runtime. Activate OAuth or upload presentation images when needed.

## Validation

Verify the release guide and package plan against the staged release inputs.
Confirm the image, chart and package workflow results against the release tags
after publication.

## Rollback

Follow the component notes and deploy mutually compatible images and charts.

## Limitations

The Alembic inventory reports the source commit's heads. Check the target
environment to confirm which revisions it has applied.
