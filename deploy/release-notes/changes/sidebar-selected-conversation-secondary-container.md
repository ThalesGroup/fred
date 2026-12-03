---
schema: 1
title: "The selected conversation in the sidebar uses the secondary container colours"
impact: none
configuration: none
configuration_reason: "Only frontend colours change; no configuration key, default or chart value changes."
no_action_reason: "A normal deployment applies the new colours; no data, API or stored format changes."
---
## Applicability

Existing Fred deployments upgrading to this release.

## Prerequisites

No additional prerequisites beyond the normal deployment procedure.

## Configuration

No configuration changes are required.

## Upgrade

Deploy Fred normally; no additional operator or user action is required.

## Validation

Open a conversation: its entry in the left panel has the secondary container background, with its title, agent name and date in the matching text colour, in light and dark themes alike, and keeps that background on hover.

## Rollback

Use the normal rollback procedure; this change introduces no data migration.

## Limitations

The selected agent name no longer stands out in the primary colour; it takes the same text colour as the rest of the selected entry.
