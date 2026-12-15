# Migration guide - v3.21.0

Upgrade from: `code/v3.20.0`
Operational impact: **minor** (minimum version: `3.21.0`).

Review these procedures together in the listed dependency order before deployment. Customer-specific values remain in their private repositories; Fred chart values are the production reference. Configuration files named configuration_prod.yaml are for local development only.

No-operation declarations describe ordinary deployment only. Conditional activation steps still require preparation. Validate combined upgrade and rollback in staging before production.

## Show folder paths and chat attachments in citations

Impact: **none** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.21.0/docs/swift/ops/migrations/3801-citation-source-details.md)

Stored citations with folder paths or the attachment marker show the new labels after a normal frontend upgrade.

See the source note for applicability, validation and rollback.

## Compute chat map zone contours automatically

Impact: **none** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.21.0/docs/swift/ops/migrations/3825-chat-map-zone-contour.md)

Normal deployment updates both behaviors for new chat replies. Stored chat maps and the GeoJSON format are compatible.

See the source note for applicability, validation and rollback.

## Document how to add and maintain guided tutorials

Impact: **none** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.21.0/docs/swift/ops/migrations/add-guided-tour-skill.md)

Contributors and coding agents read the skill from the repository checkout.

See the source note for applicability, validation and rollback.

## Vision chat models can inspect chat attachments on demand

Impact: **minor** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.21.0/docs/swift/ops/migrations/chat-image-pixels-every-turn.md)

### Applicability

Existing Fred deployments upgrading to this release. The change applies to
ReAct, Deep and Graph agents whose chat model profile declares `supports_vision`.

### Prerequisites

Review the token budget and provider rate limits of every model profile that
declares `supports_vision`: conversations with images now use more input tokens.

### Configuration

No changes are required for deployments using the bundled Helm catalogue. For
a custom catalogue, set `supports_vision: true` on compatible chat profiles to
enable previews. The default for an unspecified profile is `false`.

### Upgrade

Deploy Fred normally. Knowledge Flow now keeps a bounded preview of each new
chat image (long edge at most 1568 px, JPEG for photos, PNG otherwise, never the
original) at `chat-attachment-previews/{document_uid}` in its content store, and
deletes it with the attachment.

ReAct and the main Deep agent automatically receive previews of up to five
images newly attached or explicitly selected for the turn. Other images
appear in a short catalogue. The local `read_image` tool opens a sent image
by document UID, and model calls after the read carry only the requested
previews from that turn, up to five. Native Deep subagents open images on
demand. A Graph node can call the tool, pass explicit image UIDs, or opt in
to the turn's new and selected images with `include_turn_images=True`.

The tool result stores a reference. Pixels travel as image blocks and
stay out of history. Image token use depends on the model and preview
dimensions. Provider-reported input tokens are included in per-user and
per-agent usage.

### Validation

With a vision model, attach a chart, ask a follow-up that requires a new
visual detail, then send a message unrelated to the chart. The first turn
selects the new preview. The follow-up can reopen the chart with `read_image`
and the unrelated turn sends no pixels. With at least six images attached,
ask for details from two older images and check that the model receives
only those requested previews.

### Rollback

Use the normal rollback procedure. The previous version does not delete
previews with their attachment: after a rollback, delete the
`chat-attachment-previews/` prefix in the Knowledge Flow content store.

### Limitations

Images attached before the upgrade have only their stored description. A
preview requested for such an image returns 404. A preview over 4 MiB is not
kept. A preview of an attachment never saved (browser closed between upload
and save) is not deleted with the session.

## Show time-aware home and empty chat greetings

Impact: **none** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.21.0/docs/swift/ops/migrations/contextual-chat-welcome.md)

The frontend uses the browser's local clock and stores the last chat greeting ID in the tab.

See the source note for applicability, validation and rollback.

## Enable conversation forks with file inheritance

Impact: **minor** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.21.0/docs/swift/ops/migrations/conversation-fork-file-inheritance.md)

### Applicability

Deployments upgrading the Control Plane, Runtime and Knowledge Flow. The
branch action additionally requires the Temporal configuration below.

### Prerequisites

To enable conversation branching, run the existing `control-plane-worker`
deployment with the Temporal scheduler backend. The API and worker use the
authenticated Control Plane workload credentials. Mirror the API's Runtime
catalog in the worker when overriding the chart defaults.

### Configuration

The Runtime and Knowledge Flow trust `control-plane` as the fork workload
client ID. Set `security.conversation_fork_client_id` on both services if
the Control Plane uses a different client ID. Use `null` to disable these
private fork operations on a receiver.

### Authorization

- The user uses their own credential, owns the conversation and needs
  `can_read_conversations` and `can_use_team_agents` on its team. Retrying
  a branch requires the same team permissions and branch ownership.
- The Control Plane API and worker use their configured workload identity for
  checkpoint lookup and fork preparation. The Runtime validates the source
  scope and only copies to a reserved fork identifier.
- Knowledge Flow checks the reserved branch before copying Office files. An
  attachment release must belong to that session, and physical cleanup may
  run when the last reference is released.
- Before erasing a fork, the Runtime asks the Control Plane to confirm the
  stored branch is being erased and belongs to that Runtime.

The configured workload needs its normal authentication identity and any
`service_agent` marker required by the identity provider. These operations
require no OpenFGA platform administrator grant.

### Upgrade

Plan the Runtime, Control Plane and installed Office capability migrations
in the same maintenance window.

1. Back up the Runtime and Control Plane databases. Pause Office editing,
   attachment uploads and deletions, and conversation erasure. Drain Runtime
   replicas and any fork preparation activity before running the migration jobs.
2. Run the Runtime and Control Plane migration jobs before starting the updated
   pods. Run each job through its head, with the installed Office capabilities
   present in the Runtime migration image. The Office procedures below describe
   revisions applied in this same Runtime migration run. Runtime revision
   `af7b400b6b16` adds nullable checkpoint and receipt fields and the editing
   version store. Control Plane revision `d3f00e8d8291` adds fork preparation
   and attachment cleanup state. Existing conversation history requires no
   backfill.
3. Update every Control Plane, Knowledge Flow and Runtime replica before resuming
   the paused traffic and fork activities. A Knowledge Flow replica from the
   previous release can physically delete a document shared by several
   conversations. The new fork worker requires the Runtime file receipt before
   making a branch ready.

When replacing an earlier draft build, also pause automatic attachment cleanup
by stopping the Control Plane workers that retry it, and stop any old API
fork pollers. Resume cleanup after
every Control Plane and Knowledge Flow replica uses the same attachment lock
keys.

Databases upgraded through both final revisions with the last draft build
already have the consolidated schema. A local database still on
`a6c1419f7b20` or `0a84df19c652` must first finish upgrading with the
last pre-consolidation build (commit `64df93df6`) before switching. Drafts
from before the rebase may have skipped upstream migrations. For those
drafts, restore a snapshot taken before the draft upgrade or use a fresh
test database.

### Validation

Branch a completed reply and verify preparation, continuation and provenance.
In Temporal, look for `ConversationForkWorkflow` on the lifecycle queue with
`-forks` appended (default `control-plane-lifecycle-forks`).
Try a reply before the checkpoint rollout and check that it offers no action.
Verify that an earlier sent attachment is readable after the source is
deleted and that the last reference schedules cleanup. Verify that a file
sent after the checkpoint is absent, that an identifiable Office export
downloads, and that chat editing resumes from the selected version.
Fork a branch containing a collaborative Word document. The new branch
should offer its own editable document and Word download from that checkpoint.
Check that the reply with the restored Word card can itself be forked.
Check that HTML artifacts in the copied messages still offer their preview and
downloads.

### Rollback

Roll back the chat UI first. Keep the upgraded Knowledge Flow and Control Plane
services while shared attachment references exist. Keep the upgraded Runtime
while existing branches use historical Office links and snapshots.
Downgrading the consolidated schemas removes fork preparation, attachment
release state, checkpoint links, editing snapshots and Office download maps.

### Limitations

The action is available on replies with a retained checkpoint link. Old
mutable export paths cannot establish an exact Office version. Older replies
with an identifiable export can retain its download even if they precede the
editing snapshot rollout. A fork can copy up to 250 Office files, with a
64 MiB limit per file and a 128 MiB transfer limit per activity attempt.
For collaborative Word, a checkpoint snapshot includes manual edits.
The fork creates a separate editable document and offers a Word download.
An older branch can recover the document version saved in the selected
checkpoint's tool result when it is still retained and the checkpoint's message
data fits within 8 MiB.
Fork creation requires a Temporal-backed Control Plane. Reservations expire
after five minutes and can be retried if the worker was unavailable.

## Conversation trace catalog filters and selection

Impact: **none** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.21.0/docs/swift/ops/migrations/conversation-trace-catalog-preferences.md)

No operator data or configuration migration is required.

See the source note for applicability, validation and rollback.

## Redesign the conversation trace inspector

Impact: **none** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.21.0/docs/swift/ops/migrations/conversation-trace-inspector.md)

SSE relay data uses an optional field in the existing trace metadata. Existing captures remain usable after a normal deployment.

See the source note for applicability, validation and rollback.

## Show uploaded filenames on corpus chat references

Impact: **none** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.21.0/docs/swift/ops/migrations/corpus-reference-filenames.md)

Saved references use their existing metadata after the frontend upgrade.

See the source note for applicability, validation and rollback.

## Announce new Discover tours with profile guidance

Impact: **none** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.21.0/docs/swift/ops/migrations/discover-new-tours-hint.md)

The frontend reuses the existing offer and announcement history.

See the source note for applicability, validation and rollback.

## Add the Handoff platform skill

Impact: **none** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.21.0/docs/swift/ops/migrations/handoff-skill.md)

Updated pods discover the skill through the existing packaged catalog during normal deployment.

See the source note for applicability, validation and rollback.

## Maintain guided tours and standardize patch note drafts

Impact: **none** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.21.0/docs/swift/ops/migrations/onboarding-and-patch-note-instructions.md)

The changes take effect when contributors read the repository guidance or invoke the updated drafting skill.

See the source note for applicability, validation and rollback.

## Prepare the Fred v3.21.0 release

Impact: **none** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.21.0/docs/swift/ops/migrations/release-v3.21.0.md)

The release preparation and the covered filelock updates introduce no extra operator action beyond the other procedures listed in this guide.

See the source note for applicability, validation and rollback.

## Keep conversation turns active after a tool returns HTTP 403

Impact: **none** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.21.0/docs/swift/ops/migrations/tabular-dataset-denial.md)

A 403 uses the existing tool error format; no data backfill or extra upgrade step is required.

See the source note for applicability, validation and rollback.

## Show the Discover menu guide on the first offer to existing users

Impact: **none** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.21.0/docs/swift/ops/migrations/tutorial-menu-first-offer.md)

The first offer uses the existing onboarding state and announcement history.

See the source note for applicability, validation and rollback.

## Show an unavailable notice for broken or inaccessible conversation links

Impact: **none** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.21.0/docs/swift/ops/migrations/unavailable-conversation-link.md)

The existing session API and stored conversations work with the updated frontend.

See the source note for applicability, validation and rollback.

## Agents use the signed-in user's name when asked

Impact: **none** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.21.0/docs/swift/ops/migrations/user-identity-plain-wording.md)

No data, schema or API change: the new wording ships with a normal deployment.

See the source note for applicability, validation and rollback.

## Add a web research pack to the Simple agent form

Impact: **none** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.21.0/docs/swift/ops/migrations/web-research-pack.md)

The new card selects the same capability already offered in Advanced, with the same stored selection.

See the source note for applicability, validation and rollback.

## Team wiki agents edit only the passages they change

Impact: **none** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.21.0/docs/swift/ops/migrations/wiki-targeted-page-edits.md)

No data, schema or API change: the tools reuse the existing proposal endpoint and ship with a normal deployment.

See the source note for applicability, validation and rollback.

## Preview images attached to chat messages

Impact: **none** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.21.0/docs/swift/ops/migrations/chat-image-attachment-previews.md)

The UI reuses stored attachment metadata and existing preview files, so the normal deployment is sufficient.

See the source note for applicability, validation and rollback.

## Store PowerPoint Builder checkpoint references

Impact: **minor** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.21.0/docs/swift/ops/migrations/ppt-builder-checkpoint-references.md)

### Applicability

Runtimes with PowerPoint Builder installed.

### Prerequisites

Back up the Runtime database. Install PowerPoint Builder in the Runtime migration job.

### Configuration

Use the existing Runtime database connection.

### Upgrade

Include PowerPoint Builder in the Runtime migration job during the shared
conversation maintenance window. Revision `2a2fcfdc91db` moves active Builder
plans into the capability's payload table.

### Validation

Edit an existing Builder presentation, then fork before and after the edit.
Check that both copies reopen at their respective versions and that either
can be edited independently.

### Rollback

Drain the Runtime again before downgrading. The revision restores the active
plan to each conversation. Restore the backup to recover older checkpoint
formats and their matching schema.

### Limitations

Use a fresh conversation to validate checkpoints created from earlier fork
drafts. Distinct Builder plans are retained until their conversation is erased.

## Deduplicate Excel workbook specs used by conversation forks

Impact: **minor** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.21.0/docs/swift/ops/migrations/spreadsheet-checkpoint-specs.md)

### Applicability

Runtimes with the spreadsheet capability installed.

### Prerequisites

Back up the Runtime database. Run the migration job with the updated
spreadsheet capability installed.

### Configuration

Use the existing Runtime PostgreSQL connection.

### Upgrade

Include the spreadsheet capability in the Runtime migration job during the
shared conversation maintenance window. Revision `9c62fb13ae70` moves existing
workbook specs into `cap_spreadsheet_workbook_specs`, preserving the content and
revision metadata of each live workbook.

### Validation

Edit a workbook created before the upgrade. In a fork-enabled deployment,
create a conversation, generate a workbook, edit it and fork from the original
exchange. Edit the fork's workbook and confirm that it starts from the original
version. Erase the source conversation and repeat the edit in the fork.

### Rollback

Pause the same activity and drain Runtime replicas. Downgrading the spreadsheet
migration restores the current workbook specs to `cap_spreadsheet_workbook`.
Restore the pre-upgrade backup if you need to recover data from before the
migration. Checkpoints created after the upgrade require the upgraded schema
and capability to restore their workbook state.

### Limitations

For local conversations captured with an earlier conversation fork draft,
start a fresh test conversation to validate the new checkpoint format.

## Deduplicate Word template checkpoint assets and edit batches

Impact: **minor** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.21.0/docs/swift/ops/migrations/word-template-checkpoint-assets.md)

### Applicability

Runtimes with the Word template capability installed.

### Prerequisites

Back up the Runtime database before the maintenance window. The migration
job needs to run with the Word template capability installed.

### Configuration

Use the Runtime PostgreSQL connection configured for Word template data.

### Upgrade

Include the Word template capability in the Runtime migration job during the
shared conversation maintenance window. Revision `4f7bdce039a1` moves current
Word bases, images, and edit batches into `cap_word_template_assets`. It
preserves the document and image bytes and each batch's order, author, and text.

### Validation

Open an existing Word template document with images and edits. Change the
text and replace an image, then fork before and after the edit and compare
the DOCX downloads. Edit one fork, remove the source, and branch again from
an inherited checkpoint.

### Rollback

Pause the same activity. Downgrading restores the base, image bytes, and edit
batches used by the current document. Restore the pre-upgrade backup if
historical checkpoints must be used on the older build.

### Limitations

For local conversations with Word template checkpoints from a previous fork
draft, start a fresh test conversation to validate the new checkpoint format.
Distinct journal batches are retained until their conversation is erased.

## Store Word document checkpoint references

Impact: **minor** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.21.0/docs/swift/ops/migrations/writable-document-checkpoint-references.md)

### Applicability

Runtimes with the writable document capability installed.

### Prerequisites

Back up the Runtime database. Install the writable document capability in the
Runtime migration job.

### Configuration

Use the existing Runtime database connection.

### Upgrade

Include the writable document capability in the Runtime migration job during
the shared conversation maintenance window. Revision `d4c807f6ab21` moves
active Markdown documents into the capability's content table and preserves
their metadata.

### Validation

Open and edit an existing report. Fork before and after the edit, verify
each DOCX export, then edit one fork and verify that the source and other
fork keep their content.

### Rollback

Drain the Runtime again before downgrading. The revision restores the active
Markdown on each document. Restore the backup to recover older checkpoint
formats and their matching schema.

### Limitations

Use a fresh conversation when testing native snapshots from earlier fork
drafts. Keep in mind that a fork reads the entire prefix up to the selected
checkpoint. Only the current content and Markdown revisions referenced by
checkpoints are retained.

## KPI events can be stored in PostgreSQL instead of OpenSearch

Impact: **minor** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.21.0/docs/swift/ops/migrations/kpi-postgres-store.md)

### Applicability

Enabling the PostgreSQL KPI store is optional after the shared upgrade.
The Control Plane upgrade applies the new schema revision even when the
PostgreSQL store stays disabled.

### Prerequisites

The Control Plane migrations run as usual (`alembic upgrade head`). The revision
`cd9f29e40d86` creates the empty `kpi_events` table, used only if the PostgreSQL
KPI store is enabled.

### Configuration

`observability.kpi.postgres` takes the fields of `storage.postgres` (host, port,
database, username, pool) plus `enabled` (default `false`). The password comes
from `FRED_POSTGRES_PASSWORD`, as for `storage.postgres`. At most one event store
may be enabled: a configuration enabling both `opensearch` and `postgres` is
rejected at startup.

To switch a deployment, configure every KPI writer: the Control Plane API and
worker, Knowledge Flow backend and worker, Fred Agents, and agent pods.

```yaml
observability:
  kpi:
    opensearch:
      enabled: false
    postgres:
      enabled: true
      host: <control-plane database host>
      database: <control-plane database>
      username: <KPI database role>  # password: FRED_POSTGRES_PASSWORD
```

The table lives in the Control Plane database, so every service must point there.
A dedicated KPI user is possible only if it shares the `FRED_POSTGRES_PASSWORD`
password with `storage.postgres`: there is no separate KPI password yet.
Grant every writer `INSERT` on `kpi_events` and `USAGE` on
`kpi_events_id_seq`. The Control Plane also needs `SELECT` and `UPDATE` on
`kpi_events` for analytics and session erasure.

### Upgrade

1. Complete the shared upgrade and Control Plane migrations while the
   PostgreSQL KPI store is disabled. To switch stores, configure the
   PostgreSQL connection on the upgraded Control Plane API and erasure workers
   with the KPI store still disabled. Wait for their rollout before enabling
   any PostgreSQL writers.
2. Switch the KPI writers using the configuration above. Keep the OpenSearch
   connection and index settings on the Control Plane API and erasure workers
   for as long as that history retains identifiers.

During a rolling restart, older pods can still write to the previous store.
Both histories stay in scope for erasure throughout the switch. To avoid any
overlap in KPI writes, pause and drain writers before changing stores, then
resume after all writers use the new store.

### Validation

With PostgreSQL enabled, open a conversation, then check that rows appear in
`kpi_events` and that Admin > Analytics and the home dashboard show the activity.

### Rollback

Re-enable `opensearch` and disable `postgres` in the same release, then roll out
the change to the writers. Retain the PostgreSQL KPI connection on the Control
Plane API and erasure workers while `kpi_events` still holds identifiable
history. Keep the upgraded Control Plane API and erasure workers until that
history is removed or anonymised if rolling back the application version as
well. Downgrading the revision drops `kpi_events` and its rows.

### Limitations

Existing OpenSearch KPI history is not copied to PostgreSQL: dashboards start
empty after the switch, and the KPI backfill command still writes to OpenSearch
only. PostgreSQL counts distinct users exactly where OpenSearch approximates
them, so small differences between the two stores are expected.
