# Conversation Fork RFC

**Status:** Implemented, including attachment and generated-file inheritance.
**Tracking:** [#3769](https://github.com/ThalesGroup/fred/issues/3769), part of [#2833](https://github.com/ThalesGroup/fred/issues/2833)
**Date:** 2026-12-02

## Product boundary

A user can branch from an earlier completed assistant reply after later turns
have introduced irrelevant or false context. The branch starts with the
messages through the selected reply and resumes from that reply's exact
committed Runtime checkpoint. It carries the applicable composer settings.
External side effects already performed by the source remain in place.

The branch inherits sent attachments and published Office exports from the
copied history that are still available in the source when the user forks.
Each inherited attachment offers the same access the source had, including
search or tabular queries when supported. Deep workspace files and scratchpad
stay with the source. Copied messages show file cards and actions for
available versions and retain their original text and excerpts. Inline HTML
artifacts keep their preview and downloads.

Team resources and prompt-library items remain live under current access
rules. Keep applicable settings and use the recommended model with a notice
if the historical choice is unavailable. A context-prompt selection can be
restored from the selected reply if its IDs are available and still authorized.
The current source selection is not evidence of the selection at an old reply.

## Attachment and Office preparation

Use the existing `session_attachments` rows as per-conversation references to
the same ingested document and its available content. Knowledge Flow checks
attachment access for the current conversation and reuses the existing
search index and tabular data. When a user removes an attachment or erases a
conversation, release that conversation's reference. Physical cleanup starts
after the last reference is released. Serialize reference creation and last
release for the same document, and track cleanup durably until it succeeds.

Associate delivered Office files and their previews with immutable versions
in the transcript. Give the branch its own download links to those versions.
For capabilities with chat editing, restore the active document at the
checkpoint into independent branch state. Preserve the Word template and
edit batches, the PowerPoint Builder deck plan, or the Excel workbook
definition as applicable. Earlier exports remain downloadable. An older
reply with a verifiable export but missing editing state still forks with
that download. Establish the exact version before showing historical file
actions. The same rules apply when branching from a branch.

## Eligibility and rollout

The anchor identifies one durable final message and its own committed root
checkpoint. Selection uses the exchange and its terminal history rank.
The Runtime seals the anchor only after the exchange completes successfully
and the final history row is saved. The live final SSE event can precede
that commit. The UI receives only the completed exchange's eligibility.
LangGraph thread and checkpoint identifiers stay internal.

Replies saved before the rollout have no link and are ineligible. Users
can continue existing conversations, and a new reply in an existing
conversation can become eligible once it has its own durable anchor. A
mixed-version writer replacing a linked reply clears the anchor and
composer metadata. The Runtime checks the migrated history columns on
startup.

## Creation and recovery

1. The Control Plane verifies source ownership, team access, agent availability
   and reply eligibility. The frontend submits the source session, selected
   exchange, and a stable creation key. Repeated requests resolve to the same
   target.
2. Persist the target immediately with the copied title, same owner/team/agent,
   a parent-session reference, and a durable preparing state. The chat opens
   the target, shows preparation, and blocks sending until ready.
3. Prepare the Runtime history and checkpoint in a bounded transaction.
   Copy delivered rows through the requested anchor. Use that prefix to
   determine which attachment references and Office versions are eligible.
4. Prepare the branch attachment references, Office downloads and independent
   editing state through the existing Temporal workflow. Reuse completed
   work on retry. Show only file actions resolved in the branch.
5. Commit the target as ready when its history and inherited resources are
   usable.
   Transient failures can be retried on the same target. Terminal failures
   remain visible. Refreshing or reopening a preparing target recovers its
   current status. If the source is being erased before Runtime copying
   starts, fail preparation explicitly. A ready branch survives source
   erasure and can itself be forked or erased.

The sidebar shows the source title and a fork icon on the target row at
creation. A small adjacent spinner with an accessible preparing label is
driven by the persisted target state, including after leaving the chat or
reloading. It disappears when preparation succeeds or fails. The first
user message does not generate a new title. Inside the branch the
provenance label links to the source if accessible, shows a grey
non-clickable deleted label after deletion, and shows an unavailable label
if access is lost. No per-message link or branch tree is required.

## Implemented context-only baseline

The nullable checkpoint link and composer snapshot share the final history
row's commit and erasure lifecycle. The snapshot keeps the effective model,
reasoning, ask-user and retrieval selections, with a 64 KiB limit. It does
not store credentials or include attachment content. Fork hydration must
revalidate selected document IDs and retain only those accessible in the
target's resource scope.

The scoped SQL copy verifies owner, team and agent, fences both sessions,
and commits target history, checkpoint dependencies, and ownership
together. The private Runtime endpoint admits an authenticated platform
workload and returns the copied terminal rank and composer settings. The
same target and anchor can be retried while the source is
retained. Deep continuation requires the selected root's ancestor chain,
historical writes in LangGraph task-path order, and relevant descendant
namespaces. The selected root's later writes and live HITL claims stay
in the source. Copied transcript text stays unchanged. The history
projection omits stored attachment entries and known file cards or file
actions.

The SQL copy limits are 10,000 history rows, 2,000 checkpoints, 100,000
writes and channel versions each, and 128 MiB each of checked history and
checkpoint payloads. Decoding runs off the event loop in batches up to
8 MiB. One attempt has a 15-second deadline. Disposable PostgreSQL tests
verified rollback on size and checkpoint limits, lock contention, a
15-second statement delay, and successful retry.

The [checkpoint tests](../../../libs/fred-runtime/tests/test_conversation_fork_checkpoint_probe.py)
cover isolated ReAct, Graph, and native Deep continuation. They verify
continuation after source erasure, exclusion of later work, and two
independent database pools.

The Control Plane publishes eligible exchange IDs and stores reservations
and readiness in shared session metadata. The existing Control Plane worker
delivers reservations to Temporal and handles copies on a dedicated queue.
Managed execution verifies the target's readiness through the existing
binding request, and direct template execution refuses reserved fork IDs.

The chat shows the reply action, preparation and provenance from the owned
session APIs. It keeps the inherited title and restores composer options
against the current configuration and referenced corpus. Inherited replies
mask session-local resource controls and citations. Fork document tools read
attachments only from the branch session.

A two-node k3d test with two Control Plane API and worker replicas verified
the spinner across reload, completion after worker restart, recursive
forking, and continuation after source erasure for the context-only path.

## Verification for file inheritance

- Fork with a sent attachment, a later upload and a removed attachment.
  Verify the retained file works in the branch and stays accessible after
  source erasure. Close the last reference and verify physical cleanup.
- Fork an Office document at an older version and ask the chat to edit it.
  Verify that the branch starts from the selected version and that the
  source and branch can receive independent edits. Check historical
  downloads, legacy exports with missing edit state, and recursive forks.
- Exercise worker restart, retries, and concurrent fork and deletion across
  Kubernetes replicas. Cover large files, managed HITL resumes, and
  mixed-version rollouts.

Use one scoped migration per PR.
