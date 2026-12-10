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

Deploy the updated frontend, Control Plane, and `fred-agents` images. The agent image includes the Monty runtime.

## Configuration

After the rollout completes, grant feature access to the intended teams. Select Scripted operations under Tools > Advanced for specific agents, or enable Auto-add in Admin > Features to include the tool by default for eligible agents.

To change the execution budget for all agents using Scripted operations, open its settings in Admin > Features. The capability manager can set an integer from 1 to 500 ms. The default is 100 ms. The bundled `fred-agents` runtime shares the setting across its teams and replicas. A change applies on the next managed chat turn.

## Upgrade

Deploy the updated image normally. Capability activation is optional.

## Validation

Ask an enabled agent to group supplier totals from a few rows pasted in the chat. Check that the tool call returns the expected totals and that oversized operations receive a tool error. Check that the capability is available only to teams with feature access.

## Rollback

Turn off Auto-add and remove the capability from agents that select it explicitly before reverting the image.

## Limitations

Each execution receives up to 16 KiB of supplied JSON and has a 16 MiB interpreter heap limit. The worker has a one-second deadline that includes startup and output collection. File and corpus access use their own tools.

Each runtime activation allows three calls. Resuming an execution starts a new activation and renews that budget.
