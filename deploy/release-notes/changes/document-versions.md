---
schema: 1
title: "Add a new version of a document; agents propose versions the person accepts"
impact: minor
configuration: none
configuration_reason: "New Control Plane routes, a new documents MCP tool and agent action kind, their UI, two nullable columns and one view; no environment variable, secret, Helm value or default changes. Kept versions follow the existing space purge retention."
---
## Applicability

Fred v5 Weaver fresh installations. Upgrades from Swift or earlier Weaver installations are not supported.

## Prerequisites

Deploy matching frontend, Control Plane and agent pod versions together. The
initialization command or deployment hook applies SQL migration
`0008_document_versions` after `0007_agent_action`; API startup verifies the schema.

## Configuration

No configuration changes are required. A previous version stays retrievable for
the space's deletion retention (`space_policies.purge` in the lifecycle policy
catalogue, seven days in the chart's default).

## Upgrade

Use the normal fresh-install deployment procedure. Migration `0008`:

- adds `document_content.replaced_at` (state), set once when a content stops being
  its document's current version;
- adds `document_upload.keep_replaced` (state), how long the version an upload
  replaces stays retrievable, only for a person's version of a drive document;
- adds the view `document_version`: a document's current content and the previous
  ones still kept;
- adds the function `document_busy(document)`, the one rule for work in flight on
  a document (its processing, or a new version on its way) that renames, moves,
  deletions, versions and processing starts wait for;
- lets a document never processed take a person's stored-only version at once
  (`protect_document_current`), keeps the replaced content for `keep_replaced`
  (`retire_document_contents`) and makes `replaced_at` immutable.

The agent action kind `document.version` is part of `0007_agent_action`'s kind check.

Behavior changes:

- `POST /documents/{id}/versions` (multipart) and
  `POST /documents/{id}/versions/copies` (another document, a kept version, or a
  conversation's file or draft) add a new version. The document keeps its ID,
  name, folder and links; the version keeps its extension. It needs Write on the
  document's space, is stored, counted and processed like an upload, and is
  refused for a knowledge-base-managed document (`knowledge_base_managed`), while
  processing or another version is under way (`processing_active`), and, with
  `replaces`, when another version became current (`content_changed`). A
  `document.version_added` audit event names the actor and, for an accepted agent
  action, its agent.
- A processed document keeps its current version and search index until the new
  version's processing publishes; the superseded index is cleaned up. A failed
  processing leaves the document unchanged.
- `GET /documents/{id}/versions` and `GET /documents/{id}/versions/{version_id}/content`
  list and download versions with Read. Restoring a version adds it again as the
  newest one; a version is restored from its own document only. Previous versions
  count in no storage quota: during their retention a space can hold more physical
  bytes than its quota, which storage monitoring, not the quota, watches.
- A version's upload receipt names its document whatever its status, so a failed
  version is retried on it with the same request key.
- Upload receipts carry `content_id`, and their processing summary is the one of
  their own content.
- New documents MCP tool `add_version`: like `save_to_folder`, it writes nothing
  and proposes an agent action; the person's card adds the version with their
  rights. The version replaces the one current when proposed; if another version
  became current meanwhile, the card fails with `content_changed` and offers no
  retry. A busy document gets no card. The note of a copy
  saved under a numbered name tells the agent it can propose a version instead.
- The Documents page offers **Versions** on stored documents: the list, download,
  restore, and a drop zone to add a version.

## Validation

- Add a new version of a stored document from **Versions**: the document keeps its
  name and place, the previous version is listed with its retention date and can be
  downloaded.
- Restore the previous version: it becomes current again, three versions are listed.
- Ask an agent with **Document folders** to save a file under a name already used,
  then to update that document instead: accept the card; the document's versions
  show the agent next to you.

These are functional acceptance steps, not a record of completed deployed validation.

## Rollback

Restore the matching previous component versions through the normal deployment
procedure; for a disposable fresh installation, recreate an empty database.

## Limitations

A version keeps the document's file extension. Versions are added one at a time,
never while the document is being processed. Previous versions are purged after the
retention; no version is kept longer.
