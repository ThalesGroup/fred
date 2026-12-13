---
schema: 1
title: "Copy, version, rename, move and delete documents; agents propose these actions on cards the person accepts"
impact: minor
configuration: local
configuration_reason: "The Control Plane's local lifecycle policy catalogue keeps deleted and replaced content five minutes instead of one (PT5M), so a developer can restore a replaced version by hand; it is the local development file, not an operator setting. No environment variable, secret, Helm value or production default changes: kept versions and deletions follow the existing space purge retention."
---
## Applicability

Fred v5 Weaver fresh installations. Upgrades from Swift or earlier Weaver installations are not supported.

## Prerequisites

Deploy matching frontend, Control Plane, Knowledge Flow worker and agent pod
versions together: the worker writes the placement of a document's chunks with
its search inclusion. The initialization command or deployment hook applies SQL
migrations `0006_document_copy_provenance` to `0010_process_language` after
`0005_business_process`; API startup verifies the schema.

## Configuration

No operator configuration changes are required. A previous version and a deleted
document stay retrievable for the space's deletion retention (`space_policies.purge`
in the lifecycle policy catalogue, seven days in the chart's default). The local
development catalogue (`apps/control-plane/config/lifecycle_policy_catalog.yaml`)
now keeps them five minutes instead of one.

## Upgrade

Use the normal fresh-install deployment procedure. Schema changes:

- `0006`: `document_upload` (state) gets `origin_session_id`, `agent_instance_id`
  and `agent_name`, filled only when a person accepts an agent's action; a drive
  copy carries a `request_fingerprint`, so a replayed request key finds its copy;
  `kind` says whether the person sent the file (`upload`, which only they can send
  again) or it is a `copy`.
- `0007`: `agent_action` (state), one row per write an agent proposes in a
  conversation, with its frozen request and preview, its decision and outcome.
  Kinds: `folder.create`, `document.copy`, `document.version`,
  `process.link_deliverable`, `document.rename`, `folder.rename`, `document.move`,
  `folder.move`, `document.delete` and `folder.delete`. Undecided rows expire after
  7 days and go with their conversation; each execution is one counted attempt (at
  most 20).
- `0008`: `document_content.replaced_at`, `document_upload.keep_replaced`, the view
  `document_version`, the functions `document_version_pending(document)` and
  `document_busy(document)`, the one rule for work in flight on a document, and
  `document_processing.cancel_due_at` (state), set on a run a new version
  superseded until the dispatcher has asked Temporal to cancel its workflow. A run
  ends `failed` with the new failure code `superseded`.
- `0009`: replaces the unused `document_move` table; a document or folder may change
  folder or parent inside its space, never its space. A knowledge-base folder
  neither moves nor holds a folder.
- `0010`: `process_instance.language` (`en` or `fr`), the language the process
  writes its folders and Wiki follow-up in; rows already there get `fr`.

Behavior changes:

- `POST /folders/{id}/documents/copies` copies a document, or a conversation draft
  exported with the person's token, into a folder; a taken name gets a number,
  `name (2).ext`. The copy route no longer accepts `tool_call_id`.
- `POST /documents/{id}/versions` and `POST /documents/{id}/versions/copies` add a
  new version: the document keeps its ID, name, folder and links. With `replaces`,
  the version is refused when another one became current (`content_changed`).
  A version is accepted while the document is processing: the run in flight ends
  `superseded`, can never publish, its workflow is cancelled, and the version is
  processed instead, so search never indexes the outdated content. Another version
  being stored refuses it (`409 version_pending`), and so does a search inclusion
  change under way (`409 retrieval_pending`). A version is processed with the
  profile of the document's search index, or else of its latest processing, failed
  ones included; only a document never processed takes a stored-only version.
  `GET /documents/{id}/versions` lists and downloads versions with Read.
- Documents and folders are renamed, moved (`PUT /documents/{id}/folder`,
  `PUT /folders/{id}/parent`) and deleted from the Documents page. Identities,
  contents and versions are kept, so process, conversation and Wiki links stay valid.
  A move is refused into the moved folder itself (`folder_cycle`), past 15 levels,
  while the search corpus is rebuilt (`corpus_reindex_running`), for a folder
  holding more than 200 documents in search (`move_too_large`) and towards another
  space (`other_space`).
- A rename, a move or a deletion waits for the work in flight on the document:
  processing, a new version, or its entry into or exit from search
  (`409 processing_active`). A
  taken name answers `409 name_conflict`; a knowledge-base document or folder
  answers `knowledge_base_managed`.
- A moved document in search leaves it until the worker has written its new
  placement, then is found there. The processing dispatcher delivers every
  unconfirmed search inclusion command again until the worker confirms it, so a
  lost delivery only delays the document's return to search.
- New capability `document_organization` (**Document folders**, package
  `fred-capability-document-access`) and native MCP `/spaces/{space}/documents/mcp`:
  `list_folder` reads; `create_folder`, `save_to_folder`, `add_version`,
  `rename_document`, `rename_folder`, `move_document`, `move_folder`,
  `delete_document` and `delete_folder` write nothing. Each checks the request with
  the person's rights and proposes one agent action; Control Plane refuses the call
  for an agent that does not carry the capability. A refused proposal tells the
  agent why; the same result answers done with no card.
- `GET /agent-actions/{id}`, `POST /agent-actions/{id}/acceptance` and
  `POST /agent-actions/{id}/refusal` take the conversation owner's own token only.
  Acceptance runs the same operation as the Documents page, with the person's
  current rights, after checking that what the card shows still holds
  (`content_changed` otherwise, with no retry). A refused operation is reported as
  `failed` and can be retried from the card until the proposal expires. Audit
  events `agent_action.proposed`, `.accepted`, `.done`, `.failed`, `.refused` and
  `.abandoned`; the domain events (`document.copied`, `document.version_added`,
  `document.renamed`, `document.moved`, `folder.moved`, `deletion.accepted`) name
  the agent.
- A workload token is refused (`403 delegated_write_refused`) on every write of
  space content: an agent acting for a person never writes it itself.
- The business process tool `file_deliverable` is removed: a process agent files a
  deliverable with `save_to_folder`; `propose_deliverable_link` is an agent action.
- A process's folders and Wiki follow-up are written in the language of the person
  who associates it (saved preference, else French when the browser's first
  language is French, English otherwise, as the interface does), and keep it:
  `Inputs`, `Deliverables` and `## Automatic follow-up` with ISO dates in English,
  `Entrants`, `Livrables` and `## Suivi automatique` in French. Agents a process
  creates are drafted in that language too.
- In the upload drawer, **Replace** on a name conflict adds the file as a new
  version of the existing document.

## Validation

- Copy a team document into a project folder, then again: the second copy is named
  `name (2).ext`.
- Add a new version from **Versions**, then restore the previous one: three versions
  are listed and the document keeps its name and place.
- Upload a document and, while it is still processing, add a new version: it is
  accepted, and search finds only the new content once processing ends.
- Move a document into another folder: search finds it there after a few moments.
- Turn on **Document folders** for an agent and ask it to save a draft, rename,
  move and delete a document: each card shows the change, refusing changes nothing,
  accepting does it and **Added by** shows you and the agent.
- As a member who can only read the space, ask it to create a folder: it says you
  can only read here, and no card appears.

These are functional acceptance steps, not a record of completed deployed validation.

## Rollback

Restore the matching previous component versions through the normal deployment
procedure; for a disposable fresh installation, recreate an empty database.

## Limitations

A copy cannot leave its organization; copies and versions keep the file extension.
Moving to another space is not offered: copy the document there instead. There is
no restore of a deleted document from the interface, and a folder holding
documents cannot be deleted in one step.
