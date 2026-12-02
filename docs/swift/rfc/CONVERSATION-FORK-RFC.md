# Conversation Fork RFC

**Status:** Proposed - product behavior agreed, technical design pending proof
**Tracking:** [#3769](https://github.com/ThalesGroup/fred/issues/3769)
**Date:** 2026-12-02

## Problem and boundary

A user may want to continue from an earlier clean assistant reply after later
turns have added irrelevant or false context. The accepted behavior and user
acceptance criteria are recorded in #3769. This RFC covers the execution and
storage work needed to make that behavior truthful. It does not change or undo
external side effects already performed by an agent.

A transcript prefix is insufficient. The visible archive, LangGraph execution
state, attachments, documents, files, prompt selection, and composer choices
are stored separately. A fork must select one completed assistant exchange and
restore a consistent point-in-time state across those stores.

## Current constraints

| State | Current owner | Gap for an older reply |
| --- | --- | --- |
| Visible messages | Runtime `session_history` | `exchange_id` and `rank` identify a reply, but no durable association to its final checkpoint exists. |
| Execution state | Runtime SQL checkpointer | Checkpoints, channel blobs, and pending writes are keyed by an internal thread; no clone operation exists. ReAct/Deep and Graph derive that key differently. |
| Title, owner, agent, selected context prompts | Control plane `session_metadata` and `session_context_prompts` | Only current prompt associations remain. There is no parent-session field. Prompt text is resolved live under current access rules. |
| Attachments | Control plane and Knowledge Flow | Rows and indexed artifacts are session-scoped. Deletion by `document_uid` makes sharing source artifacts unsafe. |
| Writable documents and Deep files | Capability SQL and conversation filesystem | Content is overwritten or deleted in place; old versions cannot be recovered from current state. |
| Other document capabilities | Word template, spreadsheet, and presentation capability stores | Session-keyed Word base/batches/images, workbook, and deck plan also need historical capture and independent restoration. |
| Composer choices | Browser `sessionStorage` | Current tab state is overwritten and is not an authoritative historical record. |

Sources: [session identity and ownership](../design/CONTROL-PLANE-PRODUCT-CONTRACT.md#35-session-identity-metadata-and-observability),
[history model](../../../libs/fred-core/fred_core/history/history_models.py),
[SQL checkpointer](../../../libs/fred-runtime/fred_runtime/runtime_support/sql_checkpointer.py),
[session metadata](../../../apps/control-plane-backend/control_plane_backend/models/session_metadata_models.py),
[attachment model](../../../apps/control-plane-backend/control_plane_backend/models/session_attachment_models.py),
[writable documents](../../../libs/capabilities/fred-capability-writable-document/fred_capability_writable_document/store.py),
[Word template state](../../../libs/capabilities/fred-capability-word-template/fred_capability_word_template/store.py),
[spreadsheet state](../../../libs/capabilities/fred-capability-spreadsheet/fred_capability_spreadsheet/store.py),
[presentation plan](../../../libs/capabilities/fred-capability-ppt-filler/fred_capability_ppt_filler/builder/deck_plans.py),
[conversation filesystem](../../../libs/fred-runtime/fred_runtime/conversation_filesystem.py),
[composer settings](../../../apps/frontend/src/rework/components/pages/ManagedChatPage/useComposerSettings.ts).

## Proposed invariant

A reply is forkable only after an immutable **fork anchor** has been committed.
The anchor identifies the final assistant exchange, its terminal history rank,
the exact committed runtime checkpoint, and a manifest of session-local state
as of that reply. The UI receives only eligibility and an opaque anchor
identity. LangGraph thread and checkpoint identifiers stay internal, as the
session identity contract requires.

Publication must follow both checkpoint and transcript persistence. The
current stream can emit its final event before history is saved, so seeing a
final reply in the browser is not proof that its anchor is ready. A later source
turn may run while an older ready anchor is cloned; selecting the current head
by timestamp would be incorrect.

An anchor must refer to retained, immutable versions of session-local assets.
Copying the source's *current* assets when the user clicks would silently bring
later edits or deletions into an older fork. Full copies of all assets after
every reply are also unsuitable: the configured Deep filesystem allowance is
1 GiB per conversation. Prefer versions created only when content changes,
with a small manifest per forkable reply. At fork time, materialize independent
target resources with new session-scoped identities. Source deletion may then
erase its own data without breaking a ready branch.

The manifest covers the selected prompt IDs, attachment records plus
retrievable/searchable/tabular artifacts, writable-document revisions, Word
template state and images, spreadsheet workbook state, presentation deck plan,
Deep and scratchpad file revisions, and the effective per-conversation composer
choices. Prompt text remains a live library resource: the branch resolves its
historical selection under current authorization and skips a deleted or
inaccessible prompt, as normal session execution already does. Team-shared
data and current agent/platform policy also remain live. A disallowed
historical model falls back to the current recommended model with a visible
notice.

Composer choices must be captured on the server from the effective execution
request, rather than read from the initiating browser tab at fork time. The
target session must hydrate those choices from the stored anchor on any device;
its later edits remain independent of the source's `sessionStorage` entry.

## Proposed creation flow

1. The frontend submits the source `session_id`, selected final `exchange_id`,
   and a stable creation key to the control plane. The server verifies source
   ownership, team access, agent availability, and anchor readiness.
2. The control plane registers the target session immediately with the copied
   title, same owner/team/agent, an internal parent `session_id`, and a durable
   preparing state. Repeated requests with the same creation key resolve to the
   same target.
3. A durable, retryable preparation worker copies delivered history only
   through the anchor's terminal rank, then clones the selected runtime
   checkpoint into an isolated target thread. It excludes later pending
   steered messages, whose temporary negative ranks otherwise pass a simple
   `rank <= terminal_rank` filter. Ordinary rows have no delivery state and
   remain included. It copies each session-local resource from the manifest
   to a new target identity. It does not invoke the agent or replay tools.
4. The worker publishes `ready` only after all required copies are verified.
   Sending is blocked before that point. Transient errors retain a retry path;
   missing required historical bytes produce a terminal error. Failed targets
   remain identifiable for cleanup and cannot be used as apparently complete
   conversations.

The source and target can be served by different pod replicas. The creation
key, job state, asset references, and cleanup ownership must live in shared
storage. Source erasure and fork preparation need a durable pin or equivalent
coordination so neither can remove bytes that an in-progress copy still needs.
Copy work must be bounded and paginated; a synchronous request must not load a
long transcript or a Deep filesystem into one process.

## Data placement and API impact

- Add one nullable, internal `forked_from_session_id` to `session_metadata`.
  Do not use a cascading foreign key: the branch survives deletion of its
  parent. Resolve the parent title and URL only after the current user passes
  normal session access checks. A missing or soft-deleted parent yields a grey,
  non-clickable deleted label; a present but inaccessible parent yields an
  unavailable label.
- Store per-reply anchors with the runtime history/checkpoint owner and
  historical manifests with the owner of session-local resources. An anchor
  has a distinct lifecycle from the session's scalar metadata, so a separate
  per-reply record is justified. The exact table/API shape depends on the
  proof below; no checkpoint identifier is added to a public response.
- Expose a fork operation and target preparation status through the existing
  session product surface, while keeping message content reads on the runtime
  history surface. Do not proxy or cache transcripts in the control plane.
- Copy the source title once and suppress automatic title generation on the
  target's first new user message. The sidebar shows a fork icon; the target
  header shows the source-conversation provenance label. No message URL or
  branch-tree UI is required.
- Update the managed-chat guided tour and existing session/runtime/UX
  contracts when behavior ships.

## Proof required before implementation

1. Capture the precise final checkpoint ID at the checkpointer write boundary
   and associate it with the persisted final history exchange. Prove this
   remains correct with concurrent later turns, streaming, HITL, and failures.
2. Clone and resume an isolated checkpoint for ReAct, Graph, and Deep. Verify
   all referenced channel versions and Deep subgraph namespaces, and test
   continuation after deleting the source. Do not copy pending writes or HITL
   claims from a completed reply unless a test shows they are required. Prove
   that references to source-scoped attachment/document IDs in history,
   citations, tool state, and checkpoint state resolve to the copied target
   artifacts. Preserve visible message text while remapping internal IDs or
   using a target-owned alias where rewriting serialized state is unsafe.
3. Define a consistent version/manifest cut across control plane, Knowledge
   Flow, all session-scoped capability stores, and runtime files. A
   process-local lock is insufficient across replicas. Prove a later
   edit/delete cannot change an already published anchor. Capture effective
   composer choices from the execution request and verify branch hydration
   after opening it in another tab or device.
4. Measure retained version bytes, clone latency, SQL reads/writes, and peak
   memory for long transcripts and large Deep files. Define a bounded storage
   policy and a clear no-anchor outcome when capture cannot be completed.
5. Exercise a fork and its retry on separate replicas, concurrent source
   deletion, recursive fork, and independent erasure of source and target.
   Copied replies that remain forkable in the target need target-owned anchors
   and asset versions; they cannot depend on the source's retained snapshots.

These are technical feasibility gates, not changes to the agreed product
behavior. If any gate fails, revise this RFC before enabling the action.

## Reviewable delivery slices

1. Prove checkpoint cloning and historical-state capture; settle table and
   retention design in this RFC. No user-facing action yet.
2. Add durable anchors, version retention, and cleanup in their owning
   services. A reply is eligible only when its whole manifest is committed.
3. Add idempotent target preparation, independent resource copies, status,
   authorization, and error recovery.
4. Add the chat action, sidebar/provenance display, preparation UX, guided
   tour, and end-to-end verification.

Keep migrations specific to this feature and consolidate each PR's schema
changes into one migration. The cross-service integration and scale tests
belong near the end of the relevant PR, after targeted proof tests.
