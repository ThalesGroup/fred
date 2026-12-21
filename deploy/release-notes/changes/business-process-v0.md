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
initialization command or deployment hook applies SQL migration `0011_business_process`
after `0010_mcp_oauth`; API startup verifies the schema.

## Configuration

No deployment configuration changes. The process assistant's instructions and model are
organization settings, next to the agent creation assistant's.

## Upgrade

Use the normal fresh-install deployment procedure. Migration `0011_business_process` adds:

- `process_definition`, `process_version` (configuration), `process_instance`,
  `process_event` and `process_conversation` (data);
- `project_team_agent` (configuration): the team agents a project has added;
- `agent_instance.platform_role`, `usage_validated_by` and `usage_validated_at`;
- the process assistant columns of `organization_prompt_settings`;
- `space_role_grant.granted_at`.

Migration `0017_process_checkpoints` adds the `checkpoint_go`,
`checkpoint_go_with_conditions`, `checkpoint_no_go` and `checkpoint_reopened` journal
event kinds; it adds no table or column. After the migrations, `initialize-schema`
upgrades every stored process YAML (team drafts, published versions, project copies):
each phase `gate` becomes a top-level checkpoint after its phase, and each decided
gated phase becomes the matching checkpoint decision. The upgrade is idempotent and
keeps YAML comments.

Migration `0018_process_guidance` maps the `to_validate` process status to `done`,
narrows its check constraint to `running`, `done` and `no_go`, and drops
`agent_action.denial`. After it, `initialize-schema` removes activity `review_by` and
`completion.by` from every stored process YAML, maps activities awaiting validation or
validated to done, drops phase decisions and the final validation, and marks the
leftover activities of a decided phase skipped so it still reads done. Journal rows of
former event kinds stay readable.

Migration `0019_process_work` merges each project process's Resources folder map and
Wiki page map, formerly split into `phases` and `activities`, into one `work` map keyed
by phase or activity key (keys are unique across the process); it is idempotent. After
it, `initialize-schema` renames the retired `context` key of phases and activities to
`guidance` in every stored process YAML, values and comments kept, and bumps the
revisions it touches.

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
  records Go, Go with conditions or No-Go at any time, with its day and comment; missing required deliverables are listed, never blocking; a No-Go marks the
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
- A phase, or an activity with activities, may declare its own `checkpoints` between
  its activities, with the same fields: their `needs` name activities beside them, and
  an activity beside them that names one in its `needs` stays locked, with all its
  work, until it is decided Go or Go with conditions; a No-Go stops the process. Keys
  stay unique across the process. A parent is done only once its activities are and
  its checkpoints are decided. Their deliverables are filed in their own folder under
  `Decisions` and become inputs of the work after them. `read_process_element` reads a
  nested checkpoint by key, and a phase or activity lists the checkpoints it comes after
  with their decision and conditions (`checkpoints_before`). The process assistant
  proposes one when a committee decides inside a phase; a review that only shares
  minutes stays an activity. The key is optional and stored data is unchanged: no
  migration.
- Activities nest up to two levels under a phase and are numbered from the YAML order
  (`1`, `1.2`, `1.2.1`). Work without activities, a phase included, is what people act
  on; a parent reads its status from its children: done once every owed child is done
  or skipped with one done, skipped when all were skipped (an all-skipped phase used to
  read done), in progress otherwise. A checkpoint lock covers a phase's whole work.
- Phases, activities, checkpoints, roles and the process take a Markdown `guidance`
  (20,000 characters at most), shown folded in the UI and returned by the new
  `read_process_element` MCP tool, never by `read_process_state`. Phases and activities
  take an `owner` and `contributors` (role keys), and an activity a `needs` naming the
  activities beside it that come first: an order shown as "after 1.2", never a lock.
- The project process graph draws each phase's content with the same layout as the
  top-level graph, recursively: sequential work left to right, parallel work stacked,
  checkpoints between activities as diamonds on the line. Each activity card reads
  "Activity 1.2" above its name, sizes to its content and shows a lock while a
  checkpoint holds it; a parent shows its status there and its own graph below. Cards
  open the detail, which starts with its clickable path. A phase
  still to do shows its status in the primary colour, and the phase card no longer
  shows a progress bar.
- A leaf receives every deliverable of done work elsewhere in its phase or of upstream
  phases and decided checkpoints, and every linked expected document; declared `inputs`
  narrow and require that set.
- A pasted YAML with `review_by`, `completion.by` or `context` is rejected with a
  message saying the key was retired.

## Validation

- Create a process in a team, publish it, apply it to a project, launch an activity's
  agent from its card (the activity reads In progress) and finish the activity.
- Add a team agent to a project and start a conversation with it there.
- Edit an agent's Engagement: the agent cannot be enabled until a person reviews it.
- Record a Go with conditions on a checkpoint before its phase is done: the phase's Wiki
  page shows the decision and the following phase loses its lock.
- In a phase declaring a checkpoint between its activities, the activity after it is
  locked (no Finish or Skip, no deliverable link); record a Go and it can be finished.
  While the phase itself is locked by a checkpoint between phases, the checkpoint
  inside it cannot be decided yet.

These are functional acceptance steps, not a record of completed deployed validation.

## Rollback

Restore the matching previous component versions through the normal deployment procedure;
for a disposable fresh installation, recreate an empty database.

## Limitations

Business processes remain Beta. Migration 0022 removes the retired
`business_process_workspace` register and its recorded decisions; it does not
transfer them into the YAML process. Wiki pages, folders and documents are
preserved, as are all schema 2 process definitions and instances. The retired
`business_process` capability and its Wiki adoption controls are removed; the
package still provides `process_authoring` and `project_process`.

Only fresh installations are supported. Do not apply this release as an upgrade
of an older Weaver database.
