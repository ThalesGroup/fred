---
schema: 1
title: "Copy documents into a folder; agents file documents after approval"
impact: minor
configuration: none
configuration_reason: "A new Control Plane route, a native documents MCP, a new agent capability, their UI actions and three nullable journal columns; no environment variable, secret, Helm value or default changes."
---
## Applicability

Fred v5 Weaver fresh installations. Upgrades from Swift or earlier Weaver installations are not supported.

## Prerequisites

Deploy matching frontend and Control Plane versions together. The initialization
command or deployment hook applies SQL migration `0006_document_copy_provenance`
after `0005_business_process`; API startup verifies the schema.

## Configuration

No configuration changes are required.

## Upgrade

Use the normal fresh-install deployment procedure. Migration `0006` changes
`document_upload` (state):

- adds `origin_session_id`, `agent_instance_id` and `agent_name`, null for a
  person's upload or copy, filled only when an agent's save is accepted through
  its approval card, with a check that an agent is recorded only with its
  conversation;
- lets a drive copy (`purpose = 'source'`) carry a `request_fingerprint`, so a
  replayed request key finds its copy even when the stored name has a number.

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
  `save_to_folder` stop on an approval card that writes with the person's token, in
  the conversation's space only (`422 outside_conversation_space`).
- The business process tool `file_deliverable` is removed: a process agent files a
  deliverable with `save_to_folder` into the activity's deliverables folder, on the
  same approval card. The agent is recorded only for an action the person accepted.
- A folder destination refuses a workload token (`403 delegated_write_refused`), as
  do folder creation, document rename and delete, and process decisions: an agent
  acting for a person never writes space content itself.

## Validation

- As a member of a team who edits one of its projects, copy a team document into a
  project folder: the copy appears there and is processed; the original stays.
- Copy it again into the same folder: the copy is named `name (2).ext`.
- Ask a project agent to file a conversation attachment as an activity's
  deliverable: after you accept its card, **Added by** shows you and the agent.
- Turn on **Document folders** for an agent, ask it to save a draft in a folder:
  a card appears; refusing changes nothing, accepting files a processed copy.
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
