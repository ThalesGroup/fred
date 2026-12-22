---
schema: 1
title: "Add the administration compliance inventory export"
impact: minor
configuration: none
configuration_reason: "Manually managed OpenFGA rollouts can use the existing authorization_model_id setting to select the new model."
after: [mcp-oauth]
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
The export uses the existing KPI store.

## Upgrade

Roll out the Control Plane with the new model. Follow the
[presentation preparation rollout](ppt-builder-image-library.md) before routing
agent requests to the new Runtime. After all Control Plane replicas are upgraded,
a platform administrator can optionally grant **Compliance officer** from
Platform roles.
Existing platform administrators already inherit the permission.

## Validation

Grant `compliance_officer` to a test user. Confirm Administration opens
Compliance, the ZIP contains three workbooks, and other administrative pages
remain restricted. Check that each inventory has one filterable row per entity
with its name first. A team member with administrator and editor roles appears
in both role columns. Verify the lowercase filename with a custom agent label
and check that the agent inventory lists assigned capabilities and active tools.
Download a custom period ending now and check the English headers, the agent
inventory totals, the **Period** and **By month** sheets in `usage.xlsx`, and the
cutoff in **About**. Check that a user active in two months counts once in each
month on **By month** and once across those two months on **Period**. Revoke the
role and check the direct export returns 403.

## Rollback

Revoke direct `compliance_officer` grants before rolling back the control
plane so older replicas can read organization role tuples. Roll back the
application before restoring a previous pinned model ID. No SQL migration
is involved.

## Limitations

Monthly activity follows the configured KPI store and its retained coverage.
The workbooks use names and email addresses from the selected directory.
