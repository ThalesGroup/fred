---
schema: 1
title: "Agents propose document and folder renames and deletions; Replace on import adds a version"
impact: minor
configuration: none
configuration_reason: "Four new documents MCP tools and agent action kinds with their cards, and an upload drawer change; no environment variable, secret, Helm value or default changes. Deletions keep the existing space purge retention."
---
## Applicability

Fred v5 Weaver fresh installations. Upgrades from Swift or earlier Weaver installations are not supported.

## Prerequisites

Deploy matching frontend, Control Plane and agent pod versions together. The
initialization command or deployment hook applies the SQL migrations; API startup
verifies the schema.

## Configuration

No configuration changes are required. A document deleted through an agent's card
follows the space's deletion retention (`space_policies.purge` in the lifecycle
policy catalogue), like a person's deletion.

## Upgrade

Use the normal fresh-install deployment procedure. Migration `0007_agent_action`
lists every agent action kind in one check: `folder.create`, `document.copy`,
`document.version`, `process.link_deliverable`, `document.rename`,
`folder.rename`, `document.delete` and `folder.delete`.

Behavior changes:

- New documents MCP tools `rename_document`, `rename_folder`, `delete_document`
  and `delete_folder` (capability **Document folders**). Like `save_to_folder`,
  they write nothing: each validates the request with the person's rights and
  proposes one agent action; the person's card shows the resolved target and
  runs the same rename or deletion as the Documents page, with their rights.
- A refused proposal tells the agent why (name taken, processing under way,
  knowledge-base-managed, folder holding documents); the same name answers done
  with no card.
- A deletion card uses the critical-action style. An accepted document deletion
  writes the same deletion receipt as a person's and is purged after the space's
  retention. A folder is deleted only when its subtree holds no document and no
  pending upload; its empty subfolders go with it.
- Accepted renames and deletions run under the organization's exclusive lock,
  like a person's.
- In the upload drawer, **Replace** on a name conflict adds the file as a new
  version of the existing document instead of being unavailable.

## Validation

- Ask an agent with **Document folders** to rename a document, then a folder:
  each card shows the current and new name; nothing changes before acceptance.
- Ask it to delete a document: the card is in the critical style; after
  acceptance the document is gone from the space and from search.
- Ask it to delete a folder that holds a document: the agent is told the folder
  is not empty and no card appears.
- Import a file whose name already exists and choose **Replace**: the document
  gets a new version.

These are functional acceptance steps, not a record of completed deployed validation.

## Rollback

Restore the matching previous component versions through the normal deployment
procedure; for a disposable fresh installation, recreate an empty database.

## Limitations

There is no restore of a deleted document from the interface. A folder holding
documents cannot be deleted through an agent or a person in one step. Retrying a
failed version upload from the drawer sends it again without linking the attempts.
