---
schema: 1
title: "Read inherited resources within the current workspace"
impact: none
configuration: none
configuration_reason: "Workspace eligibility and resource inheritance reuse existing roles, space paths and services; no configuration keys change."
no_action_reason: "Normal coordinated deployment supplies the updated API and frontend; no schema migration, data conversion or role changes are required."
---
## Applicability

Fresh Weaver installations containing this change. Upgrades from Swift or earlier Weaver installations remain unsupported.

## Prerequisites

No additional prerequisites beyond the normal deployment procedure.

## Configuration

No configuration changes are required.

## Upgrade

Deploy the matching Control Plane, runtime and frontend versions normally. Plain organization members read shared resources through their team or project instead of selecting the organization workspace. Existing direct roles remain unchanged.

## Validation

As a plain organization member with team access, verify that the organization is absent from the workspace selector, while its readable agents, prompts, skills, documents and published Wiki pages appear in the team with their source badge. Inherited resources must not offer local editing.

## Rollback

Redeploy the previous matching component versions using the normal procedure. This change introduces no data migration.

## Limitations

Personal spaces inherit no resource catalogue. Ancestor resources require source read access; inheritance grants no additional editing rights. Local automated validation does not certify deployment acceptance.
