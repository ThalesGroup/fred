---
schema: 1
title: "Retain inactive agent capability settings"
impact: none
configuration: none
configuration_reason: "Selection and retention reuse existing agent tuning and preparation records."
no_action_reason: "Fresh Weaver initialization applies the readiness function migration through the normal SQLx chain."
---
## Applicability

Fresh Weaver installations including this change.

## Prerequisites

Normal Control Plane schema initialization.

## Configuration

No new configuration setting is required.

## Upgrade

Deploy using the normal fresh-install procedure. Migration 0005 makes agent
readiness depend only on selected capabilities. Existing migrations are unchanged.

## Validation

Deselect and save a configured capability, then select it again: its settings
remain. Valid PowerPoint and Word prepared templates are reused. An inactive
preparation failure does not block the agent or publication of its selection.

## Rollback

Return to the previous version using a fresh installation. Earlier Weaver database
upgrades and downgrades are unsupported.

## Limitations

This change does not add mandatory or automatic capability activation. Marketplace
packages include only selected capabilities; inactive settings stay at the source.
Local automated checks do not establish deployed UI journey acceptance.
