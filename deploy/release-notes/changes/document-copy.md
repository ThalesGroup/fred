---
schema: 1
title: "Copy documents into a folder; agents propose document actions the person accepts"
impact: minor
configuration: none
configuration_reason: "New Control Plane routes, a native documents MCP, a new agent capability, their UI actions, three nullable journal columns and one state table; no environment variable, secret, Helm value or default changes."
---
## Applicability

Fred v5 Weaver fresh installations. Upgrades from Swift or earlier Weaver installations are not supported.

## Prerequisites

Deploy matching frontend and Control Plane versions together. The initialization
command or deployment hook applies SQL migrations `0006_document_copy_provenance`
and `0007_agent_action` after `0005_business_process`; API startup verifies the schema.

## Configuration

No configuration changes are required.

## Upgrade

Use the normal fresh-install deployment procedure. Migration `0006` changes
`document_upload` (state):

- adds `origin_session_id`, `agent_instance_id` and `agent_name`, null for a
  person's upload or copy, filled only when the person accepts an agent's action,
  with a check that an agent is recorded only with its conversation;
- lets a drive copy (`purpose = 'source'`) carry a `request_fingerprint`, so a
  replayed request key finds its copy even when the stored name has a number.

Migration `0007` adds `agent_action` (state): one row per write an agent proposes
in a conversation (`folder.create`, `document.copy`, `process.link_deliverable`),
with its frozen request and preview, its decision and outcome, and for a refused
deliverable link the process's structured denial. Undecided rows expire after 7
days and are removed with their conversation. A trigger keeps the proposal
immutable and its lifecycle forward-only, each execution one counted attempt (at
most 20).

Behavior changes:

- `POST /folders/{id}/documents/copies` copies a document into a folder as a new
  document. It needs Read on the source and Write on the destination, in one
  organization, and stores, counts and processes the copy like an upload. A taken
  name gets a number, `name (2).ext`. A `document.copied` audit event names the
  actor and the source.
- A copy can also come from a conversation draft (an editable document, the Word
  template document or a workspace file): Control Plane exports it from the
  conversation's pod with the person's token. The Wiki file sharing uses the same
  export.
- The Documents page offers **Copy to…** on stored documents; the conversation's
  Files panel offers **Save to resources**. The **Added by** column names the agent
  of a document an agent filed with the person's approval.
- New capability `document_organization` (package
  `fred-capability-document-access`) and native Control Plane MCP
  `/spaces/{space}/documents/mcp`: `list_folder` reads freely; `create_folder` and
  `save_to_folder` write nothing. Control Plane validates the call with the
  person's rights, in the conversation's space only, and stores it as an agent
  action; the chat shows a card naming the space, folder and document.
- `GET /agent-actions/{id}`, `POST /agent-actions/{id}/acceptance` and
  `POST /agent-actions/{id}/refusal` take the conversation owner's own token only
  (`403` for a workload). Acceptance executes the stored request with the person's
  current rights; a refused operation is reported as `failed` with its reason and
  can be retried from the card until the proposal expires. Audit events
  `agent_action.proposed`, `.accepted` (each attempt), `.done`, `.failed`,
  `.refused` and `.abandoned` (the run resumed with no decision); an interrupted
  copy settled later is audited `.failed` with `interrupted`.
- The copy route no longer accepts `tool_call_id`: no request can record an agent.
  The agent is recorded only for an action the person accepted.
- The business process tool `file_deliverable` is removed: a process agent files a
  deliverable with `save_to_folder` into the activity's deliverables folder, on the
  same card. `propose_deliverable_link` is an agent action too: accepting it
  journals the person's link decision under the proposal's id, checked against the
  process as it is then (`process_refused` otherwise).
- A folder destination refuses a workload token (`403 delegated_write_refused`), as
  do folder creation, rename and delete, document copy, rename and delete, and
  process decisions: an agent acting for a person never writes space content itself.
- A process agent created for a project gets the document folders tools too when
  the organization offers them.

## Validation

- As a member of a team who edits one of its projects, copy a team document into a
  project folder: the copy appears there and is processed; the original stays.
- Copy it again into the same folder: the copy is named `name (2).ext`.
- Ask a project agent to file a conversation attachment as an activity's
  deliverable: after you accept its card, **Added by** shows you and the agent.
- Turn on **Document folders** for an agent, ask it to save a draft in a folder:
  a card appears; refusing changes nothing, accepting files a processed copy.
- Ask a project process agent to link the filed document to its deliverable: a
  second card appears; after you accept it, the process view shows the link.
- Save a file from the conversation's Files panel: **Added by** shows only the person.

These are functional acceptance steps, not a record of completed deployed validation.

## Rollback

Restore the matching previous component versions through the normal deployment
procedure; for a disposable fresh installation, recreate an empty database.

## Limitations

A copy cannot leave its organization and keeps the source's file extension. Copies
are independent: changing or deleting one leaves the other unchanged. Documents
uploaded directly by a person record no agent. Agents cannot add a version to an
existing document yet.
