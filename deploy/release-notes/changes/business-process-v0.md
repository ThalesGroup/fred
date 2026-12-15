---
schema: 1
title: "Business processes v0: team definitions, project processes and the process assistant"
impact: minor
configuration: none
configuration_reason: "Process tables, the process assistant settings and agent review stamps are SQL schema and organization settings; no environment variable, secret, Helm value or default changes."
---
## Applicability

Fred v5 Weaver fresh installations. Upgrades from Swift or earlier Weaver installations are not supported.

## Prerequisites

Deploy matching frontend, Control Plane and Agent Pod components together. The
initialization command or deployment hook applies SQL migration `0005_business_process`
after the `0001_schema` baseline; API startup verifies the schema.

## Configuration

No deployment configuration changes. The process assistant's instructions and model are
organization settings, next to the agent creation assistant's.

## Upgrade

Use the normal fresh-install deployment procedure. Migration `0005` adds:

- `process_definition`, `process_version` (configuration), `process_instance`,
  `process_event` and `process_conversation` (data);
- `project_team_agent` (configuration): the team agents a project has added;
- `agent_instance.platform_role`, `usage_validated_by` and `usage_validated_at`;
- the process assistant columns of `organization_prompt_settings`;
- `space_role_grant.granted_at`.

Migration `0011_process_checkpoints` rewrites every stored process YAML (team drafts,
published versions, project copies) from phase `gate` to the named phase `checkpoint`,
turns each validated phase that had a gate into a Go, and adds the
`phase_go_with_conditions` journal event kind. It adds no table or column.

Behavior changes:

- A team edits and publishes processes; a project applies one and follows its phases,
  activities, deliverables and journal.
- A project uses its own agents plus the team agents it has added.
- An agent's Engagement must be reviewed by a person before the agent can be enabled.
- A phase can end with a named checkpoint: one person records Go, Go with conditions or
  No-Go, with its day, participants, comment and minutes; the decision is written in the
  phase's Wiki follow-up.
- An activity receives every validated upstream deliverable and linked expected document;
  declared `inputs` narrow and require that set.

## Validation

- Create a process in a team, publish it, apply it to a project and validate an activity.
- Add a team agent to a project and start a conversation with it there.
- Edit an agent's Engagement: the agent cannot be enabled until a person reviews it.
- Record a Go with conditions on a phase checkpoint: the next phase opens and the phase's
  Wiki page shows the decision.

These are functional acceptance steps, not a record of completed deployed validation.

## Rollback

Restore the matching previous component versions through the normal deployment procedure;
for a disposable fresh installation, recreate an empty database.

## Limitations

Business processes are a v0; the Beta `business_process_workspace` tables are unrelated
and unchanged.
