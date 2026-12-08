---
schema: 1
title: "Add bounded transformations of values supplied by an agent"
impact: minor
configuration: none
configuration_reason: "Teams use the existing capability access settings and agent tool selection."
---
## Applicability

Deployments that use the bundled `fred-agents` pod.

## Prerequisites

Deploy the updated agent image, which includes the Monty runtime.

## Configuration

After all `fred-agents` replicas are running the updated image, grant feature access to the intended teams, then select Scripted operations under Tools > Advanced in the target agent's settings.

## Upgrade

Deploy the updated image normally. Capability activation is optional.

## Validation

Ask an enabled agent to group supplier totals from a few rows pasted in the chat. Check that the tool call returns the expected totals and that oversized operations receive a tool error. Check that the capability is available only to teams with feature access.

## Rollback

Remove the capability from the agents using it before reverting the image.

## Limitations

Each execution receives up to 16 KiB of supplied JSON, with a 100 ms execution budget and a 16 MiB interpreter heap limit. File and corpus access use their own tools.

Each runtime activation allows three calls. Resuming an execution starts a new activation and renews that budget.
