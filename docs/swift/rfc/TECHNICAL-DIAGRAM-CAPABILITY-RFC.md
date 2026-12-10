# Technical diagrams in chat

Approved for implementation on 2026-12-09. Target branch `swift`.
Design base [PR #3865](https://github.com/ThalesGroup/fred/pull/3865), merged at `3eba26a78`.
Tracking [issue #3867](https://github.com/ThalesGroup/fred/issues/3867).

## Outcome

Create a native `.drawio` diagram in chat, keep its preview visible while
iterating, and resume work at an earlier reply by forking the conversation.
The visual acceptance fixture is a readable single-page access-request
workflow with circles, squares, diamonds, rectangles and a cylinder. A
separate check covers an architecture of about 50 blocks with nested zones
and labelled connectors.

## Chat behavior

- The first result opens the existing right-hand capability drawer. Each
  diagram has its own tab and revision history. The viewer supports zoom,
  pan and download as PNG or editable `.drawio`. Changes are requested in chat.
- A reply card opens its exact revision in that diagram's tab. The tab
  identifies a historical revision and offers a return to the latest one.
  To edit from that historical revision, fork from the reply that delivered it.
- A revision updates its own tab. A user reading another tab or a historical
  revision can keep that selection. Opening Attachments can take the same
  drawer slot. Reopening Diagrams restores the previous tab and revision
  for that conversation in the browser.
- Capture the selected tab and revision when sending a message. For a generic
  request such as "rename the title", use that selection. A name or clear
  reference in the message takes priority. Ask when a reference fits several
  diagrams or when an edit has multiple possible targets and no selection.
  A message targeting the selected tab can be sent once the active reply
  finishes. The composer keeps its text while the user waits.
- A fork after `Architecture r1` and `Payment flow r1` but before
  `Architecture r2` restores both at `r1`. When the fork is ready, open the
  diagram delivered at its anchor, or the latest inherited diagram when
  the anchor has no diagram card. Edits, historical cards and downloads
  work after erasure of the source, including when forking again.

## Capability and tool contract

Install `fred-capability-technical-diagram` in the agent pod and register
`technical_diagram` through the `fred.capabilities` entry point. Follow the
[capability authoring guide](../capabilities/AUTHORING.md). Use `tools(ctx)`
for local execution in supported ReAct, Deep and Graph agents. Keep writes
and delivery at the parent agent boundary, as for Spreadsheet.

When a team or personal space can use Technical diagrams, an eligible agent
shows its switch under Tools > Advanced. The platform's Automatic inclusion
setting applies to new and existing agents. The agent's editor can turn the
tool off for that agent or select it individually.

| Operation | Model-facing input and result |
| --- | --- |
| Create | Title, stable IDs for groups and nodes, shape kinds, plain-text labels and edges referencing their endpoints. A separate tab requires `new_tab` and a distinct revision. Return the diagram ID and a short result. |
| Inspect | List scoped diagram titles and current revisions or read selected elements from a revision. Bound and page results so a local edit can load only the relevant subgraph. |
| Edit | Resolved diagram ID, base revision and typed operations on stable element IDs. Patch block and connector properties, move and size blocks, align groups of siblings or reflow spacing. An undo restores the prior published state of the targeted tab. Return the new revision or a focused validation or conflict error. |

Transmit the selected diagram through
`turn_options.technical_diagram`. Resolve diagram and revision IDs within the
authenticated conversation and keep the original selection across retries and
resumes of that turn. A later selection applies to the next turn. Accept the
agent's resolved diagram when the message identifies it. Tool descriptions and
inspection provide that resolution across execution models.

Validate unique IDs, parent groups, endpoints, label lengths and finite
geometry. Fit new elements into the relevant area and reroute affected edges
for a local patch. Keep the existing geometry elsewhere. Ask before a global
re-layout when a patch cannot fit. An explicit re-layout uses the same
validated graph with a new placement. Serialize the positioned shapes and
connectors as plain `mxfile` XML. Establish the initial placement engine with
the architecture fixture, including nested groups, before adding a runtime
dependency. The [draw.io file format](https://www.drawio.com/docs/reference/file-format/)
defines the output and structural checks.

Edits apply structural changes before requested placement. Local placement
checks sibling overlaps and group bounds. A reflow uses the stored block sizes.
Inspection includes parent-relative coordinates for each block.

## Revisions, publication and fork

Use the Runtime PostgreSQL pool. The capability owns a live head table
scoped by conversation and diagram, and an immutable revision table scoped by
conversation, diagram and revision. Store the positioned graph and the
exported XML once per distinct payload within that scope. A single initial
Alembic revision in the capability's own tree creates both tables. Reuse
`session_editing_versions` for the index of restorable heads. Its role is to
reference revisions at a checkpoint. The capability owns the payloads and
their lifecycle.

Fence writes against the base revision and make retried tool calls idempotent.
Undo reads the delivery order for the selected diagram from saved assistant
replies. Each undo saves the original XML in a new revision. A cursor in the
stored graph lets repeated undo step back and survives conversation forks.

A displayed card contains the title and stable IDs. Fetch its bytes under the
session currently being viewed. Use session-scoped capability read routes for
the bounded list of heads and for an exact revision. Apply ordinary
conversation read authorization and the fork-readiness gate. The same bytes
serve the preview and the download.

A completed reply publishes the final revision of each diagram it changed.
The reply cards, checkpoint heads and retained revision references must
agree, including when a turn makes several tool calls for the same diagram.
The current Runtime collects parts from all calls and captures editing
versions when it saves the managed turn. Prove the publication path against
that boundary early. Intermediate edits can be held as drafts scoped to the
turn, with cleanup on interruption or expiry. A stale base or interrupted
turn leaves the last published head in place.

Follow the [conversation fork contract](CONVERSATION-FORK-RFC.md). Register
the live references in `conversation_state_tables`. Implement
`copy_conversation_version_assets` from the design base to copy revisions
named by all retained snapshots within the fork byte budget. The Runtime
then restores the selected heads in the target. Register the revision table
in `conversation_cleanup_tables` and use the shared write fence against
erasure. Test fork and erasure on separate Runtime replicas.

## Viewer and platform skill

Register a dedicated `technical_diagram` chat part and drawer in the
capability presentation registry. This extends the
[UI rendering contract](../design/RUNTIME-EXECUTION-CONTRACT.md#ui-rendering-parts-uipart)
to carry an actionable revision reference. The part is small and the active
tab fetches its own revision on demand.

Serve a pinned draw.io viewer bundle and its required stencils with the
deployment. Load it in an isolated frame and feed the validated XML through
a scoped channel. Use supported shapes and plain-text labels for the first
delivery. Test the viewer with external traffic blocked, including stencil
requests. The draw.io project documents the resource paths required for a
[self-contained viewer](https://github.com/jgraph/drawio/wiki/Self-hosting#making-the-viewer-self-contained).

Add `references/drawio.md` to the packaged
[`graph` procedure](../../../libs/fred-runtime/fred_runtime/skills/graph/SKILL.md).
Read it for native draw.io requests when the capability tools are available.
Include a grouped creation example, a targeted edit, identifier and layout
rules, validation recovery, and delivery of the preview and native file.
The reference explains the native format and teaches the tool's structured
input.

## Storage alternatives

| Option | Consequence |
| --- | --- |
| XML inline in chat parts | Self-contained replay and fork, with a copy of the source in the SSE and history for each delivered revision. Revising it requires a read path back to the model. |
| Workspace files with history URLs | Reuses authenticated file delivery. Inheriting the native file and restoring editable heads need explicit fork support. The existing generated-file copy path handles recognised Office files. |
| Capability revisions and the Runtime version index | Selected. One indexed lookup fetches the exact revision. The reply and checkpoint carry small references and releases follow the existing conversation lifecycle. |

## Delivery and verification

1. Prove local native rendering on the access-request fixture, and placement
   and a targeted patch on the 50-block graph. Open the download in draw.io. Check zone containment,
   attached connectors, readable labels at zoom and stable coordinates for
   unaffected blocks.
2. Implement and verify publication, indexed reads and fork restoration in
   PostgreSQL. Cover create plus edit in one turn, stale and retried writes
   across replicas, an interrupted turn, denied cross-session reads, and
   old-reply forks across two diagrams. Edit the fork, erase the source and
   fork again. Measure capture and copy with several concurrent conversations
   and check that work stays within the Runtime limits.
3. Wire the drawer, target selection and packaged reference. Exercise
   explicit and implicit target overrides, tab changes during streaming,
   return from Attachments, history replay and preview with external network
   access blocked. Regenerate the capability client and update the Runtime
   and UX contracts.
