---
schema: 1
title: "Agents can delegate to another agent of their space or parent team"
impact: minor
configuration: none
configuration_reason: "Delegation is configured per agent in its capabilities; no environment variable, secret, Helm value or default changes."
---
## Applicability

Fred v5 Weaver fresh installations. Upgrades from Swift or earlier Weaver installations are not supported.

## Prerequisites

Deploy matching frontend, Control Plane and Agent Pod components. The initialization command or deployment hook applies SQL migration
`0065_delegated_child_sessions`; API startup verifies the schema.

## Configuration

No environment variable, secret or Helm value is added. Editors choose the agents an
agent may ask in the agent form (*Capabilities → Orchestration*). The `agent_delegation`
capability is shipped with the agent pod and is off until an editor enables it.

## Upgrade

Use the normal fresh-install deployment procedure. Migration `0065` adds the nullable
`parent_session_id` and `parent_exchange_id` columns to `control_plane.session_metadata`, an
index on the parent link, and makes the parent link immutable. Existing sessions keep
null values. Delegated child conversations are hidden from conversation lists and
analytics conversation counts; their token usage is recorded on the conversation's space.

## Validation

- Enable delegation on an agent, pick another agent of the same team, and ask a
  question that requires it. The trace shows the call; opening it shows the brief
  and the answer.
- From a project agent, call an agent of the parent team. Usage is recorded on the project.
- Check refusals: an agent of a sibling project or another organization, a disabled
  agent, and a fourth call in one message are refused with an explicit reason.
- Delete the parent conversation and confirm its child conversations are retired.

These are functional acceptance steps, not a record of completed deployed validation.

## Rollback

Restore the matching previous component versions through the normal deployment
procedure. The added columns and index are unused by earlier versions; delegated child
sessions remain as ordinary rows owned by their user.

## Limitations

A called agent cannot use tools that need a person's approval, cannot ask the user a
question and cannot delegate again. No per-turn token ceiling is enforced yet; token
quotas are planned separately.
