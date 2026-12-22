---
schema: 1
title: "Configure mandatory tools for eligible agents"
after: [3842-home-visibility-settings, technical-diagrams]
impact: minor
configuration: none
configuration_reason: "The platform policy is set in Capabilities administration and stored in Control Plane."
---

## Applicability

Deployments with managed agents and platform Capabilities administration.

## Prerequisites

Confirm the Control Plane migration job reached `eb5a03c8df42` and all Control Plane and Runtime replicas and frontends are updated before using the setting.

## Configuration

In Admin > Features > Capabilities, use **Auto-add** to require an eligible tool in spaces where it is granted. Agent editors can change the tool's settings and files. If an administrator turns off Auto-add, inherited tools become inactive and their settings and files are retained for manual activation. Manually selected tools stay active.

## Upgrade

On an upgrade from v3.21.0, Auto-add starts off. Enable it only once the team has reviewed the grants. Existing and new managed agents in eligible spaces use the policy on their next turn. If a pre-release build already used Auto-add with opt-outs, review those policies before upgrading because the opt-outs no longer apply.

## Validation

Use a tool granted to a test space, such as Spreadsheet, and enable Auto-add. A managed agent in that space should have the tool active with editable settings. Check an agent in a space without the grant. Disable Auto-add, manually enable the tool, and check its saved settings. For Technical diagrams, complete the capability rollout and grant checks first.

## Rollback

Turn Auto-add off before rolling back. When rolling back to v3.21.0, explicitly selected tools stay active. Preserve the upgraded Control Plane schema to retain policy and inherited settings. A schema downgrade removes the policies and exclusions.

## Limitations

Auto-add applies to eligible managed-agent templates. PPT Filler and Word Template require explicit selection and a template. Web Research and Platform Postgres require their configured runtime services. Duplicating an agent or publishing it to the marketplace copies manual selections and their settings. Settings and files for inherited tools stay with the source agent.
