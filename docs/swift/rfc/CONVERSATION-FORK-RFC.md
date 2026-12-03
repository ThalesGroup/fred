# Conversation Fork RFC

**Status:** Proposed - context-only scope agreed, Runtime copy implemented
**Tracking:** [#3769](https://github.com/ThalesGroup/fred/issues/3769), part of [#2833](https://github.com/ThalesGroup/fred/issues/2833)
**Date:** 2026-12-02

## Product boundary

A user can branch from an earlier completed assistant reply after later turns
have introduced irrelevant or false context. The branch starts with the
messages through the selected reply and resumes from that reply's exact
committed Runtime checkpoint. It carries the applicable composer settings.
External side effects already performed by the source remain in place.

Session-local resources stay with the source: attachments and their indexed
or tabular data, Deep files and scratchpad, writable documents, and Office
or other generated files. The copied history omits their attachment entries,
preview cards, and file actions, without an empty or disabled placeholder.
Message text and excerpts already in the transcript or model context are
preserved. The target starts with empty session-local stores. If a later
request requires an omitted file, the agent should ask the user to attach or
recreate it in the branch.

Team resources and prompt-library items remain live under current access
rules. Keep applicable settings and use the recommended model with a notice
if the historical choice is unavailable. A context-prompt selection can be
restored from the selected reply if its IDs are available and still authorized.
The current source selection is not evidence of the selection at an old reply.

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
   Copy only delivered rows through the requested anchor. A later source
   turn and queued user messages do not join the branch. Project the copied
   history so inherited controls for absent resources are omitted.
4. Commit the target as ready only when it can resume independently.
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

## Implemented Runtime foundation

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
independent database pools. This is Runtime evidence. The public flow
and multi-pod readiness are still unverified.

The Control Plane publishes eligible exchange IDs and stores reservations
and readiness in shared session metadata. The existing Control Plane worker
delivers reservations to Temporal and handles copies on a dedicated queue.
Managed execution verifies the target's readiness through the existing
binding request, and direct template execution refuses reserved fork IDs.

## Remaining implementation and verification

- Reconcile inherited file citations, file links in Markdown, and stored
  retrieval selections against the target's resource scope. Keep message
  wording and valid shared citations. A model or tool must not use a
  copied source identifier to address an omitted resource through the
  target. Test the first continued turn when it needs an omitted file.
- Verify anchoring across managed HITL resume and rolling deployment.
  Run retries and source deletion during preparation across replicas.
  Keep SQL work and concurrent target preparations bounded.
- Add the chat action, provenance and preparation UX, composer hydration
  and the guided tour. Verify Playwright flows for legacy and current
  conversations, a large transcript and attached files, the sidebar spinner
  during preparation and after navigation, retry, source erasure, and a fork
  of a fork.

Use one scoped migration per PR. No new resource-version store or
independent file-copy workflow is needed for this scope.
