# Chat UI — Component Specifications

Design reference for the managed chat interface components.
This document is the implementation authority — it takes precedence over the
high-level descriptions in `CHAT-UI-BACKLOG.md` when they diverge.

**Naming decision:** the reasoning-trace component is called `ThoughtTrace`
(not `ThinkingAccordion`). All backlog references to `ThinkingAccordion` are
superseded by this document.

**Scope:** `ManagedChatPage` and its child components only.
Legacy `ChatBot.tsx` components are not covered here.

---

## §0. Visual Design Reference — fredk8_chat_v5

> **Authority:** this section takes precedence over any visual spec in §1–9 where they
> diverge. Behavioural and data-model specs (props, SSE mapping, state shape) remain
> in their original sections.

### 0.1 Token Mapping

The mockup uses short token names. The canonical codebase tokens are below.
**Never add new CSS variables** — use only what exists in
`src/styles/themes/<id>.css`, `radius.css`, `typography.css`.

| Mockup token                   | Codebase token         | Value (light)       |
| ------------------------------ | ---------------------- | ------------------- |
| `--color-text-primary`         | `--on-surface`         | cold-grey-10        |
| `--color-text-secondary`       | `--on-surface-retreat` | cold-grey-40        |
| `--color-text-tertiary`        | `--on-surface-muted`   | cold-grey-45        |
| `--color-background-primary`   | `--surface-main`       | cold-grey-100       |
| `--color-background-secondary` | `--surface-container`  | cold-grey-96        |
| `--color-border-tertiary`      | `--outline-muted`      | cold-grey-88        |
| `--color-border-secondary`     | `--outline-variant`    | cold-grey-80        |
| `--font-sans`                  | `--font-family-base`   | "Geist", sans-serif |
| `--border-radius-lg` (12 px)   | `--radius-m` (16 px)   | closest available   |
| `--border-radius-md` (8 px)    | `--radius-s` (8 px)    | exact               |

### 0.2 Hardcoded Accent Colors (accepted exceptions)

These two accent values are stable in both light and dark themes and
are the only permitted hardcoded colors:

| Usage                                          | Value                 | Where               |
| ---------------------------------------------- | --------------------- | ------------------- |
| Chain-of-thought / ThoughtTrace left border    | `#9FE1CB` (teal-200)  | `.thoughtBorder`    |
| Source card active / selected border           | `#5DCAA5` (teal-400)  | `.sourceCardActive` |
| AgentOptionsPanel modified-value dot           | `#EF9F27` (amber-400) | `.dotModified`      |
| AgentOptionsPanel checkbox / multicheck accent | `#1D9E75` (teal-600)  | `accent-color`      |

### 0.3 Divergences from Previous Specs

The following sections of this document are **superseded** by the mockup design:

| Section                | Old spec                          | New direction                                                                                                 |
| ---------------------- | --------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| §1 ThoughtTrace visual | Vertical timeline with dots       | Activity line with expandable timeline. See §1.4                                                              |
| §7 SourcesPanel layout | Vertical card stack               | Horizontal scrollable row — see §0.5                                                                          |
| §8 ChatInputBar        | TextArea + send IconButton        | Borderless textarea, no send button — see §0.6                                                                |
| §6 UserMessage         | `background: --primary-container` | `background: --surface-container`, `border: 0.5px solid --outline-muted`, `border-radius: 16px 16px 4px 16px` |

Behavioural specs (data model, SSE wiring, props) remain unchanged in §1–9.

### 0.4 ThoughtTrace activity line

The live activity line and expandable timeline are described in §1.

### 0.5 SourcesPanel — Updated Visual

Replaces the vertical stack in §7.1.

- Label: `font-size: 11px`, `color: var(--on-surface-muted)`, `margin-top: var(--spacing-s)`
- Cards: **horizontal scrollable row**, `display: flex`, `gap: 6px`, `overflow-x: auto`
- Each card: `width: 148px`, `flex-shrink: 0`, `border: 0.5px solid var(--outline-muted)`,
  `border-radius: var(--radius-s)`, `padding: 8px 10px`
- Active card (selected): `border-color: #5DCAA5`
- Click on a card → inline extract panel expands **below the full card row**
  (`border-radius: var(--radius-s)`, `background: var(--surface-container)`, collapsible)

### 0.6 ChatInputBar — Updated Visual

Replaces the TextArea+IconButton layout in §8.1.

**No border on the textarea. No send button. `Enter` submits.**

```css
.inputArea {
  padding: 12px 24px 14px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  border-top: 0.5px solid var(--outline-muted);
}

.inputBox {
  width: 100%;
  max-width: 560px;
}

textarea {
  width: 100%;
  background: transparent;
  border: none;
  outline: none;
  resize: none;
  font-size: 15px;
  font-family: var(--font-family-base);
  color: var(--on-surface);
  line-height: 1.6;
}

textarea::placeholder {
  color: var(--on-surface-muted);
}

.hint {
  font-size: 11px;
  color: var(--on-surface-muted);
  text-align: center;
}
```

Hint text: `"Les agents Fred peuvent faire des erreurs · Shift+Entrée pour sauter une ligne"`

### 0.7 Responsive Breakpoints

| Breakpoint   | Behaviour                                                                        |
| ------------ | -------------------------------------------------------------------------------- |
| `> 1024px`   | Full layout, right panel can expand                                              |
| `640–1024px` | Right panel collapsed by default, input `max-width: 100%`                        |
| `< 640px`    | Right panel as overlay drawer, padding `12px 16px`, user bubble `max-width: 85%` |

- Use `height: 100dvh` (not `100vh`) — mobile Safari fix.
- `overflow-x: hidden` on the page shell.

---

## Table of Contents

- [§0. Visual Design Reference](#0-visual-design-reference--fredk8_chat_v5) ← **start here**

1. [ThoughtTrace](#1-thoughttrace) _(visual superseded by §0.4)_
2. [TraceEntryRow](#2-traceentryrow)
3. [TraceDetailDrawer](#3-tracedetaildrawer)
4. [AssistantTurn](#4-assistantturn)
5. [AssistantMessage](#5-assistantmessage)
6. [UserMessage](#6-usermessage) _(visual superseded by §0.3)_
7. [SourcesPanel & SourceCard](#7-sourcespanel--sourcecard) _(layout superseded by §0.5)_
8. [ChatInputBar](#8-chatinputbar) _(visual superseded by §0.6)_
9. [ChatMessagesArea](#9-chatmessagesarea)
10. [Page Layout — ManagedChatPage](#10-page-layout--managedchatpage)
11. [AgentOptionsPanel](#11-agentoptionspanel-right-sidebar)

---

## 1. ThoughtTrace

**Path:** `src/rework/components/shared/molecules/ThoughtTrace/ThoughtTrace.tsx`
**Replaces:** `ThinkingAccordion` in all backlog references.

### 1.1 Concept

Progressive-disclosure component that renders the agent's internal reasoning
and tool usage. Each activity in an `AssistantTurn` has a compact disclosure
for calls. After completion, its first row opens the activity's recorded
reasoning when available. Expanded calls share the active header's icon and
label columns. They stay in place when the header switches to a summary.
Confirmed assistant progress messages divide the turn into activity sections.
These messages convey user-relevant findings, explain decisions and acknowledge
clarifications during ongoing work. Each confirmed message follows the
activity it closes and precedes any new calls. Each section starts collapsed, retains its own disclosure choice and shows its
short action summary once the section closes and its calls settle. When the
exchange has a confirmed final reply and is no longer running, each user
message followed by work gets an independent **Work steps** disclosure.
Clarifications start a new segment. Consecutive user messages with no work
between them stay adjacent. The work within a segment shrinks and fades on
completion or manual collapse and stops receiving input immediately. Manual expansion restores the segments with the reverse
transition. Search reveals its match immediately. Reduced motion skips both
transitions.
When reasoning was the only activity, the completed answer retains its
clickable preview above the response without a work disclosure.
The clarifications, final answer and its outputs remain visible. Incomplete and paused exchanges keep
their work accessible, and a search hit opens the fold containing the match.
The active section
shows its current status:

| State | Label |
| --- | --- |
| Before a tool starts | Thinking... at the message margin |
| Provisional text unchanged for 1.5 seconds, no active tool | Thinking... below the paragraph |
| Content generation announced in the stream | Pencil and format, e.g. Preparing Excel content, until the real tool starts |
| Tool running | Most recently started tool that is still running |
| Between calls in an open activity | Latest tool name, animated |
| Calls settled, progress or reply text visible | Static summary of completed actions |
| Approval pause | Awaiting confirmation |
| Finished | Compact action title |

After a paragraph, only the status below it shows the preparation pencil
and label. Without intervening prose, the current activity repeats its
preparation header at the end of its expanded list with the same wave timing.
This temporary, non-interactive row never becomes a trace entry.

### 1.2 Entry Model

Steps are grouped into `TraceEntry` objects before rendering.
The grouping logic lives in `src/rework/utils/traceUtils.ts`.

```typescript
type TraceEntry =
  | { kind: "solo"; message: ChatMessage }
  | { kind: "combo"; call: ChatMessage; result?: ChatMessage };
```

Entry pairing rules:

- `tool_call` opens a `combo`; its matching `tool_result` closes it in-place
- all other channels (`plan`, `thought`, `observation`, `system_note`, `error`) are `solo`
- only channels in `TRACE_CHANNELS` are shown
- ordered by `rank` ascending

Managed chat lists each visible call at its original position inside its
activity. `splitAssistantActivity()` assigns late results to the activity that
owns the call. The same `TraceEntry` model powers tool details and the compact
rows in the full reasoning panel.

### 1.3 Call details

Chat activity titles and tool rows omit call counts and execution times.
**Work steps** and completed tool summaries both use `--on-secondary-container`.
Chevrons, status text and individual completed calls keep
their neutral colours.
Selecting a call opens its details, including the recorded latency when
available. Administrative replay retains its duration summary and call count.

### 1.4 Activity line

The header shows one localized tool name. If calls overlap, it follows the
most recently started tool that is still running. The expanded list shows
the individual calls on separate rows. Consecutive starts of the same tool
keep one header label and animation phase. Thinking and each newly
started tool's label appear letter by letter within half a second. Each wave
briefly lowers glyph opacity to 85% in both light and dark themes. The
colours move through an apricot reflection and the chat
gradient's cyan, indigo, peach and rose stops. The accent colours mix into
the normal text colour at a maximum of 35% in a 2.2-second loop. The same wave
travels from the activity header to visible running calls with a delay at each
level. The action icon leads its label by 55 ms on each pass, including the
preparation pencil. Focus, hover and increased contrast reduce the fade and accent strengths.
The first call of each tool run sets the phase, including when details
open mid-call or a retry joins a later pass.
The wave continues while any tool call in the activity is running and between
calls in an open activity before visible assistant prose arrives. When parallel
calls finish out of order, the header falls back to the latest outstanding
sequence and each running row keeps its animation. A
section closed by a progress message retains its animation until its pending
calls settle. After the last result, the header switches to the completed
summary as soon as the assistant starts writing. The individual call rows become static
on their own result. A new call resumes the wave. Approval pauses use static labels. Reduced motion
presents each label immediately. Assistive technology receives the full
activity label as a single update even when the visible text is truncated.

The active or paused section shows up to three lines from the start of its
latest readable reasoning, including before the first tool and after progress.
The preview stays below the activity whether its calls are open or closed.
A single wave crosses the three lines together while that block streams.
It stops on completion or confirmation and respects reduced motion and forced colors.
Selecting the preview opens the right-hand panel for that activity. This is
the only reasoning control during the exchange, including across progress
messages and queued clarifications. The preview disappears while its reasoning
is open. If any tool ran in the exchange,
including before a clarification, the preview disappears on completion.
The panel interleaves reasoning blocks with compact call rows in message
order. The activity's completed title is computed from its recorded calls in
`toolActivitySummary.ts`. The same action classification powers its icons.
Past-tense summaries combine successful actions, favouring file creation
or editing over incidental preparatory steps. Mixed retrieval activities can
show "Searched and read", and multiple output types can show "Created
deliverables". A PowerPoint plan or a refused Word operation can return
a successful tool status. Use "Worked on PowerPoint content" or its Word
equivalent when the result does not confirm the action. Failed attempts
keep their outcomes in the list. With no successful calls, the summary
falls back to "Tool calls" or the recorded execution error.

### 1.5 Expanded activity

Each activity expands to a flat list of tool calls with action-specific
outline icons, localized names and neutral outcome text. Web searches use
Material Symbols `language` and page reads use `newsmode`. The `menu_book`,
`text_snippet` and `image` icons identify document reading, targeted extraction
and image inspection.
File creation and editing use a pencil.
Each call is directly selectable. Explicit user-selected skill pins remain
visible above the activity. Administrative replay uses the numbered trace
with a timeline rail and status dots.

### 1.6 Lifecycle

The disclosure retains its state throughout streaming, approval and completion.
Search reveals the matching call's activity. Foreground progress messages
close the preceding activity, including between two calls of the same tool.

---

## 2. TraceEntryRow

**Path:** `src/rework/components/shared/molecules/ThoughtTrace/TraceEntryRow/TraceEntryRow.tsx`

The shared row supports three presentations:

| Presentation | Consumer | Content |
| --- | --- | --- |
| Flat | Managed chat | Action icon, localized name, outcome and available result metadata |
| Compact | Full reasoning panel | Action icon, localized name and outcome |
| Timeline | Administrative replay | Status marker, step number, name, metadata and latency |

`toolStatusKey()` determines running, awaiting confirmation, success, failure,
cancelled, interrupted, unavailable and unknown outcomes for real calls.
Result pairing and projected metadata follow `traceUtils` and
`toolDetailProjection`. The entire row opens the existing tool detail drawer;
keyboard selection uses Enter or Space. A pending call in the current activity
shares the animated label's phase when the activity names the same tool run.

---

## 3. TraceDetailDrawer

**Path:** `src/rework/components/shared/molecules/ThoughtTrace/TraceDetailDrawer/TraceDetailDrawer.tsx`

### 3.1 Behaviour

The shared `InlineDrawer` opens as a 720px right-hand overlay, capped to the
viewport width. The selected call's row opens it from the chat or the reasoning
panel. The close button, backdrop and Escape dismiss it. An overlay opened
from a side panel closes first on Escape. Chat and administrative replay resolve
the selected call and its result within the same exchange, even when the
provider reuses a call ID later in the conversation.

### 3.2 Header

The localized tool label, recorded status and latency share the drawer header.
The existing drawer provides its own close button and theme tokens.

### 3.3 Body

The paired call arguments and JSON result supply the fields in the tool drawer.
Top-level scalar fields use the shared monospace font. String previews show
the first line, up to 160 Unicode code points. The generic drawer skips the
argument already shown on the trace row. A field with the same key and value
in both sections appears under Result. Dedicated views display previews such
as document excerpts and SQL tables. The trace debugger exposes captured
technical payloads according to trace availability and access permissions.
Control labels, headings and status messages follow the interface language.

Document previews are bounded. Workspace commands show an exit code when
recorded. Tool results that contain supported deliverables show their names and
available counts.
PostgreSQL previews use positional rows and preserve duplicate column names.
They show at most ten recorded rows and eight columns, with a count when the
preview is shorter. When a PowerPoint slide summary is available, the drawer
shows the first ten slides with localized build notes and lets users reveal
the remaining slides at once.

Failures show the approved diagnostic and useful scalar request fields. Tabular
failures retain the submitted SQL, keyword and result limits where applicable.
Credentials, injected scope fields and arbitrary provider error bodies are
excluded. The drawer uses a localized description when the failure has no
usable diagnostic.

Successful SQL results show the query and row preview. Zero matching rows show
an explicit localized success explanation; a row containing a zero or null
aggregate remains an ordinary result. The same message projection is used for
live updates and reloaded history, including partially failed batches.

- `combo` entry: paired call/result messages, matched by call ID
- `solo` entry: full `ChatMessage`

---

## 4. AssistantTurn

**Path:** `src/rework/components/shared/organisms/AssistantTurn/AssistantTurn.tsx`

### 4.1 Concept

Container organism that groups all output for one assistant exchange.

### 4.2 Vertical stack

The assistant turn fills the centered conversation lane. Confirmed progress
prose follows the activity it closes. Later activities appear below that
message, before the final answer and source cards. The conversation lane
owns its maximum width and reflows when a push panel opens.

### 4.3 Activity partition

`AssistantTurn` partitions its raw trace messages at completed progress
blocks. Each `ThoughtTrace` receives the ordered activity for its section, with
late results attached to their original calls and document-reading context
shared across the turn. Confirmed progress text uses `AssistantMessage` after
the activity it closes, in the same position as its provisional text. Saved confirmation cards retain their order
relative to the progress messages. The final `AssistantMessage` receives the answer text and streaming
state, and owns the existing answer actions. Search selects progress by its
original history rank.
`SourcesPanel` receives `sources` — renders null when the array is empty.

---

## 5. AssistantMessage

**Path:** `src/rework/components/shared/molecules/AssistantMessage/AssistantMessage.tsx`

### 5.1 Layout

Left-aligned bubble. Above the bubble, the agent display name is shown as a small
label — this is the only place a role/name label appears in the message stream.

```
fred-doc-hr                          ← agent name label
┌────────────────────────────────┐
│  Response text…                │  ← bubble
└────────────────────────────────┘
```

**Agent name label:**

- `font-size: 11px`, `font-weight: 500`, `letter-spacing: 0.04em`
- `color: var(--on-surface-muted)`
- Source: `ManagedAgentInstanceSummary.display_name` — never the UUID

**Bubble:**

- `background: var(--surface-container)`, `color: var(--on-surface)`
- `border-radius: var(--radius-s)` (8 px)
- No border.

### 5.2 Content

- **Phase CHAT-01:** plain text rendered in a `<p>` with `white-space: pre-wrap`
- **Phase CHAT-02:** replaced by `<MarkdownRenderer>` — no structural change to `AssistantMessage`

### 5.3 Streaming

The activity line is visible before the first answer text. The message bubble
appears when the text starts streaming.

### 5.4 Error State

When `ConversationMessage.error` is set, render a small error chip below the
text instead of (or alongside) the cursor:

```
⚠ Agent error: {error message}
```

- `color: var(--error)`, `font: var(--font-label-small)`

---

## 6. UserMessage

**Path:** `src/rework/components/shared/molecules/UserMessage/UserMessage.tsx`

### 6.1 Layout

Right-aligned bubble. _(Visual spec from §0.3 — supersedes original.)_

- `align-self: flex-end`
- `max-width: 65%` (85% on mobile < 640px)
- `background: var(--surface-container)`
- `color: var(--on-surface)`
- `border: 0.5px solid var(--outline-muted)`
- `border-radius: 16px 16px 4px 16px` ← top-right stays round, bottom-right pointed
- `padding: var(--spacing-s) var(--spacing-m)`
- `font-size: 14px`, `line-height: 1.5`

### 6.2 Content

Plain text only — no markdown, no streaming cursor.
`white-space: pre-wrap`, `word-break: break-word`.

### 6.3 Timestamp

`opacity: 0` → `1` on bubble hover.
Format: `HH:mm` (locale time).
`font: var(--font-label-small)`, `color: var(--on-surface-retreat)`.
Positioned below the bubble text, right-aligned.

---

## 7. SourcesPanel & SourceCard

**Paths:**

- `src/rework/components/shared/molecules/SourcesPanel/SourcesPanel.tsx`
- `src/rework/components/shared/molecules/SourcesPanel/SourceCard/SourceCard.tsx`

### 7.1 SourcesPanel

Appears below `AssistantMessage` after `final`, only when `sources.length > 0`.

**Header:**

```
Sources  (3)
```

- `font: var(--font-label-medium)`, weight `600`, `var(--on-surface-retreat)`
- `margin-top: var(--spacing-s)`

**Body:** vertical stack of `SourceCard`, `gap: var(--spacing-xs)`.

Collapsible: the "Sources (N)" header toggles the card list.
Default: expanded.

### 7.2 SourceCard

One citation per card. Both the answer card and the search trace card show the
uploaded filename. If it is too long to fit, an ellipsis shortens the stem
and the extension stays visible. The tooltip and the details dialog show the
full filename. Older references without a filename use their saved title.

```
 [1]  Handbook.pdf                                     87%
      Two-line excerpt of the relevant passage…
      Two-line excerpt continued if needed…
```

| Element       | Spec                                                                       |
| ------------- | -------------------------------------------------------------------------- |
| Index badge   | `[N]` — `var(--font-label-small)`, monospace, `var(--primary)`             |
| Title         | `var(--font-body-medium)`, weight `500`, single line with ellipsis         |
| Score         | `N%` right-aligned, `var(--font-label-small)`, `var(--on-surface-retreat)` |
| Excerpt       | 2-line clamp, `var(--font-body-small)`, `var(--on-surface-retreat)`        |
| Background    | `var(--surface-container-low)`                                             |
| Border-radius | `var(--radius-xs)`                                                         |
| Padding       | `var(--spacing-s)`                                                         |

Score derivation: `Math.round(source.score * 100)` — shown only when `source.score`
is a number.

---

## 8. RichInputField

**Path:** `src/rework/components/shared/molecules/RichInputField/RichInputField.tsx`

Replaces `ChatInputBar` (CHAT-05 refonte, 2026-05-18) — the visual in §0.6 is
this component's borderless-textarea, no-send-button treatment. `RichInputField`
adds named slots so routine per-turn controls (search policy, RAG scope,
library/document selection, attachment chips) attach to the composer instead
of living in a separate panel — see §12.2 (Routine chat controls) and §14
(Composer State).

### 8.1 Layout

Auto-growing textarea with optional slots, `position: sticky; bottom: 0`
inside `.chatArea` — never a flex sibling of the scroll container (§12.3).

```
topSlot        (composer setting chips: search policy / RAG scope / libraries)
aboveTextSlot  (attachment chips — stays close to the cursor)
┌──────────────────────────────────────────────┐
│ leftSlot │  TextArea (auto-grow)   │ rightSlot │
└──────────────────────────────────────────────┘
```

- `leftSlot` — one compact command (attach-file), never a multi-chip cluster
- `topSlot` — routine chat controls as chips + anchored popovers
- `rightSlot` — replaces the default send/stop buttons when provided
- TextArea takes the remaining width

### 8.2 Disabled State

`disabled` blocks typing entirely. `sendDisabled` blocks sending (Enter +
send button) while typing stays enabled — used while attachments are
uploading.

### 8.3 Key Behaviour

- `Enter` → submit (calls `onSend`)
- `Shift+Enter` → newline
- `onInterrupt` — called when the user clicks the stop button during
  streaming (replaces the send button while `isStreaming`)
- Paste carrying files — listened on the **document**, not the textarea
  (`ManagedChatPage/usePastedFiles.ts`), because a paste event only reaches
  the focused element and its ancestors: a composer-level handler missed every
  Ctrl+V made with the focus elsewhere on the page. Page-wide like drop, gated
  the same way (`attach_files` exposed), same upload-warning and ingestion
  path. `core/utils/clipboardFiles.ts` decides what to keep: real text next to
  the files wins, because Word and Excel put a rendered PNG in the clipboard
  alongside the copied cells; the paths a file manager leaves in `text/plain`
  are not real text, nor are the marker lines Nautilus puts in front of them.
  Files the browser names generically (`image.png` for every screenshot) are
  renamed by paste time — session attachments are resolved by name downstream,
  so two pastes must not share one. No format is filtered on the way in: the
  extension is kept, or derived from the mime type when the clipboard gives no
  name, because fast ingestion dispatches on the extension alone
  (`IngestionController._get_fast_text_processor`) — a format Fred has no
  processor for must fail there, with the same 400 as the same file picked
  from disk. A multi-file batch (paste, drop or picker) registers every chip
  before the first ingestion starts and ingests concurrently —
  `useChatAttachments.addFiles` used to go one file at a time, which hid file
  N behind file N-1's ingestion. Browser limit, not ours: Firefox hands the
  page only the first file of a multi-file copy (Mozilla bug 864052, open
  since 2013, parity gap with Chrome and Safari, which expose them all).
  Nothing in the page can recover the others — drag & drop or the picker are
  the multi-file paths there. Every paste logs `types=… files=… attached=…`
  at debug level (hidden in Chromium DevTools unless *Verbose* is on) to tell
  this apart from a composer bug.

### 8.4 Props

```typescript
interface RichInputFieldProps {
  value: string;
  onChange: (value: string) => void;
  onSend: () => void;
  onInterrupt?: () => void;
  disabled?: boolean;
  sendDisabled?: boolean;
  placeholder?: string;
  aboveTextSlot?: ReactNode;
  topSlot?: ReactNode;
  leftSlot?: ReactNode;
  rightSlot?: ReactNode;
}
```

---

## 9. ChatMessagesArea

**Path:** `src/rework/components/shared/organisms/ChatMessagesArea/ChatMessagesArea.tsx`

### 9.1 Behaviour

- `flex: 1`, `overflow-y: auto`, `display: flex; flex-direction: column`
- `gap: var(--spacing-m)` between turns
- `padding: var(--spacing-m)`
- Auto-scrolls to bottom on new message (via `scrollIntoView` on a bottom anchor ref)
- Auto-scroll is suppressed when the user has manually scrolled up (scroll-lock detection)

### 9.2 Empty State

When no messages and not loading:

```
Send a message to start the conversation.
```

- Centred, `var(--on-surface-retreat)`, `var(--font-body-large)`
- `margin: auto` in the flex column

### 9.3 Loading State

When `isLoadingHistory`:

```
🔄  Loading conversation history…   (animated)
```

- Left-aligned, italic, pulsing opacity animation
- Replaced by messages once loaded

### 9.4 Scroll-Lock Rule

If the user has scrolled up more than `100px` from the bottom, disable
auto-scroll until:

- The user scrolls back to the bottom, OR
- A new user message is sent (force-scroll on send)

This prevents the view jumping while the user reviews earlier messages.

---

## 10. Page Layout — ManagedChatPage

**Path:** `src/rework/components/pages/ManagedChatPage/ManagedChatPage.tsx`

### 10.1 Shell Structure

```
┌──────────────────────────────────────────┬────────────┐
│                                          │            │
│         ChatMessagesArea                 │  Agent     │
│         (flex: 1, overflow-y: auto)      │  Options   │
│                                          │  Panel     │
│                                          │  (right,   │
│                                          │  fixed w)  │
├──────────────────────────────────────────┴────────────┤
│              ChatInputBar (centred, max-w 560px)       │
└────────────────────────────────────────────────────────┘
```

```css
.shell {
  display: flex;
  flex-direction: row;
  height: 100dvh; /* dvh for mobile Safari */
  overflow: hidden;
}

.chatColumn {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}

/* ChatMessagesArea fills remaining height */
/* ChatInputBar sits at the bottom of .chatColumn */
```

- The left `ChatList` sidebar is **outside** this shell — it belongs to the parent
  route layout, not `ManagedChatPage`.
- The right `AgentOptionsPanel` is a sibling of `.chatColumn` inside `.shell`.
- The input bar is inside `.chatColumn` and is **not** affected by the right panel width —
  it centres within `.chatColumn`, not the full viewport.

### 10.2 Message Padding and Spacing

| Zone                  | Desktop          | Mobile (< 640px) |
| --------------------- | ---------------- | ---------------- |
| Messages area padding | `20px 24px`      | `16px`           |
| Gap between exchanges | `20px`           | `16px`           |
| Input bar padding     | `12px 24px 14px` | `12px 16px`      |

### 10.3 Header

The chat header sits at the top of `.chatColumn`.

| Element             | Source                                       | Note                                     |
| ------------------- | -------------------------------------------- | ---------------------------------------- |
| Agent name          | `ManagedAgentInstanceSummary.display_name`   | Prominent — never show UUID              |
| Team context        | `FrontendBootstrap.active_team.display_name` | Secondary label                          |
| "New chat" button   | Local action                                 | Clears state, generates new `session_id` |
| Panel toggle button | `AgentOptionsPanel` open/close               | Hidden when `options === null`           |

---

## 11. AgentOptionsPanel (Right Sidebar)

**Path:** `src/rework/components/shared/organisms/AgentOptionsPanel/AgentOptionsPanel.tsx`
**Status: Retired (2026-05-24)** — routine controls (search policy, RAG scope, library selection)
moved into the composer's "tune" popover (`ComposerControlSlot`, CAPAB-01 #1976) as
`EnumSelectRow` rows, not chips as this note originally (inaccurately) claimed — the
`ComposerSettingsControls` name below was aspirational and never built. Search policy and RAG
scope moved again on 2026-08-05, this time genuinely into `ContextualPicker` chips in
`RichInputField` `topSlot` via `ComposerOptionChips` (§11 stays historical; see "Composer option
chips" in `docs/swift/ux/COMPONENT-UX.md` for the current shape). Debug and admin tools will use
`InlineDrawer` when implemented (CHAT-03 remaining work). This spec is preserved as historical
reference.

### 11.1 Concept

A collapsible right panel that renders agent-declared options generically.
The panel knows nothing about specific agents — it receives `AgentOption[]` as props
and renders controls. Options are serialised and injected into each runtime request.

### 11.2 Props

```typescript
interface AgentOption {
  id: string;
  icon: string; // single unicode character
  label: string;
  type: "select" | "multicheck" | "slider" | "file" | "action";
  default?: unknown;
  value?: unknown;
  tooltip?: string; // shown below the control when present
  // for type 'select'
  choices?: string[];
  // for type 'multicheck'
  items?: string[];
  // for type 'slider'
  min?: number;
  max?: number;
  step?: number;
  // for type 'action'
  hint?: string; // text shown/hidden on click
}

interface AgentOptionsPanelProps {
  options: AgentOption[] | null;
  values: Record<string, unknown>;
  onChange: (id: string, value: unknown) => void;
}
```

`values` and `onChange` are owned by `ManagedChatPage`. They are passed to the runtime
request at send time (field name TBD with backend — document here when defined).

### 11.3 Presence Rule

`options === null || options.length === 0` → panel is **completely absent** from the DOM.
The panel toggle button in the header is also hidden.

### 11.4 Collapsed State (28 px wide)

```css
.panelCollapsed {
  width: 28px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding-top: 8px;
  background: transparent;
}
```

- Toggle chevron at the top
- One `6px × 6px` dot per option, `border-radius: 50%`, `background: var(--outline-muted)`
- If `value !== default` for that option: orange indicator dot `4px`, `background: #EF9F27`,
  `position: absolute; top: -1px; right: -1px`

### 11.5 Expanded State (200 px wide)

```css
.panelExpanded {
  width: 200px;
  transition: width 0.22s ease;
  background: transparent;
  border: none;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 0 6px;
  overflow-y: auto;
}
```

No column background, no left border. Cards float on the page background.

On mobile (< 640px): overlay drawer from the right, semi-transparent backdrop,
closed by tap outside.

### 11.6 Option Cards (select / multicheck / slider / file)

```css
.optionCard {
  border: 0.5px solid var(--outline-muted);
  border-radius: var(--radius-m); /* 16px */
  background: var(--surface-container-lowest);
}

.optionCard:hover {
  border-color: var(--outline-muted);
}

.optionCardHeader {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 6px 8px;
  cursor: pointer;
}

.optionIcon {
  font-size: 12px;
  opacity: 0.5;
}
.optionLabel {
  font-size: 11px;
  color: var(--on-surface-retreat);
  flex: 1;
}
.optionChevron {
  transition: transform 0.15s;
}
/* rotate 180° when expanded */

.optionBody {
  padding: 0 8px 8px;
  font-size: 11px;
  font-weight: 600;
  color: var(--on-surface);
}

.optionTooltip {
  font-size: 10px;
  color: var(--on-surface-muted);
  border-top: 0.5px solid var(--outline-muted);
  padding-top: 4px;
  margin-top: 4px;
}
```

- Card body is **collapsed by default**; click header to expand.
- Orange dot (`#EF9F27`, 4 px) appears on header AND on the current value
  display when `value !== default`.
- `multicheck` uses `accent-color: #1D9E75` on checkboxes.

### 11.7 Action Cards (type: action)

- No chevron, no dot.
- Icon `opacity: 0.35`.
- Click → hint text appears/disappears below the title (toggle).
- Hover: `color: var(--on-surface)` on the title.

---

## 12. Design Principles (CHAT-05 refonte)

Binding for every component under this document. An implementation that
violates them is stopped and redesigned.

### 12.1 Hierarchy of attention

Most to least visually prominent: assistant response body, user question,
input field (always accessible, never buried), sources (present but
discreet), reasoning chain (collapsed by default), actions/metadata (appear
only when needed), navigation/settings (peripheral). If a secondary element
draws the eye more than the response body, it is over-styled.

### 12.2 Controlled density

Many options to expose, never all at once:

- **Permanent** — critical state only: active source scope, search mode
- **On hover** — contextual actions: copy, edit, regenerate
- **On demand** — detail: full reasoning, source detail, debug

**Routine chat controls** (search policy, RAG scope, active library count,
attachment count) stay attached to the composer:

- shown as compact composer-adjacent chips (e.g. `Hybrid`, `Corpus + web`,
  `3 libraries`) in a dedicated settings row above the textarea, in
  `RichInputField`'s `topSlot` — the textarea remains the dominant target
- `leftSlot` holds one small icon/control (attach-file), never a multi-chip
  cluster that reduces typing width
- small anchored popovers open from chips for quick edits; close after a
  single-value choice, stay open only for multi-select library selection
- a full-height right drawer is never the first interaction for routine
  controls — drawers are for deep inspection only (source detail, debug
  traces, raw response detail, admin diagnostics)

### 12.3 Layout fundamentals — non-negotiable

- **Single width constraint.** The 720px centered lane
  (`max-width: 720px; margin: 0 auto`) is the only place content width is
  determined. No component below this level imposes its own `max-width` or
  `align-self`. `RichInputField` shares the same 720px so messages and input
  share a visible column edge.
- **Scrollbar at the column edge.** `.chatArea` is the single
  `overflow-y: auto` element filling the chat column height. No inner element
  carries its own scroll for the main conversation; no sibling pushes
  `.chatArea` horizontally. A drawer opened for deep inspection overlays from
  the right without competing with the answer body for page-level space.
- **Input always visible.** `RichInputField` uses
  `position: sticky; bottom: 0` inside the scroll container — never a flex
  sibling, which would truncate the scrollbar track at the input's top edge.
- **Native controls follow the active theme.** `color-scheme: dark` /
  `color-scheme: light` is declared in each mode block of every
  `src/styles/themes/<id>.css` file; otherwise the
  browser renders native scrollbars/inputs/selects in light mode regardless
  of the active theme.
- **Streaming auto-scroll respects the user.** While `isStreaming`, the UI
  scrolls to bottom on every render only when the user is within 120px of
  the bottom. If the user scrolled up, auto-scroll suspends for the rest of
  that turn and resumes on the next.
- The turn's activity line shows progress before the first text. The streamed
  answer appears in its message bubble.

### 12.4 No blocking modals

The conversation stays visible and interactive at all times — nothing
overlays the input. Lightest-surface-that-fits, in order: composer chip →
anchored popover → inline disclosure → non-blocking drawer (deep inspection
only). Focus mode (⌘. / Ctrl.) hides sidebar + reasoning + sources, keeping
only Q/A/input.

### 12.5 Transitions

Every state change is animated (200–300ms, ease-out) to answer "what changed
and where did it come from" — not decorative. No generic spinners; prefer
explicit streaming states ("Searching documents…").

### 12.6 DS primitives introduced by CHAT-05

| Component | Level | Generic reuse beyond chat |
| --- | --- | --- |
| `NumberedChip` | atom | Step indicators, footnotes, ordered result lists |
| `AccentBar` | atom | Callouts, notes, warnings, blockquotes in any DS surface |
| `RestrictedBadge` | atom | Protected content in libraries, agents, admin features |
| `FaviconIcon` | atom | Link previews, library entries, external URL display |
| `IndicatorDot` | atom | Streaming state, connection status, agent execution state |
| `CollapsibleBlock` | molecule | Agent detail sections, changelog entries, long descriptions |
| `SourceCard` | molecule | Search results, document library items, referenced links |
| `HorizontalScrollRow` | molecule | Tag lists, agent chips, any overflow-prone pill list |
| `ContextualPicker` | molecule | RAG scope, search policy, model picker, date filters |
| `ActionBar` | molecule | Message actions, document card actions, prompt card actions |
| `InlineDrawer` | molecule | Source detail, debug, settings — replaces blocking modals |
| `RichInputField` | molecule | Comment boxes, search bars with filters, annotated text input |

`SourcesPanel` (chat-specific name) is retired in favor of
`HorizontalScrollRow` of `SourceCard`s (§7).

---

## 13. Composer State (CHAT-07)

`useComposerSettings(sessionId, chatControls)` in
`pages/ManagedChatPage/useComposerSettings.ts` owns the per-session composer
state: search policy, RAG scope, library selection, selected documents.

- **Defaults** come from the `search_policy`/`rag_scope` stock capability
  widgets' `params.default`, read from the `chat_controls` list returned by
  an eager prepare-execution call at chat open. (`EffectiveChatOptions` /
  `ManagedAgentInstanceSummary.effective_chat_options` — the mechanism this
  RFC originally proposed — was removed 2026-07-11, CAPAB-01 #1976, in favor
  of this `ExecutionPreparation.chat_controls` projection.)
- **Persistence** — every change writes through to `sessionStorage` under key
  `chat.composer.{sessionId}`. On mount, stored state takes precedence over
  computed defaults; `sessionStorage` survives navigation within a tab but
  not browser close, which is the right tradeoff for ephemeral per-session
  choices.
- **Session/agent switch** — `<ManagedChatPage key={agentInstanceId} />` at
  the route level forces a full component remount on agent change, giving a
  clean hook slate regardless of routing changes (`common/router.tsx`).
- **Reset cancels in-flight streaming** — `useChatSse.reset()` aborts the
  active `AbortController` before clearing messages, so an old stream can
  never keep delivering events into a reset conversation.

---

## 14. Message Rendering Pipeline (CHAT-05)

**Scope:** CSS rules governing assistant message presentation, and the
content-formatting principles the system prompt must follow to render well
under this stack. Does not cover page/component architecture (§1–§11), SSE
transport (`RUNTIME-EXECUTION-CONTRACT.md`), or color themes
(`src/styles/themes/`).

### 14.1 Rendering stack

| Layer | Package | Role |
| --- | --- | --- |
| Markdown | `react-markdown` | Parser + React components |
| GFM extensions | `remark-gfm` | Tables, task lists, strikethrough |
| Math | `remark-math` + `rehype-katex` + `katex` | `$…$` / `$$…$$` → KaTeX HTML |
| Directives | `remark-directive` | `:::details[…]` syntax |
| Citations | internal `rehypeCitations` | `[N]` → `<sup data-n>` before sanitization |
| Sanitization | `rehype-sanitize` | Extended schema for KaTeX + citations |
| Code | `react-syntax-highlighter` (Prism) | Syntax highlighting in `CodeBlock` |
| Diagrams | `mermaid` | Client-side SVG in `MermaidBlock` |

### 14.2 Presentation decisions

- **Reading width** — `.root` (`MarkdownRenderer`) applies
  `max-width: var(--content-prose-max-width)` = `min(680px, 68ch)`
  (`styles/spacings.css`), constraining only the response text, not the page
  layout.
- **Vertical rhythm** — lobotomized-owl pattern:
  `.root > * + * { margin-top: var(--spacing-m) }` (16px), with
  `--spacing-l` (24px) before/`--spacing-xs`/`--spacing-2xs` after headings.
  Individual element margins reset to 0 to avoid double margins.
- **Headings** — `400` weight on h1–h3 (must not compete with the app chrome),
  no `border-bottom`; delimited by spacing alone.
- **`CodeBlock`** — header (language label + Copy button) over
  `SyntaxHighlighter`; `overflow-x: auto`; the ReactMarkdown `<pre>` wrapper
  is replaced by a fragment so the block respects the vertical rhythm.
- **`MermaidBlock`** — same visual vocabulary as `CodeBlock` (border, header).
  Renders async via `mermaid.render()`; theme follows `useIsDark()`;
  `diagramId` derived from `useId()` for multi-diagram uniqueness.
- **KaTeX** — CSS imported globally (KaTeX classes are global, a CSS-module
  scope would break layout); `overflow-x: auto` on `.katex-display`.
- **Tables (GFM)** — `display: block; overflow-x: auto; width: max-content;
  max-width: 100%`, alternating row background.
- **Collapsibles** — `:::details[Title]…:::` → native `<details><summary>`
  via internal `remarkDetailsDirective`; no dedicated React component, the
  browser handles expand/collapse. Rotating `▶` on `details[open]`.
- **Removed:** `<hr>` (`hr: () => null`) — horizontal rules are visual noise
  in a chat context; sections are delimited by headings and spacing alone.

### 14.3 Streaming render guard (CHAT-09)

For any open fence type — non-Mermaid code, Mermaid, `$$` math, or a
supported directive — `MarkdownRenderer` never attempts to render an
incomplete node. It shows a `CodeBlock` preview shell (raw source so far,
correctly labeled) until the closing delimiter arrives, then hands off to
the normal pipeline for the final render (syntax highlighting, SVG, KaTeX,
or native `<details>`, respectively). Implemented by
`MarkdownRenderer/streamingGuard.ts`, separating `stableMarkdown` from
`pendingFence`.

### 14.4 Content principles (system prompt)

- Prose by default — markdown only where it adds real clarity.
- Sparing formatting — bullet lists only for parallel items of the same
  kind; headings only for genuinely multi-section replies.
- No filler — no hollow openers, no rote closing summaries.
- Calibrated length — short answer to a short question.
- Citations use `[N]`, rendered as clickable badges by `rehypeCitations`
  (`SourceBadge`).

Mermaid parse-safe rules are supplied by the configured platform `graph`
skill through user or model loading, rather than an automatic prompt suffix.
See `RUNTIME-EXECUTION-CONTRACT.md §8.105`. Graph agents (mindmap,
`GraphRuntime`) remain outside this skill-loading path.

### 14.5 Files

| File | Role |
| --- | --- |
| `shared/molecules/MarkdownRenderer/MarkdownRenderer.tsx` | Plugins, ReactMarkdown overrides |
| `shared/molecules/MarkdownRenderer/MarkdownRenderer.module.css` | Reading width, rhythm, typography, tables, collapsibles |
| `shared/molecules/MarkdownRenderer/streamingGuard.ts` (+ `.test.ts`) | Streaming fence guard |
| `shared/molecules/CodeBlock/` | Code block + header |
| `shared/molecules/MermaidBlock/` | Mermaid SVG render + loading/error states |
| `shared/atoms/SourceBadge/SourceBadge.tsx` | Citation badge |
| `styles/spacings.css`, `typography.css`, `radius.css` | Prose/tokens |
| `apps/fred-agents/fred_agents/general_assistant.py` | Reference agent system prompt |
| `libs/fred-sdk/fred_sdk/resources/prompts.py` | Verbatim packaged Markdown loaders for agent authors |
| `libs/fred-runtime/fred_runtime/skills/graph/SKILL.md` | Unified diagram/chart/table procedure |
| `libs/fred-runtime/fred_runtime/skills/graph/references/mermaid.md` | Conditional Mermaid syntax and examples |
| `libs/fred-runtime/fred_runtime/react/react_prompting.py` | `compose_system_prompt()` |

---

## Cross-Cutting Rules

These rules apply to every component in this document.

1. **Design tokens only.** No hardcoded hex values except the four functional
   accents listed in §0.2. Every other visual property uses a `var(--…)` token
   from the existing codebase — never invent new variables.

2. **No technical IDs in visible text.** `agent_instance_id`, session UUIDs,
   exchange IDs — never rendered as user-visible strings.

3. **CSS Modules.** One `.module.css` per component. No global class names.
   No inline `style={{}}` except for dynamic values that cannot be expressed
   with a class (e.g. a width derived from state).

4. **No new global state.** All conversation state lives in `ManagedChatPage`
   via `useState`. Components receive data as props and call callbacks.

5. **Accessibility.** Meaningful `aria-label` on icon-only buttons. `role="log"`
   on the messages area. `aria-live="polite"` for streaming updates.

6. **Both themes.** Every component must be tested in light and dark mode before
   marking done. The four hardcoded accent colors in §0.2 are the only values
   validated for both themes — all others must use tokens.
