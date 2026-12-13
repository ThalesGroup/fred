---
schema: 1
title: "Move documents and folders within their space, from the Documents page or through an agent"
impact: minor
configuration: none
configuration_reason: "Two Control Plane routes, two documents MCP tools and agent action kinds, a schema migration and a wider search inclusion command; no environment variable, secret, Helm value or default changes."
---
## Applicability

Fred v5 Weaver fresh installations. Upgrades from Swift or earlier Weaver installations are not supported.

## Prerequisites

Deploy matching frontend, Control Plane, Knowledge Flow worker and agent pod
versions together: the worker now writes the placement of a document's chunks
with its search inclusion. The initialization command or deployment hook applies
the SQL migrations; API startup verifies the schema.

## Configuration

No configuration changes are required.

## Upgrade

Use the normal fresh-install deployment procedure. Migration `0009_document_moves`
replaces the unused `document_move` receipt table: a document and a folder may now
change folder or parent inside their space, never their space. Migration
`0007_agent_action` also accepts the kinds `document.move` and `folder.move`.

Behavior changes:

- `PUT /documents/{id}/folder` moves a drive document to another folder of its
  space; `PUT /folders/{id}/parent` moves a folder, with its subtree, under another
  folder or to the top level. Both need Write on the space and keep identities,
  names, contents and versions, so process, conversation and Wiki links stay valid.
- A move is refused while processing or a search inclusion runs on a moved
  document (`processing_active`), onto a name taken there (`name_conflict`), into
  the moved folder itself (`folder_cycle`), past 15 levels, for knowledge-base
  folders and documents, while the organization's search corpus is rebuilt
  (`corpus_reindex_running`), for a folder holding more than 200 documents in
  search (`move_too_large`) and towards another space (`other_space`).
- A document in search leaves it until the Knowledge Flow worker has written its
  new placement on its chunks, then is found there. Search keeps checking every
  hit against the current catalogue, so a moved document is never returned for
  its old place.
- New documents MCP tools `move_document` and `move_folder` (capability
  **Document folders**) propose a move on a card, like the other organizing tools.
- The Documents page offers **Move to…** on documents and folders.

## Validation

- Move a document into another folder from the Documents page: it keeps its
  name and links, and search finds it in its new folder after a few moments.
- Move a folder under one of its own subfolders: the move is refused.
- Ask an agent with **Document folders** to move a document, then a folder: each
  card shows where it goes; nothing changes before acceptance.

These are functional acceptance steps, not a record of completed deployed validation.

## Rollback

Restore the matching previous component versions through the normal deployment
procedure; for a disposable fresh installation, recreate an empty database.

## Limitations

Moving to another space is not offered: copy the document there instead. When the
search inclusion command started by a move cannot reach the worker, the document
stays out of search until its inclusion is requested again, as for any inclusion
change.
