---
schema: 1
title: "Copy documents into a folder; document provenance from conversations"
impact: minor
configuration: none
configuration_reason: "A new Control Plane route, its Documents page action and three nullable journal columns; no environment variable, secret, Helm value or default changes."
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
  person's upload or copy, filled when a copy comes from one of the person's
  conversations, with a check that an agent is recorded only with its conversation;
- lets a drive copy (`purpose = 'source'`) carry a `request_fingerprint`, so a
  replayed request key finds its copy even when the stored name has a number.

Behavior changes:

- `POST /folders/{id}/documents/copies` copies a document into a folder as a new
  document. It needs Read on the source and Write on the destination, in one
  organization, and stores, counts and processes the copy like an upload. A taken
  name gets a number, `name (2).ext`. A `document.copied` audit event names the
  actor and the source.
- The Documents page offers **Copy to…** on stored documents, and the **Added by**
  column names the agent of a document filed from a conversation.
- The business process tool that files a conversation file into an activity's
  folder now uses the same copy: a taken name gets a number instead of a refusal,
  and the agent is recorded.

## Validation

- As a member of a team who edits one of its projects, copy a team document into a
  project folder: the copy appears there and is processed; the original stays.
- Copy it again into the same folder: the copy is named `name (2).ext`.
- File a conversation attachment through the process assistant: **Added by** shows
  the person and the agent.

These are functional acceptance steps, not a record of completed deployed validation.

## Rollback

Restore the matching previous component versions through the normal deployment
procedure; for a disposable fresh installation, recreate an empty database.

## Limitations

A copy cannot leave its organization and keeps the source's file extension. Copies
are independent: changing or deleting one leaves the other unchanged. Documents
uploaded directly by a person record no agent.
