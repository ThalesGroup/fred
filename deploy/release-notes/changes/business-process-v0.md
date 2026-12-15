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

Migration `0011_process_checkpoints` adds the `checkpoint_go`,
`checkpoint_go_with_conditions`, `checkpoint_no_go` and `checkpoint_reopened` journal
event kinds; it adds no table or column. After the migrations, `initialize-schema`
upgrades every stored process YAML (team drafts, published versions, project copies):
each phase `gate` becomes a top-level checkpoint after its phase, and each decided
gated phase becomes the matching checkpoint decision. The upgrade is idempotent and
keeps YAML comments.

Migration `0012_process_guidance` maps the `to_validate` process status to `done`,
narrows its check constraint to `running`, `done` and `no_go`, and drops
`agent_action.denial`. After it, `initialize-schema` removes activity `review_by` and
`completion.by` from every stored process YAML, maps activities awaiting validation or
validated to done, drops phase decisions and the final validation, and marks the
leftover activities of a decided phase skipped so it still reads done. Journal rows of
former event kinds stay readable.

Behavior changes:

- A team edits and publishes processes; a project applies one and follows its phases,
  activities, deliverables and journal.
- A project uses its own agents plus the team agents it has added.
- An agent's Engagement must be reviewed by a person before the agent can be enabled.
- A process guides and shares progress. Activities go to do, in progress
  (automatically, when an agent conversation starts from the card or a deliverable is
  filed), then done or skipped by any writer; there is no activity or phase validation
  and no frozen link.
- A named checkpoint sits between phases and is the only recorded decision: one person
  records Go, Go with conditions or No-Go at any time, with its day, participants and
  comment; missing required deliverables are listed, never blocking; a No-Go marks the
  process stopped; the decision is written in the Wiki follow-up of the phases it waits
  for, and can be reopened with a reason.
- Until a checkpoint is decided Go or Go with conditions, the phases after it, directly
  or further downstream, are locked: their activities cannot be finished, skipped,
  started or have deliverables linked, and the API answers 409. A No-Go keeps them
  locked; reopening a decision locks them again. A phase that follows another without a
  checkpoint is never locked.
- A checkpoint may declare its own `deliverables` (its minutes, for one), filed in a
  folder named after it under a top-level `Decisions` folder created on apply, linked
  like an activity's and usable by later phases. A decision no longer takes a document.
- An activity receives every deliverable of a done upstream activity or decided upstream
  checkpoint and every linked expected document; declared `inputs` narrow and require
  that set.
- A pasted YAML with `review_by` or `completion.by` is rejected with a message saying
  the key was retired.

## Validation

- Create a process in a team, publish it, apply it to a project, launch an activity's
  agent from its card (the activity reads In progress) and finish the activity.
- Add a team agent to a project and start a conversation with it there.
- Edit an agent's Engagement: the agent cannot be enabled until a person reviews it.
- Record a Go with conditions on a checkpoint before its phase is done: the phase's Wiki
  page shows the decision and the following phase loses its lock.

These are functional acceptance steps, not a record of completed deployed validation.

## Rollback

Restore the matching previous component versions through the normal deployment procedure;
for a disposable fresh installation, recreate an empty database.

## Limitations

Business processes are a v0; the Beta `business_process_workspace` tables are unrelated
and unchanged.
