---
schema: 1
title: "Enable file inheritance in conversation forks"
impact: minor
configuration: none
configuration_reason: "File inheritance adds Control Plane attachment references and Runtime editing snapshots. It uses the existing fork task queue."
---

## Applicability

Deployments enabling the branch action on completed assistant replies.

## Prerequisites

Apply the [Runtime checkpoint migration](conversation-fork-feasibility.md)
and the [Control Plane preparation migration](conversation-fork-preparation.md).
The Control Plane worker must consume the fork task queue.

## Configuration

Use the Runtime catalog and Temporal worker configuration from the server
preparation step.

## Upgrade

Schedule a maintenance window for file inheritance. Drain the fork activity
queue and pause attachment uploads, deletions and conversation erasure for the
upgrade. Apply the Control Plane revision `d3f00e8d8291` and Runtime revision
`af7b400b6b16`. Update every Control Plane, Knowledge Flow and Runtime replica
before resuming traffic and restarting fork activities. A Knowledge Flow
replica from the previous release can physically delete a document shared by
several conversations. The new fork worker requires the Runtime file receipt
before making a branch ready.

When replacing an earlier draft build, also pause automatic attachment cleanup
by stopping the Control Plane workers that retry it. Resume cleanup after
every Control Plane and Knowledge Flow replica uses the same attachment lock
keys.

## Validation

Branch a completed reply and verify preparation, continuation and provenance.
Try a reply before the checkpoint rollout and check that it offers no action.
Verify that an earlier sent attachment is readable after the source is
deleted and that the last reference schedules cleanup. Verify that a file
sent after the checkpoint is absent, that an identifiable Office export
downloads, and that chat editing resumes from the selected version.
Fork a branch containing a collaborative Word document. The new branch
should offer its own editable document and Word download from that checkpoint.
Check that HTML artifacts in the copied messages still offer their preview and
downloads.

## Rollback

Roll back the chat UI first. Keep the upgraded Knowledge Flow and Control Plane
services while shared attachment references exist. Keep the upgraded Runtime
while existing branches use historical Office links and snapshots.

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
