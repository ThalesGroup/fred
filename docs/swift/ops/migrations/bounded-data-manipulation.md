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

Open the Scripted operations settings in Admin > Features to set the budget per script from 1 to 500 ms (default 100 ms) and the concurrent scripts per process from 1 to 8 (default 2). The settings apply across the bundled `fred-agents` runtime's teams and replicas.

Each process adopts the latest concurrency limit it receives on a managed turn. Running scripts keep their slots until they finish. When the number of running scripts reaches the limit, further calls receive a busy response.

## Upgrade

Deploy the updated image normally. Capability activation is optional.

## Validation

Ask an enabled agent to group supplier totals from a few rows pasted in the chat. Check that the tool call returns the expected totals and that oversized operations receive a tool error. Check that the capability is available only to teams with feature access.

## Rollback

Turn off Auto-add and remove the capability from agents that select it explicitly before reverting the image.

## Limitations

Each call accepts up to 16 KiB of UTF-8 Python code and 16 KiB of input JSON. The interpreter heap limit is 16 MiB. The worker has a one-second deadline that includes startup and output collection. File and corpus access use their own tools.

Each runtime activation allows three calls. Resuming an execution starts a new activation and renews that budget.
