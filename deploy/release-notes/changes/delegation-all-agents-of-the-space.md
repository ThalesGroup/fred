---
schema: 1
title: "Agents ask every agent of the conversation's space by default"
impact: none
configuration: none
configuration_reason: "The agent_delegation capability gains a per-agent scope stored in its saved configuration; no environment variable, secret, Helm value or default setting changes."
no_action_reason: "The new scope defaults to every agent of the space and needs no migration; deploying matching frontend, Control Plane and Agent Pod components is enough."
---
## Applicability

Fred v5 Weaver installations using the `agent_delegation` capability.

## Prerequisites

Deploy matching frontend, Control Plane and Agent Pod components: the Agent Pod
reads every callable agent through the Control Plane `profiles` route with an
empty id list, which older Control Plane versions answer with no agent.

## Configuration

No configuration changes are required. On the capability card, editors choose
between **All agents in this space** (the default) and **Specific agents…**. Specific
agents are no longer limited to 20.

## Upgrade

Deploy Fred normally. Agents saved before this release have no scope and use the
default: they can ask every agent of the conversation's space. Their former
selection is kept and applies again once an editor chooses **Specific agents…**.

## Validation

In a project, give a team agent added to the project the delegation capability,
then type `@` in its chat: the project's agents are listed with the team agents
added to the project.

## Rollback

Use the normal rollback procedure; this change introduces no data migration. An
Agent Pod from before this release rejects the `scope` key in the delegation
configuration of agents saved after the upgrade: after a rollback, disable and
enable the delegation capability again on those agents.

## Limitations

In **Specific agents…**, the picker lists the agents of the agent's own space and
its ancestors: a team agent cannot pick a project's agents there.
