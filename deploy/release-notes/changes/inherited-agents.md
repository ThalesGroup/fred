---
schema: 1
title: "Agents of a parent team are usable in its projects"
impact: minor
configuration: none
configuration_reason: "Inheritance follows the existing space hierarchy and agent settings; no environment variable, secret, Helm value or default changes."
---
## Applicability

Fred v5 Weaver fresh installations. Upgrades from Swift or earlier Weaver installations are not supported.

## Prerequisites

Deploy matching frontend, Control Plane, Knowledge Flow and Agent Pod components together:
the runtime binding no longer carries `local_space_ids`, and its `authorized_space_ids`
now hold only the running space and the agent's own space. The initialization command or
deployment hook applies SQL migration `0073_wiki_agent_space_drafts`; API startup verifies
the schema.

## Configuration

No configuration changes are required. The document option of an agent is now named
*Space documents*.

## Upgrade

Use the normal fresh-install deployment procedure. Migration `0073` lets a Wiki draft of a
conversation sit in the space of the conversation's agent: its foreign key to
`session_metadata` now uses `session_id` only, and the `protect_wiki_revision` trigger
bounds the draft's space to the conversation's space or its agent's space.

Behavior changes:

- The Agents page of a project lists the enabled agents of its parent team, with their origin.
- A team agent opened in a project runs in the project: project business context, project
  documents plus the folders selected in the agent's own space, nothing from spaces in
  between or above. Usage is recorded on the project.
- It reads the project and team Wikis, proposes to the project Wiki by default and to the
  team Wiki only on explicit request, if the person may write there.
- An inherited agent reads the shared memory of its owning space but cannot change it
  or propose changes from a project, even for an editor of that space. Enrich it in
  its owning space. Called agents also remain read-only (`409 agent_memory_read_only`).
- Delegation: a disabled agent is refused with `409 agent_instance_disabled` from a project
  too, an agent whose space the person cannot read is unknown (`404`), and an agent cannot
  list itself (`422`).
- Knowledge Flow answers `500 published_dataset_unreadable` for inconsistent published
  tabular data instead of a caller error.

## Validation

- In a project, open the Agents page: the team's enabled agents appear with their origin.
- Open a team agent in the project and ask about a project document and a document of a
  selected team folder: both are cited. A document of an unselected team folder is not.
- Ask it to propose a page: the draft goes to the project Wiki. Ask for the team's Wiki:
  the draft goes to the team Wiki.
- Disable the team agent: calling it from a project agent is refused with its reason.

These are functional acceptance steps, not a record of completed deployed validation.

## Rollback

Restore the matching previous component versions through the normal deployment procedure.
Drafts already stored in a team Wiki from a project conversation remain readable; for a
disposable fresh installation, recreate an empty database.

## Limitations

Only team agents are inherited by their projects; organization agents are not yet
inherited. An agent's memory is shared across every space where the agent runs.
