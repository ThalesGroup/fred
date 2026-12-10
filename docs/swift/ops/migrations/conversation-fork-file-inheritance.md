---
schema: 1
title: "Enable conversation forks with file inheritance"
impact: minor
configuration: production
configuration_reason: "Fork preparation uses a dedicated Temporal task queue and the existing Control Plane worker with the API's Runtime catalog and workload identity."
---

## Applicability

Deployments upgrading the Control Plane, Runtime and Knowledge Flow. The
branch action additionally requires the Temporal configuration below.

## Prerequisites

To enable conversation branching, run the existing `control-plane-worker`
deployment with the Temporal scheduler backend. The API and worker use the
authenticated Control Plane workload credentials. Mirror the API's Runtime
catalog in the worker when overriding the chart defaults.

## Configuration

The Runtime and Knowledge Flow trust `control-plane` as the fork workload
client ID. Set `security.conversation_fork_client_id` on both services if
the Control Plane uses a different client ID. Use `null` to disable these
private fork operations on a receiver.

## Authorization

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

## Upgrade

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

## Validation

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

## Rollback

Roll back the chat UI first. Keep the upgraded Knowledge Flow and Control Plane
services while shared attachment references exist. Keep the upgraded Runtime
while existing branches use historical Office links and snapshots.
Downgrading the consolidated schemas removes fork preparation, attachment
release state, checkpoint links, editing snapshots and Office download maps.

## Limitations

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
