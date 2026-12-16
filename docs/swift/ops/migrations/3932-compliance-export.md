---
schema: 1
title: "Add the administration compliance inventory export"
impact: minor
configuration: none
configuration_reason: "Manually managed OpenFGA rollouts can use the existing authorization_model_id setting to select the new model."
---

## Applicability

Existing Fred deployments upgrading to this release. Compliance requires
enforced ReBAC.

## Prerequisites

For a control plane with `sync_schema_on_init: false`, publish
`libs/fred-core/fred_core/security/rebac/schema.fga.json` to the shared store
before deploying the new control plane. Record the new model ID.

## Configuration

Update existing `authorization_model_id` pins to the new model ID. For a
control plane that reads the latest model, ensure the new model remains the
latest throughout the rollout. Pin the new ID if older replicas can still
publish models to the shared store. With `sync_schema_on_init: true`, each new
control-plane replica publishes and selects its bundled model at startup.
The export uses the existing runtime catalogues and KPI store.

## Upgrade

Roll out the control plane with the new model, then deploy the frontend and
agent runtimes. After all control-plane replicas are upgraded, a platform
administrator can optionally grant **Compliance officer** from Platform roles.
Existing platform administrators already inherit the permission.

## Validation

Grant `compliance_officer` to a test user. Confirm Administration opens
Compliance, the ZIP contains two workbooks with one filterable worksheet each,
and other administrative pages remain restricted. Check that the team and
agent names are in the first column and that each entity has one row. Download
a custom period ending now and check the monthly columns and recorded cutoff
in the agent workbook. Revoke the role and check the direct export returns 403.

## Rollback

Revoke direct `compliance_officer` grants before rolling back the control
plane so older replicas can read organization role tuples. Roll back the
application before restoring a previous pinned model ID. No SQL migration
is involved.

## Limitations

Monthly activity follows the configured KPI store and its retained coverage.
Tool declarations appear once each runtime advertises them. The workbooks use
directory names and catalogue labels where available.
