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
- A refused proposal tells the agent why, in Control Plane's own words for every
  refusal status (`403`, `404`, `409`, `422`): the person can only read the space,
  an unknown document or folder, a name taken, processing or a new version under
  way, knowledge-base-managed, a folder holding documents. The same name answers
  done with no card.
- A deletion card uses the critical-action style. An accepted document deletion
  writes the same deletion receipt as a person's and is purged after the space's
  retention. A folder is deleted only when its subtree holds no document and no
  pending upload; its empty subfolders go with it.
- Proposals are checked under the shared content guard, so a model proposing
  many changes does not stall the organization's uploads and copies; accepted
  renames and deletions run under the organization's exclusive lock, like a
  person's, and log the same audit events (`document.renamed`,
  `deletion.accepted`) with the agent whose card was accepted.
- Starting a document's processing and changing whether search sees it now take
  the person's own token (`403 delegated_write_refused` for a workload), like
  every other document write; processing is refused while a new version is on
  its way (`409 processing_active`).
- In the upload drawer, **Replace** on a name conflict adds the file as a new
  version of the existing document instead of being unavailable; a failed
  replacement is retried as a version of that document under the same request
  key, also after a reload, since a version's receipt names its document.

## Validation

- Ask an agent with **Document folders** to rename a document, then a folder:
  each card shows the current and new name; nothing changes before acceptance.
- Ask it to delete a document: the card is in the critical style; after
  acceptance the document is gone from the space and from search.
- Ask it to delete a folder that holds a document: the agent is told the folder
  is not empty and no card appears.
- As a member who can only read the space, ask it to create a folder: it says
  you can only read here, and no card appears.
- Import a file whose name already exists and choose **Replace**: the document
  gets a new version.

These are functional acceptance steps, not a record of completed deployed validation.

## Rollback

Restore the matching previous component versions through the normal deployment
procedure; for a disposable fresh installation, recreate an empty database.

## Limitations

There is no restore of a deleted document from the interface. A folder holding
documents cannot be deleted through an agent or a person in one step.
