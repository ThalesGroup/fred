# Conversation Fork RFC

**Status:** Proposed - product behavior agreed, checkpoint feasibility measured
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

## Rollout and existing conversations

Existing conversations remain readable and can continue normally. Replies
written before the rollout have no historical anchor and stay ineligible.
New replies in those same conversations can become eligible once their own
checkpoint and resource manifest are both captured. The turn boundary matters
during a rolling update: a reply completed after deployment may still have
been executed by an older replica or have started before resource capture.
Require the complete anchor before showing the action. A human-input resume
also needs evidence that the required resource versions were retained for the
exchange. A deployment timestamp alone cannot establish eligibility.

The runtime migration leaves existing links empty. During a mixed-version
rollout, a legacy history write that replaces a linked reply clears that
link. New runtime replicas require the migrated column at startup.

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
- Store the checkpoint link on the final runtime history row and retain
  historical manifests with the owners of the session-local resources. The
  nullable history column is internal. It shares the final row's commit and
  erasure lifecycle. The wider manifest and readiness contract still depend
  on the remaining proofs.
- Expose a fork operation and target preparation status through the existing
  session product surface, while keeping message content reads on the runtime
  history surface. Do not proxy or cache transcripts in the control plane.
- Copy the source title once and suppress automatic title generation on the
  target's first new user message. The sidebar shows a fork icon; the target
  header shows the source-conversation provenance label. No message URL or
  branch-tree UI is required.
- Update the managed-chat guided tour and existing session/runtime/UX
  contracts when behavior ships.

## Feasibility results

The [checkpoint probe](../../../libs/fred-runtime/tests/test_conversation_fork_checkpoint_probe.py)
uses Fred's SQL saver, the runtime's ReAct and native Deep graph builders, and
the Graph executor. It uses deterministic model responses and two independent
database engines. PostgreSQL 15, LangGraph 1.2.16, and Deep Agents 0.7.30 were
used for the first run.

| Case | Observed result |
| --- | --- |
| ReAct and Graph | Copying the selected root row and its channel versions allows a new turn after erasing the source thread. The state from a later source turn stays out of the copy. |
| Deep with a completed native child | Copying only the selected root row silently loses the parent messages. Including the root ancestor chain and its historical writes restores the messages and completed child result. Another fork from the resumed target survives erasure of that target. |
| Deep root chain cost | A single small child scenario required 17 root checkpoints, 21 SQL statements to copy, and 54 to read the copied state with the current saver. Two database engines exercise independent pools, within one process. |

Separate local measurements used synthetic data. PostgreSQL copied 10,000
history rows with 1 KB of text each in 20 `INSERT ... SELECT` batches in
131 ms. It excluded a pending negative rank and 2,001 later rows. The runtime's
existing text API used a 128 MiB peak in Python allocations to copy a 64 MiB
Deep text file on the local filesystem in 207 ms. These are single-run baseline
numbers. The file result rules out using that whole-file API to clone large
resources under concurrent load. Use server-side object copy where available,
or a byte-bounded transfer with per-worker and aggregate concurrency limits.

A local exercise with the actual writable document store and scratchpad
confirmed that editing the document and deleting the file discarded their
earlier versions from the live stores. Materializing previously retained
content in the target kept both items usable after purging the source
scratchpad. This exercise supplied the retained content itself. The
cross-store protocol that retains it at the selected reply remains to be
tested.

Deep's message channel uses LangGraph's `DeltaChannel`. Its state can depend
on ancestor writes stored in the pending-writes table. Preserve those
historical writes while excluding live interruptions, claims, and writes from
later turns. The root-only ancestor copy retained the completed native child
result through the parent's messages in this test. It did not establish that
all supported child or custom graph state is independent of its own namespace.
Trace checkpoint-map references and persisted child state before treating
individual namespaces as disposable. Use a bounded dependency query or a
verified materialized snapshot rather than the probe's row-by-row walk.
Also verify LangGraph's required pending-write order with concurrent tools.
The existing Fred saver sorts by task ID and index, while LangGraph 1.2.16's
delta reconstruction expects task path before task ID and index.

Run the probe from `libs/fred-runtime` with
`uv run pytest -q tests/test_conversation_fork_checkpoint_probe.py`. The default
database is a temporary SQLite file. Set `FRED_TEST_POSTGRES_URL` to a disposable
database and pass `-m integration_postgres` to select the PostgreSQL cases.
The test uses a disposable SQLite database or a dedicated PostgreSQL schema.

## Runtime storage and copy

The final history row now also stores the composer selection from the managed
request, with the checkpoint link in the same commit. It keeps only the
explicit model, reasoning, ask-user and retrieval selections, with a 64 KiB
limit. Credentials, prompt text and attachment contents never enter this
snapshot. A later turn records its own selection. The target copy preserves
these selections for retained replies. Current authorization and model
availability still apply when they are used.

The internal Runtime copy takes the source exchange and a reserved target
session. It verifies the owner, team and agent scope, fences both sessions,
and commits the delivered history prefix, checkpoint dependencies and target
ownership together. The same target and anchor can be retried while the source
is retained. It preserves Deep descendant namespaces linked to the selected
root ancestry, excludes the selected root's later writes, and retains
historical writes in LangGraph task-path order. Limits are 10,000 history rows,
2,000 checkpoints, 100,000 writes and channel versions each, and 128 MiB each
of checked history and checkpoint payloads. Decoding runs off the event loop
in batches up to 8 MiB. The entire attempt has a 15-second deadline. The caller
must keep the target closed for execution
until the entire branch is prepared and pin source resources until completion.

This operation prepares the Runtime SQL state. The remaining preparation
work owns attachment reindexing, immutable file and document revisions,
resource reference remapping, and publication of the target as ready.

## Proposed implementation constraints

- Record the committed root checkpoint ID from the turn's own saver calls.
  The existing write observation is tied to optional tracing and records only
  a boolean. Eligibility must work independently of tracing. Seal an anchor
  only after successful runtime completion and successful history persistence.
  Store the anchor with the terminal history write under the managed session's
  erasure fence. A pause, cancelled execution, or failed history write must
  never publish a usable anchor. Resolve the last committed checkpoint for
  the same invocation rather than consulting the latest checkpoint in the
  database.
- Give each session-local asset mutation an immutable version or deletion
  marker. Serialize publication of the current version pointers with manifest
  sealing for that session, after all turn-owned writes have completed. Store
  the version map or its revision and effective composer choices in the sealed
  record. Stage large bytes before publication and collect abandoned versions
  after a bounded grace period. A late write publishes after the seal and
  cannot mutate the versions it names. Validate this protocol against current
  readers and out-of-turn edits across services before choosing a storage
  schema. The existing runtime write fence covers local writes and erasure,
  but is not a transaction spanning the control plane and Knowledge Flow.
- Retain referenced versions only for live anchors or in-progress copies.
  Pin source revisions during authorized cloning and release the pin on
  completion or bounded expiry. Preserve target-owned copies independently.
  The existing PostgreSQL session fence made erasure wait for a short copy
  transaction using a second pool. Use it for bounded runtime SQL work, and
  keep durable pins for longer copies that cross service boundaries. Register
  the target session's write fence before starting the copy so a retry cannot
  recreate erased data. Register checkpoint ownership and age before readiness
  so idle cleanup and per-user erasure can find the fork before its first turn.
  Set history and artifact limits in terms of actual retained bytes and work
  per job before enabling capture. If the full manifest cannot be retained,
  leave that reply ineligible with an explicit reason available to operators.

## Remaining proofs

1. Verify checkpoint links for a successful managed HITL resume on another
   pod and through a rolling update. Focused streaming tests cover a later
   checkpoint committing before the original history write, pauses, failures
   and disconnects. The link still needs the durable resource manifest before
   it can be offered as a fork point.
2. Verify checkpoint dependencies beyond the tested cases, including all
   referenced channel versions, ordering of concurrent task writes, and
   persistent subgraph namespaces. Prove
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
4. Measure retained version bytes and bounded transfer under representative
   concurrency. Set a storage budget and define the no-anchor outcome when
   capture cannot be completed.
5. Exercise a fork and its retry on separate replicas, concurrent source
   deletion during a cross-store copy, and independent service-level erasure
   of source and target.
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
