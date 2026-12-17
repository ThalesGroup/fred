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
| §1 ThoughtTrace visual | Vertical timeline with dots       | Left-border accordion — see §0.4                                                                              |
| §7 SourcesPanel layout | Vertical card stack               | Horizontal scrollable row — see §0.5                                                                          |
| §8 ChatInputBar        | TextArea + send IconButton        | Borderless textarea, no send button — see §0.6                                                                |
| §6 UserMessage         | `background: --primary-container` | `background: --surface-container`, `border: 0.5px solid --outline-muted`, `border-radius: 16px 16px 4px 16px` |

Behavioural specs (data model, SSE wiring, props) remain unchanged in §1–9.

### 0.4 ThoughtTrace — Updated Visual

Replaces the "vertical timeline with dots" described in §1.4–1.8.

```css
.thoughtTrace {
  border-left: 1.5px solid #9fe1cb;
  padding: 5px 10px;
  margin-bottom: var(--spacing-m);
  cursor: pointer;
}

.thoughtHeader {
  display: flex;
  align-items: center;
  gap: 6px;
  font: var(--font-label-small); /* 11px, weight 500 */
  color: var(--on-surface-retreat);
  letter-spacing: 0.04em;
  user-select: none;
}

.chevron {
  transition: transform 0.18s ease;
}
.chevron[data-open="true"] {
  transform: rotate(180deg);
}

.thoughtBody {
  font-size: 12px;
  color: var(--on-surface-retreat);
  line-height: 1.6;
  padding-top: 4px;
}
```

- Header label: `"Raisonnement"` while streaming, `"Raisonnement (Xms)"` after `final`.
- Collapsed by default after `final`. Open by default while streaming.
- `▾` chevron rotates to `▴` when expanded.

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
and tool usage. It sits at the top of an `AssistantTurn` and uses a
**vertical timeline metaphor**.

The component has two visual states driven by the streaming lifecycle:

| State         | When                                   | Appearance                             |
| ------------- | -------------------------------------- | -------------------------------------- |
| **Streaming** | After first trace step, before `final` | Expanded, steps animated               |
| **Collapsed** | After `final` event                    | Single summary line with elapsed time  |
| **Reopened**  | User clicks summary                    | Expanded again, static (no animations) |

### 1.2 Entry Model

Steps are grouped into `TraceEntry` objects before rendering.
The grouping logic lives in `src/rework/utils/traceUtils.ts`.

```typescript
type TraceEntry =
  | { kind: "solo"; message: ChatMessage }
  | { kind: "combo"; call: ChatMessage; result?: ChatMessage };
```

Rules (see `CHAT-UI-BACKLOG.md §1.6` for the full grouping algorithm):

- `tool_call` opens a `combo`; its matching `tool_result` closes it in-place
- all other channels (`plan`, `thought`, `observation`, `system_note`, `error`) are `solo`
- only channels in `TRACE_CHANNELS` are shown
- ordered by `rank` ascending

In chat, the timeline groups successive entries with the same tool name
within a turn. A group expands to show its attempts and retry reasoning in
order. The latest reasoning from the group streams on its own timeline row.
Reasoning that introduces a different tool appears between the tool rows.
A different tool or the end of the turn closes the group.
The [component UX](../ux/COMPONENT-UX.md#thoughttrace) defines its status
indicator and attempt details.

### 1.3 Timer Logic

ThoughtTrace records its own wall-clock elapsed time independently of backend
latency fields:

```typescript
// On first trace step received:
const startTimeRef = useRef<number>(Date.now());

// On final event:
const elapsedMs = Date.now() - startTimeRef.current;
const elapsedLabel =
  elapsedMs < 1000 ? `${elapsedMs}ms` : `${(elapsedMs / 1000).toFixed(1)}s`;
// → summary: "Thought for 1.4s"
```

The elapsed time is display-only. It is not sent to any API.

### 1.4 Summary Line (Collapsed Header)

```
🧠  Thought for 1.4s                                          ›
```

| Element      | Spec                                                                                                           |
| ------------ | -------------------------------------------------------------------------------------------------------------- |
| Left icon    | 14 px "brain" or "sparkle" icon (`var(--on-surface-retreat)`)                                                  |
| Text         | `"Thought for {elapsed}"` when collapsed; live status text while streaming (e.g. `"Searching documentation…"`) |
| Right icon   | Chevron-down when collapsed, chevron-up when expanded                                                          |
| Typography   | `var(--font-label-small)`, weight `500`, `var(--on-surface-retreat)`                                           |
| Cursor       | `pointer`                                                                                                      |
| Click target | Full width of the summary line                                                                                 |

**Live status text while streaming:** use the `primaryText` of the last
received `TraceEntry` as the running label. Fall back to `"Thinking…"` if no
step has arrived yet.

### 1.5 Timeline (Expanded View)

A vertically stacked list of `TraceEntryRow` molecules connected by a left-hand
guideline.

```
│  ● Tool call   get_relevant_documents(…)          1.2s   [<>]
│  ● Thought     Analysing the retrieved content…
│  ● Tool call   summarise_document(…)     waiting…        [<>]
```

**Guideline:**

- `1.5px` solid `var(--outline-muted)`, positioned `10px` from the left edge
- runs from the centre of the first dot to the centre of the last dot
- implemented as a pseudo-element on the container (avoids layout side effects)

**Container:**

- `background: transparent`
- no border, no box-shadow
- `padding-left: var(--spacing-sm)` to offset rows from the guideline
- `margin-bottom: var(--spacing-md)` to separate from `AssistantMessage`

### 1.6 Entry Dot States

Each `TraceEntryRow` has an 8 px circle centred on the guideline.

| State                             | Colour                 | Animation                           |
| --------------------------------- | ---------------------- | ----------------------------------- |
| Active (streaming, no result yet) | `var(--primary)`       | `pulse` keyframe, 1.2 s ease-in-out |
| Success                           | `var(--outline-muted)` | None                                |
| Error                             | `var(--error)`         | None                                |
| Neutral (non-tool solo)           | `var(--outline-muted)` | None                                |

```css
@keyframes pulse {
  0%,
  100% {
    box-shadow: 0 0 0 0 color-mix(in srgb, var(--primary) 40%, transparent);
  }
  50% {
    box-shadow: 0 0 0 4px transparent;
  }
}
```

### 1.7 Lifecycle

1. `ThoughtTrace` renders `null` until the first trace step arrives.
2. On first step: `startTimeRef.current = Date.now()`, `isOpen = true`.
3. While streaming: `isOpen = true`, summary text = last step primary text.
4. On `final`: calculate elapsed, `isOpen = false`, summary text = `"Thought for {elapsed}"`.
5. User can click summary line to toggle `isOpen` at any time after `final`.

### 1.8 CSS Module Blueprint

```css
.container {
  position: relative;
  display: flex;
  flex-direction: column;
  padding-left: var(--spacing-sm, 0.5rem);
  margin-bottom: var(--spacing-md, 1rem);
}

.container::before {
  content: "";
  position: absolute;
  left: 10px;
  top: 12px;
  bottom: 12px;
  width: 1.5px;
  background: var(--outline-muted, #cac4d0);
}

.summaryLine {
  display: flex;
  align-items: center;
  gap: var(--spacing-xs, 0.5rem);
  cursor: pointer;
  font: var(--font-label-small, 500 0.75rem/1.25 sans-serif);
  color: var(--on-surface-retreat, #6e6e7a);
  padding: var(--spacing-2xs, 0.25rem) 0;
  user-select: none;
}

.summaryLine:hover {
  color: var(--on-surface, #1c1b1f);
}

.summaryText {
  flex: 1;
}

.rows {
  display: flex;
  flex-direction: column;
  gap: 0;
}
```

---

## 2. TraceEntryRow

**Path:** `src/rework/components/shared/molecules/ThoughtTrace/TraceEntryRow/TraceEntryRow.tsx`

### 2.1 Layout

```
  ●  [LABEL]  Primary text summary                  1.2s   [<>]
```

Single-line row, `min-height: 28px`, `align-items: center`.

| Column         | Width                          | Content                                                                                               |
| -------------- | ------------------------------ | ----------------------------------------------------------------------------------------------------- |
| Dot            | `20px` fixed                   | Entry dot (see §1.6)                                                                                  |
| Index          | `auto`, hover-only             | `12px` monospace, `var(--on-surface-muted)`, `opacity: 0` → `1` on row hover                          |
| Label chip     | `auto`                         | `"TOOL"` / `"THOUGHT"` / `"PLAN"` / `"OBS"` / `"ERROR"` — 10 px all-caps, `var(--on-surface-retreat)` |
| Primary text   | `flex: 1`, max 400px, ellipsis | Summary string (see `CHAT-UI-BACKLOG.md §1.6` derivation rules)                                       |
| Secondary text | `auto`                         | Latency or `"waiting…"`, `var(--on-surface-retreat)`                                                  |
| Detail trigger | `24px` icon button             | Visible `opacity: 0` → `1` on row hover; opens `TraceDetailDrawer`                                    |

### 2.2 Label Values

| Entry type                    | Label     |
| ----------------------------- | --------- |
| `combo` (tool call)           | `TOOL`    |
| `solo`, channel `thought`     | `THOUGHT` |
| `solo`, channel `plan`        | `PLAN`    |
| `solo`, channel `observation` | `OBS`     |
| `solo`, channel `system_note` | `NOTE`    |
| `solo`, channel `error`       | `ERROR`   |

### 2.3 Streaming Variants

While a `combo` has no result yet (`combo.result === undefined`):

- primary text is italic
- a `…` suffix is appended to the text
- dot pulses (see §1.6)
- secondary text: `"waiting…"`

### 2.4 CSS Blueprint

```css
.row {
  display: flex;
  align-items: center;
  gap: var(--spacing-sm, 0.75rem);
  position: relative;
  min-height: 28px;
  font-size: 13px;
  font-family: var(--font-family-base);
  padding: var(--spacing-2xs, 0.25rem) var(--spacing-xs, 0.5rem);
  border-radius: var(--radius-xs, 0.25rem);
  transition: background 0.1s;
}

.row:hover {
  background: var(--surface-container-low);
}

.index {
  font-family: monospace;
  font-size: 12px;
  color: var(--on-surface-muted);
  opacity: 0;
  transition: opacity 0.1s;
  min-width: 2ch;
  text-align: right;
}

.row:hover .index {
  opacity: 1;
}

.label {
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--on-surface-retreat);
  min-width: 40px;
}

.primary {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 400px;
}

.primaryPending {
  font-style: italic;
  color: var(--on-surface-retreat);
}

.secondary {
  font-size: 12px;
  color: var(--on-surface-retreat);
  white-space: nowrap;
}

.detailTrigger {
  opacity: 0;
  transition: opacity 0.1s;
}

.row:hover .detailTrigger {
  opacity: 1;
}

.dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex-shrink: 0;
  position: relative;
  z-index: 1;
}

.dotNeutral {
  background: var(--outline-muted, #cac4d0);
}
.dotSuccess {
  background: var(--outline-muted, #cac4d0);
}
.dotError {
  background: var(--error, #b3261e);
}
.dotActive {
  background: var(--primary, #6750a4);
  animation: pulse 1.2s ease-in-out infinite;
}
```

---

## 3. TraceDetailDrawer

**Path:** `src/rework/components/shared/molecules/ThoughtTrace/TraceDetailDrawer/TraceDetailDrawer.tsx`

### 3.1 Behaviour

- MUI `<Drawer anchor="right">`, width `640px`, full-screen on `xs`
- Opens when user clicks the detail trigger on any `TraceEntryRow`
- Closed by the × button in the header or by clicking the backdrop

### 3.2 Header

```
[channel · tool name · node/task]                              ×
```

- Typography: `var(--font-title-medium)`, weight `600`
- Parts joined by `·`, built from: `formatChannel(channel)`, tool name (combo
  entries), `extras.node` or `extras.task`
- Background: `var(--surface-container)` — solid readable surface
- `color: var(--on-surface)` — explicit to survive MUI Drawer theme inheritance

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

### 4.2 Vertical Stack

```
┌──────────────────────────────────────── max-width 75% ─────┐
│  ThoughtTrace          (null when no trace steps)           │
│  AssistantMessage      (always present)                     │
│  SourcesPanel          (null when no sources)               │
└─────────────────────────────────────────────────────────────┘
```

- `align-self: flex-start` — left-aligned in the messages column
- `max-width: 75%`
- `display: flex; flex-direction: column; gap: 0` — internal gap owned by children

### 4.3 Props

```typescript
interface AssistantTurnProps {
  message: ConversationMessage; // the presentation model owned by ManagedChatPage
  isStreaming: boolean;
}
```

`ThoughtTrace` receives the raw `ChatMessage[]` steps filtered to trace channels.
`AssistantMessage` receives the current text and streaming state.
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

### 5.3 Streaming Cursor

When `isStreaming === true`, append a `<StreamingCursor />` atom after the text.
Remove it on `final`.

```css
/* StreamingCursor atom */
.cursor {
  display: inline-block;
  width: 2px;
  height: 1em;
  background: currentColor;
  margin-left: 1px;
  vertical-align: text-bottom;
  animation: blink 1s step-end infinite;
}

@keyframes blink {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0;
  }
}
```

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
- **No blinking cursor during streaming.** The waiting state (before the
  first chunk) uses `ThinkingDots`; once text is flowing, no cursor element
  renders alongside or after it.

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
