# Component UX State

Tracks UX review status for every implemented chat UI component.

**Two separate concerns:**

- **Functional** (`[x]`) — component exists, data flows correctly, no TypeScript errors.
- **UX-reviewed** (`[ux]`) — a designer or product owner has validated the visual rendering,
  proportions, and interaction behaviour. Not a code review — a design review.

A component can be `[x]` functional and still have open UX issues. This file is the canonical
list of those issues, organized per component. It feeds the UX review session agenda.

**Related:** implementation tasks → [`docs/backlog/CHAT-UI-BACKLOG.md`](../backlog/CHAT-UI-BACKLOG.md)
| visual specs → [`docs/design/CHAT-COMPONENT-SPECS.md`](../design/CHAT-COMPONENT-SPECS.md)
| **full UX consolidation task → [`BACKLOG.md §UX-1`](../backlog/BACKLOG.md) — owner: Dimitri, reviewer: Maxime (UX-01)**

> **Scope note:** This file tracks chat UI components (CHAT-0x tracks).
> The consolidation task UX-01 extends the audit to all rework surfaces:
> agent creation form, team page, MCP tool cards, options panel. New issues
> found outside chat UI should still be recorded here under the relevant component section.

---

## Design token reference

Token names confirmed from `src/styles/themes/pebble.css` (every theme declares the same names).
Use **only** these names — no hardcoded hex fallbacks for color tokens.

| Purpose                         | Correct token                                                                                                         | Common wrong names                                                                   |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Elevated surface (hover states) | `--surface-container-high`                                                                                            | ~~`--surface-container-hight`~~ (extra `t`)                                          |
| Surfaces                        | `--surface-main`, `--surface-container-*`, `--surface-floating` (by role: FRONTEND_CODING_GUIDELINES §Surface tokens) |                                                                                      |
| Text                            | `--on-surface`, `--on-surface-retreat`, `--on-surface-muted`                                                          | ~~`--on-surface-variant`~~ (doesn't exist)                                           |
| Status colours                  | `--success`, `--error`, `--warning`, `--primary`                                                                      | ~~`--success-main`~~, ~~`--error-main`~~, ~~`--warning-main`~~, ~~`--primary-main`~~ |
| Borders                         | `--outline`, `--outline-variant`, `--outline-muted`                                                                   | ~~`--outline-variant`~~ was previously undefined — added to token files 2026-06-02   |

Spacing and font tokens (`--spacing-*`, `--font-*`, `--radius-*`) are safe to use with numeric fallbacks since they are theme-neutral.

---

## How to use this file

- When you implement a component, add a row here with status `Functional`.
- When you notice a visual problem, add it under **Open UX issues** with enough context
  for a designer to reproduce without running the app.
- After a UX review session, move resolved items to **Resolved** and update the status.
- The **UX review agenda** section at the bottom collects the priority order for the next session.

---

## Status legend

| Status           | Meaning                                      |
| ---------------- | -------------------------------------------- |
| `Functional`     | Code works, not yet design-reviewed          |
| `Needs revision` | Design review revealed issues, not yet fixed |
| `Approved`       | Designer + product owner signed off          |

---

## Components

### Guided tutorial (`features/onboarding`) - `Functional`

driver.js tours dressed with theme tokens. The admin Interface switch controls
automatic offers and defaults to off. Each browser page reads it at startup,
so changing it affects users when they open or reload the page. After the
startup patch notes, a new user who first accepted the terms while the
switch was on starts **Getting started** (welcome, chat). An interrupted start
resumes at the first unfinished tour. Completing it offers **Discover**, and
skipping it ends the automatic welcome. Existing accounts get a one-time guide
after page load that highlights their profile, then **Discover**. The second
click opens the guide on the **Discover** tab. The guide has no step counter
and leaves tour progress unchanged. Tours already available when this guide is
offered appear in its catalogue. A tour that becomes available later prompts
the same two-click guidance once per account at the next page load, with a
message announcing the new tours. The second click opens **Discover** with every
available tour and keeps the checks on completed tours. The dialog takes focus
when it opens, and Tab moves to the selected tab. The profile menu's
**Discover** entry always opens the guide with both tabs.
A manually selected tour waits for its page
and tells the user where to go. The dimmed page ignores clicks. Progress is
`users_preferences.completed_tours` (id -> version).
Popover descriptions preserve paragraph breaks from translated text, including
the numbered comparison in the document tour.
The advanced chat tour highlights the conversation title and ends when the
inline field opens with focus. The external MCP connection step is included
when the agent in the current chat shows at least one OAuth connection action.
The puzzle icon in the composer opens external tool connections. The sign-in
icon beside a server opens authorization in a separate browser window. After
successful authorization, the window closes and the chat refreshes the
connection status. The sign-out icon disconnects the external account.
The menu shows each connection's status and lists servers that share an
enterprise SSO session under one connection action.

Adding a tour: (1) a `TourDefinition` in `tours.ts` listed in `NEW_DISCOVER_TOURS`,
kebab-case id; (2) `data-tour` anchors from `TOUR_ANCHORS` on the page;
(3) FR/EN texts under `rework.onboarding.<id>`. The preference API supports up
to 50 tours. Bumping `version` makes a changed tour playable as incomplete and
keeps its existing announcement history. `tours.test.ts`
fails on a missing text or an anchor no UI code places. A tour sets its
`page` anchor (where it can start) and, when it needs a feature, `requiresFeature`
(a capability id the personal space must offer - `usePersonalSpaceFeatures` reads
its templates' granted capabilities and its wiki switch). Guided steps: `clickToContinue` / `typeToContinue` move on when the user acts (the
popover then offers only the close cross); `waitFor` waits for what that action
opens, `lazy` is skipped at once when absent, and `lookOnly` highlights content
that can be scrolled while clicks are blocked. A clicked target that disappears, or a
waited one that never comes, moves the tour on. `when` drops steps from the page the
tour starts on, `spansPages` keeps a cross-page path alive, `keepFocus` leaves the focus
in the composer (a typed `/` keeps its menu open, nothing scrolls), `suggestions` adds copyable values (`<step>.suggest.<field>.{label,value}`). `download`
offers a sample file shipped under `apps/frontend/public/tutorial/` (English only, e.g.
`aurora-station-discoveries.md`, invented so answers must come from the document,
for the RAG tour), `textFrom` reuses another tour's texts,
`continueWhenShown` moves on once the user's action makes an anchor appear, and
`continueWhenGone` once the user completes and closes it (a form validated). Action
steps normally hide Next; agent creation sections offer it as an alternative to
the form tabs. The RAG tour offers templates with document access. The creation
modal uses the same Team documents check for Next on Capabilities and for
creating the agent from any tab. On Commitments, Next highlights Create
and Previous returns to the editable form. Clicking Create directly also
advances the tour after the form closes. Cancel closes the
tour without marking it done and is unavailable while saving. Optional sections
use lazy steps to skip tabs absent from a template; reopening an earlier tab
brings the tour back to that section.
The prompt creation tour also offers Next to scroll to and highlight Create,
and Previous to return to the form. After saving, the tour guides the user to
open a conversation from any available card in their personal space. The user
opens the command menu with `/` and selects a prompt. The example appears on
selection and can also be opened with Next. The menu highlights the newly saved
prompt alongside the composer. As the prompt preview opens or closes, the
spotlight follows the composer. The preview remains dismissible on narrow
screens. The tour requires a command in the creation form so the
prompt can appear in the menu. Cancelling leaves the tour incomplete.

A user faster than the tour is followed, not fought: a watched target gone for 0.6 s
(a dialog closed by its own button or Enter, a tab switched) moves on to the first
explanation already on screen, past at most the action just done; a step waiting for
an absent target jumps to a later step already on screen, never past the next action.

Steps after a user action resolve their target when reached (the page re-renders)
and are only counted if present at start. While a tour is on screen
(`useTourBlocksSend`), the chat holds sending back - no send button, Enter only picks
in the `/` menu - except when a step with `allowSend` asks the user to send. In
the proofreading demo, sending requires a selected prompt and text after it.
In both demos, Next highlights Send and Previous returns to the composer.
Sending directly advances to the same waiting step. The conversation remains
highlighted and interactive while it streams, including tool details and citations.
When a step allows the reasoning panel, keep it above the tour overlay
and let Escape close the panel without skipping the tour. The
waiting card sits beside the messages, or above them when there is no room at
the sides. The tour resumes on the complete answer (`chat-answer`) after any
pending confirmation. The agent list stays scrollable while the tour waits
for the conversation to open, and creating an agent during this tour
clears the agent filter. In Resources, the folder step keeps the explorer
scroll areas and search available. The command list stays scrollable while the
tutorial points out the platform skills. Long popover descriptions and the commitments
form can also scroll. Copyable suggestions use the same icon button,
checkmark and clipboard helper as chat, so confirmation leaves their size fixed.

### Router error page

**Status:** Functional; visually reviewed locally. A routed component or hook
failure shows a centered Fred error card with a small thread illustration and
localized copy, a page reload action and a route back to Home. A collapsed
technical details section keeps the error message and stack trace available
for diagnosis.

### Home agent launchers

Home displays up to six distinct usable agents: recent conversation activity
first, then accessible default-team/personal suggestions. One SQL-backed product
query replaces KPI and per-team catalog requests. Loading, retryable failure,
successful empty state and partial history failure have separate messages. A
partial failure preserves suggestions. Reopening home refreshes permissions
and ranking. Legacy conversations have no inferred activity date.

On the classic home, the agent heading and its icon are centered above the
cards as the launcher wraps from three columns to two or one.

The classic home shows a short salutation. Two thirds of draws name the browser's local weekday.
Other draws use a morning, afternoon or evening greeting, a neutral welcome, or a short
salutation for Monday morning, Friday afternoon or the weekend.
The selection stays fixed while home is open. Themes can customize the heading with the existing
home greeting translation keys.

### Advanced home

**Locations:** `src/rework/components/pages/HomePage/` (`AdvancedQuickAccess`,
`FeaturedCarousel`, `HomeAskBox`, `SectionMarker`) and
`admin/UiSettingsPage/HomeSettingsSection.tsx`.
**Status:** Functional; visual review pending.

Chosen in Administration > Interface (simple or advanced home, platform-wide).
The admin card keeps Cancel and Save in its header. With the simple home selected, it hides
the question agent and featured agents fields, which only the advanced home uses; their saved
values are kept. Each visibility switch (trends, responsible AI) has a one-line description.
Leaving the page with unsaved changes asks for confirmation (router blocker, as in the wiki);
reload or tab close falls back to the browser's own prompt.
The advanced home starts with a theme logo and welcome, followed by the question
field for the agent the admin picks (hidden when none), then a "Featured"
banner (7 s rotation, paused on hover/focus and under reduced motion,
pause/previous/next/dots). Search sits next to the home agent selection,
displayed as read-only `AgentCard` cards in two columns, followed by the
responsible AI cleanup panel and an activity button when analytics are available.
The activity view (`HomeActivity`) opens in place: a Home back button on its own
line, then the title and the 7/30/90-day period, four indicators (conversations,
messages, agents used, tokens), daily token usage, most-used agents and token
consumption with its footprint. No personal quota or generated-document count is
exposed, so neither is shown. The content is at most 828 px wide; the Trends, Your activity and Home buttons span the whole home card, past the 1160 px page, to sit at its edges. The greeting logo is
120 CSS px wide and retains its aspect ratio. Compact home search shortens its
placeholder with available width while keeping its full accessible name. The
banner is a large agent card
on a sliding track: off-screen slides are inert and
shrink/fade, edge copies keep the wrap going the same way, no motion under
reduced motion. Chat, dots and "all agents" share the slide's foot row. Agent
icons use `--secondary-container`; section marks are hidden by default. Themes restyle it with `--home-greeting-color`,
`--home-marker-*`, `--home-section-title-color`, `--home-chart-bar`,
`--home-chart-current-bar` and color tokens scoped to the slide (frontend README). The admin draft survives refetches: only
agent names and visibility refresh while an edit is in progress.
Truncated agent names in home search, rankings, and featured-agent settings, plus
the featured banner's name, role, and description, reveal the full text on hover.
The compact recent-agent tiles do the same for name and role.

Administrators can hide the most-used prompts on both home layouts using the
platform home setting. The advanced home provides a Trends button next to Your
activity, opening a dedicated view with a Home button. The default is visible;
the marketplace ranking remains available. Rankings show recorded total uses
without an invented time trend.

Administrators can likewise hide the responsible AI section (cleanup panel and
indicators) on both home layouts. It is shown only when `/me/home` returns
`show_responsible_ai: true`.

Advanced home headings use `rework.home.advanced.welcome` and `welcomeNamed`
with `siteDisplayName` and `name`. Themes that customized the previous shared
`rework.home.greeting` keys must override these new keys to customize the advanced
heading; the classic home retains the old keys. The marketplace prompt catalog
shows the eight most-used prompts by recorded use count without an estimated trend.


### Platform skills presentation and administration

**Locations:** `src/rework/utils/skillPresentation.ts` and
`src/rework/components/pages/admin/FeaturesPage/PlatformSkillsPanel.tsx`.
**Status:** Functional; visual review pending.

Packaged skills use French or English titles and descriptions in the command
menu, composer, conversation history, previews and successful-load activity.
Canonical commands and copied text stay stable; custom skills and old history
without packaged provenance retain authored presentation. Administration >
Features > Skills lists the global inventory, invocation modes and source
diagnostics. Switches wait for the saved policy and refreshed inventory;
unverified sources prevent new disables while absent disabled skills remain
available for reactivation. Changes affect new loads from the next turn.

Native Chromium checks cover cross-message copy in both selection directions
with real block separators. The actual panel, Switch and CSS also preserve
focus/scroll through save and refresh, prevent duplicate requests and retain
the active input's accessible pending state (API boundary simulated). This is
functional browser verification; product/design visual review remains pending.

### Admin self-test authorization controls

**Location:** `src/rework/components/pages/admin/SelfTestPage/AuthorizationExtras.tsx`

**Status:** Functional; not visually reviewed. The second-account form has
only credentials and the isolation/role campaign, with no team/role selection.
The campaign requires credentials
and confirmation, explains its temporary privilege changes and offers recovery
when a local journal remains. Other runs are disabled during execution.
Live browser validation of the new campaign remains pending.

---

### `SearchField`

**Location:** `src/rework/components/shared/molecules/SearchField/SearchField.tsx`
**Status:** `Functional`

Compact inline search input with a leading search Icon atom and a trailing clear IconButton atom.
Props: `value`, `onChange(value: string)`, optional `placeholder` and `clearAriaLabel`.
Used by `CapabilityTeamMatrixDrawer`.

#### Open UX issues

_(none)_

---

### `Select`

**Location:** `src/rework/components/shared/molecules/Select/Select.tsx`
**Status:** `Functional`

Portaled listbox with virtual focus (DOM focus stays on the trigger,
`aria-activedescendant` tracks the highlighted option). Options use a generic
value type and unique key; `emptyMessage` overrides the default empty wording.
The menu portals into the nearest consumer-owned `.fred-ui` root when present,
or retains the legacy FRED body portal.
Opening the menu and moving its active option scroll only the listbox, preserving
the surrounding form and iframe host page's scroll position.

**Border token.** The trigger borders with `--outline-variant`, the same token
`TextInput` uses, so a `Select` and a text field placed in one toolbar match.
Form controls take `--outline-variant` (hover `--outline`); containers and
dividers take `--outline-muted`.

**Naming the trigger.** A visible `label` names it through `aria-labelledby`. Where a
toolbar has no room for one, pass `ariaLabel` instead — without either, the
button falls back to its own content and a screen reader announces the current
value ("Alphabetical") with no hint of what the control does. `ariaLabel` wins
over `label`, so pass one or the other.

**Long values (2026-09-25).** The trigger shows the selected label on one line,
ellipsis-truncated, with the full label in a native `title` (the `DataTable`
cell convention). The select sets `min-width: 0`, so it shrinks to its grid or
flex track instead of wrapping or overflowing it.

#### Open UX issues

_(none)_

---

### `Dialog`, `Chip`, `Tooltip`, and `Checkbox` shared atoms (UI Extension 1)

**Locations:** `src/rework/components/shared/molecules/Dialog/DialogPrimitive.tsx`,
`src/rework/components/shared/atoms/Chip/Chip.tsx`,
`src/rework/components/shared/atoms/Tooltip/Tooltip.tsx`, and
`src/rework/components/shared/atoms/Checkbox/Checkbox.tsx`.
**Status:** `Functional`

The action-oriented Dialog primitive now owns initial focus, Tab containment,
Escape/scrim dismissal, and focus restoration. `dismissible={false}` (default
`true`) ignores Escape and scrim clicks for a form that is costly to lose; the
Cancel button still closes it. `Dialog.tsx` remains a thin FRED
wrapper supplying its translated Cancel default; neutral callers supply their
own labels. Consumer-root portals inherit light/dark theme; the application
without `.fred-ui` retains its body portal. An open Select gets the first Escape
inside Dialog, and option selection does not confirm the Dialog. Escape, Tab and
Enter belong to the topmost modal only (`isTopmostModal` in `utils/Portal.tsx`,
any `dialog` or `alertdialog` with `aria-modal`): a `ConfirmationDialog` opened
over a Dialog gets the keyboard, and an Escape already handled is ignored.
Width comes from `maxWidth` (px, capped at 90vw). Opt-in props:
`actionsAddon` (e.g. a checkbox) renders in the action bar before the buttons;
`footerStart` puts content (a hint, a loading row, a secondary action such as
a removal) at the far left of the action bar, opposite cancel/confirm, first in
Tab order but never the opening focus; `dividers` rules off the header and action bar with `outline-variant`;
`initialFocus="dialog"` focuses the dialog itself rather than its first
control, so a long body opens at its top; `hideConfirm` leaves a text Cancel as
the only action.
The body enters the Tab order only when it overflows. Its size is checked when
the portal mounts, when the dialog renders, and when the window resizes.

Removable Chip controls are named `Remove <label>` unless a caller supplies
`removeAriaLabel`. `appearance="tonal"` drops the outline and tints the parent
surface, for chips inside a user message bubble; the default stays outlined. Tooltip preserves hover/keyboard descriptions and viewport
placement but dismisses on Escape; the panel portals to the themed root where
available. Checkbox preserves native input props, refs, checked and disabled
behavior, and exposes indeterminate as a mixed state.

#### Open UX issues

_(none)_

---

### `SearchInput`

**Location:** `src/rework/components/shared/molecules/SearchInput/SearchInput.tsx`
**Status:** `Functional`

`TextInput`-based search field (search icon + inline clear button) — extracted from the pattern
originally inlined in `TeamSettingsMembers`. Props: `value`, `onChange(value: string)`, optional
`placeholder`, `ariaLabel`, `clearAriaLabel`, `autoFocus`.
Used by `PromptsPage` and `TeamSettingsMembers`.

#### Open UX issues

_(none)_

---

### `FilterChips`

**Location:** `src/rework/components/shared/molecules/FilterChips/FilterChips.tsx`
**Status:** `Functional`

Horizontally-wrapping row of toggle chips for single-select filtering. Generic over chip ID type (`T extends string`).
Supports an optional "All" chip (via `allLabel`), expand/collapse beyond `maxVisible`, and full `aria-pressed` accessibility.
Used by `PromptsPage` (replaces native `<button>` category filter row). `PromptsPage` prepends a
"Sans catégorie" pseudo-option (sentinel id, not a real `PromptCategorySummary`) right after the
"All" chip, matching prompts with no `category_id`. Each option can carry an optional `count`,
rendered right after the label with an 8px gap (`PromptsPage` computes a per-category prompt count
from the live prompt list); the "All" chip itself has no count.

#### Open UX issues

_(none)_

---

### `TagInput`

**Location:** `src/rework/components/shared/molecules/TagInput/TagInput.tsx`
**Status:** `Functional`

Tag chip input field: chips with inline remove button (Icon atom), keyboard commit (Enter, comma), Backspace-to-delete-last,
disabled state, error state, optional label, and `removeTagAriaLabel` callback for i18n.
Used by `TuningFieldRenderer` for `type: "array"` fields (replaces native chip `<input>`).

#### Open UX issues

_(none)_

---

### `PromptEditor`

**Location:** `src/rework/components/shared/molecules/PromptEditor/PromptEditor.tsx`
**Status:** `Functional`

The editing surface for anything an LLM reads as a prompt: the agent form's
`type: "prompt"` tuning fields (`TuningFieldRenderer`) and the team prompt library's
create/edit modal (`PromptsPage`). Replaces a plain `TextArea` of six lines with a
CodeMirror document in markdown mode, `PROMPT_EDITOR_ROWS` (15) lines by default and resizable.
A manifest's `ui.max_lines` can only grow the field, never shrink it below that floor.

Markdown mode also colours inline HTML/XML tags, so one configuration serves both prompt
styles in use — markdown prose and tag-structured prompts (`<instructions>`, for Mistral-family
models). There is no language selector and no preview: the raw text is the only representation,
and it round-trips byte for byte. That is the reason this is **not** built on MDXEditor
(`writable_document`, wiki), whose MDX parser reads a bare tag as a JSX node and either throws
or reformats the text on the way back through its Lexical AST — unacceptable for a string a
model reads literally.

The syntax palette is defined as CSS classes on semantic tokens rather than colours in JS, so
the theme follows light/dark with no branch in the component. It deliberately uses only the
neutral roles plus `primary`/`secondary`/`tertiary`: the feedback roles (`error`, `success`,
`warning`, `info`) carry a status meaning that markdown structure does not have. The editor is
the one place in a form that leaves `--font-family-base` for `--font-family-mono`, added for it.

Chrome (label, border, focus ring, error state) mirrors the `TextArea` atom so a prompt field
does not read as a foreign widget next to the other fields. The editing surface is a `contenteditable`,
not a form control, so it is named with `aria-labelledby` rather than a `<label for>`, and
`disabled` sets `EditorState.readOnly` alongside `EditorView.editable` — the drop handler gates on
the former alone, so `editable` by itself still let a drop edit a locked field. `readOnly` (a draft
to review) keeps the surface editable with `EditorState.readOnly` and `aria-readonly="true"`: it
stays a tab stop, so keyboard users can focus, scroll and select it, while typing is blocked. Spell-checking is
turned back on (CodeMirror defaults it off); `autocorrect`/`autocapitalize` stay off, since they
rewrite what is typed and a prompt's tags must survive verbatim.

CodeMirror draws the caret and selection so the caret follows the empty
placeholder's text position. The caret uses `--on-surface` in both themes.

A transparent (`variant="icon"`) copy button fades in over the top-right corner on hover, and on
keyboard focus so it is reachable without a pointer. The reveal keys on `:focus-visible`, not
`:focus-within`: a click leaves the button focused, which kept it on screen after the pointer had
left. It copies the live CodeMirror document rather than the last `value` the parent rendered, and
reports through the toast provider either way — a silent clipboard failure would look identical to
success. On a successful copy the icon becomes a check for two seconds; a refused clipboard leaves
it unchanged, so the icon never claims a copy that did not happen.

Both list markers — a bullet's dash and an ordered item's number — are drawn in `primary`; the
other syntax marks (`#`, `>`, `*`, backticks) stay in the muted marker colour. lezer gives both
list markers the same `ListMark` node, so one non-contextual `styleTags` override on that node
carries them out of the marker rule together. Note that a _contextual_ selector cannot do this: a
`"OrderedList/.../ListMark"` form does not override the parser's own rule for a node, only the
whole-node form does — worth knowing before trying to colour the two list markers differently,
which would need a `ViewPlugin` reading the syntax tree.

**Reserved system-prompt tags (2026-09-09, #2595).** The runtime wraps the system
prompt's four blocks in `<platform_instructions>`, `<platform_prompt>`, `<tools>` and
`<agent_instructions>`, and control-plane refuses (422) a platform prompt or any
string-valued agent tuning field that contains one of them. The editor itself stays neutral; the
two call sites that are validated compute the message with `findReservedPromptTag`
(`rework/utils/promptValidation.ts`, a mirror of the fred-sdk finder) and pass it through
the existing `error` prop, so the refusal is visible while typing and Save is disabled
until the tag is gone (`AgentFormBody` → `TuningFieldRenderer`, `PlatformPromptPage`).
The prompt library is not validated and shows nothing: its text is either inserted into
the user's message or copied into an agent field, where the check applies. Any other
XML/HTML tag is accepted, which is what the tag colouring above is for.

`PlatformPromptPage` (2026-09-09) edits in this editor too. The 0 / 20 000 counter the
`TextArea` atom used to draw is re-implemented beside the editor, with the hint on the
left; a draft over the cap is refused like a reserved tag. Its two panes now read left to
right in the order the model receives the blocks — the read-only platform instructions,
which carry the precedence rule, then the editable global prompt — and a backend 422 is
shown under the editor rather than only as a toast.

2026-10-08: the page is now **Platform prompts**, with `ButtonGroup variant="tabs"` in the
`PageHeader` (`?tab=creation-assistant` keeps the choice). Tab 1 is the content above, unchanged
(`PlatformSystemPromptPane`); tab 2 (`CreationAssistantPane`) holds the creation assistant's
settings: a small, label-less model `Select` (named by `ariaLabel`) at the top right of the
card, facing the title and description and wrapping under them when narrow. It offers
"Platform default model" first, then the universally served chat profiles of models with
platform `default_on` activation. An unavailable saved profile stays displayed as a disabled
current value. Capability enablement changes invalidate these settings so the list refreshes.
The following "Reasoning" control follows the selected model: a `2xs` radio `ButtonGroup`
(Off/Low/Medium/High, only the declared levels, named "Reasoning") when the option has two or more
`reasoning_efforts`, else a small `Switch` (on stores `medium`; disabled, with a tooltip and the
reason in its accessible name, when the option reports `supports_reasoning: false`). "Platform
default model" uses the pods' default profile's control when known; a model change normalises the
value (a level becomes on, on becomes the nearest offered level). When the model's control is
unknown (pods disagree on the default, or a saved profile no pod serves) the switch keeps the
stored level untouched until the user toggles it, as does a model that cannot reason; and a meta-prompt editor in `fillHeight` mode so it stays inside the card, with a
Default/Customised badge, a confirmed "Restore default" (text only, model and reasoning are kept), and a
non-blocking warning when `{language}` is missing. Save sends both; an untouched built-in text is
not saved as an override. When the built-in text was revised after the override, a second warning
(left-bordered `.warning` row) gives both dates and a text "View default" button that toggles the
built-in text read-only above the editor, styled like the platform instructions block.

### `CreationAssistantDialog` (agent form header)

**Location:** `src/rework/components/pages/TeamAgentsPage/AgentFormModal/CreationAssistantDialog/`
**Status:** `Functional` — not UX-reviewed

The single entry point is an **Assistant** button (`Button variant="tonal"`, new: M3 filled
tonal, same `container` / `on-container` tokens as `IconButton`'s tonal; `auto_awesome`, small) in
the `SettingsModal` header actions, before Cancel, in create and edit modes. It is hidden on the
template step: the assistant cannot pick a template from a description yet. It opens a
`Dialog` (new `compactTitle` prop: no padding under the title, no ad-hoc custom property) in two steps: a plain-words description (`TextArea`, 4000 characters, spinner while
drafting, friendly inline errors that keep the description), then a review where every proposal is
a selectable tile (not a checkbox, which cost width and indented the values), all selected by
default. A tile is a `button role="checkbox"` whose content starts at the left edge, with a status
icon top-right (`check_circle` filled `--primary` / `radio_button_unchecked` `--on-surface-retreat`);
selected: 1px `--primary` 70% border on `--surface-container`, `--on-surface` text; unselected:
transparent, `--on-surface-retreat` text; inset state-layer hover, 2px `--primary` focus ring,
`--radius-s`, `--spacing-xs` padding, `--spacing-2xs` between tiles. The review step's header carries a
`--primary` instruction pushed right of the title ("select the proposals to apply"); it takes the whole
dialog height in three full-height columns (stacked under 40rem): the proposed identity (name, role
and description, label over value); the drafted prompt in a read-only `PromptEditor` filling that
height (new `fillHeight` prop, 2.4 of 4.4 width shares; editor label visually hidden via
`hideLabel`; new `highlighted` prop gives it a `--primary` border while the prompt is ticked), the
editor itself staying free for text selection; then the recommended capabilities.
Each column is a `--surface-container-low` panel (`--radius-s`, clipped) with a fixed section header
over a scrolling body (`--spacing-xs` padding). The header is a full-width `button role="checkbox"`
on `--surface-container` (`--spacing-xs` `--spacing-s` padding, `--font-title-small`, top corners
following the panel) that selects or clears the whole section: tri-state icon right (`check_circle`,
`remove_circle` with `aria-checked="mixed"` when partly selected, `radio_button_unchecked`), inset
state-layer hover, 2px `--primary` focus ring. The column proposes no reasoning tile: reasoning
follows the conversation's model, not the agent. The hint shows when no capability is
recommended; the header is then a plain title. **Apply** is disabled when nothing is ticked and writes only ticked items
(capabilities replace the selection, document access through the resource pack). If a ticked item
would replace a value the user wrote (on create, template seeds count as empty; capabilities compare
what Apply would write, selection and document sources), a critical `ConfirmationDialog` lists
those fields first; it takes focus on Cancel and keeps Tab inside, Cancel returns to the review.
Escape closes only the topmost layer: the confirmation, else the dialog, never the form.
The description step's **Suggest** button shows the outlined `auto_awesome` icon
through Dialog's optional `confirmIcon`; the review **Apply** action keeps its text.

Its use shows on the admin `AnalyticsPage` Technical tab as a **Creation assistant** `KpiStatCard`:
the number of drafts as value, the tokens in the card's optional `caption`
(`--font-body-small`, retreat).

---

### `PromptCard` variants + `MarketplacePrompts` (PROMPT-06, #2317)

**Location:** `src/rework/components/shared/organisms/PromptCard/PromptCard.tsx`,
`src/rework/components/pages/marketplace/MarketplacePrompts/MarketplacePrompts.tsx`
**Status:** `Functional`

`PromptCard` gained a `variant` prop (`"team"` | `"marketplace"`). The former
hover-edit pencil is now an always-visible **more-menu** (`IconButtonMenu`,
`more_vert`), mirroring `AgentCard`:

- **team** variant (team library): Edit / Duplicate / Publish|Unpublish / Delete,
  and a bottom-right `storefront` "Published" chip (success-container tokens)
  when the prompt is on the marketplace. Publish, unpublish, and saving an edit
  to a published prompt each go through a confirmation dialog (the spec's
  warnings). Duplicate reuses a prompt-flavoured fork of `DuplicateAgentDialog`.
- **marketplace** variant: the header shows the **author team name** in place of
  the category (each team has its own categories); the more-menu is Import
  (+ Remove from marketplace for editors of the author team). Clicking the card
  opens the read-only view whose only action is copy-to-clipboard — which records
  a marketplace "use" toward the shared counter.

`MarketplacePrompts` ("Prompts de la communauté") reuses the `MarketplaceTeams`
header pattern (`h1` + `SearchInput`) and `FilterChips` (one chip per author
team). Reached from a nav item under the teams marketplace (`MarketplaceNavbar`,
`description` icon) at `/marketplace/prompts`. Import opens `ImportPromptDialog`,
a thin wrapper over the shared `CopyToTeamsDialog` organism: a multi-select of
the personal space + every editable team, with an `xs` `SearchInput` filter.
The agent card's **Copy to…** uses the same organism (`CopyAgentDialog`) with
per-team status: a team without the agent template is disabled with its reason;
a team missing capabilities shows a `warning`-colored icon + label whose tooltip
lists them, and a `warning-container` paragraph explains the consequence above
the list. An info icon in the Dialog's `titleAddon` slot opens a label/value
tooltip describing what a copy carries.

#### Open UX issues

- **Loading state** — no skeleton shown while `isLoadingSelection` is true; button goes disabled
  but the grid stays visible with stale content. Consider a spinner overlay on the grid during load.
- **Dropped scope badge** — personal vs. team origin is no longer visually distinguished per card
  (see above). Revisit if that turns out to matter in practice.

---

### `MenuPopover` / `MenuPopoverItem`

**Location:** `src/rework/components/shared/molecules/MenuPopover/`
**Status:** `Functional` (CHAT-12, 2026-06-19)

Shared menu-popover grammar — a single component parameterised by its items, so every
contextual menu is born consistent. `MenuPopover` owns the visual surface (shadow, border,
radius, padding) plus an optional header and groups of rows separated by thin dividers;
it does **not** position itself (consumers place it). `MenuPopoverItem` is one homogeneous
row: leading icon + label + optional inline muted value + optional badge + optional trailing
affordance (e.g. `chevron_right` for sub-rows, `add` for actions), with a `danger` variant.
Opt-in `dense` (2026-10-09, used by the composer model chip only) tightens the surface
padding, the rows' side padding (vertical stays `--spacing-xs`) and dividers; every other
menu keeps the default rhythm. Opt-in `quietUnselected` (same chip only): unselected labels in
`--on-surface-retreat`, the selected and the hovered row's label in `--on-surface`
(the accent state layer and check stay).
Sub-menu rows are rows with a chevron whose anchored panel is rendered by the parent as a
sibling. Uses the profile-menu token set (`--surface-container-*`, `--on-surface*`,
`--outline-variant`, `--radius-*`). Current instances: `UserProfile`, `SearchConfig`.

- **M3 alignment (2026-08-03)** — container corner moved from `--radius-m` to `--radius-s`
  (the M3 menu/text-field/chip radius), and a picked row now carries the dedicated
  `--state-on-surface-selected` state layer instead of reusing the transient
  `--state-on-surface-hover`, so a selected option reads as chosen at rest. Token-only, no
  content or row removed. Follow-up: the container border was dropped (the `--shadow-m`
  elevation alone separates it from the background) and the group dividers now use
  `--outline-muted` (neutral borders must use an `outline-*` token, never `on-surface`)
  and bleed full width (negative horizontal margins cancel the popover padding).

- **Composer sub-menu container** — the composer's anchored sub-menus reused `MenuPopover`
  as their container, each consumer keeping only a positioning anchor and a `pickerSurface`
  className for internal scroll. Both consumers (document scope, then the prompt library)
  have since moved into side panels, so the composer no longer anchors any sub-menu and the
  `pickerSurface` surface was deleted 2026-09-04.

- **Pickers stop below the session top bar** — `usePickerMenuMaxHeight` clamped the
  upward-growing pickers against a boundary element so an expanded tree could not slide
  under the session top bar. Both of its consumers have since moved into side panels
  (document scope, then the prompt library), so the hook and the
  `data-picker-top-boundary` marker were deleted 2026-09-04.

---

### `SearchConfig`

**Location:** `src/rework/components/shared/molecules/SearchConfig/SearchConfig.tsx`
**Status:** `Functional`

Conversation composer options menu opened from the `+` action in `ManagedChatPage`. As of
CHAT-12 it is an instance of `MenuPopover`: the former boxed "Attach files" button is now a
plain `Joindre des fichiers` row, and Document / Search / Scope are homogeneous rows with the
current value shown inline in muted text plus a chevron that opens an anchored sub-menu.
Uppercase section labels are gone (sentence case: "Recherche", "Portée"). SearchConfig now
only owns its box width and the anchored sub-menus; the surface and row grammar come from the
shared molecule.

Reasoning is not a tune-menu row: since 2026-08-12 it lives in the composer's
right-edge model control, `ReasoningChip` (see "Composer model and reasoning
control" below).

#### Open UX issues

- ~~**Boolean-row affordance (REASON-01)**~~ — resolved 2026-08-12 by removal: the
  reasoning row left the tune menu for the right-edge on/off picker chip, so the menu
  carries no boolean row anymore.
- **Desktop anchor space** — sub-menus open to the right of the row. Validate the behaviour
  close to the right edge on narrower laptop widths and decide whether a left-flip is worth adding later.
- **Prompts row (PROMPT-05)** — the harmonized menu is shaped to accept a `Prompts` sub-row
  (active count + chevron). Wiring is deferred: PROMPT-05 is blocked on PROMPT-03 and its
  multi-prompt session backend is not built yet.

---

### `ContentPolicyNotice`

Managed chat renders a single inline alert for a blocked request, interrupted
response, or structured refusal. The alert shows the confirmed origin or the
inputs that may have contributed to the decision, followed by the reported
categories. It resolves readable document titles when the alert is visible. A separate
technical alert handles ordinary turn failures. The composer remains available.

A confirmed Thales data protection rejection adds the received reason to the
alert. It labels any available document names as context for the blocked model
call and states that the exact source remains unknown. When the platform chat
model returns supported guidance, the same alert adds a localized next step.

### `AgentTodoPanel`

**Location:** `src/rework/components/shared/molecules/AgentTodoPanel/AgentTodoPanel.tsx`
**Status:** `Functional`

Conversation-level projection of the latest valid Deep Agent `write_todos` snapshot. The panel is
mounted by `ManagedChatPage` between the scrollable conversation and the composer, aligned to the
composer's 720px content lane, so the current plan stays visible while messages scroll. The panel
has a complete rounded border and a small gap above the composer, like the pending-message list.
Hovering `Tasks` highlights only that header.

The compact header shows `Tasks` plus the number of pending or in-progress items. Expanded content
keeps all three states visible: pending uses an open circle, in-progress uses the primary-colour
sync indicator, and completed uses a success check with muted struck text. The disclosure defaults
open while work remains; an explicit choice is stored as one boolean per `session_id`. When no work
remains, the panel disappears regardless of that preference. Todo text itself is never copied into
browser storage: live and reloaded content both come from runtime-owned `session_history`.

If the same exchange contains its final answer without an error or failed tool result while the last
snapshot still marks the active item `in_progress`, the panel presents that item as completed. This
does not depend on array position because the streaming reducer may reserve the final frame's slot
before later tool events. Failed turns retain the unfinished status. If no pending item remains after
successful settlement, the entire panel is removed instead of showing a redundant completed-state
summary.

The visible panel sits outside the conversation log, so a persistent visually hidden `role=status`
region announces task contents, accessible statuses, remaining-count changes, and final completion.

Only strict, supported snapshots leave the generic reasoning trace. A valid `write_todos` call and
its non-failed matching result are represented here instead; malformed or explicitly failed calls
stay in `ThoughtTrace` so a runtime, dependency, or execution failure remains diagnosable. A failed
update also leaves the last successful snapshot in the panel. An explicit empty snapshot removes
the panel. The panel does not read, write, or synchronize a workspace `TODO.md` file.

#### Open UX issues

_(none)_

---

### `ThoughtTrace`

**Location:** `src/rework/components/shared/molecules/ThoughtTrace/ThoughtTrace.tsx`
**Spec:** [`CHAT-COMPONENT-SPECS.md §1`](../design/CHAT-COMPONENT-SPECS.md)
**Status:** `Functional`

The chat shows compact activity lines between assistant progress messages and
before the final answer. The current line starts with Thinking, shows the
most recently started tool that is still running, and switches to Awaiting confirmation for an approval pause. A
progress message or the end of the turn closes the activity. A confirmed progress
message stays below the activity it closes, even if some results arrive later. Once its calls
settle, it displays a concise tool summary in the same colour as the
**Work steps** title (`--on-secondary-container`).
Thinking and each newly started tool's name appear letter by letter,
then each pass briefly lowers letter opacity to 85% as an apricot reflection
leads into the chat gradient's cyan, indigo, peach and rose stops. Each accent
mixes into the normal text colour at a maximum of 35%, and the wave repeats
every 2.2 seconds.
The wave crosses the action icon just before the first letter. Opening the
activity shows the same wave on each running call, staggered from the header
to the call. Retries keep the current activity label and join
the same animation phase. The header shows one label, even when calls overlap.
Each active row in the expanded list keeps its own wave. An open activity keeps its wave between tool calls
until visible reply prose arrives. Parallel calls and late results keep their
activity animated until every call has settled, even across a progress-message
boundary. As soon as prose follows the last result, the header shows the same
static, past-tense summary as in history. Individual completed tool rows
become static immediately. Reduced motion displays the full label immediately.

With no outstanding call, a 1.5 second pause in provisional prose shows
Thinking below the paragraph. Standalone Thinking starts at the message
margin with no space reserved for a chevron. A live `preparing_content` status switches
that line to a pencil and a format label such as Preparing PowerPoint content.
When there are no calls to expand, the pencil starts at the message margin.
With visible prose, only the line below it shows preparation. Without a
paragraph, the current activity header announces preparation and the open
list repeats it after the last call. This row has no click target or focus
stop. The real call replaces it when execution starts. An absent or unknown
format falls back to Preparing content. Work steps, activity headers
and expanded tool names use the large label token. Both waiting states use
the existing wave. Neither adds a
tool, a history entry or a duration. Text, an actual call, a confirmation
request or the end of the stream clears the temporary indication.

Each activity section starts collapsed. Its disclosure keeps its state while
the section streams, pauses or finishes. Explicit skill pins at the start of
the turn are visible within the work steps. A search result can open its matching activity.

During a running or paused turn, the current activity shows the beginning of
its latest readable reasoning below the calls, even when expanded or following
a progress message. The preview keeps up to three lines stable. A single gradient
sweeps across the text while that block streams, using the tool palette and period.
It remains static for confirmations, saved replies, reduced motion and forced colors.
It retains the prior block until a new one has content. Selecting it opens the
activity's reasoning panel and hides the matching preview. Closing the panel
restores the preview for a live activity or a completed reasoning-only reply.

The preview alone opens reasoning during an exchange, even when a progress
message or a clarification has closed an earlier activity. Once the exchange
ends, **View reasoning** appears above the calls in expanded activities with
recorded reasoning. Each call's icon and label align with the active tool's
icon and label. The completed title summarizes successful calls, with compact
combinations for retrieval and file creation. Failed or cancelled attempts
remain visible in the list.

The document reading row shows the file name next to the localized action. The
detail drawer shows it under Request. Both can use the conversation's attachment
inventory in chat and recorded sources or document search and tree results in
chat and replay. For a successful corpus read with no recorded file name, the
owner's chat can resolve it via the document metadata API. Unresolved references
use the generic action in the row.

For a document read in parts, the tool action and a short reading label share
the first line in chat and replay. The file name appears below when available.
A passage is marked as already read when an earlier completed call in the same
turn returned the same text at the same position in that file. The generic
reading label covers calls launched in parallel and replay windows that lack
enough history to distinguish the step. A complete single read uses the usual
row.

Managed chat displays each recorded call in chronological order, including
repeated calls. The flat `TraceEntryRow` shows an action-specific outline icon,
localized tool name, outcome text and available result metadata.
Selecting a call opens its details, including execution time when available.
`toolStatusKey()` is shared with
the reasoning panel and tool details, including pending confirmation,
cancellation, interrupted and unavailable historical calls. An outstanding
call remains running while its turn can still receive a result. The replay
keeps its existing numbered timeline and status markers.

#### Resolved

- **Reasoning rows still repeated a rephrased preamble (2026-09-14, #2666)** — the fix below
  only trimmed sentences identical character for character to the _previous_ block. Models
  rarely restate verbatim ("L'utilisateur demande…" → "L'utilisateur a demandé…"), so on six
  local multi-round conversations almost no row was trimmed. `traceRows()` now splits each
  block into lines and whole sentences and drops the leading run already said in _any_ earlier
  block of the turn, matched by word overlap (Jaccard ≥ 0.8, case- and accent-insensitive;
  0.75 confused sentences differing by one noun). Numbers and negation must match exactly —
  "3 pages left" / "no results" share nearly all their words with what they contradict — and
  soft-wrapped lines rejoin their paragraph first. A block with nothing new renders
  `rework.chatTrace.restatedReasoning` instead of its text, unless it is still streaming.

  The lead is not cut at the first unmatched sentence: agents re-listing the user's
  instructions retouch one item or reword the intro, which shielded the verbatim rest. The
  lead may carry near repeats (a list item ≥ 60% said, prose with every word said) and an
  intro (":") that resembles an earlier sentence and opens a list, as long as ≥ 40% of its
  characters are real repeats — below that it is a recap in new words, kept. It never ends on
  an intro, and never opens the row mid-list.

  Overlap alone hides a fact in a long sentence: past eight meaningful words, one swapped word
  ("production" → "staging") stays ≥ 0.8. So a sentence carrying a word the turn has never used
  is new, and a list item carrying one only drops to a near repeat. Function words (an explicit
  French/English list, not a length rule, so "EU" or "dev" still count) are ignored, and words
  match on their first five letters ("résume" / "résumant"). An intro is exempt from that rule
  unless it is ≥ 0.8 alike an earlier one ("staging deploy:" → "production deploy:"): the
  rephrased intros of the local sessions share 55–70% of their words and bring words of their
  own. Replayed on the 75 local blocks, the trim is unchanged. Headings and code blocks are
  their own blocks (a line never wraps into them), code is compared like a sentence, and a row
  whose only new part is code previews its first line.

- **Consecutive reasoning rows read as the same row twice (2026-09-04, #2565)** — closes the
  "reasoning preview length" open issue above. Reasoning models restate the task from scratch
  at every round: in session `fausse-situation-thales-espagne`, two model-native blocks of one
  turn shared **533 identical leading characters** and differed only after them. The 2-line
  clamp showed roughly the first 150 — i.e. exactly the repeated part — so two genuinely
  distinct blocks (distinct `thought_id`, rank and `duration_ms`) rendered as visual
  duplicates. Dropping the phase label had removed the last thing telling them apart.

  Two changes, both needed. `traceRows()` trims each reasoning row of the leading run of
  **complete sentences** the previous row already carried (`stripRepeatedPreamble`), compared
  against that row's _full_ text, so the rows tile the whole reasoning with nothing lost
  between them. Whole sentences only: blocks that merely open on the same few words share no
  sentence and are left alone — a character-level trim rendered `demandé un document nommé…`
  on this very session. And the clamp went from 2 lines to 3: with the repeat removed, the
  lines that survive are the block's own content, so the budget buys reasoning instead of a
  preamble. The full markdown still lives in `TraceDetailDrawer`.

  Not a duplicate-row bug: nothing in the data was duplicated, and `groupTraceEntries` still
  has no thought-level dedup to match its `call_id` one. If true duplicates ever appear, the
  tell is a React duplicate-key warning on `thought:<id>` — the keys collide, the texts here
  did not.

- **Reasoning and tools shown in an order that never happened (2026-09-04, #2565)** — the
  two-lane split below put every reasoning entry above every tool step, so a turn that
  reasoned, called a tool, reasoned again and called another was displayed as all the
  thinking then all the doing. `splitTraceEntries()` is replaced by `traceRows()`, which
  returns one chronological list (entries already arrive in rank order, and a thought keeps
  the rank of its `thought_start`) with each row tagged `reasoning` or `step`. `ThoughtTrace`
  renders that single list, choosing `ReasoningRow` or `TraceEntryRow` per row.

  Ordering alone was not enough: the runtime kept one model-native reasoning block open for
  the whole turn, so every round's thinking collapsed into one entry ranked before the first
  tool. It now closes that block at each tool round — see `RUNTIME-EXECUTION-CONTRACT.md`
  §8.72. Turns stored before that date keep their single block and their old rendering.

  `traceSummary()` deliberately classifies entries itself rather than calling `traceRows()`: the
  header needs lanes and durations, never display text, and it runs on every streamed delta —
  flattening markdown and diffing preambles there would put that cost on the per-token path for
  nothing. `ThoughtTrace` memoizes its own fold on `messages` for the same reason, and computes
  `traceRows()` only when the trace is expanded: `toThreadMessages` rebuilds every exchange's
  `traceMessages` array on each SSE frame, so an ungated memo re-flattened the markdown of the
  WHOLE conversation's collapsed history on every token (measured at ~0.036 ms per KB of
  reasoning text, so ~3.5 ms per frame on a long conversation — main-thread time competing with
  React's own render). A collapsed active turn scans backward for its latest
  readable reasoning. Semantic segmentation is deferred until the expanded
  trace or a code-only preview needs it. Expanded turns benefit from a `WeakMap` cache of the flattened
  preview text keyed on the message object. `upsertOne` rebuilds a streaming block
  on each delta, so settled blocks continue to use their cached text.

  Three consequences worth knowing. The grouping card behind the tool rows is gone: rows of
  both kinds now sit directly in `.body` as one flat timeline, so the rail's end trimming
  moved there too — each row publishes where its own marker sits via `--trace-marker-y`
  (50% for a one-line tool row, the first text line for a reasoning row) rather than each
  component hardcoding it. `traceSummary()` now sums the reasoning blocks instead of taking
  the longest, since they no longer overlap. And `TraceEntryRow` no longer receives thought
  entries at all, so its per-phase pill branch was dead code and was removed — the badge
  survives only in `TraceDetailDrawer`.

  A grouping background behind _consecutive_ tool rows may come back; it was deliberately
  left out here rather than guessed at.

- **Reasoning rendered as a tool step (2026-07-30, #2172 — lane split superseded 2026-09-04)** — the trace was one flat list of
  look-alike rows, so the model-native reasoning block sat as row #1 of the tool pile and
  pulsed there for the whole turn (it is opened at the first reasoning token and closed only
  at the first answer delta, so it holds the lowest rank throughout — it read as a tool stuck
  in "running"). Reasoning stopped being a tool row: it gained its own renderer, with no step
  number and no status dot. That much still holds. The two-lane split it originally shipped
  with does not — see the 2026-09-04 entry above. Both kinds of row remain chrome-free (no
  card border, no fill, no chips), threaded by a single 1px timeline rail so the turn reads
  as a process unfolding.

- **Misleading summary line (2026-07-30, #2172)** — the header read "Thought for 856ms" (the
  sum of _tool_ latencies) directly above a reasoning row reading 16.4s. `traceSummary()`
  replaces `thoughtSummaryLabel()` and returns structured data — reasoning wall-clock, tool
  count, tool latency, running flag — which the component formats through i18n as e.g.
  "Reasoning 16.4s · 4 tools". The wall-clock was the max of the blocks, not their sum,
  because one model-native block bracketed the tool calls; since 2026-09-04 the blocks are
  disjoint and it is their sum.

- **Collapse behaviour (2026-07-30, #2172).** The trace used to open as soon as the
  turn started and persist the last disclosure choice. The current trace starts
  collapsed and keeps each disclosure choice local to its turn.

- **Chevron legibility (2026-07-30)** — the `›` character is replaced by the `Icon` atom
  (`expand_more` / `expand_less`).

- **Timeline guideline alignment (2026-07-30)** - all status dots sit on the same
  vertical line at `.body`'s `--trace-rail-x`. The replay reserves the step-number
  column for administrative replay. Managed chat uses flat action rows.

- **i18n (2026-07-30)** — the trace surface was hardcoded English inside a translated app.
  Its static strings now live under `rework.chatTrace.*` (en + fr). The `phase.*` keys were
  removed on 2026-09-04 with the label they fed. Tool labels themselves stay English — they
  are generated by `humanizeToolName()` from backend tool names (see #1774).

- **Label chip style — partially (2026-06-18)** — thought rows use subtle per-phase tinted
  pills rather than the flat uppercase label; reasoning detail opens in the overlay drawer
  with markdown rendering instead of raw JSON. Since 2026-09-04 the pill survives only in
  `TraceDetailDrawer`: a reasoning row shows the reasoning itself, not a name for the kind
  of reasoning it is.

- **Repeated content-free "Done" rows (2026-07-22)** — every tool call previously produced
  two trace rows: a "Tool use" phase thought (title "Calling `<tool>`", secondary text always
  the hardcoded literal "Done"/"Error") and the paired `tool_call`/`tool_result` combo row.
  The thought row is now filtered out entirely (`traceUtils.groupTraceEntries()`) — it was
  pure bookkeeping duplication, not agent reasoning. The combo row alone now carries the
  humanized tool label, the status dot, and (new) the real execution latency. See
  `RUNTIME-EXECUTION-CONTRACT.md` §8.21.

---

### `ReasoningRow`

**Location:** `src/rework/components/shared/molecules/ThoughtTrace/ReasoningRow/ReasoningRow.tsx`
**Status:** `Functional`

One reasoning entry, sequenced in the trace where it happened, with a 3-line
clamp of the block's text and the duration trailing right. The managed chat
uses an inset, text-only row. The replay shows a reasoning marker on the
timeline rail. Clicking opens `TraceDetailDrawer` for the rendered markdown.

Chronological rows receive their preview text from `traceRows()`, with
repeated leading sentences trimmed. The active preview uses the latest
readable block from the same trace entries.
Previews are clamped to the first three lines, including the latest readable
block of an active turn. A bounded text prefix avoids moving the displayed
text as new tokens arrive. The complete block stays available in the drawer.

Deliberately not a `TraceEntryRow`: reasoning is not a tool step, so it gets no step number
and no status dot. Successive rounds of weight-trimming, each from developer review:

- **No card chrome** — the first version had a bordered, filled card. Removed: the trace is
  secondary UI and must stay lighter than the answer next to it.
- **No phase label (2026-09-04)** — the phase first shrank from a tinted `phaseBadge` chip to
  plain small-caps text, then went entirely. It named the kind of reasoning where the row can
  simply show the reasoning; with the model-native title already dropped, a header carrying
  only a category label was pure weight. The chip survives in `TraceDetailDrawer`, where it
  is the header and has room to mean something.
- **One label, not three** — a model-native block used to show a phase chip, the backend title
  ("Model reasoning") and a "Model" chip. The title and chip are dropped for
  `source="model_native"`; authored titles are kept, since an author wrote them.

The row is named by its own text (title, preview, conclusion) rather than a fixed "Open the
full reasoning" label — a turn holds one row per ReAct round, so a static label would announce
them all identically and the reasoning would never reach assistive tech. The generic label
remains only for an empty reasoning block in replay. In managed chat the
live preview holds the last readable block until some new text arrives. The name is capped near the three
clamped lines the row actually shows: the thread is an `aria-live` region, so an unbounded name
would have a screen reader read a whole reasoning block aloud, re-announced on every delta.

The first line of reasoning text defines the rail anchor. `ThoughtTrace` sets
`--trace-rail-x` on `.body` and shares `--trace-line-h` with the activity preview. Each row publishes
`--trace-marker-y` to trim the rail at the ends of the sequence.

---

### `TraceEntryRow`

**Location:** `src/rework/components/shared/molecules/ThoughtTrace/TraceEntryRow/TraceEntryRow.tsx`
**Spec:** [`CHAT-COMPONENT-SPECS.md §2`](../design/CHAT-COMPONENT-SPECS.md)
**Status:** `Functional`

#### Open UX issues

- **Long tool labels** — humanized labels can be long ("Getting tabular documents schemas").
  They ellipsis-truncate before the discriminator chip; validate the truncation point at
  narrow widths.

#### Resolved

- **Agent question label** - The `ask_user` trace row uses a localized description of the request
  for information instead of showing the tool name.

- **Tool step showed "running" before the HITL confirmation was even answered, and one
  confirmation was asked per document instead of once for the whole folder (2026-08-03)** —
  a HITL-gated tool call (`document_access`'s `summarize_document` in particular) rendered its
  trace row as `running…` (pending status, same as any in-flight call) the instant the model
  proposed it, well before the user had answered the "Confirm tool execution" prompt: the
  backend streams the `ToolCallRuntimeEvent` when the model node commits, a separate and
  earlier graph step than the HITL gate that pauses for approval, and the two are otherwise
  indistinguishable to `statusForEntry()` (no result yet either way). Separately, asking to
  summarize N documents meant N sequential confirmation prompts — pure friction, since
  cancelling any one already skipped the whole batch (#2177).
  `TraceStatus` gains `awaiting_confirmation`; `HumanInputRequest.pending_calls` (a real typed
  field now, replacing an interim `metadata.tool_call_id` — see `RUNTIME-EXECUTION-CONTRACT.md`
  §8.36) carries every gated call's id in ONE combined prompt, so `statusForEntry`/`traceSummary`
  take a `pendingToolCallIds: string[]` and every row in a batch reads "awaiting confirmation…"
  (same amber pulse as `pending`) simultaneously, not just the first. The trace header follows
  suit via `TraceSummary.awaitingConfirmation`.

- **Refused tools retain their status after reload (2026-09-28)** — the thread view
  reconstructs cancellation from each saved HITL request/response pair and its
  pending call IDs, including successive refusals in one exchange. Existing tool
  results take precedence. Rejected calls no longer revert to "running" or keep
  the trace header thinking after completion.

- **Step numbers + curated discriminator (2026-07-30, #2172)** — two calls to the same tool
  rendered as byte-identical rows ("READING QUERY" ×2), because the redaction rule from
  #1774/CHAT-13 shows neither the raw tool name nor the arguments. Replay steps carry a permanent 1-based step number. Managed chat identifies
  each call through its label, result metadata and outcome. When the
  result matches a recognised curated shape, a volume discriminator chip: `12 rows`
  (`SqlQueryResult`) or `5 sources` (`RagSearchResult`), from `traceUtils.toolDiscriminator()`.
  Only volume metadata is exposed — raw arguments and raw result content stay redacted.
  Failed and unrecognised results get no chip; the call's status communicates the failure.

- **Row layout (2026-07-30)** — the two-row grid is replaced by a single flex line
  `[n] ● label · discriminator … latency`, with latency trailing right. The second grid row
  (which started at column 4 and skipped the dot/index columns) is gone, and with it the
  primary-text-truncation question for thought entries: reasoning text lives in
  `ReasoningRow`, not in this row.

- **Per-phase colour coding (2026-06-18, RUNTIME-05 follow-up; removed here 2026-09-04)** —
  thought rows rendered the phase as a subtle tinted pill (`.phaseBadge[data-phase=...]`):
  planning→tertiary, tool_use→secondary, observation→primary, reflection→warning,
  synthesis→success. The branch is gone from this row: since the trace became one
  chronological list, thought entries are routed to `ReasoningRow` and never reach here, so
  the pill was unreachable code. It lives on in `TraceDetailDrawer`, which still owns
  `phaseBadge.module.css`. Clicking a row opens the shared page-level detail drawer (state
  lifted via `traceDrawerContext`).

---

### `TraceDetailDrawer`

**Location:** `src/rework/components/shared/molecules/ThoughtTrace/TraceDetailDrawer/TraceDetailDrawer.tsx`
**Spec:** [`CHAT-COMPONENT-SPECS.md §3`](../design/CHAT-COMPONENT-SPECS.md)
**Status:** `Functional`

#### Open UX issues

- **Per-call source curation** — the RAG tool view reads `hits` straight out of the tool's
  raw `content` JSON (the same list the LLM sees), not the narrower, curated
  `ToolResultRuntimeEvent.sources` (built via `select_citable_sources()`, which drops
  dataset-pointer chunks and low-relevance hits). Wiring per-call `sources` through
  `ToolResultPart` would need a new additive field end-to-end (backend schema + persistence

  - SSE consumption) — a reasonable fast-follow, not required for the current fix since
    `content` already carries enough to render useful citations.

#### Resolved

- **Single page-level instance (2026-06-18)** — the panel state is lifted to `ManagedChatPage`
  via `traceDrawerContext` and rendered once (instead of one drawer per trace row). It keeps the
  default `overlay` layout — `push` was trialled but `overlay` was preferred for this panel.

- **Markdown reasoning view (2026-06-18)** — reasoning / note entries (thought, plan,
  observation, system_note, error) now render their text through `MarkdownRenderer` on a raised
  `--surface-container-high` card, with a header showing the phase badge, a `Model` chip for
  `source="model_native"`, duration, and a conclusion footer — replacing the raw JSON view.
  Structural steps that carry no reasoning text (e.g. auto-synthesised `tool_use` thoughts)
  render header + conclusion only — no "no reasoning text" placeholder.

- **Close affordance** — `InlineDrawer` already uses the `Icon`-atom close button.

- **Readable tool details (2026-12-11)** - status and duration stay in the
  header. The drawer reads request keys and structured response values from
  the recorded payload. It uses the shared monospace font for top-level scalar
  fields and shows the first line of text values. Dedicated previews and
  useful result fields are visible on open. Wider sets of fields reveal more
  entries in batches.
  The request heading reads `Requête` in French. Empty and unfinished calls
  carry a localized explanation. Failures show an approved diagnostic when
  available. The chat and trace replay use the same renderer.
  The advanced chat tutorial points to these details.

- **Document, PostgreSQL and PowerPoint results (2026-12-11)** - document reads
  show the recorded character range, the total length and any continuation
  position. Extractions show a short preview, the reported counts and any
  processing limitation. PostgreSQL shows catalog entries with their estimated
  row counts and column types, and previews query results in the returned column
  order. The result states when PostgreSQL truncated or omitted data.
  PowerPoint shows the requested work and the delivered file and PDF availability.
  The slide list uses the deck preview's build notes. It shows up to ten slides
  initially, with a button for any remaining slides. Saved tool details show the
  list when the reply's preview identifies a single delivery with a matching
  filename and slide count in the same exchange.

- **Native web research view (2026-10-06)** — `web_search` and `fetch_url`
  get their own label, show the query or public URL on the row with
  an `N sources` chip, and open `WebResearchToolDetail`: each page as an external
  http(s)-only link with host, snippet, collapsible extracted text and localized per-page
  or tool error codes. Query and URL are the step's user-facing subject, so they are the
  one argument exception to the redacted row. Each successful call also emits
  `LinkPart(kind="citation")` parts. Directly below the final answer, a collapsed Sources
  list shows up to five overlapping favicons from distinct domains and a Sources label.
  Document source cards follow this list, then any generated files or other outputs.
  For more than five sources, an overflow indicator shows the count beyond five.
  The list expands to plain http(s) links with page titles, domains and favicons.
  Other link kinds use authenticated `ArtifactLinkChip` downloads.

- **Curated tool-result views for SQL and RAG (2026-07-22)** — tool call/result entries no
  longer always render the blanket-redacted `{action, status, latency}` JSON (from
  #1774/CHAT-13). Two common, specifically useful content shapes are now recognized and
  rendered richly: a tabular/SQL result (`{sql_query, rows, error}`) shows the executed SQL
  plus a row-count and preview; a RAG/vector-search result (`{query, hits}`) shows the
  search query plus retrieved sources via the existing `SourcesPanel` molecule.
  See `RUNTIME-EXECUTION-CONTRACT.md` §8.21 for the wire contract.

- **Responsive tabular inspection (2026-11-12)** - SQL details show the query first and
  a JSON response preview with the existing syntax colors, initially limited to ten rows
  with all returned columns and complete column names; long cells are shortened. One compact localized sentence identifies
  preview limits and complete-copy behavior; copy actions retain the complete
  recorded SQL and response. SQL is shown in full with its existing formatting and
  syntax colors, without a character limit or long-query preview notice. The drawer
  retains the status and duration badges. Full-context model token counters are
  not displayed as individual tool consumption, and the former model-usage
  explanation paragraph is omitted. No token count is estimated or replaced by
  zero when the tool API reports none. Model billing and conversation context
  totals are unchanged. A small localized action below the JSON reveals the next ten
  recorded rows (or the actual remainder) and disappears when exhausted. This does
  not re-run SQL or fetch additional database rows. Expansion resets on changing
  calls or reopening; unrelated streaming retains it and reuses the preview.
  Dedicated model-call attribution extraction, transport and persistence for the
  abandoned tool-token feature are removed; old history remains readable.

- **Tool-owned SQL result notices (2026-11-13)** - SQL details preserve the tool's
  English result message after row data, including truncation that returns zero
  rows. Historical empty results without a message retain their localized empty
  success text. Result limits are specified in
  [the tabular query output contract](../ops/migrations/3537-bound-read-query-output.md).

- **Tabular MCP result compatibility (2026-10-29)** - discovery and schema panels
  accept both historical arrays and the MCP `{result: [...]}` envelope. The same
  payload validation and hiding of internal document IDs and SQL aliases apply.

- **Curated document tool views (updated 2026-10-12)** - `summarize_document`
  renders its summary through `MarkdownRenderer`. `list_document_tree` shows nested,
  collapsible folders and compact file rows, using the shared monospace font for
  folder and document names. Hovering or keyboard-focusing a file
  reveals its metadata through the shared Tooltip, without an information icon,
  inline dates or expanded document blocks. The panel shows title, stored arrival,
  MIME type, language, page/row counts, labels and source where available; creation,
  modification and format are omitted from this view. Arrival labels use the configured
  `siteDisplayName`. Internal ids remain hidden. Counts refer to unique displayed
  documents; the latest known displayed arrival is identified inside its tooltip.
  A truncated result has only a discreet localized Truncated footer. Historical
  upload dates keep their original meaning and missing dates remain unknown.


- **First-turn session handoff (2026-10-12)** - first submission owns its newly
  created session while asynchronous router binding commits. Navigation, a new
  conversation or unmount revokes pending submission ownership before it can affect
  another conversation. See the [session contract](../design/CONTROL-PLANE-PRODUCT-CONTRACT.md#35-session-identity-metadata-and-observability) for saved-session
  availability and deletion.

- **A streamed answer survives in-app navigation (2026-11-02)** - leaving a
  conversation (another session, another agent, another page) detaches its running
  turn instead of aborting it, because the runtime cancels a turn whose stream
  closes. Returning while it runs re-attaches it live, Stop included; once it ends
  its full thread lands in the session-history cache. Reload or tab close still
  loses the turn.
  Deleting a conversation (single or bulk) cancels its turn and drops its cached
  thread first, so a finishing turn cannot write history back after the erasure.
  While any turn of a conversation streams, its `ChatListItem` shows small
  `--primary` `ThinkingDots` (`size="small"`) in a trailing status slot, with a
  visually hidden "Answer in progress" status. A live-agent conversation waiting
  for human input or an execution decision shows a compact "Awaiting reply" /
  "Réponse attendue" chip below metadata. Its info-container background and
  on-info-container label remain readable in narrow rows without adding a control
  inside the conversation link. The chip stays after opening until the next turn
  or deletion; read-only deleted-agent rows do not solicit a reply.
  A normally completed background answer shows a plain info-blue unread dot with
  no shadow and a bold title until opening. Errors, cancellation and premature
  EOF do not imply a ready answer. Completed answers and pending questions still
  raise the existing localized info toast with the cached title when available
  and an "Open" action from `useBackgroundTurnNotifications` in `App`,
  on every page including those without the chat list.
  Waiting and unread indicators survive refresh in the same tab through a
  best-effort `sessionStorage` mirror, bounded to 100 ids per indicator. Restoring
  does not emit toasts or resume live turns/queues. The existing history load
  reconciles pending input; opening clears unread, a new turn clears waiting,
  and Stop/deletion clears both. Storage failure falls back to memory. Other
  tabs/devices remain independent; no extra history requests are added.
  Mechanism: `core/hooks/backgroundTurns.ts`.

- **SQL and row preview formatting (2026-07-22)** — manual UI
  testing found the Monaco JSON pane (forced `vs-dark`, editor chrome, imposed fixed
  heights — the theme open issue above) heavy for what's often a 3-line payload, and each
  view had its own scattered copy button. `MonacoPane` is no longer used anywhere in this
  drawer (nor anywhere else in the frontend — the atom, `@monaco-editor/react`, and
  `monaco-editor` were removed from the codebase entirely).
  SQL queries and recorded row previews have their own copy controls. Sources are
  browsed via `SourcesPanel`. The lightweight `CodeBlock` provides syntax
  highlighting for SQL and its recorded row preview. The drawer body scrolls
  naturally.

---

### `MessageBubble`

**Location:** `src/rework/components/shared/atoms/MessageBubble/MessageBubble.tsx`
**Status:** `Functional`

#### Open UX issues

- **Assistant variant padding** — currently `padding: 0` (no bubble chrome). Confirm with designer
  whether the `assistant` role needs any left padding or border-left accent to visually distinguish it from
  plain prose text in the page.

#### Resolved

- **Soft elevation (2026-10-10)** — the user bubble takes the new `--shadow-xs` token (`0 1px 2px`, black 8% light / 32% dark), shared with the HITL answer bubble so both read as the person's own turns.

---

### `UserMessage`

**Location:** `src/rework/components/shared/molecules/UserMessage/UserMessage.tsx`
**Status:** `Functional`

#### Open UX issues

- **Timestamp** — `UserMessage` accepts no timestamp yet. Decide whether to show relative time
  (e.g. "2 min ago") or ISO time on hover, and from which source (optimistic client time vs.
  `ChatMessage.timestamp`).

#### Resolved

_(none yet)_

---

### `AssistantMessage`

**Location:** `src/rework/components/shared/molecules/AssistantMessage/AssistantMessage.tsx`
**Status:** `Functional`

Before any reply text arrives, the turn's [activity line](#thoughttrace) shows
the current status. The message bubble appears as the text starts streaming.

#### Resolved

- **Markdown** — Phase CHAT-02: `AssistantMessage` now renders via `MarkdownRenderer` (2026-05-04).

- **Inline streaming cursor removed (2026-05-18)** — the `StreamingCursor` rendered after the last
  markdown paragraph during streaming was removed. Text appearing continuously is the signal;
  a blinking artifact alongside it is redundant and distracting.

- **Pending block streaming preview (2026-05-28)** — when a reply opens a supported block fence
  during streaming, the assistant bubble now shows an immediate preview shell instead of a blank
  bubble or transient renderer error: a streaming `CodeBlock` for ordinary backtick fences,
  `$$`, and `:::` directives. An open `mermaid` fence shows a localized diagram-generation status
  without its source or technical language header. The final specialized renderer takes over once the
  closing delimiter arrives (`MermaidBlock` for finished Mermaid, final native renderers for the
  other block types).

---

### `MarkdownRenderer`

**Location:** `src/rework/components/shared/molecules/MarkdownRenderer/MarkdownRenderer.tsx`
**Status:** `Functional`

#### Open UX issues

- **Heading sizes** — `h1`/`h2`/`h3` use `--font-headline-small` (1.5rem). LLM responses rarely
  use top-level headings, but when they do the size may feel large inside an assistant bubble.
  Consider capping at `--font-title-large` (1.375rem) for headings inside chat.

- **Table overflow** — wide tables overflow the bubble width without horizontal scroll at
  narrow viewports. Consider `overflow-x: auto` on a wrapper.

- **Blockquote style** — left-border only, no background. Confirm whether a subtle background tint
  (`--surface-container`) would better distinguish blockquotes from regular text.

- **`sanitizeSchema` drops `<ol start>` and GFM task-list `checked` (#2347)** — `rehype-sanitize`'s
  `defaultSchema` (extended here) whitelists neither `start` on `<ol>` nor `checked` on
  `<input type="checkbox">`, so both are stripped before the DOM exists — a renumbered ordered list
  always renders from 1, and a GFM checklist (`- [x] done`) loses its checked/unchecked state on
  screen. Not a rendering bug introduced elsewhere; the fix is whitelisting both in this schema.

#### Resolved

- **Streaming previews for open fences (2026-05-28)** - `CodeBlock` has a streaming mode used
  while ordinary code, math and directive fences are still open. The user sees the language header,
  copy action and source text, then the block switches to its final renderer once complete.
  Mermaid fences instead show a localized diagram-generation status until their closing delimiter,
  then render the diagram without an intermediate source-code view.

---

### `MermaidBlock`

**Location:** `src/rework/components/shared/molecules/MermaidBlock/`
**Status:** `Functional`

Completed Mermaid fences use beautiful-mermaid for its supported subset, with official Mermaid
as a compatibility renderer for other syntax (including one-line semicolon headers, pie and
Gantt). The original source is attempted before the existing syntax repair. Open fences remain
source previews until they close.

Both the inline diagram and enlarged view follow Fred's current theme: `surface-container` canvas,
`surface-container-high` nodes, `on-surface` labels, `on-surface-retreat` connectors/secondary labels,
`primary` accent and `outline-variant` borders. Diagram fonts are local application fonts; SVG styles,
IDs, references and animations are isolated per view. Theme and mode changes update mounted diagrams.
Compatibility diagrams use the primary, secondary and tertiary token pairs for section colors and
journey actors; timeline axes retain the connector token in both modes.
The diagram is unframed: no code-block label, header fill or border. Quiet actions retain source
copy and translated fullscreen/download icons. The action order is fullscreen, download, copy.
Download saves the complete graph as `diagram.svg` on a white background, using the selected theme's
light palette even from a dark interface. The standalone SVG retains scoped styles, references and
safe HTML labels; fonts use the existing stack and local fallbacks. Fullscreen also offers download
as its second action, and export failures show localized feedback without replacing the diagram.
Inline SVGs fit the available width without
cropping. In chat, a diagram can extend beyond the prose column up to 1.4 times its reading measure;
surrounding text keeps its original width. Full-width document previews let diagrams span their
content area. The fullscreen view uses the available window, retains natural-size scrolling for
large diagrams, and returns focus to its trigger on Escape. Rendering errors retain source copy.

For a representative example, paste this completed block into an existing Markdown surface:

````markdown
```mermaid
flowchart LR
  Q[Question] --> A[Agent]
  A --> D[Documents]
  A --> W[Recherche web]
  D --> R[Réponse]
  W --> R
```
````

---

### `CodeBlock`

**Location:** `src/rework/components/shared/molecules/CodeBlock/CodeBlock.tsx`
**Status:** `Functional`

#### Open UX issues

_(none)_

#### Resolved

- **No syntax highlighting** — `CodeBlock` renders through `react-syntax-highlighter` (Prism,
  `oneDark`/`oneLight` following the theme).

- **Fenced code without language (2026-09-10)** — used to render as inline code because
  `MarkdownRenderer` picked block vs inline from the presence of a `language-*` class.
  Block routing now lives on the `pre` component (every fenced or indented block has one;
  react-markdown v9 passes no `inline` prop), so an unlabelled fence renders as a
  `plaintext` block and only backtick spans reach the inline path.

---

### `SourceBadge`

**Location:** `src/rework/components/shared/atoms/SourceBadge/SourceBadge.tsx`
**Status:** `Functional`

#### Open UX issues

- **Discoverability** — the badge is small (0.7em superscript). Confirm whether a hover tooltip
  ("View source N") would improve clarity.

- **Active state** — clicking a badge highlights the card in `SourcesPanel` but the badge itself
  has no active/visited visual state. Consider a filled background when the corresponding card is
  `activeIndex`.

#### Resolved

_(none yet)_

---

### Native charts in chat (2026-11-18)

A typed `ChartPart` appears inline with the assistant response. Bar, line,
area, and pie views use Recharts and the same theme tokens as KPI charts;
the requested table view shows the rows directly. Every plotted view offers
the original rows in a semantic table under "View data" / "Voir les données".
Long labels can wrap in the chart title and the table scrolls horizontally.
Invalid saved chart parts show a short readable fallback. Plain Markdown
tables and JSON remain text.

### Geographic maps in chat (2026-11-23)

The bundled Leaflet map follows the current light or dark UI mode. Its basemap,
point markers, labels, popups, and controls change palette in an open chat map
without resetting the map's center or zoom. The map remains available offline.

When a user asks for a zone from a set of points, the map tool determines a
closed contour through every distinct location. Markers keep their labels and
details. The tool needs at least three distinct locations that form an area.
The map uses the geographic projection if Web Mercator would make the
contour cross itself.

### `ChatInputBar`

**Location:** `src/rework/components/shared/molecules/ChatInputBar/ChatInputBar.tsx`
**Status:** `Functional`

#### Open UX issues

- **Send icon alignment** — `IconButton` (filled, primary) is `align-items: flex-end` with the
  `TextArea`. Validate that the button bottom-aligns cleanly with the textarea bottom when the
  textarea is at its minimum 2-row height.

- **Disabled state** — both `TextArea` and `IconButton` are disabled while `waitResponse` is true.
  Confirm the disabled visual is perceptible enough (contrast on send icon button in particular).

#### Resolved

_(none yet)_

---

### `IconButton` count badge (2026-09-04)

**Location:** `src/rework/components/shared/atoms/IconButton/`

**Status:** `Functional`

`badgeCount` puts an M3 _large badge_ on the button's top-right corner. Nothing
renders below 1 — a "0" pill is noise, not information — and counts above 999
show as `999+`, M3's three-digit cap.

Spec mapped onto existing tokens, no invented values: 16px min box
(`--spacing-m`), `--radius-full`, 4px side padding (`--spacing-2xs`), Label
Small (`--font-label-small`, already the 11px M3 asks for), and
`line-height: 1` so the digit sits centred rather than low in the pill.

**One deliberate divergence from M3:** the badge is `--primary` / `--on-primary`,
not the `error` / `on-error` M3 specifies. M3 colors badges as notification
signals; this one is a neutral count (attachments in a conversation), and a red
pill would read as something to fix.

The badge renders in a wrapper _beside_ the `<button>`, not inside it: `.btn` is
`overflow: hidden` to clip its state layer to the circle, so a nested badge
would be cut off. The wrapper only appears when a badge does, so every other
call site keeps rendering a bare `<button>`.

It is `aria-hidden`. The caller passes an `aria-label` carrying the count —
otherwise a screen reader announces the button with no number, or reads a bare
digit after the name.

---

### `Switch` sizes and pill shape (2026-09-14)

**Location:** `src/rework/components/shared/atoms/Switch/`

**Status:** `Functional`

The track and handle opt out of the global `corner-shape: superellipse(1.4)`
with `corner-shape: round`. A switch is a true pill, not a squircle.

`size` is `medium` (default, 32px track) or `small` (24px track). Only the
track height changes per size. Everything else derives from it, so both sizes
keep the same proportions:

| Size     | Track | Handle off | Handle on |
| -------- | ----- | ---------- | --------- |
| `medium` | 52×32 | 22px       | 24px      |
| `small`  | 39×24 | 16.5px     | 18px      |

The handle is smaller when off on purpose. At equal size, the handle looks
smaller on the filled "on" track than on the pale "off" one. It stays centered
in a square slot at each end of the track, and grows while it slides.

The name `small` is scoped to this component. On the shared scale, 24px is
`2xs`.

---

### `PptBuilderTemplatePanel` + `PatternReviewDialog` (2026-10-05)

**Location:** `src/rework/features/capabilities/ppt_builder/`

**Status:** `Functional`

The `ppt_builder` capability's configuration surface: one widget
(`PptBuilderConfigForm`) owns all seven config fields (`template_sha256`,
`overrides`, `use_vision`, `labelling_model`, `variety_check`,
`variety_max_uses`, `validate_plan`) and is rendered by the
Advanced capability card and the Simple "Generate a presentation" pack alike.
Nothing in it is mandatory — an agent without a template builds on the
built-in template.

- **Upload row.** The same row as `ppt_filler` (outlined primary button, file
  `Chip` with remove). The chip reads the staged file name, "A template is
  configured", "Template set by the administrator: {file}"
  (`admin_panel_settings`, when the platform template is in effect, its slides
  and the administrator's edits shown read only), or "Built-in template"
  (`palette`). A staged file is only
  analysed after the save: the status line says so. With a saved agent template,
  a separate "Use platform template" action clears any staged file and the
  agent's template edits in the draft. The platform or built-in template appears
  immediately; Save persists the choice, while closing the form discards it.
- **Analysis status** (Body Small, `on-surface-retreat`), read from
  `GET /analysis/{instance_id}` and polled every 3 s while pending/running
  (a failed poll keeps the last answer on screen and polling goes on):
  spinner + "Reading the template…" while in progress; on failure or
  interruption an `error`-coloured line and the backend's message, both
  telling the author to save the agent to read the template again (no
  button: only the save carries the labelling model); an analysis made by
  older rules says the same in a neutral line. When the
  analysis ends, the widget calls control-plane `readiness-check` once, so the
  agent leaves "preparing" without another save.
- **Summary line** ("12 slides ready to use, 3 set aside") next to a text
  button "Review slides" (`grid_view`); read-only for the built-in template.
- **Guide link.** Last line of the template card: "How to prepare your
  template?", a Body Small `primary` link (underlined on hover) opening the
  Help Center guide `guides/prepare-powerpoint-template` in a new tab.
- **Image library** (`PptBuilderAgentImages`). A setting card under the
  template card: outlined "Upload a ZIP of images" button (`.zip`) and a
  `Chip` (`image`) naming the agent's ZIP or indicating that the platform
  library applies when available. With a custom template and no ZIP, the card
  indicates that the agent has no company library. A caption gives the accepted
  formats and the size limit (`max_upload_bytes` of `GET /images/available`),
  checked before the upload. A staged ZIP is prepared after the save; its
  catalogue (`GET /analysis/{instance_id}/images`, polled every 3 s while
  preparing) shows the image count and the ignored files with their translated
  reason (`code`; the English detail as a tooltip), each folded in a
  `<details>`. Removing the chip clears the selected original on the next save.
  The ZIP picker is available only when the pod offers shared preparation.
- **Plan approval** (`PptBuilderPlanSettings`). A setting card right under
  the template card, outside the advanced settings: the switch row "Validate
  the plan before building" (default off) with its Body Small description.
  On saves `validate_plan: true`: the first deck of a conversation is shown as
  an outline the user approves before it is built.
- **Vision settings.** A switch row "Use vision" (default on) uses Knowledge
  Flow's configured vision model during template preparation. It is disabled
  when Knowledge Flow vision is unavailable. There is no model picker.
- **Variety row** (`PptBuilderVarietySettings`). Same setting card as the
  vision switch: the switch row "Enforce variety" with its Body Small
  description, then one line "[By slide name | By identified slide type] at
  most [1–5] times each" (two compact small `Select`s, the mode one filling
  the width; wraps only when very narrow). The selects sit outside the switch's
  `label`, so a click on one never toggles it. Off saves `variety_check: "off"`
  and leaves both selects in place, disabled; on restores the last mode.
- **Review dialog** (central `Dialog`, `maxWidth` 1040, single "Done"
  action). A grid of cards (`surface-container`, `--radius-s`, 1px
  `outline-muted`): thumbnail (react-pdf page rendered at the box's width),
  compact label `TextInput` (committed on every change, so closing with
  Enter or Escape keeps a rename; emptying it falls back to the analysis
  label) beside a small include
  `Switch` (header grid `minmax(0, 1fr) auto`, so the switch stays inside
  the card), kind `Select` (the closed `SlideKind` list), meta line (source,
  "Named by rules" for a heuristic label, exclusion reason). Three sections,
  empty ones omitted (Label Large, `on-surface-retreat`, separated by an
  `outline-muted` rule): "Slides (n)", the template's own included slides,
  always open; "Layouts (n)", included layouts, folded under a `<details>`
  with a Body Small note that they are used only when no slide fits; "Slides
  set aside (n)", every excluded pattern whatever its source, folded. Toggling
  include moves the card to the matching section; focus follows it to its
  switch there, unfolding that section. Escape closes only the dialog, never
  the agent form hosting it.
- **Thumbnails** come from `GET /analysis/{instance_id}/patterns.pdf` or the
  built-in `/builtin/patterns.pdf`; best effort, a `slideshow` placeholder
  otherwise.
- Every correction is an override (`pattern_id`, `label`, `kind`,
  `included`) written to the `overrides` field; an override with nothing left
  is dropped. Overrides the analysed template no longer matches are counted
  under the status line.

Deliberate limits: no pagination (tens of slides, not hundreds); thumbnails
render with the server's fonts; the vision switch is forced off for display
only, the stored value is left as is.

---

### `PptBuilderPlatformPanel` — platform presentation template (2026-10-22)

**Location:** `src/rework/features/capabilities/ppt_builder/PptBuilderPlatformPanel.tsx`,
hosted by `FeaturesPage/CapabilityPlatformDrawer.tsx`

**Status:** `Functional`

Opened from a `settings` `IconButton` (medium, `on-surface-retreat`, tooltip
"Platform settings") in the rightmost Settings column, only on rows whose UI
plugin declares a `platformPanel`; an `InlineDrawer` (480px) titled "{capability}: platform
settings".

- **Template card** (same outlined setting card as the agent form): a `Chip`
  "Platform template: {file}" (`slideshow`) or "Fred template (built-in)"
  (`palette`), the outlined primary "Upload / Replace the template" button,
  the status line, the summary with "Review slides" and "Slides PDF" text
  buttons, the guide link.
- **Status line**: spinner + "Analysing {file}… Agents keep the current (or
  Fred) template until it ends", polled every 3 s; a failed replacement is an
  `error` line saying agents keep the previous template, plus the backend's
  reason.
- **Image library card** (`PptBuilderPlatformImages`). Capability managers see
  the active ZIP and its catalogue. While a ZIP uploads, the card shows an
  announced status (`role="status"`). A separate replacement card shows the
  candidate's state and ignored-file report; a whole-library failure shows its
  translated `error_code`, the English detail as a tooltip. Discarding the replacement keeps
  the active library; removing the active library asks first
  (`ConfirmationDialog`, critical). The cards use `GET/PUT/DELETE
  /platform/images` and require shared preparation.
- **Vision settings**: the agent form's `PptBuilderVisionSettings`, its first
  option "The platform's default AI model", then the catalogue's vision
  profiles; applied at the next upload or re-run.
- **Actions row**: outlined "Run the analysis again" (`refresh`) and outlined
  `error` "Reset to the Fred template", which opens a critical
  `ConfirmationDialog`.
- **Review**: the shared `PatternReviewDialog`, editable for capability
  managers; the edits are saved once, when it closes.

Write actions (upload, vision, re-run, reset, edits) render only for
`feature_manager` (platform admins hold it too); the page itself is already
gated on it.

---

### `WebResearchPlatformPanel` - web research policy (2026-12-01)

**Location:** `src/rework/features/capabilities/web_research/WebResearchPlatformPanel.tsx`,
hosted by `FeaturesPage/CapabilityPlatformDrawer.tsx`

**Status:** `Functional`

Same `settings` entry and 480px `InlineDrawer` as the other platform panels.
An intro line says values come from the deployment and that the provider URL,
key and proxy stay there. Three outlined cards (Search, User quotas, Limits) hold
one small `TextInput` (number or text) or `Select` per field; each field shows
"Deployment value: X" and an empty field (or the "Deployment value (X)" option)
inherits it. Maximum page size is displayed in MB (1,000,000 bytes), while
the API uses bytes. Quotas: 0 means unlimited. The fixture file field appears only for
the fixture provider. Footer: text "Use deployment values" (clears the draft)
and filled primary "Save"; a 422 shows its backend reason in an error toast.
Without `feature_manager`/`platform_admin` the fields are disabled and the
footer hidden; a deployment with web research off shows a single hint line.
The trace drawer shows "Searches left: n / m - Resets on {date}" (local time)
and the same date after a quota refusal.

---

### `DeckSummaryButton` — "What was built" (2026-10-07)

**Location:** `src/rework/features/capabilities/ppt_filler/DeckSummaryButton.tsx`

**Status:** `Functional`

An `info` `IconButton` (`size="small"` like the download and close buttons,
default `on-surface-retreat`, tooltip and accessible name "What was built",
`aria-haspopup="dialog"`) placed just before the `.pptx` download, on the
`ppt_preview` chat card and in the preview pane header; info, download and
close sit in one group with no gap between them. Rendered only when the part carries a `summary` (ppt_builder
decks); ppt_filler decks and older parts show nothing. It opens the central
`Dialog` (`maxWidth` 480, single "Close" action): a Body Medium line "This
presentation has N slides.", then an ordered list, one row per slide separated
by an `outline-muted` rule: the slide number (Label Large, `on-surface-muted`),
the title (Body Medium emphasized; the template slide's label when the slide
has no title), the kind label (`capability.ppt_builder.kinds.*`, Body Small,
`on-surface-retreat`) and, when any, a bulleted list of plain notes (Body Small,
`on-surface-retreat`) worded from the tool's note codes. An unknown code is
skipped, never shown raw. The content is fluid (`width: 100%`).

---

### Package-foundation component corrections (2026-09-09)

**Location:** `src/rework/components/shared/atoms/{Button,Icon,IconButton,TextInput,Spinner}/`

**Status:** `Functional`

- `Button` and `IconButton` expose their implemented `2xs`, `small`, and `medium`
  sizes without narrowing the shared size scale used by fields. `IconButton` retains
  caller classes alongside generated classes and now has a visible two-pixel
  `:focus-visible` outline. Its neutral tonal colors use defined on-surface and
  on-surface-retreat state layers for hover and press.
  An optional `iconSize` keeps a smaller glyph tier in a larger button, e.g. the
  `AgentCard` more menu: a 40px target around the 20px glyph, offset so the glyph
  stays where the 32px button had it.
- Material and custom icons are decorative by default. A standalone informative icon
  receives only an explicit caller-owned accessible name; glyph identifiers no longer
  become user-facing labels. The unsupported legacy `infos` name was corrected to
  `info` at its sole caller.
- `TextInput` preserves caller IDs, refs, handlers, input type, autocomplete, and other
  native props. Labels target the effective ID; help/error descriptions are merged with
  caller descriptions; enabled errors set `aria-invalid`; and controlled/uncontrolled
  counters follow the current value, including an uncontrolled input's actual value
  after an uncancelled native form reset. A canceled reset leaves both value and count
  unchanged. Compact presentation keeps any visually omitted help/error text associated
  through `aria-describedby`. An error message is shown in `--error`, like the label
  and the border (2026-10-11: the non-compact hint rule had been overriding it with
  `--on-surface-retreat`).
- `Spinner` keeps `Loading` as its default status name, accepts caller-supplied status
  text, and remains label-free when decorative.

These corrections support the initial `@fred/ui` archive only. They do not claim the
deferred component catalog, overlays, iframe SDK, release, or adoption work as shipped.

---

### `Chip` atom + composer consolidation (`ManagedChatPage`, 2026-08-03)

**Location:** `src/rework/components/shared/atoms/Chip/`,
`src/rework/components/shared/molecules/RichInputField/`,
`src/rework/components/shared/atoms/IconButton/`

**Status:** `Functional`

Three related changes on the chat composer, all consolidating hand-rolled UI onto the shared
library:

- **`Chip` atom (new)** — a removable M3 input chip (`--radius-s`, neutral outline, no resting
  shadow): optional leading visual, truncating label, optional secondary line, optional trailing
  content, optional remove button, and a `tone="error"` that recolors the pill to the
  error-container role. `AttachmentChips` renders this atom instead of duplicating pill markup —
  it keeps only its own scroll row and its muted leading icon. (`ContextPromptChips` also used it
  briefly, before context prompts moved to insert-into-input — see the 2026-08-03 prompt-library
  entry below.)

  **Width (2026-09-14):** the chip sizes to its content (`width: fit-content`). In a column flex
  parent it was stretched to its 18rem cap, leaving the remove button far from the label (the
  user picked on `/admin/platform-roles`). Rows are unaffected.

- **`IconButton` tonal variant (new)** — adds the M3 _filled tonal_ style (container =
  scheme `container` role, icon = `on-container`, state layer in the `on-container` color;
  disabled inherits the shared on-surface 12%/38% rule). Spec taken from the official M3 icon
  button guidelines, mapped through the local scheme tokens.

- **Composer action buttons** — the send/stop/voice buttons in `RichInputField` were hand-rolled
  `<button>`s; they are now the shared `IconButton` atom (send/stop = `filled` `primary`, mic =
  `tonal` `secondary`, recording = `tonal` `error`, transcribing = `tonal` with the `loading`
  spinner). Consequence: the action buttons are now circular (the atom's shape) rather than the
  previous rounded square; the subtle pop-in on appearance is preserved.

- **Page surface** — the chat page background (`ManagedChatPage` `.page`/`.mainColumn`/`.topBar`
  and the composer's fade-to-page gradient) moved from `--surface-container-lowest` to
  `--surface-main`.

---

### Chat input length states (`RichInputField`, `HitlPrompt`, 2026-08-12, updated 2026-08-13)

**Location:** `src/rework/components/shared/atoms/CharacterLimitNotice/`,
`src/rework/components/shared/molecules/RichInputField/`,
`src/rework/components/shared/molecules/HitlPrompt/`,
`src/rework/components/pages/ManagedChatPage/`

**Status:** `Functional`

The managed-chat composer and active HITL free-text prompt enforce the optional
runtime-published character policy from execution preparation. Both count Unicode code points;
ordinary chat counts the trimmed value that will be submitted, while HITL counts the exact free
text. Both render the shared `CharacterLimitNotice`, which owns the states below — the field
itself owns only `aria-invalid` and its send gating.

- At or below the limit, nothing is visible — no counter, no error colour — and send stays
  available. An ordinary message sits far below a limit measured in thousands of code points
  (5,000 in the default template, but it is per-template and admin-configurable), so a
  permanently visible counter would report a non-problem for the whole life of the draft
  (2026-08-13, issue #2358).
- Above the limit, the error copy and the counter appear together as one error-coloured region,
  the input is marked `aria-invalid`, and only the corresponding free-text send action is
  disabled. Fixed HITL choices remain available because selecting one submits the identifier
  without the oversized free-text draft; the runtime still validates any submitted `choice_id`,
  `answer`, and `text` fields.
- The notice stays mounted whenever a limit is published, empty and out of flow while the draft is
  within it: an `aria-live` region inserted into the DOM at the same time as its text is not
  announced, and a permanently mounted node also keeps the field's `aria-describedby` from
  pointing at a removed id as the draft crosses back and forth. The count sits outside the live
  region — inside, it would re-announce on every keystroke.
- Text remains fully editable: neither component sets native `maxLength`, truncates pasted or
  dictated content, nor clears an oversized draft. A backend length rejection restores the
  ordinary draft or pending HITL prompt safely.
- During a rolling upgrade, an older runtime may omit the policy. In that state no counter is
  shown and the runtime remains the authoritative enforcement boundary.

---

### `ChatSidePanel` (2026-09-04)

**Location:** `src/rework/components/shared/molecules/ChatSidePanel/`

**Status:** `Functional`

The one shell every chat side panel wears. Three panels — document scope,
session attachments, prompt library — had drifted into three slightly different
`InlineDrawer` configurations (two of them had independently grown the same
"insets minus the top one" body rule). The shell fixes the treatment once:

`layout="push"` so it reflows the conversation instead of covering it,
`floating` (inset card, `outline-muted` border, `--radius-m`, soft shadow;
12px from the page edges and the conversation, 8px on the right where the
launcher rail sits — a gap to a neighbouring control is tighter than a gap to
the page edge),
`background: --surface-container-high`, `compactHeader` (a 12px/8px title band
rather than the drawer's roomier 16px/12px — these panels sit in a narrow column
beside the conversation; the settings and admin drawers keep the default),
`flushBody` plus a body that carries
the insets the drawer's own padding would double up (`0 16px 16px` — the header
already leaves the top gap) and a `--spacing-s` column gap, and drag-to-resize
with a persisted width (`persistKey`, unique per panel; `width` seeds the
first-ever value only).

**Open/close speed (2026-09-04).** These panels run at `--duration-short-3`
(150ms) through `InlineDrawer`'s `duration` prop, against the 250ms default a
capability viewer keeps. Note this is deliberately _faster_ than M3 recommends
for a panel (300–400ms) — a designer call: they are a quick detour from the
conversation, not a context switch. The prop moved the drawer's hardcoded
`250ms ease-out` onto the `--duration-*` / `--easing-*` tokens on the way.

**The capability viewers wear the same card (2026-09-04).** `CapabilitySidePanelHost`
passes the same `floating` + `surface-container-high` as this shell, so the
right-hand column keeps one height, one corner radius and one surface whichever
panel is showing. They are not on `ChatSidePanel` itself: a viewer needs
`hideHeader`/`flushBody` for panes that own their header (`ownsHeader`), which
this shell does not expose.

One content-shaped option: `fill` caps the body at the drawer height so a child
owns the scrolling and whatever sits above it stays pinned — the prompt panel's
list under its space picker, the attachments list under its upload warning.
Without it the content grows and the drawer scrolls as a whole, which is what
the document-scope tree wants.

Note for panel authors: the panel background is `--surface-container-high`, so
a row's hover must be a translucent state layer (`--state-on-surface-hover`),
never that same surface token — painting it makes hover disappear.

A new chat panel should mount `ChatSidePanel`, not `InlineDrawer` directly, and
take a `kind` in `ManagedChatPage`'s `activePushDrawer` union so it shares the
single push-drawer slot.

---

### `FullReasoningPanel` (2026-09-14, #2672)

**Location:** `src/rework/components/shared/molecules/FullReasoningPanel/`

**Status:** `Functional`

The activity's preview and **View reasoning** open the same right-hand
`ChatSidePanel`. It renders complete markdown blocks
(`thought`, `plan`, `observation`), with recorded authored titles, conclusions
and durations. The activity scope is resolved by the selected reasoning entry's
stable key against the rendered thread and `splitAssistantActivity()`. Confirmed
progress text belongs to the conversation. Calls and their matching results
appear in their recorded order using the compact `TraceEntryRow` presentation,
including parallel calls and retries. The panel copy action exports the blocks,
localized tool names and outcomes as markdown.

**Hide restatements.** The existing optional switch uses `traceRows()` to trim
repeated reasoning while preserving markdown. It starts off. A block with
nothing new shows `rework.chatTrace.restatedReasoning`. Copy follows the switch.

**Streaming.** `fullReasoning()` runs while the panel is open. The default flow
uses `groupTraceEntries()` directly, and semantic reasoning reduction runs only
if the user enables the switch. Each block is memoized while new tokens arrive.

---

### Prompt library → insert into composer (`PromptSelectionChatPanel`, 2026-09-04)

**Location:** `src/rework/components/shared/molecules/PromptSelectionChatPanel/`,
`src/rework/components/shared/utils/promptFilter.ts`,
`src/rework/features/capabilities/ComposerControlSlot.tsx`,
`src/rework/components/pages/ManagedChatPage/ManagedChatPage.tsx`

**Status:** `Functional`

The composer's add menu carries a **Prompt library** row (`edit_note`) that opens
a right-side panel. It replaces the anchored sub-menu that listed every prompt
flat, with no search, no category filter, and no way to reach the caller's
personal prompts from a team chat. `ContextPromptPicker` and the
`usePickerMenuMaxHeight` hook that positioned it are deleted.

**Panel.** A `ChatSidePanel` (`fill`), sharing `ManagedChatPage`'s single
push-drawer slot so it never stacks with the attachments, capability or
document-scope panels. The shell supplies the header (title + close), the
surface and the insets. Body, top to bottom: a `ButtonGroup` picking the space,
a `SearchInput` and a category `Select` grouped together at 8px — both narrow
the same list, so they sit tighter than the body's 12px between blocks — then
the list of outlined tiles. Only the list scrolls.

The three controls run one tier below the app default, the panel being a narrow
column: `xs` for the search field and the select, `2xs` for the space picker —
`ButtonGroup`'s ladder has no `xs`, and `2xs` keeps it the same 8px shorter than
the fields that it already was. The drawer opens at 340px rather than the 480px
default; that only seeds the first-ever width, a dragged one persists.

**Two spaces, two queries.** `GET /teams/{id}/prompts/context` returns personal
**or** team prompts depending on the id passed, never both — deliberately (a
backend test asserts a team call never exposes the caller's personal prompts).
So the panel issues a second call against the personal space
(`activeTeam.id`), and every query is skipped while the panel is closed: it is
mounted for every chat but most sessions never open it. Removing the composer's
old always-on prompt query is part of that — the chat no longer fetches prompts
on session load.

In a personal chat the space picker is hidden: the team side would have nothing
to show, and the chat's own team id _is_ the personal space.

**Categories are team-owned** (migration `8ca7cafc292f`), so they are fetched
per space and the active category resets when the space changes. The counts come
from the whole space, not the searched subset, so a number does not shift as the
user types. The control is hidden when a space has no category. The search +
category predicate is `promptFilter.ts`, shared with the team prompts page and
unit-tested on its own.

**A dropdown, not chips (2026-09-04).** The panel opened with the same
`FilterChips` row the team prompts page uses. That row is right on a full-width
page and wrong in a narrow column, where it wrapped and ate the height the
prompt list needs. It is now one unlabelled `Select` defaulting to "every
category", with each option's count folded into its label — a menu row has no
second column for a count, and the number is what makes an empty category
obvious before picking it. `FilterChips` is unchanged and still serves
`PromptsPage`.

Two consequences worth knowing: a dropdown has no toggle-off, so clearing the
filter means picking "Toutes" rather than clicking the active chip again; and
"every category" travels as a sentinel value, not `null`, because the menu
derives each option's DOM id from its value.

**Insert.** Picking a row fetches the full record (`GetTeamPrompt` — `text`
lives there, not on `ContextPromptSummary`) and appends it to the draft,
`\n\n`-separated when the draft is non-empty. Scope resolves the owning team:
`personal` → the user's personal team, `team` → the chat team. Three details
worth keeping:

- The panel closes **only once the insert resolves**. A failed fetch (or an
  empty record, which raises rather than passing silently) keeps the panel open
  behind the existing error toast, so the user does not lose their place.
- The draft is updated **functionally**. The `input` read before the await is
  stale by the time it resolves, so typing or sending during the fetch would
  otherwise be clobbered or resurrected.
- A second pick is ignored while one insert is in flight.

The session-context channel (`contextPromptIds` → `context_prompt_text`,
PROMPT-05) remains dormant: nothing in the composer writes to it. Retiring it
(store + runtime contract) is still a separate change.

---

### Composer: split the actions menu into "add" + "tune" (2026-08-03)

**Location:** `src/rework/components/shared/molecules/ComposerActionsMenu/`,
`src/rework/features/capabilities/ComposerControlSlot.tsx`,
`src/rework/components/pages/ManagedChatPage/ManagedChatPage.tsx`

**Status:** `Functional`

The composer now shows two trigger buttons side by side instead of one:

- **Add** (`add` icon) — the attach action + the always-on prompt-library row.
- **Tune** (`tune` icon, to its right) — the remaining tool controls (search policy, document
  scope, reasoning). It only renders when the agent exposes at least one such control. RAG scope
  moved out to an always-visible chip (2026-08-05) — see below. Which specific controls sit in
  the tune menu vs. a standalone chip is expected to keep changing as positioning is iterated on;
  check `COMPOSER_CHIP_WIDGETS` in `ComposerOptionChips.tsx` for the current split rather than
  trusting this bullet to stay exhaustive.

Both open the same `MenuPopover`-based popover. `ComposerActionsMenu` gained `icon` /
`openAriaLabel` / `dialogAriaLabel` props (defaulting to the add-menu values), and
`ComposerControlSlot` gained a `part: "primary" | "tools"` prop selecting which control groups it
renders — so the two buttons reuse the same component. The two triggers are spaced by the
composer's `commandSlot` gap. The tune popover (`.controlSlotBox`) hugs its content
(`width: fit-content`, capped at 380px / viewport, 2026-08-06) rather than a fixed 380px, so it's
as wide as its widest row.

---

### Composer option chips — scope (2026-08-05, iterated 2026-08-06)

**Location:** `src/rework/components/shared/molecules/ContextualPicker/`,
`src/rework/features/capabilities/ComposerOptionChips.tsx`,
`src/rework/features/capabilities/ComposerControlSlot.tsx`,
`src/rework/components/pages/ManagedChatPage/ManagedChatPage.tsx`

**Status:** `Functional`

A row of `ContextualPicker` chips sits in the composer's bottom row, right after the add/tune
buttons (`RichInputField`'s `topSlot`) — one chip per closed-set chat-turn setting currently
promoted out of the tune menu, each showing an icon + its current value and opening a popover
above itself to change it. Visual reference: Gemini's "Deep Search" chip. Reuses existing composer
state (`useComposerSettings`) — no new backend concept.

- `ComposerOptionChips` (host) resolves `chat_controls` the same way `ComposerControlSlot` does
  and renders a chip only when the corresponding widget is actually present for the active agent —
  an agent without RAG scope enabled shows no scope chip, exactly like the tune-menu row it
  replaces.
- `COMPOSER_CHIP_WIDGETS`, exported from `ComposerOptionChips.tsx`, is the single source of truth
  for which widgets are promoted to a chip right now: `ComposerControlSlot` excludes them from its
  `part="tools"` render (avoids the same setting living in two places), and `ManagedChatPage`'s
  `hasToolControls` guard excludes them too — otherwise an agent exposing only chip-promoted
  controls would show a "tune" button opening onto an empty popover. **This set is expected to
  change often** as the developer iterates on where each control reads best — to move a widget
  back into the tune menu, remove it from the set and delete its chip JSX in
  `ComposerOptionChips.tsx`; its `EnumSelectRow`-based row in `stockKit/` was never deleted, so it
  reappears in the tune popover with no other change needed (see `SearchPolicyControl`, which did
  exactly this round-trip: chip 2026-08-05 → back in the tune menu 2026-08-06).
- Currently chipped: **scope** only (`rag_scope`, `book_2` icon — `hub` until 2026-08-06). Search
  mode (`search_policy`) is back in the tune menu as of 2026-08-06.
- RAG scope's value labels changed for readability outside the tune-menu row's fuller context:
  "Corpus" / "Corpus + web" / "Général" → **"Ressources" / "Modèle + Ressources" / "Modèle"**
  (`chatbot.composerSettings.scopeCorpus`/`scopeCorpusAndWeb`/`scopeGeneral` — same i18n keys, new
  values, fr and en) — this relabel stuck through the search-policy round-trip since it's
  independent of chip-vs-row placement.
- `SearchPolicyControl`/`RagScopeControl` (the `EnumSelectRow`-based stock-kit rows) stay
  registered in `stockChatTurnControlKit` regardless of chip/row placement — only excluded from
  `ComposerControlSlot`'s `"tools"` render while chipped, never deleted.
- **Active-choice accent (2026-08-06)** — in the search-mode submenu (the only `EnumSelectRow`
  still in the tune popover) and the scope chip's options popover (`ContextualPicker`), the picked
  option renders its label + trailing check in `--primary` over a `--state-primary-selected`
  (primary-tinted 16%) background layer, instead of the neutral on-surface selected layer. Opt-in
  via a new `accentSelected` prop threaded `SearchPolicyControl` → `EnumSelectRow` →
  `MenuPopoverItem`, and set directly by `ContextualPicker` on its own options
  (`data-accent-selected` + `data-selected` gate the CSS) — every other `MenuPopoverItem` selected
  state (RagScopeControl's tune-menu row, profile menu, …) is unaffected.

---

### Document-scope side panel (2026-08-06)

**Location:** `src/rework/components/shared/molecules/DocumentScopePanel/`,
`src/rework/features/capabilities/stockKit/DocumentScopeControl.tsx`,
`src/rework/components/shared/molecules/ComposerActionsMenu/`,
`src/rework/components/pages/ManagedChatPage/ManagedChatPage.tsx`

**Status:** `Functional`

The composer's `document_scope` control (the resource/library picker) moved out of a cramped
inline popover into a full-height right-side push panel (#2259).

- The `document_scope` row in the "tune" popover is now a **launcher**: clicking it closes the
  tune menu and opens `DocumentScopePanel` — a `ChatSidePanel` (see below) sharing
  `ManagedChatPage`'s single push-drawer slot (`activePushDrawer`), so it never stacks with the
  attachments / capability panels. The old inline `MenuPopover` + `usePickerMenuMaxHeight` anchor
  in `DocumentScopeControl` is gone; the row just computes the current-selection summary and calls
  `composer.onOpenDocumentScopePanel` (a new field on `ChatTurnControlComposerState`). The row has
  no trailing chevron (2026-08-06) — it opens a panel, not an inline sub-popover. Its
  library-count value label reads "N dossiers" (`librariesCount`, relabelled from
  "N bibliothèques" — this key is composer-only, so the agent-form wording is untouched; the
  picker's own shared strings, e.g. the empty state, still say "bibliothèque").
- Panel: rendered as a **floating card** (`InlineDrawer floating`, 2026-08-06) — inset from every
  edge with a single `outline-muted` 1px border, `--radius-m` (16px) corners and a subtle
  `--shadow-s` (border/radius softened from the initial `outline-muted`/24px on 2026-08-06),
  dropping the push drawer's flush edge border and the header divider. Header title "Définir les
  ressources accessibles" + `InlineDrawer`'s built-in close, plus a **Réinitialiser** icon button
  (Tooltip) in `headerActions`. Body reuses the existing `DocumentLibraryScopePicker` at full
  height, `flushBody` + a 16px left/right/bottom inset (top stays flush under the header). The
  picker mounts only while the panel is open so its tag/document queries don't fire for every chat
  that merely exposes the control. In the tree, the folder tile is fully clickable to expand:
  `nodeTrigger` is an absolutely-positioned button filling the whole `nodeRow` (padding included),
  with the visible content above it (`pointer-events: none` on the non-interactive parts so clicks
  fall through, the checkbox kept interactive above). Tiles are borderless on a `surface-main`
  background and take the standard 8% `on-surface` hover state-layer (the trigger's hover
  background), matching buttons and other hoverable zones (2026-08-06).
- **Reset** reverts the per-turn selection to the agent's configured scope. For an agent that
  binds specific libraries at creation (`bind_libraries` → `bound_library_ids`), the library tree
  stays read-only and reset clears only any per-turn document narrowing back to that bound
  baseline; for an unbound agent, reset clears to empty (no per-agent _editable_ default exists in
  the data today — this is frontend-only). Reset is disabled when the selection already equals the
  agent scope.
- **Tune badge**: `ComposerActionsMenu` gained a `badge` prop (a small `--error` dot over the
  trigger). `ManagedChatPage` sets it when a ponctual document-scope override is active
  (`hasPonctualDocumentScope`: a non-empty document selection, or — for unbound agents — a
  non-empty library selection), signalling the agent's resource access is narrowed for this
  conversation.

---

### `ChatMessagesArea`

**Location:** `src/rework/components/shared/organisms/ChatMessagesArea/ChatMessagesArea.tsx`
**Status:** `Functional`

Opening a conversation puts the cursor in the composer (2026-09-11). That used
to fall out of the field being RE-ENABLED after a history load, so it happened
only when a load actually ran — a conversation served from the session cache
silently got none, and which conversations those are is arbitrary. The page asks
for it outright on every conversation change; a field still disabled by a
loading history takes it on re-enable.

Loading a conversation shows a centred `Spinner` in the lane (2026-09-11),
replacing the italic pulsing line of text. What drives it is not "a fetch is in
flight" but "this conversation has not answered yet" — `isLoadingHistory` is
false BEFORE a load starts and stays false on a cache hit, so reading it left a
gap in which the page believed the conversation was empty.

#### Open UX issues

_(none)_

#### Resolved

- **The agent's turn streamed below the fold (2026-09-04, #2566)** — the container scrolled but
  nothing drove it past a one-shot jump per user turn, so trace rows and then the answer grew off
  screen while the viewport stayed put. Full autoscroll is not the fix either: pinning the view to
  the bottom moves the line being read.

  `useChatAutoScroll` now owns this container's scroll position outright, in three phases. **Send /
  conversation opened** → jump to the bottom before paint. **Work** (trace rows, no answer text) →
  follow the bottom. **Answer** → keep following, then freeze once the answer has filled
  `ANSWER_FOLLOW_FRACTION` (3/4) of the viewport, which leaves its first line a quarter of the way
  down.

  Following is animated, not written outright. A single `scrollTop` write per content change is a
  series of small jumps, one per streamed batch; a requestAnimationFrame loop closing a share of the
  remaining distance each frame (`nextFollowTop`) catches up fast when a whole tool row lands and
  barely moves for a token, so the two do not read as different behaviours. Native
  `behavior: "smooth"` is not usable here — each call restarts its own animation and there is one
  call per batch. The loop re-checks intent every frame through a ref, not through the closure it
  started with — it runs uninterrupted for as long as content keeps arriving, so a loop begun in the
  work phase went on deciding as if the turn were still working and the answer's freeze never came.
  It stops once settled rather than burning a frame per token.
  `prefers-reduced-motion` gets the position without the journey, and the per-turn jump stays
  instant and cancels any animation in flight.

  That stop needs no DOM anchor and no spacer: the view is at the bottom when the answer starts, so
  the content grown since the last trace-only height _is_ the answer's height on screen. The
  trace-only height is sampled continuously during the work phase rather than read when the answer
  phase opens — the latter already includes the first batch, and an answer arriving in one chunk
  would leave a budget of zero.

  Reader override is read from the container's `scroll` events, not sniffed from wheel/touch/key
  gestures: gestures miss scrollbar drags, keyboard scrolling and middle-click, and they fire for
  nested scrollers (wide tables, code blocks) that never moved this view. `scroll` does not bubble
  from an element, so only this container's own movement is seen — and scrolling back down re-arms
  following for free.

  Neither distance nor direction decides it alone, because each has a case the other covers.
  Distance alone is a race: the follow write and the browser's scroll event are a frame apart, so
  content landing in between makes a perfectly-followed view measure as far from the bottom, which
  would give up following for the rest of the turn with nothing left to re-arm it. Direction alone
  misses content being _removed_: answering a HITL prompt takes it out of the thread, the page
  shortens, and the browser clamps `scrollTop` downward with no reader involved — which read as a
  scroll-up and killed the resume's autoscroll. So: at the bottom is following whatever moved the
  view there; away from it, only an upward move is the reader.

  A turn paused on a HITL gate counts as live, not finished. `waitResponse` goes false while the
  gate is open, and treating that as idle stranded the reader above a prompt they had to act on,
  with the resume then having nowhere to scroll back from.

  One more signal is needed because `hasAnswerText` only accumulates: a tool round _after_ the model
  has written text would otherwise leave the turn stuck in the answer phase, with its new trace rows
  eating the freeze budget. A rise in the turn's trace-row count drops the anchor and resumes
  following — which also covers a HITL resume, since that adds no user message and so leaves the key
  unchanged.

  `ChatMessagesArea` lost its `useLayoutEffect`/`turnKey` bottom-jump in the same change; it is
  presentation only now. Two owners on one scroll container cannot be reasoned about, and the hook
  is the one that also has to decide when _not_ to move.

- **Trace no longer collapses under the reader (2026-09-04, #2566).** Automatic
  collapse when an answer finished shifted the text the reader had just started
  reading. Today a turn's disclosure keeps its state when that turn finishes.

- **Streaming auto-scroll with user override (2026-05-18 — removed since, superseded 2026-09-04)** —
  described a `useLayoutEffect` scrolling to bottom on every render during streaming, suspended
  within 120px of the bottom. No such code was present by 2026-09-04: only a one-shot per-turn jump
  remained. Kept as the record of a behaviour that was lost somewhere between the two dates, and is
  now provided by `useChatAutoScroll` above.

- **Scroll container promoted to `.chatColumn` (2026-05-18)** — `overflow-y: auto` was on `.area`
  (an inner element), which caused the scrollbar to stop at the top of the input field instead of
  spanning the full browser height. `.chatColumn` is now the single scroll container. `.area` uses
  `min-height: 100%` so the empty state still centres correctly.

- **Sticky input (2026-05-18)** — `RichInputField` was a flex sibling below the scroll container,
  which truncated the scrollbar track. It is now `position: sticky; bottom: 0` inside the scroll
  container so the scrollbar runs the full column height.

- **720px centered lane (2026-05-18)** — content was constrained by scattered `max-width`/`align-self`
  on individual components (`AssistantTurn`, `MessageBubble`). A single `.lane` wrapper
  (`max-width: 720px; margin: 0 auto`) is now the only width constraint. All components inside fill
  the lane width. `RichInputField` uses the same 720px so messages and input share a visible column edge.

- **Streaming auto-scroll with user override (2026-05-18)** — `useLayoutEffect` (no deps) scrolls
  to bottom on every render during streaming, but only when the user is within 120px of the bottom.
  If they scroll up to read history, auto-scroll suspends for the rest of that turn and resumes on
  the next `scrollVersion` increment.

- **Native scrollbar follows active theme (2026-05-18)** — `color-scheme: dark/light` added to
  `[data-theme]` selectors in the semantic CSS files. Without this, the browser rendered native
  scrollbars in light mode regardless of the active theme.

---

### `AssistantTurn`

**Location:** `src/rework/components/shared/organisms/AssistantTurn/AssistantTurn.tsx`
**Status:** `Functional`

One assistant turn interleaves independently collapsible activities with
confirmed user-facing progress prose. The order follows call starts and
progress messages during streaming and in saved conversations.
The progress messages persist with the
original trace and history ranks. The exchange closes as a whole. Each user
message followed by work then gets an independent **Work steps** disclosure.
An ordinary clarification starts a segment. A saved confirmation and its
decision fold with the associated call even without a progress message.
Consecutive messages with no work between them remain adjacent.
On completion and manual collapse, the affected steps shrink over 300 ms
and fade out over 200 ms. Manual expansion reverses the transition.
Reduced motion and search navigation skip the animation.
Expanded work is slightly inset and retains its position
relative to user messages. Earlier user
messages, the final answer, sources, artifacts and the usage footer stay visible.
Expanding the steps restores the activity disclosure choices. Interrupted
and paused exchanges keep their work visible, and search navigation opens the
fold containing a match. Late tool results stay with the original call.
Reasoning alone leaves no **Work steps** control on a completed reply.
The same clickable three-line preview stays above the answer in chat and
history. A call anywhere in the exchange, including before a clarification,
disables the completed preview. Confirmed progress remains accessible even
when there are no tool calls.

#### Open UX issues

- **Vertical activity and message flow** - validate the spacing of alternating
  compact activities, progress prose and the final answer, including a long
  expanded activity.

- **Multi-turn selection copy (#2346)** — a manual selection contained inside one reply gets the
  clean clipboard serialisation described below; one that spans multiple assistant replies (or
  includes chrome between them — `ActionBar`, source cards, `ThoughtTrace`) falls back to the
  browser's native copy, which reintroduces the theme-background leak this feature exists to fix.

#### Resolved

- **Props changed (2026-04-27)** — `finalMessages: ChatMessage[]` replaced by `text: string`.
  Text is now pre-extracted by `toConversationMessages` in `ManagedChatPage` and passed directly.

- **Artifact download links (2026-06-22, FILES-04)** — `AssistantTurn` now renders `ArtifactLinks`
  below the reply when the agent emits `LinkPart` ui_parts.

- **Copy response — always visible, email-safe clipboard (2026-08-12, #2336)** — the per-message
  copy action (`ActionBar`, `alwaysVisible`) was hover-only and easy to miss; it's now shown
  permanently and gives a transient "Copied" confirmation. Both the button and a manual text
  selection inside a reply write clipboard content built by `rework/utils/clipboardUtils.ts`
  instead of relying on the browser's default copy, which inlined the message surface's computed
  `background-color` into the pasted `text/html` — a pink or near-black highlight depending on
  theme. The serialiser emits email-safe HTML (inline `pt`-sized styles, no color/background/font
  overrides, so pasted text inherits the destination document's own typography — targets Outlook's
  Word rendering engine) alongside plain text. Mermaid/MindMap diagrams and KaTeX formulas degrade
  to a `[diagram: <label>]` / `[formula]` placeholder rather than leaking rendering chrome (button
  labels, breadcrumbs) or garbled glyph text — KaTeX runs with `output: "html"` here, so no
  TeX-source annotation exists in the DOM to recover the original formula from. Fixing that would
  mean switching to `output: "htmlAndMathml"` and whitelisting MathML in `sanitizeSchema` below —
  not yet tracked as its own issue. Known limitation: see multi-turn selection above (#2346).

- **Copy confirmation is now the shared one (2026-08-13, #2359)** — `UserTurn` had shipped a
  parallel copy affordance the same week; both turns now use the same `ActionBar` action,
  the same `content_copy` → `check` flip and the same 2s revert, and the labels are
  translated on both sides (they were hardcoded English here). The 2s revert timer is also
  now cancelled before re-arming and on unmount: clicking copy twice inside the window used
  to have the first click's timer cut the second confirmation short after ~0.1s. The
  clipboard _payload_ stays asymmetric on purpose: assistant replies go through
  `clipboardUtils`, user messages are plain text and use `writeText`. See `UserTurn` below.

---

### `ArtifactLinks`

**Location:** `src/rework/components/shared/molecules/ArtifactLinks/ArtifactLinks.tsx`
**Status:** `Functional`

Renders agent-produced downloadable artifacts (`LinkPart` ui_parts on the final event) as download
chips below an assistant reply. The `/fs/download` route is session-authenticated, so a chip click
runs an **authenticated fetch (live Bearer) → blob → save** via the shared `downloadAuthed` util —
the same proxy-through-KF mechanism as the Resources file browser. A plain markdown anchor would
navigate without a token and fail ("No authentication token provided").

#### Open UX issues

- **Chip visual pass** — icon + filename chip styled from existing tokens (mirrors `AttachmentChips`);
  needs a designer pass for spacing/affordance, especially with multiple artifacts on one reply.

---

### `StreamingCursor`

**Location:** `src/rework/components/shared/atoms/StreamingCursor/StreamingCursor.tsx`
**Status:** `Functional`

#### Open UX issues

- **Cursor size** — `2px` wide, `1em` tall. Validate visibility against the font size of
  `AssistantMessage` once that component exists.

- **Colour** — `currentColor`. Confirm it is visually distinct on all background variants
  (streaming inside `ThoughtTrace` vs inside final reply bubble).

#### Resolved

_(none yet)_

---

### `SourcesPanel` + `SourceCard`

**Location:** `src/rework/components/shared/molecules/SourcesPanel/`
**Spec:** [`CHAT-COMPONENT-SPECS.md §7`](../design/CHAT-COMPONENT-SPECS.md)
**Status:** `Functional`

Each card under a chat answer represents one retrieved passage. For uploaded
corpus files, the card and the details dialog use the recorded filename,
including its extension, as their heading. A card under the answer shows the
first available library folder path. The dialog lists all available paths,
the file, and any recorded page or section. A distinct document title appears
under Title. Author shows the recorded document author when supplied.
References without a filename and generated document segments use their stored
title. Passages from files attached to the chat show "Attachment" in both views.

#### Open UX issues

- **Max-width alignment** — `SourcesPanel` sits inside `.responseColumn` (flex: 1) without its own `max-width`. Validate whether the cards should be constrained to the same `680px` as the agent response text, or whether a wider layout is acceptable for sources.

- **Card density** — on turns with many sources (> 5), the panel becomes long. Discuss whether to cap at N visible cards with a "Show more" affordance.

- **Score display threshold** — currently shows score for all sources. Discuss whether to hide scores below a relevance threshold (e.g. < 40%) to reduce noise.

- **Detail modal design** — clicking a card opens `SourceDetailModal` (centered overlay, title/score/meta + full extract). The modal is functional but not yet design-reviewed: typography, spacing, and the metadata grid layout all need a designer pass. CHAT-08 added an "Open document ↗" link at the bottom of the modal body, navigating to `/documents/{uid}` in a new tab; the link is suppressed when `uid` is `"Unknown"`.

- **Grouping by document** — the old `Sources.tsx` grouped multiple hits from the same `uid` into one `SourceRow` (best score, page count, tag chips). The new `SourceCard` renders one card per `VectorSearchHit`. Discuss with designer: group by document UID or keep flat by hit?

#### Resolved

_(none yet)_

---

### `DocumentViewer`

**Location:** `src/rework/components/shared/organisms/DocumentViewer/DocumentViewer.tsx`
**Status:** `Functional`

Shared, chrome-less document content renderer used by both `DocumentViewerPage`
(`/documents/:uid`, chat-citation flow) and `DocumentWorkspace`'s corpus preview
drawer (`InlineDrawer`). Picks a render strategy from the file's real extension
(`hasNativePreview` on `identity.document_name`, never the display title): a format
with a native renderer goes to `PdfStreamingDocumentViewer` (`react-pdf`); every
other one renders the existing markdown extraction
(`GET /knowledge-flow/v1/markdown/{uid}`). Owns no header/close affordance — both
hosts already provide one. Landed 2026-07-19 (FRONT-13) to close the "PDF viewer
parity" regression from kea tracked on GitHub issue #1956.

**File/Raw toggle (2026-07-27).** A `view` prop (`"file" | "raw"`) lets a host force
the markdown extraction for a format that has a native renderer; omitting it keeps
the single-strategy behaviour (`DocumentViewerPage`). The corpus preview drawer
renders `DocumentViewerModeToggle` in the `InlineDrawer` header (`headerActions`,
left of the close button) rather than inside the body, gated on
`hasNativePreview(fileName)` so it never appears for a format that has nothing to
toggle to (`.xlsx`/`.csv` already display their markdown extraction). The view resets
to `"file"` on every newly opened document. When the extraction is missing (endpoint
404s, or empty body), the body renders a `preview.markdownUnavailable` notice instead
of the former literal "Error loading document." string, which read as document content.

**Word/ODT native preview (2026-09-03).** `hasNativePreview` now also covers `.docx`,
`.doc` and `.odt`, so the toggle's "Fichier" side shows the document itself rather
than only its markdown extraction. Browsers cannot render a Word file, so
`documentPdfSourceUrl` sends those formats to `GET /knowledge-flow/v1/raw_content/pdf/{uid}`
(headless LibreOffice, converted once and cached under the document's own `output/`
prefix) while a `.pdf` keeps streaming untouched from `/raw_content/stream/{uid}`. The
viewer component itself is unchanged apart from a `sourceUrl` prop — it stays a PDF
renderer and knows nothing about formats — so virtualization, byte-range fetching and
the large-document guards below apply to Word documents for free. The frontend's
accepted-suffix list is deliberately the same one `PDF_RENDERABLE_SUFFIXES`
(`content_service.py`) accepts: a format offered here but refused there would show a
toggle that 415s.

**PowerPoint on the same path (2026-09-04).** `.pptx` and `.ppt` joined
`PDF_RENDERABLE_SUFFIXES` and `OFFICE_DOCUMENT_SUFFIXES`; the render endpoint, cache
and viewer are format-agnostic and needed no change. `.odp` is in neither list: the
LibreOffice helper can convert it, but no ingestion processor accepts it, so it never
reaches the library. The shared helper also stopped asking for Writer's PDF export
filter on every format and now picks Impress' or Calc's from the source suffix —
LibreOffice builds differ on how they treat that mismatch, and a refused export would
surface here as a 503 behind a toggle the UI had offered.

**Renders expire after 30 days (2026-09-07).** The cached `render.pdf` used to live as
long as its document. It is now deleted by a nightly Temporal Schedule
(`pipeline-pdf-render-expiry`, 03:00 UTC) once its write date is older than
`app.pdf_render_ttl_days` (knowledge-flow configuration, default 30, `0` removes the
Schedule at worker start). The TTL is read by the activity on every run, not stored in
the Schedule, so changing it only takes a worker restart. The next viewer of an expired
document pays one fresh conversion (a few seconds), nothing else changes: the render
stays under the document's `output/` prefix, so deleting the document still removes it,
and it is never charged to the storage quota. One pass per night, `SKIP` overlap and a
one-hour catch-up window: after a long worker outage the first pass cleans everything
older than the TTL at once instead of replaying each missed night. Local `memory`
scheduler setups have no Schedule and therefore no expiry; k3d and fredlab run Temporal
and do. Listing is server-side on GCS (`match_glob`), a full document-bucket walk on
SeaweedFS/MinIO.

`DocumentViewerPage` carries the same toggle in its top bar, not just the corpus
drawer. A citation opens the document at the passage it quotes, and that passage
lives in the markdown extraction — so the reader needs a route back to it, including
when the render endpoint is down. Without it a 503 would leave a dead error pane
where the cited text used to be.

Two properties of the render endpoint are load-bearing for the viewer and easy to
break. **Byte ranges are only ever cut from a cached render.** LibreOffice stamps
`/CreationDate` and `/ID` per run, so two renders of one document differ in length
and in every offset; if the cache write failed, each chunk request would re-convert
and pdf.js would stitch windows from different files into one corrupt document. The
service therefore reports whether the bytes it returned are persisted
(`PdfRender.cached`) and the controller degrades to a full 200 body when they are
not — which pdf.js handles the same way it handles a proxy that strips ranges.
**Cold renders of one document are serialized per worker**, so a document opened by
several viewers at once is converted once rather than once per viewer.

Conversions also run on a dedicated two-worker pool
(`PDF_RENDER_MAX_CONCURRENCY`), never on the default executor `asyncio.to_thread`
would pick. That executor is shared with RAG search, summarization, metadata
deletes and ingestion, and a `soffice` run holds its worker for up to the full 60 s
timeout — left there, a handful of Word previews would stall the retrieval path of
every agent turn on the pod. The same worker count caps how many `soffice` processes
(hundreds of MB of RSS each) can exist at once. The path emits
`content.pdf_render_latency_ms` with `file_type`/`status`, both already in
`PROMETHEUS_ALLOWED_LABELS`, so it is Grafana-visible without an allow-list change.

Known cost, not yet addressed: a ranged request reads the whole cached PDF and
slices it, because the content store has no ranged read for derived artifacts (only
for a document's primary file). Serving an N-MB render in 1 MB chunks therefore
costs ~N store reads. The viewer's 20 MB opt-in guard bounds the practical exposure;
the fix is a ranged `get_output_artifact`, mirroring `get_content_range`.

**Virtualized PDF rendering (2026-08-07, #2273).** `PdfStreamingDocumentViewer`
previously mounted one live `<canvas>` per page of the document the moment it
loaded; at ~3.5 MB of bitmap per page that allocated gigabytes on a large PDF and
crashed the browser tab. The viewer now renders one cheap, correctly-sized
placeholder slot per page — so the scrollbar still reflects the document's real
length — and mounts a real `<Page>` only for slots inside a 600 px band around
the viewport, tracked by a single `IntersectionObserver`. Placeholders are sized
from page 1's own geometry (A4 portrait as fallback), so the scroll extent is
right for landscape and slide-shaped documents too. pdf.js is additionally given
`disableAutoFetch: true` so it fetches byte ranges on demand against the
`Accept-Ranges: bytes` support `/raw_content/stream/{uid}` already provides,
instead of buffering the whole file up front.

**Large-document guard (2026-08-07, #2273).** Past 500 pages the viewer shows an
opt-in panel (`preview.pdf.largeTitle` / `largeBody` / `largeConfirm`) reporting
the page count, with an "afficher quand même" action, instead of rendering
immediately. Virtualization bounds the canvases, but one placeholder plus one
observer entry per page is not free and pdf.js still walks the whole page tree —
so the pathological shape stays behind an explicit choice. The state resets on
every newly opened document.

#### Open UX issues

- **Assistant side panel** — FRONT-13's other half (collapsible "ask the assistant"
  panel next to the viewer) is not built yet, blocked on an agent-selection product
  decision — see `FRONTEND-BACKLOG.md` §19.
- **PDF toolbar** — no page count, zoom, or page-jump controls; pages render as one
  continuous scroll at the container's full width (`PDF_SCALE = 1.0`). Revisit if
  users report needing them.
- **Chunk highlighting** — `#chunk=...` fragment handling remains deferred (CHAT-08),
  unaffected by this component.

#### Resolved

_(none yet)_

---

### `HitlPrompt`

**Location:** `src/rework/components/shared/molecules/HitlPrompt/HitlPrompt.tsx`
**Status:** `Functional`

#### Resolved

- **Resume rejection recovery (2026-11-03)** - An obsolete-card conflict explains
  that the response was not applied and asks the user to reopen the conversation.
  Batch mismatches and other conflicts keep answers editable. Cancelling a request
  before acceptance restores the card without displaying false cancelled tools.
  Only an accepted resume records the answer or a conversation approval preference.

- **Focus management (2026-10-10)** — closed without autofocus (owner decision): the card never takes focus, and number keys, Enter and Escape answer it instead (see the visual refresh below).

- **History availability (2026-11-04):** unanswered questions with runtime
  `resume_status: unavailable` remain readable with "This question can no longer
  accept an answer." and no choice, send or skip controls. Their unresolved tool
  trace, detail badge and generic detail payload share the same neutral
  unavailable state, never a fabricated failed result or running status.
  `unknown` shows a lookup failure with "Check again"; `pending` and legacy
  unannotated history retain actions. Known obsolete 409s refresh the same
  conversation's availability without replaying the answer. Actual tool results
  take precedence. Refresh does not resume an interrupted generation.
- **Background notifications outside chat (2026-11-04):** the application host above the router
  subscribes to completed/awaiting-input background turns, including on admin
  pages where ChatList is absent. Toast actions retain the originating team,
  agent and session; titles use existing query cache without additional fetches.
  This remains a browser-tab notification for live detached turns, not a server
  notification service or a replay of old questions on page reload.

- **Visual refresh, design tokens only (2026-10-10)**
  - **Tokens:** no hard-coded font size, spacing or colour mix remains. Only layout widths stay literal, and the glow shared with `RichInputField`.
  - **Radii:** cards use `--radius-ms`. Inner controls (choices, "Other", free text, recap rows) use `--radius-xs`.
  - **Choices:** full-width rows with left-aligned text, label in `--on-surface`, `--spacing-xs` vertical padding. Border `--outline-muted` at rest, `--outline-variant` on hover; a staged choice uses `--state-primary-selected`.
  - **"Other" row:** it reads as a field, with the input surface (`--surface-container-low`, `--outline-variant`), an `edit` icon, the "Other" label styled like the choices, a placeholder, and typed text in `--font-body-large`.
  - **Close cross removed:** a single question has "Skip" left of "Send".
  - **Grouped questions:** no "Next". Skipping one question is its last choice (neutral ESC key hint); the action row keeps "Skip all" and "Send all". Typed text counts once validated with a small primary check icon button or its shortcut, which advances; the button becomes a `--success` check while that text stays validated, and editing brings it back.
  - **Question header:** title and question share a full-bleed `--surface-container-highest` band, question in `--font-body-medium-emphasized`. Grouped tabs (`ButtonGroup` `2xs`) sit above it.
  - **Number badges and keys:** square `--secondary-container` badge before each choice. Keys 1 to 9 pick it, Enter sends grouped answers, Escape skips (Skip shows an ESC key hint); never from a field, Escape never with a drawer or dialog open, no autofocus.
  - **Composer held:** every pending card holds the composer (draft kept), not only agent questions; the interrupted-run card leaves it free.
  - **Tab states:** `radio_button_unchecked`, then `check_circle` in `--success`, then `do_not_disturb_on`.
  - **Tool approval:** only the labels carry meaning. Accept is in `--success`, refuse in `--error`, both `--font-title-small-emphasized`; "Approve for this conversation" stays neutral.
  - **Answers in the conversation:** `HitlAnswerSummary` is a light card in the user bubble's family: `--surface-container-highest` fill, 1px `--secondary-container` border, `--radius-s`, `--shadow-xs`, text `--on-surface`, `reply` icon `--secondary`. A translucent secondary fill was tried and dropped: it read grey in every light theme. The same bubble shows below the `ask_user` line in the trace, left-aligned, which is where a ReAct question's answer appears. A tool-approval reply now recalls the gated tools.
  - **Superseded:** this replaces the centered choice rows and the gray "Other" label.

- **Choice row hidden once answered; active-state border/shadow (2026-08-05)** — the
  choices row (and its right-alignment fix below) now renders only when `!readonly`:
  once a question is answered, the frozen `hitl_request` history row shows just the
  title/question, since the answer already appears as the `hitl_response` turn
  immediately after it in the thread — a disabled button row was redundant. This also
  resolves the former "Frozen card visual distinction" issue (there's no longer a button
  row to visually differentiate). Button right/left position now comes from an explicit
  `order` style (`order: 2` for the default choice, `order: 1` for the rest) rather than
  pre-sorting the array — the sort-based approach silently broke whenever a choice's
  `default` flag wasn't available (e.g. `HitlChoiceRecord`, the persisted-history type,
  never carried it), so `order` is the robust fix. A live (`!readonly`) card also gets
  `.active`: the same `border-color: var(--primary)` + primary-tinted glow `box-shadow`
  as `RichInputField`'s focused composer field (`RichInputField.module.css`
  `.field:focus-within`) — resolves the former "Elevation / containment" issue by
  signalling "needs your input" with the same visual language as the chat field.

- **Card containment + button restyle (2026-08-05)** — `.card` now uses
  `surface-container-high` background and an `outline-muted` border (up from
  `surface-container`/`outline`). `.title` is `primary`/`title-medium` (was
  `on-surface`/`title-small`); `.question` is `body-medium` (was `body-large`). Choice
  buttons use the shared `Button` atom's `default` signal from
  `HumanChoiceOption.default` — the default choice (e.g. "Continuer"/"Proceed") renders
  `variant="filled" color="primary"`, non-default choices (e.g. "Annuler"/"Cancel")
  render `variant="text" color="on-surface-retreat"` — right-aligned
  (`justify-content: flex-end`) with the default choice ordered last so it lands
  rightmost.

- **`readonly` prop added (2026-04-27)** — `HitlPrompt` now accepts `readonly?: boolean`.
  When set, the choices row and free-text section are hidden entirely (2026-08-05 —
  previously choices were only disabled, not hidden; see above). Used by
  `ManagedChatPage` when rendering `hitl_request` history rows.

- **Dropped its own `max-width: 72%` / `align-self: flex-start` (2026-07-22)** — `HitlPrompt`
  was missed by the 720px centered lane refactor (2026-05-18): it kept a scattered per-component
  width constraint instead of filling `.lane` like its siblings, which cramped content-heavy
  cards (e.g. a multi-finding classification table) into a narrow column with excess whitespace
  beside it.

---

---

### Session title in `ChatList`

**Location:** `src/rework/components/shared/organisms/ChatList/ChatList.tsx`
**Status:** `Functional` (fallback only — awaiting backend)

#### Open UX issues

- **Fallback label** — when `SessionListItem.title` is null the list shows
  `abc12345…` (first 8 chars of UUID). This is readable but not meaningful.
  The backend needs to generate a title after the first exchange; once it does,
  `ChatList` will display it automatically — no frontend change needed.
  Discuss with PM whether the fallback should be `"New conversation"` + date
  instead of the UUID fragment while waiting for the backend feature.

#### Resolved

_(none yet)_

---

### Conversation search in `ChatList`

In the personal or team sidebar, the search icon sits to the right of the
group-by-agent control. It opens a focused search dialog. Each result shows the
agent icon and bold name, the conversation title, the message date, and an
excerpt with the matching text in bold. Selecting it opens the matching message
with a brief highlight. Search includes the current owner's text and code in
delivered user messages, confirmed progress messages and final replies. The dialog shows up to five results
at a time and requests the next group in the background. The control plane
scans the underlying history batches in that request. **Show more results**
reveals the prepared group immediately, including a shorter final group.
Changing the query or closing the dialog cancels the request. A timed-out
request can resume from its last cursor. After showing the final result and
counting all accessible history, the dialog displays the total number of
matching messages. It reports when some history is unavailable.

### Delete confirmation in `ChatList` (2026-07-26)

**Location:**
`src/rework/components/shared/organisms/ChatList/ChatList.tsx`,
`src/rework/components/shared/organisms/ChatList/ChatListItem/ChatListItem.tsx`
**Status:** `Functional`

Clicking a session tile's `DeleteIconButton` used to call the delete
mutation immediately, with no confirmation step (and swallowed the error
silently). Now opens the shared `ConfirmationDialog` (via
`useConfirmationDialog`, already wrapping the app in `App.tsx`) first —
the mutation only fires from `onConfirm`. Same inverted-emphasis
destructive pattern as "Delete agent" (`TeamAgentsPage`) and "Leave team"
(`LeaveTeamButton`): `criticalAction: true`, `cancelVariant: "filled"` /
`cancelColor: "primary"` (Cancel stays the visually dominant filled
button), `confirmVariant: "text"` (Delete drops to a low-emphasis text
button, colored `error` via `criticalAction`). New i18n keys under
`rework.sidebar.chatList.deleteDialog.{title,message,confirm,cancel}`,
message interpolates the session's own displayed label (title, or the
UUID-prefix fallback from the open issue above) — same shape as
`rework.agentCard.deleteDialog`.

---

### `ChatList` meta line and nav panel width (2026-08-20)

**Location:**
`src/rework/components/shared/organisms/ChatList/ChatListItem/ChatListItem.tsx`,
`src/rework/components/shared/organisms/ChatList/ChatList.module.scss`,
`Sidebar/{TeamContentNavbar,HomeNavPanel,MarketplaceNavbar,AdminNavbar}` stylesheets
**Status:** `Functional`

The conversation row's second line (`<agent name> · DD/MM/YY - HH:mm`) wrapped
onto a second line whenever the agent name was long, colliding with the next
row and making the list unreadable. Two changes:

- The meta line is now a nowrap flex row where **only the agent name flexes**
  (`flex: 1 1 auto; min-width: 0; text-overflow: ellipsis`, full name in
  `title`); the separator and the date are `flex: 0 0 auto`, so the date and
  time always render whole. Same ellipsis treatment on `.groupHeader`, the
  per-agent sub-list header shown when grouping is on.
- Vertical column alignment (2026-08-21): the agent name **grows** to fill the
  row, so its box is the same width on every line — short names leave a gap,
  long names ellipsize — and the `·` separator and date start at the same x
  everywhere. The date also uses `font-variant-numeric: tabular-nums`, so the
  fixed `DD/MM/YY - HH:mm` format always renders at the same width regardless
  of which digits it contains.
- All four nav panels went **240px → 272px**, then **254px** (2026-10-02, UI
  polish). They swap inside the same nav panel card, next to the rail, so the
  width must stay identical across them or the card jumps when switching
  between Home / team / marketplace / admin.

---

### `TeamAgentsPage` list search + sort

**Location:** `src/rework/components/pages/TeamAgentsPage/`
**Status:** `Functional`

A `SearchInput` (`size="small"`, capped at 320px) sits at the right of the page
toolbar, after the create button — the same placement and component as the team
prompts page, so the two team list pages read alike. It filters the already
loaded list client-side: local `useState`, no debounce, no request. The list is
fetched whole, so no query parameter and no control-plane change is involved.

The predicate lives in `agentFilter.ts` rather than in the page: a
case-insensitive substring match against the three fields `AgentCard` actually
renders — `display_name`, `role`, `description` — joined per instance so a query
cannot match across a field boundary. An empty or whitespace-only query returns
everything, so the raw input value can be passed straight through. It is a pure
function with its own unit test, matching how `toolPackLogic` is tested in this
directory; `TeamAgentsPage.tsx` is an RTK Query container with no test of its
own.

Composition and states:

- The search narrows what is left **after** the suspension filter (a suspended
  agent stays hidden from members without `can_update_agents`).
- A query matching nothing shows a dedicated message, never
  `TeamAgentEmptyState` — that state means "this team has no agents yet" and is
  driven by the unfiltered list. Guarding the message on a non-empty query keeps
  the no-query behaviour untouched.
- The toolbar (and so the field) is driven by the unfiltered list, so a search
  that empties the grid never removes the field the user needs to correct it.
- The memo sits above the page's early returns: a hook placed after them renders
  a different hook count when a query errors. Note `eslint.config.mjs` registers
  `eslint-plugin-react-hooks` but enables none of its rules, so lint will not
  catch a regression here.

Wording is deployment-configurable: the placeholder interpolates
`agentsNicknamePlural`, using the deployment's chosen label.

**Sort.** A `Select` (`size="small"`, `compact`, no label, `min-width: 200px`
so the control does not resize as the picked option changes length) sits after
the search field, offering Alphabetical (default), Recently created and Recently updated —
`display_name`, `created_at`, `updated_at`, the three orderings available
without touching the API. `sortAgents` (`agentSort.ts`, unit-tested like the
filter) applies after the search so the visible list is always sorted, and:

- copies before sorting — the list is RTK Query state, frozen by immer in dev,
  so an in-place sort throws at runtime;
- puts an agent with a null or unparseable date last in either date order,
  rather than letting `NaN` scatter it;
- compares names with `localeCompare` at base sensitivity, so an accented name
  files next to its unaccented form instead of after `Z`;
- returns 0 for ties, leaving `Array.sort`'s stability to preserve the incoming
  order.

The control carries no visible label, so it is named with `Select`'s
`ariaLabel` prop — otherwise a screen reader announces the current value with
no hint that it is the sort control.

---

### `AgentCard`

A policy-blocked Word template keeps chat unavailable. The card and form banner
direct editors to Word templates. The editor expands the list, shows the
reason under each blocked filename and asks for all flagged files to be
removed in one save. Retry remains available for transient failures.

**Location:** `src/rework/components/shared/organisms/AgentCard/AgentCard.tsx`
**Status:** `Functional`

Displays one managed agent instance. Current layout (#2096, superseding the #2076 toolbar-restructure pass):

- Header row: icon, name, role (short one-liner) — and, only for users who can manage agents in the team, a `⋮` **more menu** flush to the top-right (`IconButtonMenu`), containing Edit, Activate/Deactivate, Duplicate, and Delete (rendered in the error color via `MenuItem`'s new `destructive` prop).
- Description (3-line clamp).
- Name, role, and description keep their visual truncation and show their full values in a native browser tooltip on hover, including marketplace cards. The agent form fields and template picker use the same behavior for long values.
- Suspension/catalog warning banner, when applicable. Both share the `warning-container`/`on-warning-container` treatment (2026-09-18): the suspension banner already names the cause and the fix, so the `error-container` it used before over-alarmed for a state the editor can repair. The more menu's toggle item is correspondingly just "Suspended" (disabled) — the explanation lives in the banner, not repeated in the menu. The suspension banner is `position: absolute`, inset `--spacing-s` (12px) from the left, right and bottom edges with centred text, and `pointer-events: none`, so it overlays the footer row without changing the card's height and leaves the more menu and footer buttons clickable underneath; the catalog warning still sits in the column flow.
- **Preparing banner** (`capability_pending`, no detail): "Preparing — {what the capability prepares} The agent will be available again automatically in a few minutes." when exactly one of the agent's capabilities declares `capability.<id>.preparing` (ppt_builder: "reading the PowerPoint template."), else the generic "Preparing — the agent will be available again automatically in a few minutes. Nothing to do on your side." The edit form's pending message follows the same rule under the title "This agent is temporarily unavailable." (`capabilityPreparingKey`).
- Footer row: an always-visible `i` **info icon** (bottom-left, not gated on any permission; a plain 20px `on-surface-muted` icon, focusable, aligned with the card content — not a button) that reveals a rich instant-hover `Tooltip` above it — Origin (raw `source_runtime_id`) and Template on their own rows, plus Created-by/Last-updated-by (name + short date, only shown when set) — and the **Chat** button (bottom-right), disabled unless the instance is enabled.
- The origin/template line that used to sit under the agent name (#2076) is gone from the card body entirely — it only lives in the info tooltip now.
- **Duplicate** opens `DuplicateAgentDialog` (name field prefilled with the source's name); confirming rebuilds a `CreateAgentInstanceRequest` from the source instance via the same `buildAgentFormSubmitPayload`/`extractCapabilityConfigValues` helpers the edit form uses (correct capability filtering against the live template), then calls the normal create endpoint — no backend change.
- **Delete** reuses `TeamAgentsPage`'s existing `handleDelete` (previously only reachable from inside the edit modal) via the same `ConfirmationDialog`, with the same inverted emphasis as the "Leave team" dialog: Cancel is `filled`/primary (visually dominant, the safe choice), Delete is `text`/error (low emphasis).
- The `Tooltip` atom gained an optional `content: ReactNode` prop (alongside the existing `text: string`) for this rich variant — sizes to content instead of forcing a single nowrap line, same hover/`:focus-within`/above-anchor positioning as every other tooltip in the app.
- Disabled cards render with muted colours, driven by the existing `data-enabled` CSS custom-property cascade (unchanged by #2096).
- The Chat button's hover treatment (rotating conic-gradient border) is unchanged from #2076.
- **Marketplace (agents marketplace, 2026-10-12).** The more menu renders when the user can edit **or** remove the agent from the marketplace: a team admin who is not an editor gets a menu with **Remove from the marketplace** only. Editors get **Publish to the marketplace** / **Update on the marketplace** (never in the personal space), greyed with the reason as the item's tooltip for an administrator-only agent type, a private team, or a reached quota (updating an existing publication ignores the quota). Deactivating or deleting a published agent goes through the `criticalAction` confirmation and says it leaves the marketplace. The marketplace state sits in the shared `AgentMarketplaceBar`, pinned under the footer row (below). The description block grows (`flex-grow`) so the footer and bar stay at the bottom and cards in one grid row keep equal heights; the suspension banner is anchored to the footer row, not the card, so it never covers the bar.
- **Menu item tooltips (2026-10-12).** `OptionModel.tooltip` renders the shared `Tooltip` over the whole row (`placement="left"`, new `fill` prop) instead of a native `title`, so a greyed item's reason always shows on hover — e.g. Publish blocked by a private team, the quota or an administrator-only agent type. Keyboard and screen-reader users get the same text through `aria-describedby` on the `<li>`, pointing at an always-rendered `hidden` span: the menu keeps DOM focus on the list (`aria-activedescendant`), so the Tooltip itself never receives focus.

#### Open UX issues

- Not yet design-reviewed against a live stack. First functional pass only.
- **Gradient animation colours**. Confirm with design whether the shared branding
  palette belongs in the semantic token system. Its individual color stops live
  in `styles/gradients.css`. The Chat card button, recently used agent tiles
  and New conversation button share the continuous spectrum through the
  `spectrum-border` mixin. Chat activity labels use a subtle mix of the
  same stops with the normal text colour, adapted to hover, keyboard focus
  and increased contrast preferences.

#### Resolved

- **Toolbar restructure (#2076)** — edit/toggle icon buttons moved from a persistent bottom-left pair into the top-right more-menu (#2096); the whole-card click-to-chat interaction was already removed in #2076 in favour of the explicit Chat button.
- **Extracted to reusable organism** — card logic was previously inlined (575 lines) in `TeamAgentsPage.tsx`. Now in `shared/organisms/AgentCard/` with a clean prop interface against `ManagedAgentInstanceSummary`.

---

### `AgentMarketplaceBar` and the team card's marketplace state

**Location:** `src/rework/components/shared/molecules/AgentMarketplaceBar/AgentMarketplaceBar.tsx` (bar, `MarketplaceCounter`, `formatMarketplaceDate`), `src/rework/components/shared/organisms/AgentCard/TeamMarketplaceState.tsx`
**Status:** `Functional`

One bar for both agent cards: the card's last child, flush with its bottom edge at full width, its bottom corners inheriting the card's radius; `surface-container-high` background (one step above the card's `surface-container`, no divider), `font-label-large`, `on-surface-retreat` text, 2.5rem minimum height. `MarketplaceCounter` is an icon plus a number with a full sentence as `aria-label`; given `onClick` it becomes a toggle button with `aria-pressed` and a filled icon (the marketplace card's Like). On the team card the bar appears only for a visible publication state while the team can publish (switch on, public team, not the personal space):

- **Not published / hidden** (`dismissed`): no bar, background or reserved space; editors publish from the more menu.
- **Published:** like and import counters (`spacing-2xs` icon gap, `spacing-s` between them), then the published chip pushed right — the same `success-container` chip as a published prompt card, in `label-large-emphasized` with an 18px icon.
- **Marketplace update needed:** the bar switches to the `warning` tone, counters kept; a tooltip on the label says the marketplace still shows the previous version.
- **Removed:** a pill button "Removed from the marketplace" opening a small popover upward (`surface-floating`, `shadow-m`): reason, locale date, the platform admin's message if any, and **Hide** for editors and the team admin only.
- Members who are not editors only ever see Published; Modified and Removed are hidden even if sent, leaving no bar for Removed.

#### Open UX issues

- Not yet design-reviewed. The `favorite` icon was added to `materialIcons` for likes.

---

### `PublishAgentDialog` and `RepublishProposalDialog`

**Location:** `src/rework/components/pages/TeamAgentsPage/PublishAgentDialog/`, `src/rework/components/pages/TeamAgentsPage/RepublishProposalDialog/`
**Status:** `Functional`

- **Publish dialog** (shared `Dialog`): every publication and republication. Visibility warning, "Anyone who imports this agent receives a copy of its files (…)" when a selected capability declares file slots (named by capability, file names are not known before publication), "3 of 5 published", the feature's only Help Center link (the Agents page's marketplace heading, by anchor), and an "I understand" checkbox gating the confirm button.
- **Republish proposal** (`ConfirmationDialog` with `dismissible={false}`: neither the scrim nor Escape closes it): after an editor's save that actually changed a published agent, offer "Update" / "Ignore"; after reactivating an agent removed by its deactivation, offer "Publish" / "Ignore". The confirm action opens the publication warning dialog; at the quota, it is disabled (`confirmDisabled`) and the reason is shown under the message.

#### Open UX issues

- Not yet design-reviewed.

---

### `MarketplaceAgents`, `MarketplaceAgentCard`, ID card and import dialog

**Location:** `src/rework/components/pages/marketplace/MarketplaceAgents/` (page, `MarketplaceAgentDialog/`, `ImportAgentDialog/`), `src/rework/components/shared/organisms/AgentCard/MarketplaceAgentCard.tsx`
**Status:** `Functional`

- **Page** (`/marketplace/agents`, `MarketplaceNavbar` entry with the deployment's agent nickname and icon): same header as the prompts marketplace with a single `SearchInput` (name, role, description and team name, case- and accent-insensitive). Clicking a card's team name filters on that team; the active filter shows as a removable `Chip` ("Team: <name>") in a flex chips row under the header, meant to hold category chips later. Both run client-side so the page tells the two empty states apart; the chip stays visible on the no-result state. Server order is kept (newest first publication). Empty states use `PageEmptyState` with its optional `description` line: storefront "No agent shared yet" with what the page is for, and search_off "No agent matches" with a hint.
- **Card:** the `AgentCard` shell and styles, always in the enabled palette, without chat, enable toggle, more menu or info tooltip. A top band in `surface-container-high` reads "By <team>" (live name, never a person); the team name is a text-styled button (underlined on hover and focus, `aria-label` "Filter by team <name>") that filters the page and stops propagation. An outlined "View details" button sits above the shared bar, which is pinned at the bottom as on the team card and holds the Like toggle (`aria-pressed`, filled heart in `primary`, self-like allowed, disabled while in flight), the Import counter as a button opening the import dialog, and "Updated on <date>" pushed right.
- **ID card** (`Dialog` at `maxWidth` 960 with `dividers`, titled with the agent name, confirm **Import**, cancel **Close**): two columns, one below 720px. Left: an `outline-variant` summary card (`radius-s`, `spacing-s` padding; the capability section below it has no divider, its own padding-top spaces it) opening with a "Published by <team> · updated on <date>" line, then the icon tile beside the agent name with its role below (same styles as an active `AgentCard`), description and counter pills ("N likes", with "including M since the update of <date>" in a tooltip once republished; imports), then sections divided by `outline-muted`, each titled by a quiet `label-medium` / `on-surface-retreat` label (also on the instructions column): what it can do (capability names and descriptions), configuration files (name and size, no link). Right: the instructions (`prompts.system`), coloured like the agent form's prompt field through `PromptHighlight` (read-only spans from `PromptEditor`'s own parser and highlight style, text selectable). The Dialog runs with `scrollMode="children"`: the instructions take the height left and scroll on their own once the dialog reaches its max-height, the left column scrolls separately if needed; below 720px the whole card scrolls. Platform admins also get a text **Remove from the marketplace** in error colour in the Dialog's `footerStart` (far left of the action bar), opening a second `Dialog` with an optional message (500 characters) sent as the removal reason.
- **Import** (`CopyToTeamsDialog` with the new `excludedTeamIds`, which drops the publishing team from the list): per team readiness from `import-targets` (agent type not enabled: disabled; missing capabilities: warning with the list in its tooltip), an info tooltip on what is imported / to choose again / recreated / not imported, the independence sentence as explanation. After confirming, a result `Dialog` lists one bordered block per destination: "Imported into <team>" with the new name when it was numbered, what to reconfigure there, dropped capabilities and capability notices; or "Not imported into <team>" with a localized reason.

#### Open UX issues

- Not yet design-reviewed.

---

### `TeamCard`

**Location:** `src/rework/components/shared/organisms/TeamCard/TeamCard.tsx`
**Status:** `Functional`

The footer's administrator avatars include accepted and pending administrators,
so enabling the charter keeps nominated contacts visible before acceptance.
These avatars do not indicate administrator authority; the charter gate uses
the accepted administrator roster from the per-team detail response.

**Description.** The card always shows the team's description under the
header, clamped to three lines, in "Your teams" as in the discover section
(the `withDescription` prop is gone). A team still carrying the default
description shows its translation (`rework.teamDescription.placeholderDisplay`)
rather than the stored French text; a personal space has none and renders
nothing there.

Displays one team in the marketplace (`MarketplaceTeams`). Corner radius `radius-ms`, like `AgentCard` and `PromptCard`. The footer's join
affordance (TEAM-09, narrowed to 2 states 2026-07-26) is driven entirely by
the team's `joining_mode`, gated on `!team.is_member`:

| `joining_mode`   | Footer content                                                                                                                                                                                                                                                            |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `open`           | "Join" button (`small`, `outlined`, `person_add` icon) — calls `useJoinTeamMutation` directly (instant self-service, no confirmation step); on success calls the `onJoined` prop so the page can refresh anything outside this card's own cache (bootstrap's team navbar) |
| `invite_only`    | No button; muted label (`body-small`, `on-surface-muted`) — the team is discoverable but not self-joinable                                                                                                                                                                |
| already a member | Nothing renders in the footer's join slot                                                                                                                                                                                                                                 |

The former lock icon next to the team name (driven by the retired
`is_private` bool) was removed rather than remapped to `joining_mode` — the
footer label already communicates restricted-join state more specifically,
so keeping both would duplicate the signal.

`request_only` (a disabled "Request to join" button — the notification
system to route requests to team admins was never built) and `closed` (a
second muted label, indistinguishable in practice from `invite_only`) were
dropped from the enum entirely; see `CONTROL-PLANE-PRODUCT-CONTRACT.md` §29.

An invite-only team offers no in-app join path: the card shows only the muted
label. A `mailto:`-to-admins escape hatch existed briefly (#2453) and was
removed — a non-member could not be given a team's admin addresses, and no
server-side request flow was ever built to replace it.

**Footer layout.** The card is a fixed 290px, so the admin avatars and the join
button compete for one line: a team with five admins pushed the button past the
card's right edge and squashed the avatars into ellipses on the way. Three
changes, none of them resizing an avatar: the button never shrinks (it must
keep its whole label), `AvatarGroup` gained a `max` prop (default 4, so its
other consumer is unchanged) and the card drops to `max={2}` whenever a button
shares the footer, and an avatar is now `flex-shrink: 0` - a fixed-size circle
should clip, never deform. `.teamCardAdmins` does that clipping as a last
resort for an unusually long translation; the row runs right-to-left, so the
overflow falls off the left and the "+N" badge stays visible.

Two `AvatarGroup` fixes came out of the same pass, and apply everywhere it is
used. The "+N" badge now goes through the same `Tooltip` wrapper as the other
avatars: `.userAvatarContainer > *` puts the 2px ring on the direct child, so
under the global `box-sizing: border-box` a bare badge paid for that ring out
of its own 2rem while a wrapped avatar grew by it - the badge rendered 4px
smaller than its neighbours. That wrapper also gives the badge a tooltip
listing the hidden names, one per line (a `content` tooltip, so it owns its own
padding).

**Footer layout.** The card is a fixed 290px, so the admin avatars and the join
button compete for one line: a team with five admins pushed the button past the
card's right edge. The button never shrinks (it must keep its whole label) and
the avatar row is the half that gives up width - `AvatarGroup` gained a `max`
prop (default 4, so its other consumer is unchanged) and the card drops to
`max={2}` whenever a button shares the footer, collapsing the rest into "+N".
`.teamCardAdmins` clips as a last resort for an unusually long translation; the
avatars run right-to-left, so the overflow falls off the left and the badge
stays visible.

---

### Team description — create form, settings field, reminder

**Location:** `AdminTeamsPage.tsx`, `TeamFormDialog.tsx`, `TeamSettingsParameters.tsx`,
`src/rework/components/shared/organisms/TeamDescriptionReminder/TeamDescriptionReminder.tsx`
**Status:** `Functional`

A team's description is required, 20 to 500 characters once trimmed. The
bounds and the display helper live in `src/rework/core/utils/teamFields.ts`
(with `MAX_TEAM_NAME_LENGTH`), shared by both forms.

- **`AdminTeamsPage` team dialog (`TeamFormDialog`).** "Create team" in the
  page header opens it for anyone allowed to create teams; platform admins
  also get an Edit `IconButton` (`medium`, `on-surface-retreat`) at the end of
  each row (a `4rem` track: the cell padding plus the 40px button, or the
  flex cell squeezes it into an oval), opening it prefilled. The page column
  is 1080px like the other admin table pages, and the row `Switch`es are
  `small`. Built on the shared `Dialog` (560px, `dense`, fluid content,
  fields `--spacing-s` apart, `small` name and admin-search inputs); confirm stays disabled while a field is invalid or, in edit,
  nothing changed, and an edit sends only the changed fields and the admin
  diff. A default description starts empty and may stay empty. Each row
  shows the description on one ellipsed line under the name.
  Admins still awaiting the charter carry a "Pending" secondary line on their
  dialog chip, and the row shows "N pending" (`on-surface-retreat`,
  body-small, names in its tooltip) after the avatars. The search field and
  the admin chips sit `--spacing-s` apart, the gap the default-teams section
  uses. Refusals carrying a `code` (name taken, last active admin, sole
  replacement pending the charter) toast our localized message instead of
  the server's English `detail`; any other error keeps `useApiErrorToast`.
  The description field is six rows tall. Escape and scrim clicks do not close
  the dialog (`dismissible={false}`) so a draft is not lost by accident. The admin
  search opens from 2 characters, with localized "searching" and "no match"
  messages, and its menu is portaled so the dialog body never clips it.
- **Description field.** A required `TextArea` under the team name:
  `x / 500` counter, a sentence on the team's objectives regarding AI between
  the label and the field (`TextArea` `description`, tied to the field with
  `aria-describedby` with the error, which also sets `aria-invalid` — a full sentence never goes in the one-line `explanation`
  under the field, which cuts it off), and the minimum-length error once the
  field has been left. The request sends it trimmed. At 500 characters the
  `explanation` line reads "500 characters maximum", so the stop is never
  silent (dialog and team settings alike).
- **`TeamSettingsParameters`.** Same counter and description, seven rows tall.
  For a team that still has the default description the field starts empty
  (the default text is not a value the admin wrote), and leaving it empty
  shows the minimum-length error without sending anything. The field saves on blur: an unchanged value does nothing, an invalid one shows the
  error on the field and sends nothing, a valid one is sent trimmed and confirmed
  by a success toast (a failed save shows an error on the field instead).
- **`TeamDescriptionReminder`.** A `ServiceNotice` in its `color="info"`
  variant (`info-container` / `on-info-container`; the default stays the
  neutral surface) shown to team admins (`canUpdateInfo`) while
  `description_is_placeholder` is true. At the top of `TeamAgentsPage` (the
  team's home) it spans the full width and carries a filled `info` button to
  the team settings in the notice's `action` slot, at its end. In
  `TeamSettingsParameters` it sits inside the description card, above the
  field and without the button, so it points at the field to fill. It
  renders nothing for other members, described teams and personal spaces.

---

### `MarketplaceTeams` — what the discover section may list (#2398)

**Location:** `src/rework/components/pages/marketplace/MarketplaceTeams/MarketplaceTeams.tsx`
**Status:** `Functional`

`GET /teams` is a general-purpose listing, not a marketplace feed: the page
decides on its own what is discoverable, and drops from the "discover"
(non-member) bucket every team that is a personal space (#2068) or whose
`visibility` is `private` (#2398). The server already withholds the ReBAC
`public` relation from a private team, but that filter is skipped entirely
when authorization is disabled — so the page never relies on it. A team the
caller _is_ a member of stays listed under "your teams" whatever its
visibility: members need it to navigate.

---

### `TeamSettingsParameters` — visibility + joining-mode controls

**Location:** `src/rework/components/shared/organisms/TeamSettingsPanel/TeamSettingsParameters/TeamSettingsParameters.tsx`
**Status:** `Functional`

Two stacked rows (`.team-settings-toggle-row`, label left / control right)
share one `form-section` (`.team-settings-toggles`, `flex-direction: column`,
`gap: var(--spacing-s)`): **visibility** (`public`/`private`) on top,
**joining mode** below it (a `ButtonGroup` only while the team is public —
see the #2398 note below). Both are `ButtonGroup`s (`variant="radio"`,
`size="small"`, plain group-level `color="secondary"` — no per-item color,
same pattern as the theme/language pickers in `UserSettingsPage.tsx`).
Selecting an option PATCHes immediately (no separate save step), mirroring
the retired `is_private` `Switch`'s auto-save behavior this control replaced.

Joining mode narrowed to 2 options (`open`, `invite_only`) 2026-07-26 —
`request_only` and `closed` were dropped from the `JoiningMode` enum
entirely (see `CONTROL-PLANE-PRODUCT-CONTRACT.md` §29). Originally shipped
as a 4-way group with a distinct selected-state color per option
(`open`→`success`, `closed`→`error`) via a `ButtonGroupItem` per-item
`color?: ColorTheme` override; both the 2 extra options and the per-item
color scheme were dropped in the same pass. `ButtonGroupItem` still
supports the `color` override prop, but no shipped consumer uses it — the
plain group-level color pattern is what every `ButtonGroup` consumer
follows now.

2026-10-12: the track color of a `ButtonGroup` is the typed `surface` prop
(`surface-container-lowest` to `-highest`, default `surface-container`), which
replaces the free `backgroundColor` string and its inline custom property.
Unselected items are transparent, so the track shows through on any surface.
Both groups here use `surface-container-lowest`, because their `form-section`
is already `surface-container`.

**Visibility control (TEAM-10, 2026-07-26).** New `ButtonGroup`
(`public`/`private`; default `public` at the time — new teams default to
`private` since 2026-08-26, #2433) gating marketplace discoverability
— see `CONTROL-PLANE-PRODUCT-CONTRACT.md` §30/§44 for the full ReBAC
mechanism. No client-side write of `joining_mode` ever accompanies a
visibility PATCH — the resulting `joining_mode`, if it changes, comes back
from the server on refetch.

**Joining mode while private — one disabled button, no toggle (#2398,
2026-08-20).** A `private` team can never be `open`; a team admin adds
members by hand or shares an invite link from `TeamSettingsMembers`. So while
`visibility === "private"` the joining-mode row renders no `ButtonGroup`:
the control slot holds a single **disabled** `Button` (`secondary` /
`outlined` / `small`, `lock` icon) reading "Manual only", and the row's
support line switches to the `privateSupport` copy ("a private team is not
listed on the marketplace: its members are added manually by a team
admin"). One inert, locked control states the fact; the original 2026-07-26
treatment kept the whole group mounted with every item `disabled`, and a
greyed-out _two-state_ toggle still reads as a live choice — while "Invite
only" named a mechanism that does not exist. Plain muted text was tried
first and read as too weak for the row (it also wrapped onto two lines),
hence a real button shape. `.team-settings-toggle-action` carries the
`flex-shrink: 0` + `white-space: nowrap` the row needs: the label column
takes the free width and `.btn` clips its own overflow. The group returns
unchanged the moment visibility goes back to `public`.

**`ButtonGroupItem` — `:disabled` visual state (2026-07-26).** The atom
previously had no disabled styling at all — a `disabled` item was
functionally inert (native attribute blocks the click) but visually
identical to an enabled one. Added `&:disabled` with `pointer-events: none`
(bulletproof no-hover/no-active/no-click, no need to guard the existing
`:hover`/`:active` rules individually) plus, scoped to
`.stateLayer:not([data-selected="true"])` only, a transparent background
and `on-surface-muted` label color. Scoping to the unselected sub-case
mattered for the original driving call site — the joining-mode group's
disabled-while-private state, which always had one selected item
(`invite_only`, forced) and one not (`open`): the selected item kept its
normal filled selected-color styling, only the unselected `open` option
read as muted/transparent. That call site is gone since #2398 (see above),
but the rule was a generic addition to the shared atom, never special-cased
to it — any disabled+unselected item elsewhere still gets the treatment for
free.

**`ButtonGroup` — pill `backgroundColor` override (2026-07-26).** Gained an
optional `backgroundColor` prop (default `var(--surface-container)`,
matching every existing consumer's look exactly), applied via a
`--button-group-background-color` CSS custom property rather than a
hardcoded class — same escape-hatch pattern as `DataTable`'s own
`backgroundColor` prop. Both rows in this panel override it to
`var(--surface-container-lowest)`, since they already sit inside a
`surface-container` `form-section` and the default pill color would
otherwise blend into it.

**`ButtonGroupItem` — `selectedColor` (2026-10-12).** Optional per-item
`selectedColor: "success" | "error"` fills the item with `--success` /
`--on-success` or `--error` / `--on-error` while it is selected
(`data-selected-color`); items without it keep `secondary-container`. Used by
the admin Marketplaces page: Enabled/On reads success, Disabled/Off error,
Default stays neutral.

### `TeamSettingsParameters` — team banner upload

**Location:** `src/rework/components/shared/organisms/TeamSettingsPanel/TeamSettingsParameters/TeamSettingsParameters.tsx`
**Status:** `Functional`

Banner upload is a `Button` (`variant="outlined"`, `size="small"`,
`icon={{ category: "outlined", type: "upload" }}`, label "Importer"/"Import")
that triggers a hidden native `<input type="file">` via `fileInputRef`,
replacing the earlier click-the-image `ImageFileInput` pattern. Below the
button, a `body-small` / `on-surface-muted` caption states the supported
formats and size limit (JPEG/PNG/WebP, 5 MB max — matches the
`ALLOWED_TYPES`/`MAX_BANNER_SIZE` client-side validation already in
`handleBannerUpload`). To the button's right, an `<img>` preview
(`.team-banner-preview`) renders the current/staged banner at the same
240×88 width/height ratio as `TeamContentNavbar`'s `.bannerContainer`, so
the preview shows the same crop the image gets once applied to the nav
banner.

---

### `TeamContentNavbar` / `TeamSettingsPage` — self-service team leave (AUTHZ-09)

**Location:** `src/rework/components/shared/layouts/Sidebar/TeamContentNavbar/TeamContentNavbar.tsx`,
`src/rework/components/pages/TeamSettingsPage/TeamSettingsPage.tsx`,
`src/rework/components/shared/organisms/TeamSettingsPanel/TeamSettingsMembers/LeaveTeamButton/LeaveTeamButton.tsx`
**Status:** `Functional`

The team-settings gear icon (previously `canAdministerAdmins`-gated, admin
only) is now visible to every team member (`canReadMembers`). What a member
sees inside scales with their role:

- a plain member: a read-only "Members" list (no invite field, no actions
  column; the role column stays visible with the same chips as the editable
  view, just non-interactive, so a plain member can still see who holds
  elevated roles) and nothing else in the sidebar;
- editors/analysts/admins: the same sections as before (Members with edit
  controls, Parameters gated on `can_update_info`, Activity per
  their existing gates) — Activity's gate moved from `canReadMembers` (now
  true for everyone) to a new `hasElevatedTeamRole` helper
  (`teamCapabilities.ts`), since it isn't part of the plain-member baseline.

**"Leave team" button (relocated 2026-07-24, #2108).** No longer in the
settings sidebar — now a `filled` / `error` `Button` (`LeaveTeamButton.tsx`)
rendered inline in the Members section header, `24px` to the right of the
"Membres" page title (`.team-settings-members-header-left`, `gap:
var(--spacing-l)`), so it only appears on the Members section, not on
Parameters/Activity. Disabled with an explanatory `title`
tooltip only for a team's sole remaining `team_admin` (computed client-side
from the members list; the backend's last-admin invariant is the actual
source of truth and still applies server-side regardless). Confirms via
`ConfirmationDialog`, then redirects to `/team/personal/agents`.

#### `ConfirmationDialog` — mandatory inverted emphasis for `criticalAction`

Every `criticalAction: true` dialog now defaults to the same button
formalism, without any call site needing to opt in: `Cancel` = filled +
primary (the safe, reversible choice stays visually dominant), `Confirm` =
text + error (the destructive choice is low-emphasis, M3 "Text" tier).
Non-critical dialogs keep the old defaults (`Cancel` = outlined/on-surface,
`Confirm` = filled/primary). `cancelVariant`/`cancelColor`/`confirmVariant`
props (threaded through `ConfirmationDialogProvider`'s
`showConfirmationDialog`) still exist for an explicit per-call override, but
every existing critical dialog (leave team, delete agent, delete session,
delete prompt) now gets the inverted emphasis for free — the three call
sites that used to pass the override triplet by hand had it removed since
it's now redundant with the default.

Keyboard: on open, focus lands on Cancel (the safe choice); Tab and Shift+Tab
wrap inside the dialog; Escape cancels only while it is the topmost modal;
closing gives focus back to the element that opened it. A Dialog or
`FullPageModal` underneath leaves Escape, Tab and Enter to it.

#### Open UX issues

- Not yet design-reviewed. First functional pass only.

---

### Team invite links — Members tab (2026-10-15, #3116)

`TeamSettingsMembers` shows an **Invite link** button (`primary` / `outlined` /
`medium`) to the left of **Add members**, for team admins on deployments with
platform access (`platform_access_enabled`). It opens `TeamInviteLinkDialog`
(same folder): a card (`surface-container-low`, `--radius-s`, `outline-variant`
border, `primary` border while enabled) holding "Enable invitation by link" and a
`Switch`; the whole card toggles, the switch stays the only focusable control
(focus ring on the card) and stops its own click from reaching the card. Then a
`body-medium` hint, the full URL in a read-only monospace `TextInput` with a **Copy** button
(content_copy → check; on clipboard refusal the URL is focused and selected with
an alert) and a `text` / `small` **Generate a new link** button. While the switch is off,
the URL (if any) and both buttons are disabled. The first enabling creates the
link; toggling keeps the same URL; regenerating replaces it and leaves the
switch on. No expiry, history, counters or joiners. On `/join/:token`, a paused
or replaced link shows the existing "no longer valid" state; a person without
platform access is sent to `/platform-access-denied`. The private-team
joining-mode support line mentions invite links; "Manual only" is unchanged.

### `DataTable` — opt-in pagination, `TeamSettingsMembers` full-height layout (#2108)

**Location:** `src/rework/components/shared/molecules/DataTable/DataTable.tsx`,
`src/rework/components/shared/organisms/TeamSettingsPanel/TeamSettingsMembers/TeamSettingsMembers.tsx`
**Status:** `Functional`

`DataTable` gained an optional `pageSize` prop. Omitted (the default), it
renders exactly as before — every consumer that doesn't pass it
(`AdminTeamsPage`, `MigrationPage`, `FeaturesPage`) is unaffected. When
set, the table slices `data` to one page and renders a persistent pagination
footer, height `3.75rem` — same height as a table row — with two flex
containers:

- **Left:** total item count (`{{count}} items/éléments`, `body-medium`,
  `on-surface-retreat`).
- **Right**, left to right: a rows-per-page `Select` (20/50/100, our own
  molecule, not MUI), then `IconButton` (`medium`, `icon` variant,
  `on-surface`) first-page / previous-page, the current page label
  ("Page X sur Y" / "Page X of Y", `body-medium`, `on-surface-retreat`,
  `tabular-nums`), then next-page / last-page. All four nav buttons disable
  at their respective bound (first/prev at page 1, next/last at the last
  page) — the footer itself never hides, even when every row fits on one
  page, so the count and page-size control stay reachable. New icons
  `first_page`/`last_page` added to the app's Material Symbols allow-list
  (`shared/utils/Type.ts`). New i18n keys: top-level
  `dataTable.pagination.{first,prev,next,last,totalItems}`. The page label
  (`dataTable.pagination.pageNumber`) is fixed-width (`7rem`, centered) so
  the neighbouring nav buttons don't shift as either the current page or the
  total page count gains a digit.

`TeamSettingsMembersTable` is the first consumer, at an initial `pageSize={20}`
(the rows-per-page `Select` lets the user switch to 50/100 from there).

The Members section (`TeamSettingsMembers.module.scss`) is now a full-height
flex column (`height: 100%` from the already-24px-padded `.teamSettingsPage`
shell): the header row is fixed height, and the table wrapper takes
`flex: 1; min-height: 0` so the table's bottom edge sits exactly `24px`
above the viewport bottom, scrolling internally past `pageSize` rows on very
short viewports rather than growing the page. The container's own
`overflow: hidden` was removed — it isn't needed for the shrink-to-fit
chain (`min-height: 0` on both the container and the table wrapper already
does that; `DataTable` clips its own rounded corners) and it was cropping
the "add member" `Autocomplete` input's focus ring at the top of the flex
column.

**`Autocomplete` compact-field alignment (fixed 2026-07-26).** Uses
`TextInput`'s `compact` variant, which now sets `display: none` on the
hint/error/counter container (`.information`) instead of just skipping its
flex/padding rules — previously the empty container still reserved a row's
worth of height, which (a) misaligned the input's visual center against the
title/`LeaveTeamButton` row and (b) pushed `Autocomplete`'s `menu-popover`
(`top: 100%` of the input's own wrapper) below the input with a large gap.
Both now resolve automatically since the wrapper's rendered height matches
the input exactly. Since 2026-10-16 the menu renders in a portal with fixed
positioning computed from the input (flipping above it when less than 240px
remain below), like `Select`, so a dialog body's overflow no longer clips it.

#### Open UX issues

- Not yet design-reviewed. First functional pass only.

---

### `DataTable` — body cells contain their content; primitive values truncate (#2284, 2026-08-07)

**Location:** `src/rework/components/shared/molecules/DataTable/DataTable.tsx`,
`src/rework/components/shared/molecules/DataTable/DataTable.module.scss`
**Status:** `Functional`

Reported on the Team members table: long values in the "Identifiant" column
(usernames are full email addresses) ran under the First name column, and
some wrapped onto two lines. Fixed in the molecule, not the call site, since
any table with free-length text had the same bug (`AdminTeamsPage` team
names, `MigrationPage` team names):

- `.datatable-cell` gained `overflow: hidden` — whatever a `cellRenderer`
  produces, it can no longer spill under the neighbouring column. Safe with
  in-cell popovers (`IconButtonMenu`, `Tooltip`): their content portals to
  `document.body`, so cell clipping can't touch it. Headers already
  truncated (`.header-content`); this is the body-cell half.
- Primitive `cellRenderer` values (string/number) are wrapped by DataTable
  in a `.cell-text` span: single-line `text-overflow: ellipsis`, full value
  readable via the span's native `title` on hover — same idiom as
  `CorpusAuditPage`/`FeaturesPage` name cells. Element values pass
  through untouched (the caller owns their layout).

`TeamSettingsMembersTable`'s three text columns (Identifiant, First name,
Last name) now return plain strings and get this behaviour for free.

#### Open UX issues

- The hover reveal is the native browser tooltip, not the design-system
  `Tooltip` atom (and it also shows for values that aren't cut). A styled
  only-when-truncated variant was prototyped and dropped as
  disproportionate; revisit if design review wants tooltip consistency in
  tables.

---

### `TeamSettingsMembers` — member search field (2026-07-26)

**Location:**
`src/rework/components/shared/organisms/TeamSettingsPanel/TeamSettingsMembers/TeamSettingsMembers.tsx`,
`src/rework/components/shared/organisms/TeamSettingsPanel/TeamSettingsMembers/TeamSettingsMembersTable/TeamSettingsMembersTable.tsx`
**Status:** `Functional`

Reuses the exact same input the header's `AddTeamMembersDialog`-launch used
to use before #2117 replaced it with a button: `TextInput` in `compact`
mode with a leading `search` icon, no `label` — not the `SearchField`
molecule (`PromptsPage`/`CapabilityTeamMatrixDrawer`'s search), which was
tried first and rejected as visually inconsistent with the rest of this
panel. `TextInput` already accepts native input attributes (`placeholder`,
`aria-label`, `style`, `ref`) via its prop spread, so no component change
was needed for the placeholder text, the accessible name on an icon-only
field, or the clear button below.

Placeholder: "Nom, Prénom, Identifiant" / "Last name, First name,
Identifiant" — matches the three searchable fields (and the `username`
column's "Identifiant" label) rather than a full sentence, unlike
`AddTeamMembersDialog`'s own search placeholder ("Entrer un nom, prénom ou
ID utilisateur").

Clear button: once `search` is non-empty, a `small`/`on-surface-retreat`
`IconButton` (`close`) appears absolutely-positioned inside the field
(`.team-settings-members-search-clear`, vertically centered, `right:
var(--spacing-2xs)`) — composed locally around `TextInput` rather than
built into it, so the shared atom's API/behavior for every other consumer
stays untouched. Clearing calls `setSearch("")` and refocuses the input via
a local `ref` (same pattern as `SearchField`'s own clear button), so focus
never leaves the field. `TextInput` gets an inline `style={{ paddingRight:
... }}` only while the button is showing, reserving room so typed text
never runs under it.

Sits in the header's right-hand group (`.team-settings-members-header-right`,
`gap: var(--spacing-m)` = 16px), immediately left of the conditional
"Ajouter des membres" `Button` — both share that flex row so the search
field is still shown flush right even for members without
`can_administer_members` (button hidden, search alone). Fixed
`width: 280px` on the field's wrapper, since `TextInput`'s root is
`width: 100%` and needs a container to stop it filling the header row.

Filtering is purely client-side: `useListTeamMembersQuery({ teamId })`
already fetches every member in one uncapped call (`DataTable`'s pagination,
per #2108 above, only slices that already-fetched array), so there's no
backend search endpoint to coordinate with. Below 2 characters the query is
ignored (every member shows); at 2+, the query is split on whitespace into
tokens and a member matches when **every** token is found in **at least
one** of `first_name`/`last_name`/`username` (case-insensitive substring) —
so "doe alice" and "alice doe" both match a member named Alice Doe, and a
lone token matches on first name, last name, or the "Identifiant" column
(`username`) alone.

The row's `IconButtonMenu` ("more" action) color also moved from
`on-surface` to `on-surface-retreat` in this pass — a deliberate de-emphasis
of that column, unrelated to search but shipped in the same change.

#### Open UX issues

- Not yet design-reviewed. First functional pass only.

---

### `AddTeamMembersDialog` — bulk add with per-user role selection (2026-07-26)

**Location:**
`src/rework/components/shared/organisms/TeamSettingsPanel/TeamSettingsMembers/AddTeamMembersDialog/AddTeamMembersDialog.tsx`,
`src/rework/components/shared/molecules/TeamRoleChips/TeamRoleChips.tsx`
**Status:** `Functional`, first pass from a supplied mockup — not yet
design-reviewed.

The Members header's inline Autocomplete text input is replaced by a
`filled`/`primary` `Button` ("Ajouter des membres", same header slot). It
opens `AddTeamMembersDialog` — a `Portal`-based modal following the
`ConfirmationDialog`/`DuplicateAgentDialog` shell (overlay + card, no
generic `Dialog` primitive exists yet):

- **Header:** title + subtitle (`body-medium`, `on-surface-retreat`).
- **Search:** the same `Autocomplete` the old inline field used, reused
  as-is (candidates come from the existing `candidate-members` endpoint,
  already scoped to non-members) — auto-focused on open, and its menu only
  opens once the query is 2+ characters (`minQueryLength={2}`, see below),
  matching the backend search's own minimum.
- **Pending-list container** — always rendered, even with zero pending
  candidates (`1px solid outline-muted` border, `radius-s` (`8px`)
  corners, `spacing-s` (`12px`) padding so content isn't flush against the
  border): a fixed `pendingListHeader` label ("Membres à ajouter à
  l'équipe", `label-large`, `on-surface-retreat`) above either —

  - the rows `<ul>` (no column headers) once ≥1 candidate is pending, `2px`
    (`spacing-3xs`) gap between rows: name/username, a `TeamRoleChips` role
    selector (see below, `8px` gap between its own chips), and a
    `close`-icon `IconButton` to drop the row. Each row is
    `surface-container-highest` background, `radius-s` (`8px`) corners,
    `padding-left: spacing-m` (`16px`, `padding-right` stays `spacing-xs`/
    `8px`), height `3rem` (`48px`) — a visually distinct "chip" resting
    inside the outer bordered container, not flush rules between rows.
    List capped at `8.5 * var(--row-height)` — the half-row is a deliberate
    "more below" affordance — with a `4px`-wide `::-webkit-scrollbar`
    (thumb color inherited from the app's existing global `outline-muted`
    scrollbar rule in `styles/index.css`, already thin by default; this
    only narrows it further for the denser list); or
  - a centered (`body-medium`, `on-surface-muted`) "Aucun utilisateur
    sélectionné pour l'instant" placeholder, `height: var(--row-height)`
    (`48px`) — same height as a single pending row, so the container's
    overall height doesn't jump between the empty and one-candidate states.

  **No `overflow: hidden` at the dialog level** — everything is inset by
  the dialog's own padding. (The `Autocomplete` menu is portaled since
  2026-10-16, so clipping no longer threatens it.)

- **Actions:** `Annuler` (`outlined`/`on-surface`) / `Ajouter`
  (`filled`/`primary`, disabled while the list is empty or a submit is in
  flight). Clicking `Ajouter` always closes the dialog once the batch
  finishes, whether every add succeeded or not — per-user failures still
  surface as an error toast (`notifyApiError`), they just don't block the
  rest of the batch or keep the dialog open for a retry.

**No new backend endpoint** — confirming always calls `addTeamMember` on
the `team_member` baseline first, then `grantTeamMemberRole` for every
selected elevated role, one call per role (same pattern the members table
already uses for role changes on existing members, § AUTHZ-06 above).
**Never add directly onto an elevated relation** — a member added straight
onto e.g. `team_editor` with no separate `team_member` tuple has no floor
to fall back to: revoking their only elevated role later leaves them with
zero relations at all, and the backend correctly 409s ("would silently
remove them from the team, use remove_team_member instead") rather than
allow that. Fixed 2026-07-26 — the first version picked the
highest-priority selected role as the `addTeamMember` relation directly
(skipping the grant call for that one role, saving an API round trip), which
silently produced exactly this trap for every member added through the
dialog with at least one elevated role: they'd display correctly, but their
only/highest role could never be revoked back down to plain membership.

**`useMutationAction`: `T | null` can't tell "failed" from "succeeded with
a falsy result" (fixed 2026-07-26).** After the fix above shipped, every
grant call in the batch was still silently skipped — `handleConfirm`
checked `addResult === null` to detect a failed `addTeamMember` call before
proceeding to the grant loop. `add_team_member`/`grant_team_member_role`
both respond `204 No Content`; `fetchBaseQuery` resolves an empty body to
`null` **on success**. Every add in this dialog therefore always looked
like a failure to that check, and the grant loop below it never ran — with
no thrown error, no console error, and no toast, since nothing had actually
failed. This reproduced 100% of the time against the real backend but
**never** against any mocked backend used to investigate the two prior
reports in this session, because every mock's fetch stub serialized a
JSON body (`"{}"`, 2 characters) for every response regardless of status
code — never a truly empty one — so `added` was never `null` in any of
that testing. `useMutationAction.ts` (`core/hooks/useMutationAction.ts`)
now returns a discriminated `{ ok: true; data: T } | { ok: false }`
instead of `T | null`; `handleConfirm` branches on `.ok`. No other call
site branched on the return value (every other consumer just awaits the
call and relies on the `onError` toast), so this is a non-breaking
contract change. Caught by reproducing with a mock that returns a
genuinely empty `204` body (`new Response(null, { status: 204 })`)
instead of a serialized empty object.

**`TeamRoleChips`** — the members table's inline role-chip toggle group
(admin/editor/analyst, multi-select, `data-active` fills `--primary`
background with `on-primary` text) is extracted from
`TeamSettingsMembersTable` into this shared molecule so the dialog's
pending rows and the table use the identical implementation/CSS. Both gate
each chip via the new `canAdministerTeamRole(capabilities, role)` helper
(`core/hooks/teamCapabilities.ts`), replacing the table's former private
closure of the same logic. Sizing: height `2rem` (`32px`), `label-medium`
text, default (inactive) border `1px solid outline` — was `0.5px
outline-variant`, a size/color pair that didn't match any other chip-style
control in the app. Chip padding-left/right `spacing-s` (`12px`, was
`spacing-xs`/`8px`). Optional `size="small"` (2026-10-12) is used by the members
table: height `1.5rem`, `label-small`, padding `spacing-xs`, gap `spacing-2xs`; the
dialog keeps the default. That geometry now lives in one `%pill` placeholder
`@extend`ed by both the toggles and the baseline badge below, so the two
cannot drift apart in the same row.

**`TeamRoleChips`: pending admin nomination** (2026-09-15, #2658). A member
holding `pending_team_admin` keeps the short "Admin" label on the admin chip,
marked by `data-pending`: light orange `warning-container` /
`on-warning-container` with a transparent border and a `schedule` clock icon,
whatever the reader may administer. "Admin (pending)" moved to the tooltip and
the accessible name: the longer label wrapped every pending row onto two lines.
Toggling the chip cancels the nomination. In `TeamSettingsMembersTable` the role
column is a fixed `23rem`, sized to that widest row, so the chips always fit on
one line and the identifier/name columns truncate instead.

**`TeamRoleChips`: a static `Member` badge and a description tooltip on
every badge** (2026-08-17, #2383). Two complaints from team admins, one
fix. (1) A member holding no elevated role rendered as three _inactive_
pills — visually indistinguishable from a row that hadn't loaded. A
non-interactive `Member` badge now closes the row, after the three toggles,
always visible. It shares the toggles' pill geometry (a `%pill` placeholder
both `@extend`, so height/padding cannot desync mid-row) but carries its own
fill: tonal `secondary-container` / `on-secondary-container`, with a
transparent 1px border to keep the geometry identical. Deliberately _not_
the toggles' `--primary` fill — in this row `--primary` reads as "someone
granted this and someone can revoke it", whereas `team_member` is neither
granted nor revocable, just always true. The same tonal pairing already
marks non-interactive identity in `UserAvatar`, `MessageBubble`, and the
agent-card icon. What the badge lacks is affordance, not presence: `cursor:
default`, `role="note"`, no hover state, no `aria-pressed`, no click
handler. It is deliberately not a fourth toggle —
`team_member` is the implicit baseline (automatic for anyone holding an
elevated role, granted directly to anyone holding none) and the API refuses
to revoke a member's last relation, so a toggle would promise an action
that cannot happen. (2) The role names carried no meaning on the page: all
four badges now open a rich `Tooltip` (title + one-line description), copy
condensed from the help centre's `features/roles.md` tables so the two
surfaces agree. The Analyst panel alone carries a `--warning` footer row —
it grants evaluation-campaign execution _and_ the limited conversation
slices those datasets are built from, which a flat pill row hinted at
nowhere.

A chip the actor may not administer switched from `disabled` to
`aria-disabled` + a guard in the click handler. The visual state is
unchanged (`[aria-disabled="true"]` replaces `:disabled` in the SCSS), but
a `disabled` button leaves the tab order and fires no pointer events, so it
would have been the one badge unable to explain itself — to exactly the
reader who cannot act on the role and most needs to know what it is.

**Members table: role chips are a live, single-click toggle in both
directions.** `TeamRoleChips` renders identically here and in the
add-members dialog, but only the table's instance is _live_ — a click
there immediately grants/revokes via the API, while the dialog's is a
staged selection with no effect until "Ajouter". A confirmation step was
added on the revoke path (2026-07-26) while investigating a report of "a
member added with 2-3 roles ends up holding only the highest-priority
one" — it turned out not to be the cause (see the `addTeamMember`-on-
baseline fix above for the actual root cause) and was removed again at the
developer's explicit request the same day: revoking a role is back to a
single click, symmetric with granting. Also fixed in the same investigation
(kept): `DataTable` accepted an optional `rowKey` (default: array index,
unchanged for other consumers); `TeamSettingsMembersTable` now passes
`(member) => member.user.id` — with the previous index-based key, any
row-scoped state or in-flight handler could misattribute to the wrong
member as soon as the list re-sorted (which `sortedMembers` does on every
role change).

**`Autocomplete` open-state rework (`isOpen` now derived, plus
`minQueryLength`).** Previously `isOpen` was an imperatively toggled
boolean (set on focus/blur/select), which needed a one-off patch when a
second query typed while still focused (post-selection) didn't reopen the
menu. Replaced with a derived value: `isOpen = isFocused && !dismissed &&
queryValue.trim().length >= minQueryLength`, where `dismissed` is a
one-shot flag set by Escape or a selection and cleared on the next
focus/keystroke. New optional prop `minQueryLength` (default `0`, opens
immediately on focus) lets a consumer whose menu is backed by a server search that itself
only queries past a minimum length (this dialog, `minQueryLength={2}`)
avoid flashing an empty "no options" state below that threshold. Affects
every `Autocomplete` consumer, not just this dialog.

**`Autocomplete` keyboard navigation (2026-07-26).** The first option is
now virtually focused (`aria-activedescendant` pattern, DOM focus stays on
the input) as soon as the menu opens with results; `ArrowDown`/`ArrowUp`
move it, wrapping at each end; `Enter` selects whichever option is
currently focused (closing the menu and clearing the field, same as a
click). The focused index resets to `0` on every fresh keystroke or
re-focus rather than reactively whenever the `options` prop changes —
`options` is a new array reference (`.filter()`/`.map()` result) on nearly
every parent render, not only when the candidate list itself changes, so
tying the reset to it would keep stomping on the user's own up/down
navigation mid-browse. Implementation mirrors `Select`'s existing
`activeIndex`/`moveActive` pattern verbatim (same wrap-around, same
disabled-skip behavior). Surfaced (and fixed in the same pass) a latent bug
in the shared `Menu`: its per-option DOM id was built from `option.value`,
which for `Select`'s own primitive-typed options happened to stringify
uniquely, but for `Autocomplete`'s object-typed candidates (`UserSummary`
records) stringifies to the same `"[object Object]"` for every option —
breaking both `activeId` matching and the `#${activeId}` scroll-into-view
selector (unescaped `[`/`]` aren't valid there). Menu's item id (and
`Select`'s matching `activeOptionId`) now use `option.key` instead — already
required, already unique by contract (it's the React list key), and a
plain string regardless of `T`.

**`IconButton` default color.** `color` is now optional, defaulting to
`on-surface-retreat` — the baseline color intended for icon buttons that
don't need a stronger color to draw attention (e.g. this dialog's row
`close` button). Every existing call site already passed `color` explicitly
so this is additive only; new call sites can omit it instead of repeating
the same value.

**`Button`/`IconButton` outlined-variant border fix.** Both previously set
`--btn-border` to the passed `color`'s own "main" token (e.g. `on-surface`'s
`main` is `on-surface`, which in dark theme is a near-white tone) —
per M3, the outlined variant's border is always the neutral `outline`
token regardless of `color`; only the label/icon take the scheme's color.
This was invisible in light theme (where `on-surface` happens to read dark
too) but washed the border out to near-invisible in dark theme, which is
what surfaced it here (this dialog's `Annuler` button, `color="on-surface"`).
Fixed at the shared-component level (`--btn-border: var(--outline)` in both
`Button.module.scss` and `IconButton.module.scss`), so every existing
`variant="outlined"` call site is corrected without touching call sites.
`IconButton`'s outlined border has since moved to the lighter `outline-muted`
token (2026-10-01); `Button` keeps `outline`.

#### Open UX issues

- Not yet design-reviewed. First functional pass only.

---

### `TeamContentNavbar` banner / `TeamSelectionItem` — team role badges (#2100)

**Location:** `src/rework/components/shared/layouts/Sidebar/TeamContentNavbar/TeamContentNavbar.tsx`,
`src/rework/components/shared/layouts/Sidebar/TeamSelectionNavbar/TeamSelectionItem/TeamSelectionItem.tsx`
**Status:** `Functional`

Helps a user recognize their role in each team they belong to.

- **Left team rail (`TeamSelectionItem`, `teamAvatarContainer`):** a 14×14
  Shield icon badge (`color: secondary`, 2px `surface-container-lowest`
  outline forming a clean cutout against the avatar underneath — same
  technique as the existing `activityDot`) appears bottom-right of a team's
  avatar (`right: 8px; bottom: 2px`) when the current user is admin of that
  team. Derived client-side from `Team.admins` (`admin.id === currentUserId`)
  — no `my_relations` needed here, just a boolean.
- **Team banner (`TeamContentNavbar`):** `.bannerContainer` is now a column
  (`justify-content: space-between`) instead of a single bottom-aligned row —
  the team name + settings gear move to the top, and a new bottom-left label
  lists every role the user holds, joined by " · " (e.g.
  "Administrateur · Analyste"), reusing the existing `rework.teamRoles.*`
  labels (already shown as chips in the Members table). Falls back to
  "Membre" when no elevated role is held. Not shown for the personal space,
  or for a non-member merely browsing a public/marketplace team pre-join
  (`selectedTeam.is_member`). When `team_admin` is held (always the first
  token — roles are priority-sorted, admin first), the same Shield glyph as
  the `TeamSelectionItem` badge (`color: secondary`, 12px) prefixes the
  label, without that badge's circular background/outline — inline, `gap:
var(--spacing-3xs)`. Personal-space admin has no equivalent yet (the role
  label itself isn't shown there) — left for a follow-up task.
- Backend: new `TeamWithPermissions.my_relations` field — see
  `CONTROL-PLANE-PRODUCT-CONTRACT.md` §26 for why `permissions` alone
  couldn't reliably answer "is this user actually team_analyst".

#### Open UX issues

- Not yet design-reviewed. First functional pass only.

---

### `Toast` / `ToastProvider`

**Location:** `src/rework/components/shared/molecules/Toast/Toast.tsx`
**Provider:** `src/components/ToastProvider.tsx` (rewrites the legacy MUI Snackbar in-place; same `useToast` API)
**Status:** `Approved`

#### Design intent — enterprise monitoring aesthetic

The toast is deliberately styled after the notification patterns found in **Datadog, Kibana, and Splunk**:
high-information-density, zero decoration, color used only as a semantic signal — never as decoration.

**What the component does:**

- A 340px card anchored `bottom-right`, stacking newest-closest-to-corner (`flex-direction: column-reverse`).
- During a guided tour, error toasts remain readable and dismissible above the page veil.
- The **only** colored element is a `3px solid border-left` in the severity color. Background and text are always neutral surface tokens.
- Detail text (the `detail` field) renders in `monospace`, 0.75rem — intentionally log-line aesthetic. Error details read like a console, not a UI message.
- Animation: 140ms opacity fade + 4px vertical lift on enter; 110ms fade-out on exit. Nothing slides or bounces.
- No icons, no progress bar, no colored background fills. Severity is inferred from the left border alone.

**Design rules that must not be regressed:**

| Rule                                         | Why                                                                                                              |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `border-radius: var(--radius-xs)` (4px) only | Larger radii (`--radius-m` = 16px) read as decorative / child-safe. Sharp corners signal a professional tool.    |
| Left border carries all color                | Colored surfaces or icons compete with content and look playful. One semantic signal is enough.                  |
| Detail font: monospace                       | Error messages, API traces, and validation strings come from technical systems. Monospace makes them scannable.  |
| No slide animation                           | Sliding from the edge is theatrical. A fast fade is unobtrusive — the notification informs, it does not perform. |
| No progress bar                              | Progress bars gamify the dismiss timer. Enterprise tools (DD, Kibana) don't use them.                            |

**Severity mapping:**

| Severity  | Left border   | Auto-dismiss                                         |
| --------- | ------------- | ---------------------------------------------------- |
| `success` | `--success`   | 6 s                                                  |
| `warning` | `--warning`   | 6 s                                                  |
| `info`    | `--secondary` | 6 s                                                  |
| `error`   | `--error`     | Manual only — errors persist until explicitly closed |

Error toasts additionally expose a copy-to-clipboard icon button (`content_copy`) for developer convenience.

A toast may offer one `action` (`{ label, onClick }`): a `--primary` text button under the detail that
runs it and closes the toast, e.g. "Open" on a conversation whose answer ended out of sight.

Team model routing shows a success toast after the save succeeds, or an error
toast when it fails, keeping the server's error detail inline in the form.

#### Open UX issues

_(none — design approved at implementation)_

#### Resolved

- **Replaced MUI `Snackbar` + `Alert`** (2026-05-14) — legacy implementation used MUI components styled with `sx` props outside the design token system. Replaced with a zero-dependency CSS-module molecule using only design tokens.
- **Design: enterprise aesthetic** (2026-05-14) — initial implementation used `--radius-m`, colored surfaces, large severity icons, slide animation, and progress bar. Rejected as "toy-like". Final design follows the Datadog/Kibana pattern described above.

---

### `AgentFormModal`

**Location:** `src/rework/components/pages/TeamAgentsPage/AgentFormModal/`
**Status:** `Functional`

Complete create / edit modal for managed agent instances, organized as a clean sub-component tree:

- `AgentFormModal.tsx` — `FormState` ownership; no field rendering. The shell itself is `shared/organisms/SettingsModal/` (see below)
- `AgentFormBody.tsx` — controlled form body; 4-tab layout, create or edit
- `TemplateBrowser/` — responsive card grid for template selection
- `TemplateCard/` — single selectable card with category label, name, clamped description
- `TuningFieldRenderer.tsx` — handles all field types: string, number/integer, boolean (`SwitchRow`), enum (design-system `Select` molecule), secret (password+reveal), url, array (`TagInput` molecule), prompt/multiline (`TextArea`)

When the current team or personal space has exactly one available template,
creation opens directly on the form with that template's defaults. The template
name remains in the subtitle. With multiple templates, step 1 is the template
browser; step 2 is a full-width `ButtonGroup` tab strip (`variant="radio"`,
`size="medium"` - same pattern as the theme/language pickers in
`UserSettingsPage.tsx`) with 4 top-level tabs (#2105, 2026-07-24):

- **Général** — Nom, Rôle, Description, plus every tuning field whose `ui.group` is not `"Prompts"` (the pre-#2105 catch-all "Settings" tab content — `Settings`, `Credentials`, `Document reading`, `Mindmap`, `Grounding`, `Comparison`, `Fallback`, ... — verified against real `fred-agents` templates). No template-side (`ui.group`) changes; purely a frontend regrouping.
- **Prompts** — every `ui.group == "Prompts"` field, unchanged content.
- **Outils** - the Simple view offers two document packs, Attachments and Team documents, each turning on one `document_access` source (`attachments` / `team_documents`). Shared members (document access, tabular, summarize, verbatim, extract) stay while either pack is on; similarity belongs to Team documents only; turning off the last pack deselects document access. Library binding lives under Team documents. A pack reads on when document access is selected and its source is on; legacy configs are read through the source mapping on load, without rewriting the stored selection. In Advanced, the Documents card shows the two source switches first, hides the scope fields while Team documents is off (a hidden `visible_when` gate also hides its dependants), and turning off the last source deselects the card (both sources reset to on). Pack cards are compact for small screens: `radius-s`, 12px padding, a 32px icon, `title-small` / `body-small` text and 32px section headers. They have no switch: the card body is the pack's switch (`role="switch"`, pointer cursor, its own hover), and a separate full-height end segment with its own hover expands the included capabilities. The on state shows through the primary title and icon colors, and a missing admin-enabled capability shows as an error icon next to the title. Inactive pack and Advanced cards use `surface-container-low`, active ones `surface-container` with a 0.5px primary border at 70% (pack cards). Reasoning comes first; turning it on also ticks "on by default". The tab header reads "Activer des capacités pour votre agent" with a "En savoir plus" link to the Help Center Capabilities page; the info banner and the empty "Actions and integration" section are gone; Advanced switches are `small`. An agent without free selection (`supports_capabilities=false`, the Graph default) gets no capability packs: Simple lists its included capabilities under "Inclus avec cet agent" as `CapabilityCard`s with a neutral `StatusBadge` "Incluse" in place of the switch, each with its configuration (Documents keeps the Team documents library-binding control, others the `CapabilityConfigForm`); Advanced shows the same cards with the full config form; an agent that includes nothing shows one neutral empty-state line.
  The **Search the web** pack under **Data and knowledge** selects the native web research capability.
  Capabilities required by the platform are identified in both views. The
  Simple view groups them separately, and the Advanced selection switch is
  disabled while the configuration remains editable. Hovering over or focusing
  a required capability's card header shows that the platform enables it by
  default. Document access requires at least one source while it is imposed by
  the platform.

  **Technical diagrams** appears in Advanced when the current space can use it.
  Its switch starts on for new agents and keeps the creator's choice when the
  creation assistant applies suggested tools.
- **Agent form layout** - 720px max width; small section tabs (equal widths, 36rem) centered over a full-width 50% `outline-muted` divider at mid-height; Name (40%) and Role (60%) share one row. `SettingsModal` exposes `--settings-modal-max-width`, `--settings-modal-header-padding`, `--settings-modal-body-padding-inline` and `--settings-modal-body-padding-bottom`, and its header actions wrap under the title only when they no longer fit in the card.
- **Engagement** — required "Cas d'usage" field (large `TextArea`, label + placeholder, no field-level hint text), persisted as `ManagedAgentInstanceSummary.usage_statement` (screens agent purpose for platform/org risk). A compliance-framing paragraph sits above the textarea ("Afin de garantir la conformité de votre agent aux normes et règlementations en vigueur...", i18n'd) explaining why the field is mandatory.

Edit mode: same 4 tabs → metadata footer (created_by · relative date) → delete button.

Header reorg (#2102, 2026-07-24): dropped the agent icon/avatar and the back button; merged the team name and selected template name into one subtitle line (`"Équipe : <team> · Template : <template>"`, i18n'd — template segment omitted until a template is picked, or in edit mode if the original template is missing); dropped the in-body context bar (template name + category pill). Page backdrop `--surface-container`, form card `--surface-main`, no drop shadow — carried by `SettingsModal` through `FullPageModal`'s `background` prop, and shared since 2026-09-14 with the Knowledge Base settings panel (other `FullPageModal` consumers unchanged).

#### Open UX issues

- **Tuning field groups** — flat scroll within the Général tab; no accordion. Decide if needed for agents with many fields.
- **Template browser on mobile** — grid collapses to single column below ~480px; confirm whether list layout is preferable.

#### Resolved

- **Single-template creation** - the sole template available to the current team is selected automatically, opening the form directly; a later catalog refresh does not replace the person's in-progress form.
- **Template browser** — replaced raw `<select>` with responsive card grid; selected state uses `--primary` border.
- **All field types** — secret, url, prompt, number/integer, enum, boolean (`SwitchRow`), multiline all implemented.
- **Field grouping** — `ui.group` groups fields under labeled sections; ungrouped fields land in Général.
- **MCP tools section** — read-only list of tools advertised by the selected template (display_name or id + require_tools).
- **Header reorg** (#2102) — avatar, back button, and context bar (template name + category pill) removed; team + template now shown as one subtitle line under the title.
- **Template browser container** (#2103) — pod filter + card grid sit inside a titled `--surface-container-low` container ("Sélectionner un template d'agent" + explanatory subtitle, i18n'd). Card border 1px `--outline-muted` (`--outline-muted` on hover, no transition), background fixed `--surface-container` in every state (no hover/selected shift), category/pod labels moved to a card footer. Card name `--font-body-large`/`--primary`, description `--font-body-medium`/`--on-surface`, category/pod labels `--font-label-small`/`--on-surface-muted`.
- **4-tab restructure + Engagement field** (#2105) — see above.
- **Metadata footer** — created_by + relative date shown in edit mode when `created_by` is set.
- **Inline validation** — `submitAttempted` gates required-field errors, including displayName (Général tab), missing required tuning fields (routed to their own tab via `sectionOfField`), a blocking capability config error (Outils tab — e.g. ppt_filler's missing mandatory template, #1903), and usage_statement (Engagement tab); no toast for validation. Every tab with an unmet requirement gets the `ButtonGroupItem` `hasError` dot (a plain `--error`-coloured span, not a Material icon despite the "error_dot" naming convention used to describe it) and `handleSubmit`'s "jump to first error tab" logic covers all four tabs, Outils included. The validation banner ("Complétez les champs marqués d'un \*...") renders directly above the tab strip in `AgentFormBody.tsx`, before the user picks which tab to fix first.
- **State isolation** — `FormState` resets fully on modal close; template change resets tuning values.

---

### `SettingsModal`

**Location:** `src/rework/components/shared/organisms/SettingsModal/`
**Status:** `Functional`

The shell every full-page settings or creation form renders in: `FullPageModal`
(`background="container"`) wrapping one `--surface-main` card — header with
title, optional subtitle and a right-aligned `actions` block, the form as
children, an optional left-aligned `footer` below a rule. Extracted from
`AgentFormModal` on 2026-09-14 so the Knowledge Base settings panel is the same
object on screen rather than a copy of it.

**Not for a couple of questions** — that is `molecules/Dialog`, the app's
central centred dialog (scrim, Escape/Enter/click-outside, `maxWidth`).
`KnowledgeBaseFormModal` uses both in sequence: `Dialog` asks for a name and a
source, and choosing a source turns the panel into this page, which renders
what that source declared.

Takes focus onto the card itself when opening leaves focus on `document.body` —
a panel whose fields are all disabled (the read-only Knowledge Base view)
autofocuses nothing otherwise, stranding a keyboard user behind an
`aria-modal` overlay. A form with its own autofocused first field keeps it.

#### Open UX issues

- **No height cap** — the card grows with its content and the page scrolls it,
  so a very tall form scrolls its header (and its Cancel/Save) off the top.
  Inherited from `AgentFormModal`, which has always behaved this way.
- **`ManageCategoriesDialog` is a third copy** — it hand-rolls a centred
  card/header/footer at `min(32rem, …)` over `FullPageModal`, which is what
  `molecules/Dialog` already is. It belongs there, not here.

---

### `TeamUsagePage`

**Location:** `src/rework/components/pages/TeamUsagePage/TeamUsagePage.tsx`
**Status:** `Functional`

`/team/:teamId/usage`, named **Analytics** in the team settings nav and page title for a team
admin, like the platform page, and **My usage** (fr: Ma consommation) for everyone else. A team admin (`useTeamCapabilities().canReadAnalytics`, non-personal
team) gets `AnalyticsView` in `mode="team"` with `teamIds=[teamId]`: the platform analytics
tabs without Technical, no scope selector, cross-team tiles hidden (active teams, team share,
teams table, teams feeding a corpus, corpus searches; the Teams tab shows the team's own member
tiles), the team export, and a last tab with the viewer's own usage (`PersonalUsage`). Anyone else,
and any personal space (plus personal skills), sees only `PersonalUsage` under a plain header
with the analytics periods. `PersonalUsage` reads the `self_scoped` `user_token_usage_*` presets;
`TokenUsageImpact` shows their CO2e/kWh and the euro cost. In-page gating only
(`FRONTEND-AUTHZ-PATTERN.md`). The sidebar keeps the Team Settings tab list on this route.
The token chart follows the page-level date range and retains its interval
badge. Its Y axis and hover values use compact k/M labels, as do the personal
by-agent and by-model token charts.

#### Open UX issues

- Not yet checked against a live stack as a team admin.

---

### `PageHeader`

**Location:** `src/rework/components/shared/molecules/PageHeader/PageHeader.tsx`
**Status:** `Functional`

The single canonical page-title row — `<h1>` + optional subtitle + optional `filters` (next to
the title, 2026-10-28) + optional right-aligned `actions` + optional `breadcrumb` (full-width row above the title) + optional `tabs` (full-width
row below the title/actions row). This is the only place a page-level title should ever be
rendered — no page should hand-roll its own `<h1>`/`<h2>` page title. Vertically centers the
title against `actions` when there's no subtitle; aligns to the top when there is one, so
`actions` sits at the title's baseline instead of drifting toward the two-line block's middle.

Extracted 2026-07-30 (commit `e01d0b47`) because `TeamUsagePage`, `TaskActivity`, and the team
Evaluations view had each hand-rolled a slightly different heading level/subtitle placement.
Extended 2026-07-31 with the `breadcrumb`/`tabs` slots and retrofitted onto every remaining
admin-scope and team-admin-scope page in the same pass, so platform-admin and team-admin pages
now share one consistent header pattern instead of diverging per page:

| Page                                                   | Slots used                                                                               |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| `TeamUsagePage`                                        | as `AnalyticsPage` without scope for a team admin; else title, actions (`TimeRangeSelector`) |
| `TaskActivity` (platform Activity + team Activity tab) | title, subtitle                                                                          |
| `AnalyticsPage`                                        | title + info, filters (scope + user filter + `TimeRangeSelector`), actions (export), tabs (`ButtonGroup`) |
| `CorpusAuditPage`                                      | title, subtitle, actions (refresh + Fix)                                                 |
| `SelfTestPage`                                         | title only                                                                               |
| `FeaturesPage`                                         | title, subtitle, tabs (kind-filter `ButtonGroup`)                                        |
| `MigrationPage` (Platform data)                        | title only (Kea cutover breadcrumb link removed with the Kea migration cleanup, 2026-09) |
| `AdminTeamsPage`                                       | title only (new — page previously had no page-level header)                              |
| `TeamSettingsMembers`                                  | title, actions (search + `LeaveTeamButton` + Add members)                                |
| `TeamSettingsParameters`                               | title only (new)                                                                         |
| `TeamSettingsRouting`                                  | title only (new)                                                                         |

The two usage dashboards keep their header (title, filters, tabs) out of the scroll: the page is
a flex column whose body alone scrolls (2026-10-27; this replaced the `sticky` mode). The
`TimeRangeSelector` in those headers sizes to its label (12ch to 28ch) and steps the range back/forward with ‹ › (calendar
presets by a whole day/week/month, rolling and custom ranges by their length - 3 and 12 months from the same day, clamped to a shorter month's last day - weeks
starting Monday; a page may pass its own `presetKeys`) and ends its dropdown with a month timeline: current month on the right, older months
loaded as you scroll left, each year labelled once above its months.

Known deliberate non-adoption: `FeaturesPage`'s Tools/Agents/Models control is `ButtonGroup
variant="radio"` (a mutually-exclusive filter), not `variant="tabs"` (a content-switcher) —
visually similar but semantically different ARIA roles; kept as `radio` since it is in fact a
filter, not a tab strip.

#### Open UX issues

- No lint rule enforces `PageHeader` usage — a new or edited page can still hand-roll a title.
  Consider an eslint rule or code-review checklist item if regressions show up again.

---

---

## CHAT-05 atoms (Wave 1 + additions)

---

### `ThinkingDots`

**Location:** `src/rework/components/shared/atoms/ThinkingDots/ThinkingDots.tsx`
**Status:** `Approved`

Three 6px circles with a staggered wave animation (`0s / 0.15s / 0.30s` delay),
`--on-surface-retreat` colour. Shown in `AssistantMessage` when `isStreaming && !text` — the
agent is processing but no text has arrived yet (tool calls running, model warming up, etc.).
Dismissed automatically the moment the first text delta arrives.

**Design rules that must not be regressed:**

| Rule                           | Why                                                                            |
| ------------------------------ | ------------------------------------------------------------------------------ |
| Wave animation, not blink      | A blink cursor signals "type here". Dots signal "something is computing".      |
| `--on-surface-retreat` colour  | Subtle — does not compete with the response text that follows.                 |
| Hidden as soon as text arrives | The dots and the text must never coexist. Swap is instant.                     |
| No label ("Thinking…")         | Labels go stale (the agent may be retrieving, not thinking). Dots are neutral. |

#### Open UX issues

_(none — approved at implementation)_

#### Resolved

- **Implemented as replacement for `StreamingCursor` thinking state (2026-05-18)**.

---

### `IndicatorDot`

**Location:** `src/rework/components/shared/atoms/IndicatorDot/IndicatorDot.tsx`
**Status:** `Functional`

Coloured status dot. The `status` prop maps to a semantic color token via a `STATUS_COLOR` lookup table (`idle → --on-surface-retreat`, `active → --success`, `warning → --warning`, `error → --error`, `streaming → --primary`). The `streaming` status adds a CSS pulse animation via `data-status="streaming"`.

#### Open UX issues

- **Pulse animation speed** — 1.2 s infinite ease-in-out. Validate with designer: is this too fast (distracting) or too slow (unnoticeable) in the context of a live streaming session?
- **Size options** — single size (`10px`). If used as a connection-status indicator in a header or sidebar, a smaller `6px` variant may be needed.

#### Resolved

_(none yet)_

---

### `AccentBar`

**Location:** `src/rework/components/shared/atoms/AccentBar/AccentBar.tsx`
**Status:** `Functional`

Left-border block wrapper. `AccentColor` prop (`primary | success | warning | error | info`) sets `--accent-color` which drives a `4px solid` left border. Content renders in `children`. No background fill.

#### Open UX issues

- **Border width** — 4px is typical for blockquote-style accents. Confirm the width is appropriate when `AccentBar` is used inside dense agent option panels vs. wide chat layouts.

#### Resolved

_(none yet)_

---

### `RestrictedBadge`

**Location:** `src/rework/components/shared/atoms/RestrictedBadge/RestrictedBadge.tsx`
**Status:** `Functional`

Non-interactive lock icon + label. Uses `material-symbols-outlined` `lock` icon at 14px, `--on-surface-retreat` color, `--surface-container-high` background pill.

#### Open UX issues

- **Label truncation** — no max-width set. Validate with long label text (`"Administrateur seulement"`) inside narrow `SourceCard` widths.

#### Resolved

_(none yet)_

---

### `BetaBadge`

**Location:** `src/rework/components/shared/atoms/BetaBadge/BetaBadge.tsx`
**Status:** `Functional`

Compact, non-interactive text-only Beta pill: full radius, small emphasized label typography, and paired `--tertiary-container` / `--on-tertiary-container` colors in both themes. The team sidebar aligns it at the right of the Wiki and Knowledge Base menu labels, rather than in the Wiki page header. Knowledge Base navigation requires both team permission and a non-empty list of definitions enabled by administration for the current team; availability that is not yet known stays hidden. An enabled definition is sufficient even before an instance is created. Navigation follows definition enablement even when older instances remain; this does not delete them or change their API access. Availability refreshes every 60 seconds and on window focus, in addition to same-session admin cache invalidation; a failed refresh keeps the last known answer rather than making the entry flap. The Knowledge Base card opens Documents with the existing neutral outlined Button and folder icon; the animated spectrum border remains specific to the agent conversation action.

For agents with selectable capabilities, the editor shows the badge beside `ppt_builder` and `word_template` in both Simple and Advanced views.

#### Open UX issues

- **Label truncation** — no max-width set, same open question as `RestrictedBadge`.

#### Resolved

_(none yet)_

---

### `NumberedChip`

**Location:** `src/rework/components/shared/atoms/NumberedChip/NumberedChip.tsx`
**Status:** `Functional`

Renders as `<button>` when `onClick` is provided, `<span>` otherwise. Square pill, `--primary` background, white text. Used as source reference badges in `AssistantMessage`.

#### Open UX issues

- **Active state** — no visual distinction between active (currently selected source) and inactive chips. `SourceCard` active state is tracked in `AssistantTurn`, but the chip itself has no visual feedback. Decide if chips should also show an active ring.
- **Hover state** — `<button>` variant has a `background-color` transition but no distinct hover token. Confirm with designer.

#### Resolved

_(none yet)_

---

### `FaviconIcon`

**Location:** `src/rework/components/shared/atoms/FaviconIcon/FaviconIcon.tsx`
**Status:** `Functional`

`<img>` that falls back to `material-symbols-outlined` `description` icon on `onError`. 20×20 px, `object-fit: contain`.

#### Open UX issues

- **Fallback legibility** — the `description` material icon is generic. Consider a `language` (globe) icon as fallback for web URLs and `description` only for local documents.
- **CORS failures** — favicon URLs from external domains may be blocked by CORS. The `onError` fallback handles this gracefully, but the result is that all external sources look the same. Discuss with backend whether favicons should be proxied.

#### Resolved

_(none yet)_

---

## CHAT-05 molecules (Waves 2–4)

---

### `CollapsibleBlock`

**Location:** `src/rework/components/shared/molecules/CollapsibleBlock/CollapsibleBlock.tsx`
**Status:** `Functional`

Expand/collapse section with animated height. Supports both controlled (`open`/`onOpenChange`) and uncontrolled (`defaultOpen`) modes. Chevron rotates 90° via `data-open` attribute. Height animation uses `useRef<HTMLDivElement>` + `requestAnimationFrame` for the close transition.

#### Open UX issues

- **Animation jank** — `requestAnimationFrame` approach works but may jitter on slow devices when closing a tall section. Consider CSS `@keyframes` on `max-height` as an alternative if complaints arise.
- **Focus management** — when collapsing with keyboard (`Enter` on the trigger), focus stays on the trigger. Confirm this is correct; some patterns move focus to the first child on open.

#### Resolved

_(none yet)_

---

### `HorizontalScrollRow`

**Location:** `src/rework/components/shared/molecules/HorizontalScrollRow/HorizontalScrollRow.tsx`
**Status:** `Functional`

Horizontal scroll container with gradient fade overlays at left/right edges. ResizeObserver + scroll listener drive `data-fade-left`/`data-fade-right` data attributes. Gradient uses `--scroll-fade-bg` CSS variable (falls back to `--surface-container-lowest`). Callers set `--scroll-fade-bg` on their wrapper if background differs.

#### Open UX issues

- **Keyboard scrollability** — the scroll row has no tab stop of its own; individual children are focusable. Confirm that keyboard users can reach off-screen children via Tab without needing horizontal scroll input.
- **Fade width** — 32px gradient fade. Confirm visibility of the fade on dark theme backgrounds.

#### Resolved

_(none yet)_

---

### `ActionBar`

**Location:** `src/rework/components/shared/molecules/ActionBar/ActionBar.tsx`
**Status:** `Functional`

Row of icon buttons with tooltips. `opacity: 0` by default; parent controls visibility via `.turn:hover .actions { opacity: 1 }`. `alwaysVisible` prop overrides to `opacity: 1` for accessibility fallback.

#### Open UX issues

- **Touch / mobile** — hover-reveal pattern is invisible on touch devices. Discuss whether a long-press or a permanent reduced-opacity state is needed for mobile.
- **Tooltip delay** — using native `title` attribute. If the DS tooltip component is adopted, replace for consistent positioning and delay control.

#### Resolved

_(none yet)_

---

### `InlineDrawer`

**Location:** `src/rework/components/shared/molecules/InlineDrawer/InlineDrawer.tsx`
**Status:** `Functional`

Non-blocking right-side panel. `position: fixed`, slides in from the right via `transform: translateX(100%)` → `translateX(0)`. ESC key closes. `--drawer-width` CSS variable, default `480px`. Does not trap focus (main content stays interactive).

Escape dismisses one layer at a time. An open Select or Tooltip handles the
key on the body before it reaches the drawer on the document. The drawer
handles the next Escape before the guided tour on the window, even when
the user opened the drawer during the tour.

Push layout supports opt-in drag-to-resize (`resizable` prop, 2026-07-22): a col-resize
grip on the left edge, bounds 320–900px capped at 45vw, width persisted per
`persistKey` — the legacy chat's `ResizablePaneShell` UX ported to the rework.
`CapabilitySidePanelHost` enables it with one shared key, so the
writable-document editor and the PPT preview panels share a persisted width.
Hidden below the 768px breakpoint (push drawers go fixed full-width there).

Generated file panels share an expand and restore action beside their close
button. The expanded drawer takes the full conversation area, including the
space used by the launcher rail, while the left sidebar retains its state.
The previous split width and the open file are preserved on restore. In
narrow windows the drawer already fills the viewport. Word and PowerPoint
scale their PDF canvas resolution down on very wide displays to cap memory
use while the displayed page follows the panel width.

Opt-in **floating-card** variant (`floating` prop, push layout, 2026-08-06): the panel detaches
into a card inset from every edge — single `outline-muted` 1px border, `--radius-m` (16px)
corners, subtle `--shadow-s` — dropping the flush edge border and the header divider. Width stays
fixed during the open animation so content doesn't reflow. First consumer: the document-scope
panel (see "Document-scope side panel"). Default push panels stay flush: full page height, square
corners, a 1px `outline-muted` left divider, no top/bottom inset (2026-09-01 — previously a
`--radius-m` rounded card with a small top/bottom margin and a transparent left edge).

#### Open UX issues

- **Focus trap** — deliberately no focus trap (main content stays interactive per RFC §2.5). Confirm with accessibility review: WCAG 2.1 SC 2.1.2 applies to modal dialogs, not drawers; but screen reader users should be informed the drawer is open.
- **Mobile** — `480px` fixed width covers most of the screen on narrow viewports. Need a `100vw` breakpoint below ~600px.
- **Overlay backdrop** — no backdrop, per RFC "no blocking modals". Confirm with designer whether a light scrim (opacity 0.2) behind the drawer would help orient users without feeling modal.

#### Resolved

_(none yet)_

---

### `SourceCard`

**Location:** `src/rework/components/shared/molecules/SourceCard/SourceCard.tsx`
**Status:** `Functional`

The card shows a favicon, an optional index and a restricted badge when applicable.
For long filenames, the answer card and the search trace card shorten the stem
and keep the extension visible. Hover over the filename or open the details
dialog to read the full name. The optional
subtitle shows one folder path, the attachment label, or a
source location. It renders as a `<button>` when `onClick` is provided and as a
`<div>` otherwise.

#### Open UX issues

- **Card width** — fixed `200px`. May be too narrow for long document titles and too wide for a compact sources row. Consider `min-content` / `max-content` constraints.
- **Active visual state** — when the corresponding source is active (`activeSourceIndex === i + 1` in `AssistantTurn`), the card has no visual change. Requires a CSS class or `data-active` attribute passed from the parent.

#### Resolved

_(none yet)_

---

### `ContextualPicker`

**Location:** `src/rework/components/shared/molecules/ContextualPicker/ContextualPicker.tsx`
**Status:** `Functional`

Generic `<T extends string>` pill-chip trigger + `MenuPopover`/`MenuPopoverItem` options popover anchored above the chip (`position: absolute; bottom: calc(100% + spacing-xs)`, same "opens above" grammar as `ComposerActionsMenu`). Chip: 32px height, fully rounded (`--radius-full`), `--surface-container-low` background, `--font-label-medium` in `--on-surface-retreat`, 18×18px icon; hover lightens via `--state-on-surface-hover`; open state (`data-open`) shows `--primary` text/icon over a `--state-primary-selected` background layer (a `primary`-tinted 16%-opacity overlay — the same token vocabulary as every other state layer in the app, not a one-off value). Self-contained `open` state (unlike `EnumSelectRow`'s externally-coordinated `open`/`onToggle`): each chip closes itself on outside mousedown or Escape, so multiple chips can sit side by side without a shared "one open at a time" coordinator — clicking a sibling chip already lands outside the first one's container. Full ARIA: `role="listbox"`/`role="option"` on the popover, `aria-haspopup`/`aria-expanded`/`aria-label` (`"{title}: {current value}"`) on the trigger. `ArrowUp`/`ArrowDown`/`Home`/`End` roving-tabindex navigation across options, mirroring `EnumSelectRow`'s pattern.

The trigger is wrapped in the shared `Tooltip` atom (`text={title}`) — the chip itself only shows
the current _value_ ("Hybride"), the setting's _name_ ("Recherche") shows on hover/focus via the
tooltip. `Tooltip` has no built-in show delay (toggles on `onMouseEnter`/focus immediately), so
this is an instant tooltip with no extra wiring needed. The wrapper stays mounted unconditionally
(not gated on `open`) — swapping it in/out based on `open` would remount the trigger `<button>`
and drop the focus `triggerRef.current?.focus()` restores after Escape/selection. Because the
tooltip can technically still be visible for a moment right after a click (pointer hasn't left the
chip yet), `.menu`'s `z-index` (1600) sits above `Tooltip`'s (1500, `Tooltip.module.scss`) so the
options popover always wins the stack when both are present.

First consumer: the composer's option chips (`ComposerOptionChips`, `features/capabilities/`) — see "Composer option chips" above for which chat-turn settings are currently chipped vs. shown as a tune-menu row instead (`ComposerControlSlot`); that split is iterated on regularly.

#### Open UX issues

- **Multi-select variant** — not implemented; single-value only. If a future control needs multi-select, a new variant is needed.

#### Resolved

- **Implemented (2026-08-05)** — this entry described `ContextualPicker` as already built since the CAPAB-01 chat-turn-control extraction, but the path never existed on disk; the composer instead reused `SettingChip`/`EnumSelectRow`/`MenuPopover` directly. This is the first real implementation, built for the composer option chips (search mode / scope).
- **Instant tooltip for the setting name (2026-08-06)** — added so the chip can stay compact
  (value only) without losing discoverability of which setting it controls.

---

### `SessionTitleEditor`

**Location:** `src/rework/components/shared/molecules/SessionTitleEditor/SessionTitleEditor.tsx`
**Status:** `Functional`

The conversation title uses a text cursor and a subtle background on hover.
Long titles truncate and keep their full accessible name. Activating the title
replaces it with a focused single-line field at the same position. The field
grows with the text up to the available width and opens at the start of the
title. Enter or leaving the field saves a changed, nonempty title. Escape
discards the edit. Enter and Escape return focus to the title. Tab navigation
shows its focus outline.

#### Resolved

- **Inline input replaced with popup card** (2026-05-24) — previous inline `<input>` used `--font-title-large` (22px) and created a layout shift. Replaced with anchored popup using `TextInput` + `Button` atoms.

---

### `RichInputField`

**Location:** `src/rework/components/shared/molecules/RichInputField/RichInputField.tsx`
**Status:** `Functional`

Auto-growing textarea with optional `topSlot`, `leftSlot`, `rightSlot`, and `showSendButton`. Height grows with content up to `maxHeight` (200px default); `overflowY` switches from `hidden` to `auto` at max height. Enter (no Shift) sends; Shift+Enter inserts newline. `.bar` uses a gradient fade (`transparent` to `--surface-main`) above an active thread. `ManagedChatPage` removes the bar background in the initial empty state.

#### Required composer-control pattern

Routine per-turn chat settings belong in or immediately above `RichInputField`,
not in a full-height page drawer. This includes search policy, RAG scope,
active library count, attachment count, and similar controls that affect the
next user message.

Target shape:

- compact chips in a slim `topSlot` settings row, e.g. `Hybrid`,
  `Corpus + web`, `3 libraries`
- `leftSlot` is reserved for one small icon/control such as attach-file; do
  not place a multi-chip settings cluster there because it compresses the
  textarea
- each chip opens an anchored popover sized to its task
- single-choice popovers close after selection
- multi-select library popovers stay open until dismissed and show selected
  libraries as quiet chips
- chips must remain visually lighter than assistant reply text and the composer
  text area
- chips may wrap inside the settings row, but the textarea must keep a
  comfortable typing width on desktop, tablet, and mobile
- no routine setting may open a full-height drawer or cover the answer body by
  default

Drawers remain valid for source detail, debug traces, raw response detail, and
admin diagnostics.

#### Open UX issues

- **Paste large content** — pasting 1000+ character text may cause a brief layout shift as the textarea jumps to max height. Not a bug, but worth validating visually.
- **Placeholder visibility** — the native `<textarea>` placeholder uses `::placeholder` pseudo-element. Confirm it uses `--on-surface-retreat` and is legible on all backgrounds.

#### Resolved

- **Re-click after reply** (2026-05-24) — textarea lost focus when `disabled` transitioned `true → false` at end of streaming. Fixed with `useEffect` on `disabled` that calls `textareaRef.current?.focus()`.
- **Square background on input bar** (2026-05-24) — `.bar` had a solid rectangular background making the field look trapped in a box. Replaced with a gradient fade and added `box-shadow` on `.field` for a floating appearance.
- **Routine options moved to composer topSlot** (2026-05-24) — `AgentOptionsPanel` full-height right overlay removed. Libraries, search policy, and RAG scope moved into the composer instead of a full-height drawer. This entry originally named the destination `ComposerSettingsControls`, which was never built under that name — libraries went to a document-scope row in the "tune" popover (`ComposerControlSlot`), and search policy/RAG scope landed as `topSlot` rows there too until 2026-08-05, when they moved again into standalone `ContextualPicker` chips (`ComposerOptionChips`) — see the "Composer option chips" entry above.
- **Settings cluster no longer compresses textarea** (2026-05-24) — the settings controls moved from `leftSlot` to `topSlot` (dedicated row above/alongside the textarea). Textarea now has full composer width.
- **`compactLayout` removed (2026-08-06)** — `RichInputField` had a `compactLayout` prop that rendered a single-line inline row (textarea beside `leftSlot`) instead of the full multi-line layout, used only by `ManagedChatPage` for the empty "new conversation" state. Removed at the developer's request so the composer has the exact same structure (multi-line textarea + full `bottomRow`) in both the empty and mid-conversation states — `ManagedChatPage` now reuses the same `composer` element unconditionally. The now-unused `.inlineRow` CSS class was deleted with it.
- **Documents chip stays interactive on empty scope** (2026-06-12) — when `documents_selection` is enabled, the Documents chip must always open. Empty scope messaging is explicit: "Select a library first." when the library picker is visible but empty, and a configuration warning when documents are enabled without any library picker or bound library.
- **IME composition guard** (2026-05-24) — `handleKeyDown` now checks `!e.nativeEvent.isComposing` before calling `onSend`. CJK composition Enter no longer triggers send.

---

## CHAT-05 organisms (Waves 6–7)

---

### `UserTurn`

**Location:** `src/rework/components/shared/organisms/UserTurn/UserTurn.tsx`
**Status:** `Functional`

`UserMessage` + `ActionBar` (copy, optional edit). `.turn` has `position: relative`; hover shows actions. Edit action passes `onEdit` prop through to the action bar.

Copy is the same affordance as `AssistantTurn`'s (#2336): `content_copy` flips to `check` for
2s, no toast, no colour change. A second click inside that window restarts it rather than being
cut short by the first click's timer, and the pending revert is dropped on unmount. The payload
is `writeText` of the raw message: user messages are plain text, so none of the assistant side's
email-safe HTML serialisation applies.

A failed clipboard write is deliberately silent — the icon not flipping _is_ the feedback, and
the API only fails in degraded contexts a toast would not fix (a denied permission rejects; a
non-secure origin has no `navigator.clipboard` at all, so the property access throws
synchronously and never reaches a `.catch`). Both turns get this from
`clipboardUtils.writeRichClipboard`, which wraps every path in `try` — `UserTurn` calls it with
no HTML, which is the same call `AssistantTurn` makes when it has no rendered node to serialise,
and writes `text/plain` only.

The `copied` flag and its 2s revert live in `core/hooks/useCopyConfirmation.ts`, shared by both
turns. It knows nothing about the clipboard on purpose: its predecessor bundled the write with
the flag, which hardcoded `writeText` and made it unusable by the assistant side — see Resolved
below.

Unlike `AssistantTurn`, the bar is **not** `alwaysVisible`. The assistant's is a footer toolbar
under the reply, where hover-only made it easy to miss (#2336); these sit beside a right-aligned
bubble and include Edit, so pinning them visible on every user message in a thread is a louder
change — deliberately left as its own call (see Hover zone below).

#### Open UX issues

- **Edit action** — `onEdit` prop exists but is not wired in `ConversationThread` yet. When wired, confirm that editing a message and re-sending correctly creates a new branch in the message tree.
- **Hover zone** — the hover area is the full `.turn` div. On mobile, confirm touch events correctly show/hide the action bar. Decide at the same time whether this bar should follow `AssistantTurn` and become `alwaysVisible`.

#### Resolved

- **Converged onto the shared copy affordance (2026-08-13, #2359)** — the copy button shipped
  here (#2339) and on `AssistantTurn` (#2336) in the same week, as two separate implementations:
  a hand-rolled `IconButton`/`Tooltip` row driven by a bespoke `useCopyToClipboard` hook, with a
  `success`-coloured check, a `copy-pop` scale keyframe and a 1.5s revert — against the
  assistant's `ActionBar`, plain check, 2s revert. Same interaction, two visual languages,
  depending on who wrote the message. This section already described `ActionBar`, so the code
  was also diverging from its own doc. `UserTurn` now renders `ActionBar`, and the keyframe is
  deleted.

  `useCopyToClipboard` is deleted too, replaced by `useCopyConfirmation`. The distinction is
  the point: the old hook bundled the clipboard _write_ with the confirmation flag, which
  forced it to hardcode `writeText` — unusable by the assistant side, which writes email-safe
  HTML. Unshareable by construction, so it was reimplemented per turn and the copies drifted.
  The new hook holds only the flag and its timer, so both turns really do share it, and the
  write goes through `writeRichClipboard` on both sides.

---

### `ConversationHeader`

**Location:** `src/rework/components/shared/organisms/ConversationHeader/ConversationHeader.tsx`
**Status:** `Not active — kept for potential reuse`

Previously used in `ManagedChatPage`. Replaced by the floating topBar pattern (2026-05-24): `SessionTitleEditor` + `TogglePanelButton` placed directly in `ManagedChatPage` as a `position: absolute` overlay with `pointer-events: none` on the wrapper. No dedicated header bar exists in the chat page.

#### Open UX issues

_(none — component not in active use)_

#### Resolved

- **Replaced by floating topBar** (2026-05-24) — the persistent header bar created visual fragmentation ("squares"). Removed in favour of a zero-weight overlay following the claude.com pattern.

---

### `ConversationThread`

**Location:** `src/rework/components/pages/ManagedChatPage/ConversationThread/ConversationThread.tsx`
**Status:** `Functional`

Page-local composition that maps `ThreadMessage[]` to `UserTurn` / `AssistantTurn` / `HitlPrompt` inside `ChatMessagesArea`. Lives under `pages/` — may legally import shared organisms.
`ThreadMessage` type lives in `src/rework/types/thread.ts`.

Completed assistant replies with a durable checkpoint offer **Branch from this
reply** in their action bar. The new session uses the source title. Its sidebar
row shows a fork icon and an indeterminate spinner while the Control Plane
reports preparation. The branch opens automatically if the user is still
viewing the source when the reservation returns. The same centered spinner and
disabled composer appear for local and Temporal forks during reservation,
preparation and the initial load of the transcript and attachments. Other conversations remain accessible. A queued command shows
no spinner until reservation begins. The chat shows retryable failures inline
and links to the source
when it is available. Deleted or unavailable source labels are plain text.
The copied transcript preserves prose and shared citations and hides file
actions from the source session. While switching conversations, file cards
and their panels use only the messages owned by the open conversation.
The advanced chat tour points to the action when it is present.

#### Open UX issues

- **Loading skeleton** — `isLoading` state shows a `chatbot.loadingHistory` text hint while history fetches. A message skeleton (3 alternating user/assistant placeholder rows) would reduce layout shift on history load.

#### Resolved

- **Hierarchy debt** (2026-05-24) — moved from `shared/organisms/` to `pages/ManagedChatPage/ConversationThread/`. Organism→organism imports eliminated. `ThreadMessage` extracted to `@rework/types/thread`.
- **Empty state** (2026-05-24) — `ChatMessagesArea` renders `t("chatbot.startConversationHint")` when `!isLoading && isEmpty`. EN + FR translations present.
- **Welcome stage flashed on the way into a conversation (2026-09-11)** — entering an existing
  conversation showed the "start a new conversation" stage for the moment between the click and
  the messages landing. Emptiness alone does not mean empty: the page now waits for the history to
  answer (`isHistorySettled`) before claiming a conversation has nothing, and shows the loading
  state until then. A chat with no session id is settled on the spot — it has no history to
  resolve, and making it wait would put a spinner in front of the one screen that is empty by
  nature.
- **Welcome agent card hid the description (2026-10-29)** - the card showed only the name and a
  one-line truncated role, so the agent's capabilities and prerequisites were invisible. The card
  hugs its content, up to 560px wide, in three columns: icon, name and role (13rem max), then the
  visible description. Text wraps, and descriptions scroll past 12rem with keyboard access. Below
  600px of viewport width, the description moves under the icon and identity. The name, role,
  and description also reveal their full values on hover.

---

### `ManagedChatPage` composition

**Location:** `src/rework/components/pages/ManagedChatPage/ManagedChatPage.tsx`
**Status:** `Functional`

Page composition (`.page` is a **flex row**, 2026-09-01): `[ .pageBody (flex:1) ][ launcher rail ]`.
`.pageBody` (flex row) holds the `.leftStack` on the left and the push drawers (capability /
attachments / document-scope) on the right. `.leftStack` is a flex column — the `topBar` (holding
`SessionTitleEditor`) above, the `.contentRow` → main column (`chatArea` scroll container + sticky
composer) below. An opening push drawer reflows the **whole left stack, header included**, so the
drawer spans the full page height for better viewer visualization (changed 2026-09-01 — previously
the drawers lived inside `.contentRow` and reflowed only the content, the panel sliding **under**
the full-width header; before that again the header lived inside the main column and shrank on
open). The `topBar` is an inset rounded card — `--radius-s` corners, 12px top/left/right margin,
flush bottom (2026-09-01). Its right side offers a **New conversation** outlined icon button
(`add_comment`, with a tooltip) when a session is open. The action clears the session selection
for the same agent and leaves the previous conversation available in the sidebar; a new session
is created on first send. Its spectrum border appears on hover or keyboard focus and stays still
at rest and with reduced motion. Every empty conversation, however it was started, shows the agent's
icon, name, and role above the greeting, stacked and centred in an `outline-muted` bordered box (a stable 200px width and 144px minimum height, shrinking to fit narrow screens; `radius-m`, `spacing-m` padding; round `secondary-container` icon,
name in `title-medium`, role in `body-medium`; long labels truncate and reveal their full text on hover), because the header's agent name is easy to miss; the `topBar` itself is hidden until the first send binds a session (an existing session with an empty history keeps it). The launcher rail is a **page-root in-flow column** at the far right
(see "Capability side-panel launcher rail"), not part of `.pageBody`. The composer is
built once (a single `composer` element) and placed either centered in the empty "new
conversation" state or in the sticky `inputOverlay` mid-conversation — same structure both times
(2026-08-06, see `RichInputField`'s "Resolved" entry). `topSlot` holds `ComposerOptionChips` —
currently just RAG scope, see "Composer option chips" (`COMPOSER_CHIP_WIDGETS` changes as
placement is iterated on); `leftSlot` holds the add/tune `ComposerActionsMenu` buttons (search
policy, document scope, reasoning, library selection, when the agent exposes them). No
`AgentOptionsPanel`, no `ConversationHeader`.

The empty chat chooses a short invitation to start the conversation, with more weight on
contextual prompts. The first of Home and empty chat to display the given name keeps it during
in-app navigation until the next page load. Unnamed greetings leave the other screen free to
use the name. When the last Home heading included the time of day, contextual chat prompts name
the current weekday.
Opening the chat directly, refreshing it, or coming from a neutral or calendar-based Home
greeting favors the time of day. The time windows start at 05:00 (morning), 12:00 (lunch),
13:00 (afternoon), 18:00 (evening) and 22:00 (night). Night prompts use "tonight" in English
and "cette nuit" in French. General invitations to start or finish a task work at any hour.
The prompt stays fixed while the welcome is on screen. Tab storage lets the next draw prefer
a different prompt and skip the previous text when another line is available.

When a conversation link's session lookup returns 404, the page shows
"This conversation isn't available." and stops polling that session or checking
it on window focus. While the lookup is cached, reopening the link during an
outage keeps the same notice. A successful lookup restores the conversation.
When the team agent list confirms the agent is available,
**Start a new conversation** opens an empty chat with the
same agent. Temporary lookup failures on other conversations retain their usual
retry behavior.

#### Open UX issues

_(none — all prior issues resolved below)_

#### Resolved

- **Options drawer retired** (2026-05-24) — `AgentOptionsPanel` full-height right overlay removed. Search policy, RAG scope, and library selection moved into the composer instead (see `RichInputField`'s "Resolved" entry for exactly where each landed and when).
- **Composer settings placement** (2026-05-24) — settings controls moved from `leftSlot` to `topSlot` (dedicated row above/alongside textarea). Textarea has full composer width.
- **Persistent setting summary** (2026-05-24) — active search policy and RAG scope are always visible as chips in the `topSlot` settings row, even while reading a reply.
- **Drawer role narrowing** (2026-05-24) — right-side drawers reserved for deep inspection only (source detail, debug, admin diagnostics). Routine controls do not use drawers.
- **Conversation files drawer** (2026-06-11) — attachment chips remain the transient per-turn affordance above the textarea, while persisted conversation files now live in a dedicated right drawer opened from a badge button next to the paperclip. This keeps routine composer controls lightweight while still exposing reload-safe file preview/delete flows.
- **Same composer structure in the empty and mid-conversation states** (2026-08-06) — the empty "new conversation" state used to render the composer with `compactLayout` (single-line, buttons inline with the textarea); it now renders identically to the mid-conversation composer (multi-line textarea + full `bottomRow`) per the developer's request. See `RichInputField`'s "Resolved" entry.

---

### Images attached to a sent chat message (2026-12-07)

Each image preview sits above the user bubble that sent it. For several images,
up to three real thumbnails form a compact fan tucked behind the bubble, inset
from its right edge. The fan spreads on hover or keyboard focus. The count
covers the full set and moves with the front thumbnail.
Selecting the thumbnail or fan opens the standard dialog and selects the first
image with a preview reference when available. Its height stays fixed as users
change images and is capped by the viewport. A scrollable thumbnail row and
previous and next chevrons let users select other images. Clicking outside the
dialog or pressing Escape closes it and returns focus to the trigger. The
Advanced chat tutorial describes the controls when a fan or thumbnail is present.

The thread matches the turn's attachment IDs to the current session inventory.
Thumbnails fetch the existing authorized preview only when visible or open in
the dialog. They release the image bytes when they leave view or the session
changes. An image missing from the loaded inventory is marked as deleted.
Deleted or unavailable thumbnails show a broken-image icon and keep the file
name available in the tooltip and viewer. When every image on a message is
deleted, the fan keeps its shape and count and shows a deletion label next to it.
The bubble shows attachment chips for other file types.

### `SessionAttachmentsDrawer`

Successful uploads show the ready status. The drawer renders the stored
preview, which may be abbreviated. See
[Reading conversation attachments](../design/DESIGN.md#reading-conversation-attachments)
for agent behavior and conversion limits.

**Location:** `src/rework/components/shared/molecules/SessionAttachmentsDrawer/SessionAttachmentsDrawer.tsx`
**Status:** `Functional`

Right-side inline drawer for persisted conversation files. Shows one attachment per row
with filename, mime/size/timestamp metadata and a delete action. Opening an attachment
shows its persisted `summary_md`. For images, the same authorized preview used in the
chat appears above the description. If the image preview is unavailable, the description
remains readable. The drawer and its badge include ingested files waiting in the composer,
including after reload; files still ingesting or failed are excluded.

#### Open UX issues

_(none)_

---

### `McpServerCard` + option selects (agent form Tools tab)

**Location:** `src/rework/components/pages/TeamAgentsPage/AgentFormModal/McpServerCard/McpServerCard.tsx`
**Status:** `Needs revision`

Renders each MCP server as a toggleable card. When active, exposes `config_fields` as
inline form controls: boolean fields as `SwitchRow`, enum fields as `Select` with per-option
descriptions sourced from `useEnumOptionDescriptions()`.

#### Open UX issues

- **Search policy option descriptions overflow** — `useEnumOptionDescriptions` returns long
  prose strings for `chat_options.search_policy` (`strict`, `hybrid`, `semantic`). These are
  passed as `description` to each `Select` option and render as a single non-wrapping line
  inside the dropdown. On typical viewport widths the text is clipped with no ellipsis or
  tooltip fallback. Fix: render descriptions below the option label with `white-space: normal`
  and a constrained `max-width`, or move to a separate tooltip with wrapping enabled.

- **RAG scope option descriptions overflow** — same issue for `chat_options.search_rag_scope`
  (`corpus_only`, `hybrid`, `general_only`). Translation values like
  `chatbot.ragScope.tooltipCorpus` are full French sentences; they overflow identically.

- **Card toggle area vs. description area** — the entire card header is clickable to toggle
  the server. With config fields expanded below, the boundary between "click to toggle" and
  "interact with a field" is not visually clear. Validate with Maxime whether a separator or
  explicit toggle zone is needed.

#### Resolved

_(none yet)_

---

## OPS-04 / AUTHZ-07 organisms

### `TaskActivity`

**Location:** `src/rework/components/shared/organisms/TaskActivity/TaskActivity.tsx`
**Status:** `Functional`

The one shared task/activity surface (OPS-04 §3.4), rendered identically for platform
and team admins: scheduled/running/completed groups for every task kind, driven by
`GET /tasks`. A `succeeded` migration (platform import) whose structured result carries
warnings shows an explicit "With warnings" flag next to the state badge, plus a
per-row `Disclosure` (AUTHZ-07 Step 3) listing the principal non-zero counters —
including every `*_skipped` counter and `users_processed`, not just the
granted/imported ones (AUTHZ-07 Step 3 close-out) — and the full warning list, open
by default when warnings are present. A `failed` task renders `task.error` inline.

Two call sites remain, both dedicated Activity surfaces rather than embeds inside another
dashboard: `TasksPage` (`/admin/tasks`, `scope="platform"`) and `TeamSettingsPage`'s Activity tab
(`/team/:teamId/settings/activity`, `scope="team"`). This organism's own rows have no ack/dismiss
affordance — the per-task acknowledgement UI (`TASK-EVENT-STREAM-RFC.md` §2.10) lives in
`TaskCard`/`TaskDetailPopover` in `MigrationPage`, a different consumer of the
same `acknowledged_at`/`acknowledged_by` fields.

**Removed call sites (v3, OBSERV-02, shipped 2026-07-26; reverted 2026-07-30).**
`AnalyticsPage`'s admin-only section (`scope="platform"`) and `TeamUsagePage`'s team_editor
(`scope="team" kind="ingestion"`) and team_admin (`scope="team"`, unfiltered) sections briefly
embedded this organism per `CONTROL-PLANE-PRODUCT-CONTRACT.md` §36. Removed as a live-review finding: they
duplicated the two dedicated surfaces above, one click away in the same nav rail, without this
organism's missing ack affordance ever getting fixed for the duplicate. See
`CONTROL-PLANE-PRODUCT-CONTRACT.md` §36.

#### Open UX issues

- **Not yet design-reviewed** — implemented and covered by unit tests
  (`TaskActivity.test.tsx`), but no designer/product-owner pass has validated the
  counter disclosure's layout, the "With warnings" flag's visual weight against the
  state badge, or density once a migration result has most of its ~15 counters
  populated at once.
- **No ack affordance in this organism's own rows** — a platform/team admin reading
  Activités here has no one-click way to mark a failed/cancelled row seen; only the
  migration task cards (`TaskCard`/`TaskDetailPopover`) offer that today. Lower urgency now
  that the only two call sites are the dedicated Activity tabs, not a dashboard embed
  seen incidentally.

#### Resolved

_(none yet)_

---

### `TaskCard` / `TaskDetailPopover`

**Location:** `src/rework/components/shared/molecules/TaskCard/TaskCard.tsx`,
`src/rework/components/shared/molecules/TaskDetailPopover/TaskDetailPopover.tsx`
**Status:** `Functional`

The migration task surface (`MigrationPage`'s active/terminal grids):
`TaskCard` renders one row per task with the ack/dismiss affordance referenced above; clicking
its status indicator opens `TaskDetailPopover`, a floating detail panel showing state,
progress %, step, elapsed time, and the raw `task.error` on failure.

#### Open UX issues

_(none yet)_

#### Resolved

- **Error text unreachable/uncopyable on failure, "Ignorer" a no-op for attachment tasks
  (2026-08-13, #2366)** — three gaps found live-testing a real ingest failure. The popover
  positioned itself purely from the anchor's rect with no vertical bound, so a long raw
  backend error (e.g. a DuckDB sniffer dump) could render past the bottom of the viewport with
  no way to reach the rest — now capped at `min(400px, 100vh - 16px)` with internal scroll, and
  the vertical position clamps against that same cap. The error text had no copy affordance
  short of a screenshot — added, reusing the existing `IconButton` + `useCopyConfirmation` +
  `writeRichClipboard` pattern. And "Ignorer" silently did nothing for a chat-attachment task:
  `fast/ingest` is synchronous and never creates a server-side task record, so the task is a
  client-only Redux entry and acknowledging it always 404'd — it now acknowledges locally for
  these `localOnly` tasks instead of calling an endpoint that never heard of them.

---

### Technical diagram drawer

The first published diagram in a live conversation opens the right-hand drawer.
Draw.io, Word, PowerPoint, HTML and Excel replies share `ArtifactCard`. The
diagram card's open action selects its exact revision. The tab strip selects
diagrams, and the icon toolbar provides zoom, fit and download controls with
tooltips. Opening an earlier revision exposes a return to the latest one.
Start a fork from the historical reply to edit from that point. The drawer remembers the selected
tab and revision in the browser when the user opens Attachments or returns
to the conversation.

The selected tab and revision are the default target for chat edits.
A clear reference to a different diagram in the request takes priority.
Chat edits can change block and connector properties, move or resize blocks,
align them and set the gap. A request to undo restores the previous published
state in a new revision of the same tab. Earlier reply cards still open the
revisions they delivered. The read-only preview can be panned and exports the
displayed revision as PNG or native `.drawio`. Its renderer and supported
shapes are served locally.

### Spreadsheet preview

The spreadsheet card opens a read-only workbook beside the chat. The grid
uses the workbook's static styles and merged ranges. Its column widths and row
heights follow the workbook dimensions, with browser text and wrapping metrics.
Drag the right edge of a column heading or the bottom edge of a row heading to
resize it. A divider follows the pointer, and the new size applies on release.
A focused handle responds to the arrow keys on its axis. Hold Shift
with an arrow to reach an adjacent handle. Double-click or press Enter to fit
the text of the cells in that column or row. Use the same gesture or key on
the top-left corner to fit all displayed rows and columns on the current sheet,
with row heights measured after adjusting column widths. An individual fit uses
cells contained within that column or row. The entire-sheet fit shares any extra
space needed for merged cells across the affected columns or rows. A merged
cell shows its top-left address in the formula bar, and arrow keys move past
the merged range. The preview includes up to 2,000 rows per sheet and any
computed totals row. It opens with the first 500 rows and lets users reveal the
next 500 at a time. Each sheet retains its dimensions and displayed row count
while switching tabs. Users download the Excel file to work with its native
cells.

### `WritableDocumentPane` (writable_document capability)

**Location:** `src/rework/features/capabilities/writable_document/WritableDocumentPane.tsx`
**Status:** `Functional`

The right-column side panel of the `writable_document` capability (#1905, Kea port):
a Markdown WYSIWYG editor (`@mdxeditor/editor`) where the user and the agent co-write
documents. Tab strip when the session has several documents; editor remounts on agent
writes (keyed `${document_id}:${updated_at}`) but never while the user types; 800 ms
debounced autosave with a "Saving…" indicator; export menu (Word `.docx` / Markdown).
Once per document/version import, a Markdown compatibility sanitizer escapes
literal `<` in text and converts angle-bracket autolinks to explicit links. Code, supported
HTML tags/attributes and link labels/destinations are preserved, including literal
comparisons inside supported HTML blocks. The pane ignores the editor's initial
normalization callback, so opening a document does not save a reformatted copy;
only user edits use the existing autosave path.
Restored behind the conversation (2026-09-11): the chat page holds a panel-open
request until the thread has something on screen (messages rendered, or history
settled with none), then applies it. Mounting the editor is one long synchronous
task, and landing it on a still-loading thread delays the messages — which is
what the user opened the conversation for. The request is held, not dropped, so
it applies the moment the thread is there. Leaving the conversation drops it,
and so does opening another push drawer while it waits — the hold opens a window
in which the user can act, and it must yield to them rather than land on top of
what they chose a second later. A request made mid-conversation (an agent
writing a document) is long past that point and stays immediate. Code-splitting alone did not achieve this: it only
delayed the editor on the FIRST page load, and click-navigation — which does not
remount the page — found the chunk already in memory.

The drawer animates before the pane mounts (2026-09-11): `CapabilitySidePanelHost`
opens the drawer empty and mounts the panel once the slide has landed
(`--duration-medium-1`), mirroring the lag it already had on the way down. A
pane's first render can be a long synchronous task — this editor parses the
whole document at mount — and anything synchronous during the slide stops it
dead, so a large document made the drawer snap open instead of animating.
Swapping between two panels while the drawer is already open is immediate:
nothing is sliding. A loading placeholder fills the drawer for the whole wait —
the slide, and the chunk fetch when there is one. The `Suspense` fallback alone
would not do: a code-split pane suspends only on the first open of a page load,
so every later open showed an empty drawer. The drawer's chrome (title band,
inset) is dressed from the panel it is opening onto, not from the one mounted,
or it flips mid-slide.

Mounted by `CapabilitySidePanelHost` when the capability is active, through a
`Suspense` boundary: the pane is code-split (2026-09-11) because MDXEditor pulls
the whole lexical graph, and a static import put ~600 kB of it in the chunk every
eagerly-routed page loads — the chat included, whether or not a document exists.
`TeamWikiPage` splits `WikiEditor` for the same reason (it only renders in edit
mode); both paths have to stay lazy or lexical returns to the shared chunk.

Resume-if-left-open (2026-07-22, default inverted and generalised 2026-09-11):
re-opening a conversation restores the editor pane only where the user had it
open, and only once `useHasContent` confirms there is still something to show.
**Closed is the default** — holding a document is not reason enough to push the
editor in front of someone reading the thread; the launcher rail offers it.
Live writes mid-conversation keep their existing pop via the card renderer.

Nothing here is specific to this capability any more: `CapabilitySidePanelHost`
restores **every** declared panel the same way, so the HTML artifact viewer and
the PPT preview resume too. The `sessionProbes` plugin contract this used to
need is gone — it had exactly one implementation, and its two jobs were already
expressible: "has this conversation got content" is `useHasContent` (which the
launcher rail already asks), and "was it left open" is the record below. The
probe's once-per-conversation guard went with it: closing clears the record, so
the record is the guard.

What "left open" means is recorded per conversation and per browser
(`capabilityPanelMemory.ts`, bounded localStorage, the same class of UI
preference as the persisted drawer width). The chat page derives it from the
push-drawer state rather than recording at each of the dozen call sites that
change it, so every route to the same outcome agrees: the launcher, the pane's
✕, a capability's own `requestSidePanelOpen`, a switch to another capability
panel, and opening the attachments drawer over the editor all land correctly,
and only one panel is ever remembered because only one drawer is ever open. The
page's own close on a conversation switch is excluded — it lands while the state
still describes the conversation being left, and must touch neither side's
record. With no record — a new machine, cleared storage, blocked storage — the
answer is the default, closed. Capability-agnostic by construction: every
declared panel is restored from the same record.

Double close removed (2026-07-22): the pane (and `PptPreviewPane`) shipped its
own header close button — a Kea-port leftover from `ResizablePaneShell`, which
had no chrome. Inside `InlineDrawer` that made two ✕ with the same action; the
drawer's header ✕ is now the single close affordance, like every other push
drawer.

#### Open UX issues

- **Not yet design-reviewed** — MDXEditor toolbar density, tab strip styling, and the
  saving indicator's placement have had no designer pass; the editor ships MDXEditor's
  default theme which may clash with the design tokens in dark mode.

#### Resolved

_(none yet)_

---

### `WritableDocumentCardRenderer` (writable_document capability)

**Location:** `src/rework/features/capabilities/writable_document/WritableDocumentCardRenderer.tsx`
**Status:** `Functional`

The `writable_document` chat-part card shown in an assistant message after the agent
writes or revises a document: title, last-author caption, open-in-panel action, and
the export menu. Auto-opens the pane once per `(document_id, updated_at)` for fresh
parts only (>5 s history-replay guard, same heuristic as the ppt_filler preview card).

#### Open UX issues

_(none)_

#### Resolved

_(none yet)_

---

## #1903 PPT Filler capability organisms

### `PptFillerConfigForm`

**Location:** `src/rework/features/capabilities/ppt_filler/PptFillerConfigForm.tsx`
**Status:** `Functional`

The ppt_filler capability's custom agent-form widget (rendered inside its
`CapabilityCard` via the `configWidgets` plugin slot, RFC §9 item 4): `.pptx`
upload/replace control, instant per-slide schema preview through the
capability's stateless `/analyze` pod route, slide-numbered template errors
i18n'd by stable code, and Save gating while the mandatory template is missing
or invalid. Both Simple and Advanced forms reject analyzed decks with no template
fields, explain the required markers and slide notes in English and French,
and link to `/ppt-filler-help`. Fixed slides remain allowed alongside fields.
The staged file travels with the atomic save (multipart
`with-assets` endpoints); the preview never persists anything.
Save transport failures use distinct translated feedback for an unreachable runtime,
validation timeout, and interrupted communication. These messages avoid internal
service URLs and do not claim that an interrupted validation means the runtime is stopped.

#### Open UX issues

- **Not yet design-reviewed** — upload row layout, schema-preview density on
  templates with many slides, and error-list prominence all need a designer
  pass.
- **No drag-and-drop** — file selection is button+picker only.

#### Resolved

_(none yet)_

---

### `PptPreviewCardRenderer` + `PptPreviewPane`

**Location:** `src/rework/features/capabilities/ppt_filler/PptPreviewCardRenderer.tsx`, `.../PptPreviewPane.tsx`
**Status:** `Functional`

The `ppt_preview` chat part (compact card: title, open-preview, `.pptx`
download) and the PDF side pane it opens (react-pdf, all pages vertical,
width-fitted, fresh pdf.js worker per mount). A live fill auto-opens the pane
once per deck version (5s page-age gate keeps history replay from popping it);
the pane mounts through the capability side-panel host's push drawer.

#### Open UX issues

- **Not yet design-reviewed** — card visual weight in the thread, pane default
  width, and the auto-open heuristic all need product validation.
- **No page thumbnails / jump navigation** — long decks scroll only.

#### Resolved

_(none yet)_

---

## Swift UX bug pass — #2023 / #1952 (2026-07-20)

Fixes shipped together from live-testing feedback; all `Functional`, awaiting
design review.

### `CapabilityCard` (agent form Tools tab)

Toggling a capability no longer changes the name's font size
(`--font-label-medium` → `--font-title-small` caused every card below to jump).
Active emphasis is now weight + `--primary` color at identical metrics; only
the config sub-form still expands, which is expected.

### Historical: `FilesystemWorkspace` / `AgentsWorkspace` (removed in #2985)

These Resources tabs were removed in #2985. Previously, expanding an empty
folder showed the same explanatory hint pattern as the
corpus workspace (`.hint`, `--on-surface-muted`, body-small) instead of an
empty dropdown: generic `rework.resources.empty.folder` for folders, dedicated
`empty.agentFiles` inside an agent's space, and `empty.agents` when no agent
has files at all.

### `TuningFieldRenderer` — `document_libraries` widget (agent form)

An array field whose `ui.widget` is `document_libraries`
(document_access `library_tag_ids`) renders the `DocumentLibraryScopePicker`
tree instead of the raw tag-id `TagInput`. Unknown widget ids fall back to the
`TagInput`.

### `AgentFormBody` audit footer (#1952)

"Created by" resolves the uid to first/last name (fallback username, then uid)
via `GET /users/by-ids`, and shows "Updated by …" when the instance has been
user-edited (`updated_by`).

### `document_access` config/chat parity with the legacy search tool

The Document access capability now offers the exact configuration surface and
composer controls of "Document search (legacy)": Document library picker and
Document picker toggles (split), Bind to specific libraries gating the
bound-libraries tree (`ui.visible_when`; bound ids are inert while unbound,
like the legacy tool), the Attachments / Team documents sources (2026-10-07,
replacing File attachments and Search in attachments only; Team documents off
hides the scope pickers), Search policy picker (configured
policy becomes the picker default; enforced only when the picker is hidden),
RAG scope picker + default. All emitted as the same stock widgets — the
choices travel on `RuntimeContext`, which the v2 document-search adapter
already honors. "Documents only" / "Documents uniquement" includes attachments
and team documents according to the enabled sources, without general-knowledge
supplementation. It remains available for attachments-only agents. The manifest
version is 0.2.0 to refresh cached controls; stored older slices
revalidate through the compatibility mapping (the single scope toggle maps onto the split ones, and a
pre-`bind_libraries` library scope stays binding). The legacy tool's "Bound
document libraries" raw tag-id input now renders as the library tree, gated
on its binding toggle, via `ui.widget` / `ui.visible_when` hints in the pod's
`mcp_catalog.yaml`.

The advanced Documents settings also expose a `rerank` switch, off by default
for new configurations and stored configurations that omit the field. Turning
it on invokes the reranker selected by Knowledge Flow. A saved value
remains unchanged.

### Resources table — columns beside the import panel (2026-10-01)

Long document and folder names, sizes, dates, and uploader names expose their
complete displayed value through the native hover title. Labeled table columns
can be widened or narrowed by dragging the visible boundary in their header or
using the arrow keys on its focused handle. Each short, bold separator transfers
space between two neighboring labeled columns, keeping their combined width and
the right edge fixed. Resizing stops at a 96px minimum (or the current width in
a narrower viewport). Double-clicking it or pressing Enter restores the left
column's initial proportion, within the same limits. Adjusted proportions adapt
to the available width. The header and rows share the adjusted widths; the last
labeled column, status and action columns have no resize handle. Other tables keep their existing behavior.
Clicking a row selects it; Ctrl/Cmd-click toggles an additional row. Shift-click
on a row or its checkbox selects the contiguous visible range from the last
clicked row, including folders. The range stops at the current page; changing
pages or clearing the selection resets its anchor.
Shift-click on a name does not highlight its text. Dragging across a name without
Shift still selects text for copying, including when its row is selected.

The file browser starts closed for a person without a saved preference. Its
open/closed choice follows the person's database preferences across devices.
If saving fails, it remains open or closed as chosen until the page reloads,
without a user-facing error or browser-storage fallback. The browser-local width
and expanded folders are unchanged.
A compact side navigation icon in the table toolbar opens the browser while it is closed.
When open, the tree header's left panel close icon is the sole close control. Closing returns
keyboard focus to the toolbar opener. The closed browser occupies no table width.

In the Documents workspace the name column is
`minmax(8rem, 2fr)`, the actions column keeps its fixed width, and the columns
between them (size, created, author, status) are `minmax(0, <usual width>)`. They
keep their usual width while there is room and are the ones that shrink, truncated,
when the import panel widens, so the name and the row's more button always stay
visible. `--import-panel-max` still reserves 660px for the table. The workspace has
no hard `min-width`: a 660px one pushed the open panel off screen whenever both did
not fit.

### `DocumentWorkspace` — refresh control (2026-09-11)

The knowledge-flow query slice used to refetch on every mount and keep nothing
between them, so each arrival on the Resources page reloaded the folder tree,
the ingestion history and the folder sizes from scratch. It now serves the
retained answer and only revalidates once it has aged past a short window,
which makes walking to the chat and back instant — at the cost of a change made
from another screen staying invisible for that window.

The toolbar therefore carries an explicit refresh action, left of new-folder
and upload. One press refetches the tree, the open folder's current page (its
offset preserved), the usage stats and the team's storage quota. It sits
**outside** the `canUpdateResources` gate the two actions beside it use:
refreshing is not a mutation, and a read-only member needs it as much as
anyone. The button shows its spinner while the round trip is in flight.

### `DocumentWorkspace` — library deletion

Corpus library folders now carry a delete action (same `canUpdateResources`
gate as upload/new-folder), with a confirmation dialog. Deletion cascades
server-side: sub-folders and the untagging of contained documents are the
backend's `delete_tag_for_user`. Errors surface as a toast with the backend
detail. (Found live 2026-07-20: no delete affordance existed at all.)

### `DocumentWorkspace` — bulk actions extend to selected folders (#2446, 2026-08-26)

Folder rows have always rendered a selection checkbox, but ticking one did
nothing: the contextual `BulkActionsBar` (delete / download / exclude-from-
search) and every bulk handler read `selectedDocs` (documents only). Selecting
a folder now drives the same bar, with each action applied **recursively to the
folder's subtree**; a mixed selection (files + folders) shows the union, applied
to both. The selected-count label counts every selected row.

- **Delete** — one `deleteTag` per selected folder (the backend cascades to
  sub-folders + their documents, same path as the single-folder delete) plus the
  existing untag path for loose documents. The confirmation warns generically
  ("… and all their content? This cannot be undone.") once folders are involved,
  rather than recomputing a precise recursive count (that would cost one browse
  per subtree tag — the single-folder delete keeps its live count).
- **Download** — resolves each folder's descendant documents on click and zips
  them under their folder-relative path, preserving the tree; loose documents sit
  at the archive root.
- **Exclude from search** — a folder-containing selection can't be resolved to a
  single include/exclude direction cheaply, so it offers **exclude only**: on
  click it resolves the subtree's documents and forces every non-tabular one
  non-retrievable (one summary toast, not one per document). The directional
  include/exclude toggle is unchanged for file-only selections.

Descendant documents are fetched **only when the action fires**, never on
selection, so ticking a folder box stays instant even for a large subtree; each
heavy action (download / exclude / delete) shows an in-button spinner while it
runs (`BulkActionsBar` gained `deleteLoading` and `searchToggle.loading`,
mirroring the existing `downloadLoading`).

### `DocumentWorkspace` - resource tree

The resource tree uses the shared `InlineDrawer` in its left-rail layout. It
starts closed without a saved preference, can be resized, and opens from the
table toolbar button without a collapsed rail. The tree keeps the current folder highlighted across its full row,
including on hover. Its text matches the table body size. A folder click
navigates the table; its chevron or a double-click expands the branch.
Double-clicking a file opens the existing preview. The tree uses compact nesting
and a horizontal scrollbar for long names or deep paths. Expanded folders load
direct files in bounded pages; the tree reuses table actions and folder drop
handling. The panels keep their outer rounded corners and use a small radius
facing the gap between them. The tree panel has no outer border or header
separator.
The tree and table action menus use the same body text size as resource names.

### `DocumentWorkspace` — drag-and-drop: folder rows, full page, corpus root (2026-08-12)

Three drop surfaces, all behind the same `canUpdateResources` gate as the
explicit upload action, all opening the ingestion drawer
(`DocumentUploadDrawer`) pre-seeded with the dropped files so the user only
picks mode/profile (fast/medium/rich) and saves:

- **Folder row** (since 2026-07-23): targets that folder; the row shows the
  drawer dropzone's affordance (dashed `--primary` outline + 6% tint) while
  hovered with files, and its drop wins over the page surface below
  (`stopPropagation`).
- **Full page of an open folder**: the drill-down model shows one folder at a
  time, so dropping anywhere on the page reads as "add to this folder" — an
  overlay names the destination while a file drag hovers.
- **Corpus root**: only dropped FOLDERS are accepted — each becomes a library
  mirroring its structure (see below). Loose files are rejected with an error
  toast (they have no tag to land in and would upload invisible); a mixed
  drop keeps the folders' content and warns about the skipped loose files.

A dropped directory keeps its on-disk structure: each subdirectory becomes a
nested document tag (created exactly like `CreateFolderModal` would, existing
levels reused), and every file uploads under its own subdirectory's tag
instead of being flattened into the drop target. The drawer lists files under
their relative path and announces how many subfolders the save will create; a
failed/forbidden tag creation aborts the save before any upload starts.
Depth guardrail (#2355, 2026-08-13): the resulting folder path — destination
folder included, so a deep destination doesn't sidestep it — is capped at 15
levels (`MAX_FOLDER_DEPTH`, mirrored server-side by `MAX_TAG_PATH_DEPTH` on
tag creation; the value is bounded by OpenFGA's parent-chain permission
resolution, see structure.py). Files that would land deeper are skipped with
a warn toast naming the count; a drop with nothing shallow enough is
rejected with an error toast. Manual creation (`CreateFolderModal`) enforces
the same cap inline — Create disabled with an explanation instead of a 422
toast — and rejects "/" in a folder name on both sides (a slashed name would
smuggle several levels past the cap in one call; found live 2026-08-13).
The fs `mkdir` variant of the modal keeps the slash rule but not the depth
cap (not tag-backed, so the ReBAC-chain constraint doesn't apply).
Folder-originated files still upload under their leaf name: browsers put the
relative path in the multipart filename (one opaque "Upload failed: 404" per
file, found live 2026-07-23), pinned frontend-side and sanitized backend-side
(`upload_basename`).

Status refresh: a folder's document page reloads on every entry (not just the
first), and while any ingestion is live the 3s status poll also covers the
folder being viewed — a subfolder opened before its files' uploads (or fresh
ReBAC tuples) landed used to freeze forever on its first empty snapshot,
hiding the live "processing" rows (found live 2026-08-12).
The first folder browse shows loading until it succeeds and a retry hint if it
fails. Later refreshes keep visible rows, and only the newest request for a
folder may replace its page; an older response cannot restore an empty snapshot
during ingestion.

Quota (#2360, 2026-08-13): Save first asks the server's `/quota/precheck`
with the batch's declared total, so a whole over-quota batch is rejected in
one round-trip — before any tag creation or upload, and covering the
personal quota the client can't see. A denial keeps the drawer open with the
server's numbers in the existing warning panel (usage / limit / batch /
excess) and disables Save until the file list changes. This replaced the
client-side team-only quota math; the check is advisory (upload endpoints
still re-check received sizes), so a precheck transport error falls through
to the save rather than blocking it.

### `DocumentWorkspace` — folder rows roll up their subtree's ingestion state (#2384, 2026-08-17)

A folder row now summarizes everything under it — its own documents and every
sub-folder's, at any depth — in the status column that used to be blank on
folder rows. Three states, in strict precedence:

| State                                    | Chip                                                                                | Lifetime                     |
| ---------------------------------------- | ----------------------------------------------------------------------------------- | ---------------------------- |
| something still ingesting                | `StatusChip status="processing"`                                                    | until the last child settles |
| some documents failed                    | `status="warning"`, labelled with the count ("2 errors"), naming the files on hover | persistent                   |
| something under it finished this session | `status="ready" justCompleted` ("Done")                                             | session-only                 |

`raw` is never rolled up: a folder of stored-but-unprocessed documents is a
steady state, not news. Precedence is processing > failures > done — while
anything runs the folder is not settled, and once it is, an unresolved failure
outranks a "your upload landed" marker.

"Done" means _something_ under the folder finished this session and nothing
under it is still running or failed — not that every document it holds has been
processed. The stricter reading would never fire on a folder of long-stored
documents, and the mark exists to answer "did what I just started land?". It is
therefore normal for a folder holding fifty old documents to read "Done" after
one upload into it, until the next refresh.

Only the LAST terminal task per document counts. A document uid is derived from
its content, so re-uploading a file that failed produces a second task for the
same uid, and nothing removes the first (see the eviction note below) — reading
every task equally left a folder flagged with a failure the user had already
fixed, for the rest of the session, with no way to clear it. `cancelled` counts
as neither outcome: stopping an ingestion on purpose is not an error to chase.

Why the folder chip and not the document rows alone: from the top of the tree
the only way to tell whether a bulk upload had landed was to walk into each
sub-folder and read the rows one by one. That is also why failures are **named**
rather than only counted — hovering answers "which files do I go and look at?",
which a count cannot. The names cost nothing: `TaskTarget.label` for a session
failure (so a never-opened sub-folder is still nameable) and
`identity.document_name` for anything a loaded page covers.

The `warning` status is `StatusChip`'s alone, never `DocStatus`'s — no document
is ever "warning", and widening the shared type would push a meaningless case
onto every `DocStatusBadge` consumer. It uses the warning palette, not the error
one: the folder itself is not broken, and a red folder standing over a subtree
reads as a bigger problem than it is. It shares those colors with `pending`, so
the static warning triangle (against pending's breathing `sync`) is the
differentiator.

No new endpoint, no new backend status, no persisted field — two in-memory
source families are unioned, because neither subsumes the other:

- the **already-loaded pages** (`perTag`), read per tag id. Survives a page
  reload, and is the only source that sees what the browse snapshot knows and
  the task feed cannot: a teammate's ingestion, or a document a dead worker left
  `in_progress`/failed (#2279). Only reaches folders visited this session — but
  without it a folder could read "settled" while a row inside it visibly spins,
  the exact confusion the feature removes.
- the **SSE task feed** the document badge already reads (#2315), matched
  against the tag tree's `item_ids` via `collectDescendantDocUids`. Reaches
  folders that were never opened, live over SSE, but is memory-only and
  `scope=user`.
- the **team's ingestion history**, ONE unfiltered
  `GET /tasks?scope=team&kind=ingestion`. The Redux store is memory-only, and at
  the Corpus root no child page is loaded either, so without this the whole tree
  went blank on every reload and only lit up once the user opened a folder.
  `exclude_terminal` only defaults to hiding terminal tasks on the `scope=user`
  branch (authz.py); a team-scoped query returns every state, so **filtering by
  state would cost extra round-trips and drop data** — `cancelled` tasks, needed
  to clear a failure whose retry the user stopped, and teammates' in-flight runs.
  Team scope also surfaces a **teammate's** failure, which a user-scoped feed can
  never see. `can_read_members` is granted to `team_member`, which every team
  role inherits, so this is not admin-only: a member who cannot ingest at all
  sees the failures other people's uploads produced, and for them it is the only
  feed that ever reports anything.

A personal space cannot use team scope — personal uploads deliberately leave the
task's `team_id` NULL (`ingestion_controller.py`), so the query would come back
empty. It asks `scope=user` instead, which filters by creator rather than by
space; the caveat only bites if the same file was ingested into both a team and
a personal space, since uids are content-derived.

Only the LAST terminal outcome per document counts (`resolveDocOutcomes`), and
it governs **both** failure sources — a `succeeded` or `cancelled` outcome
clears a failure the loaded-page snapshot still reports, not just one the task
feed reported. Ranking is per clock domain and the two are never compared: the
history carries the server's `updated_at`, the Redux store the browser's
`Date.now()`, and a laptop minutes behind the server would otherwise leave a
just-repaired document flagged. A live entry wins outright, which is correct by
construction since it was observed after the page and its history loaded. An
unrankable timestamp sorts last rather than pinning whichever entry arrived
first.

The history feeds that ranking **only**. It is deliberately kept out of
`justCompletedDocUids`: folding it in would count every document the team has
ever ingested, turning the transient "your upload landed" cue into a permanent
green tick on every ready row and every folder. Completion therefore stays read
from the Redux store alone — session-only, expiring for free on refresh — while
a failure persists, because it still needs someone to act on it.

The derivation itself is pure and lives in `folderRollups.ts` beside
`deriveDocStatus.ts`, not inline in the workspace: it is directly unit-testable
(clock skew, unrankable timestamps, cross-source dedup) without rendering
anything, and reusable by any other tag-tree view. `deriveDocStatus` stays the
single owner of the "which stages mean failed" rule — the rollup calls it rather
than re-deriving stages, so a folder chip can never disagree with the rows it
summarizes.

The rollup is an inverted index, not a walk: `folderByDocUid` maps every
document uid to the visible child folder it sits under, built once per tag tree
(subtrees are disjoint — a document is tagged into exactly one folder), and each
rollup is then O(tasks in flight) lookups against it. Walking each subtree per
recompute instead would re-read the team's whole corpus at the Corpus root,
every page load and every 3s poll tick during an ingestion.

The live inputs are read through stable sorted string keys, never their own
identities: the task store is a fresh object on every SSE progress event, and
depending on it directly recomputes on each one — the same trap `pendingTagKey`
avoids for the 3s poll. Keys join on NUL (`KEY_SEP`), not a comma, so two
different id sets cannot collide onto one key: a document uid is not always a
uuid (scheduler pulls build `pull-{source_tag}-{hash}` from a configurable tag).
They are compared, never split back apart. The failure key carries the names
too, not just the uids — `taskEventReceived` rewrites `target` on any event that
carries one, so a label refined after the failure was first recorded must still
reach the tooltip.

Known scope, all of it inherent to deriving this client-side rather than from a
server-side per-tag counter:

- the history query carries no server-side LIMIT, so it returns the team's whole
  ingestion history (narrowed to `kind=ingestion`), and this API slice is
  configured `keepUnusedDataFor: 0` + `refetchOnMountOrArgChange: true`, so it is
  re-fetched on every mount of the workspace rather than cached across them.
  Bounding it server-side is a small follow-up if a large team feels it;
- the snapshot half of the failure count only sees the loaded page
  (`rowsPerPage`, 50 by default), so a visited folder holding 200 documents of
  which 60 failed can report fewer than 60, and the number moves as the user
  pages. The session half is uncapped, so the case this feature was built for —
  "I just uploaded, what broke?" — is counted in full;
- a document stuck `in_progress` (dead worker, #2279) pins its folder to
  "processing" for as long as the snapshot says so, and because processing wins
  the precedence, real failures under that folder stay hidden behind the
  spinner. That is the same stuck state the document's own row shows; fixing it
  belongs to #2279, not here;
- `item_ids` is a snapshot refreshed on tag refetch, so on the very first file
  of a batch the chip can appear a beat late, then self-corrects.

The chip is advisory throughout — not a count the user acts on directly, unlike
the folder-deletion count which had to move to live totals (#2173).

Both failure panels — the folder rollup's file list and a document's per-stage
errors — are **interactive** hover panels: the pointer can move into them,
select the text, and hit a copy button. That is `Tooltip`'s new `interactive`
mode rather than a bespoke popover, so every other hover panel in the app can
opt into the same affordance. The clipboard write goes through
`writeRichClipboard` and the receipt through `useCopyConfirmation`, the two
mechanisms every copy site already shares (#2366, #2359).

The rendered list names the first 10 failures and summarizes the rest ("and 12
more"), but **copy always writes the full list** — copying is exactly when the
whole thing is wanted.

A document's panel also carries the message the ingestion **task** reported,
under "Reported by the pipeline", instead of repeating per-stage `processing.errors`.
A run killed before any pipeline stage started (worker saturation, a Temporal
`TIMED_OUT` verdict) stamps nothing per stage, so the tab used to show "Erreur"
with an empty panel while the message sat on the task — visible only in the task
popover, which is not mounted for most users. The parent workflow already pulls
it out of the Temporal child job (`_wf_file_terminal_event_args`, #2315) and the
rollup already fetches it with the task history, so this is a wiring change, not
a new source. Per-stage errors are the fallback when the final task explanation
is absent. Their stage names are translated (for example, `preview` becomes
"Content extraction"); copied fallback details retain the technical stage keys
for support. The document reference remains available.

One coupling worth knowing: task-sourced status can remain in Redux for the
session. A new task for the same document supersedes an earlier outcome; the
snapshot-sourced half of the rollup remains independent.

`countUniqueDocs` was deleted in the same change: it had lost its last caller in
#2173 and its DFS is now `collectDescendantDocUids`.

### `DocumentWorkspace` — embedded-title hint on the Name column

The Name column always shows `identity.document_name` (the real filename) now,
never `identity.title`: the latter is populated ingestion-time straight from a
file's own embedded metadata (PDF `/Title`, docx `core_properties.title`) with
no validation, so it was as likely to be empty, a stale value copied from a
shared template, or a generic "Untitled" placeholder as a real title. When a
document does carry a meaningful embedded title (different from the filename
or its stem), a small `info` icon next to the name surfaces it via the
`Tooltip` atom instead of silently overriding the display name. The icon is
`tabIndex={0}` so Tooltip's keyboard-focus disclosure actually reaches it, and
its own flex-row cell wraps the Tooltip's wrapper span in a `flex-shrink: 0`
guard so a narrow column with a long filename can't crush the icon down to
nothing. (Found live 2026-08-09.)

### `DocumentWorkspace` / `ManageLabelsModal` — descriptive label management (2026-08-11)

**Status:** `Functional` — pending manual visual review

A document row's "more" menu offers "Manage labels": a compact dialog
listing the document's current `DocumentMetadata.labels` as removable
chips, plus an add field (explicit accessible name, focused on open) with
suggestions from `listDocumentLabels`. Every add/remove applies immediately
(no Save/Cancel) through a single canonical mutation
(`useMutateDocumentLabelsMutation`, `PATCH /documents/{uid}/labels` with a
JSON body) — `CorpusTreeService` and `CorpusVirtualFilesystem` stay
read-only consumers, untouched.

No character restriction on a new label: the JSON body transport carries
any Unicode text, including `/`, `#`, `?`, `%`, and spaces, which the
original URL-path-segment routes could not (see FILESYSTEM.md "Business
labels"). **Open product question, still not settled:** whether labels are
meant to be bounded technical tokens (e.g. `DAT`) or free descriptive text;
this UI takes no position on it — see FILESYSTEM.md.

**Open UX issue — shared `Dialog` duplication.** `ManageLabelsModal`
hand-rolls the same Portal/overlay/dialog shell as the pre-existing
`RenameModal` (same directory) instead of the shared `Dialog` molecule:
`Dialog` is built around a confirm/cancel action pair, but every action
here already applies immediately — there is no "confirm" step, only a
single "Close". Reusing `Dialog` as-is would mean either a redundant second
button or modifying `Dialog` to support a single-action mode, both out of
scope for this increment. Revisit if a third "auto-applies, single close
action" dialog appears — three is when a shared "no-confirm" `Dialog`
variant pays for itself.

### `CategoryPicker` / prompt category surfaces (PROMPT-09)

**Location:** `src/rework/components/shared/molecules/CategoryPicker/CategoryPicker.tsx`
**Status:** `Functional`

Categories are team-owned content, not a fixed global list (PROMPT-09) —
`CategoryPicker` takes a live `categories: PromptCategorySummary[]` prop
(fetched per-team) instead of a static catalog. Rendered as a single
flex-wrap row of small selectable chips (name only, no icon, no colour —
colour-coding categories was tried and dropped as adding no value). Selected
chip gets a filled `--primary` background; no fold/show-more, chips just
wrap. First chip is always "Sans catégorie" (`onChange(null)`) — the default
selection for a new prompt (`emptyForm.category_id === null`) and for any
existing prompt with no category.

#### Open UX issues

_(none)_

---

### `ManageCategoriesDialog`

**Location:** `src/rework/components/pages/PromptsPage/ManageCategoriesDialog/ManageCategoriesDialog.tsx`
**Status:** `Functional`

Reachable from a `tune`-icon button in `PromptsPage`'s category filter-chips row, rendered only for
`canManage` (`canUpdateResources`, the same team-editor flag that gates the card hover-edit pencil) —
non-editors never see the button, and every mutation is independently `team_editor`-gated server-side
too (403 toast on denial if that ever drifts). Staged draft/save/cancel model: Créer / Éditer / Supprimer only edit
local state — nothing hits the backend until "Enregistrer" is clicked, which diffs the draft against
the original list and fires exactly the needed create/rename/delete calls; "Annuler" discards the
draft with zero calls. No per-row delete confirmation (the staging itself is the undo). Rows show a
name only, no colour swatch (dropped along with `CategoryPicker`'s).

Every row icon button (edit, delete, and the check/close pair shown while editing) is wrapped in the
instant `Tooltip` atom. A row whose category id is in `usedCategoryIds` (computed in `PromptsPage`
from the live prompt list, mirroring the backend's own in-use check) has its delete button disabled
with a tooltip explaining why ("Cette catégorie ne peut être supprimée, des prompts lui sont
rattachés") instead of letting the user stage a delete that would 409 on save — a UI-level pre-empt
of the same rule the backend still enforces as the source of truth.

#### Open UX issues

_(none)_

---

### `PromptViewDialog`

**Location:** `src/rework/components/pages/PromptsPage/PromptViewDialog/PromptViewDialog.tsx`
**Status:** `Functional`

Clicking a `PromptCard` opens this read-only view (name, description, category as a static
non-interactive chip — "Sans catégorie" when unset — and the full prompt text) instead of jumping
straight to the edit form, which was the old, editor-only behaviour. Editing is now reachable only
through the card's hover-edit pencil (gated on `canManage`); the dialog itself has no edit action,
only a close (X) — deliberately pure read-only, no "Edit" shortcut inside it. The close button is
`size="medium"`, `color="on-surface-retreat"`, absolutely positioned 16px from the card's top and
right edges (not a flex sibling of the title, so a long name never pushes it around). Uses
`FullPageModal`'s `background="scrim"` variant (a normal translucent `--scrim` backdrop) rather than
the opaque `main`/`container` full-page takeover the rest of the app's `FullPageModal` instances use.
Clicking the scrim (outside the card) closes the dialog — `FullPageModal` gates this click-to-close
on `background === "scrim"` only, so the opaque `main`/`container` data-entry forms (edit form,
`ManageCategoriesDialog`) keep their current behaviour and can't lose in-progress input to a stray
click.

Prompt text is a plain scrollable `div` (`white-space: pre-wrap`, fixed height, `overflow-y: auto`),
not a `textarea` — a `readOnly` textarea can still be focused, clicked into, and have its text
selected/dragged, which this deliberately avoids (`tabIndex={-1}`, `user-select: none`): scroll is
the only interaction, the copy button is the only way to get the text out. A `content_copy`/`check`-
toggling `size="medium"` icon button in the text section's header copies the full prompt text to the
clipboard (same 2s-revert pattern as `CodeBlock`'s copy button) and fires a 2s `showSuccess` toast
("Copié dans le presse-papier"). Fetches the full prompt (`text` isn't on the list-level
`PromptSummary`, only `text_preview`) via the same detail query the edit form uses, keyed off the
clicked prompt's id.

#### Open UX issues

_(none)_

---

## HELP-01 Help Center (#2189, 2026-07-31)

### `HelpCenterPage` (+ `HelpSidebar`, `HelpArticle`)

**Location:** `src/rework/components/pages/HelpCenterPage/`
**Status:** `Functional`

Standalone wiki-style documentation page (own tab, no app chrome) at
`/help/:lang/:sectionId/:pageId`, rendered from the markdown corpus in
`features/helpCenter/content/`. Two panes: navigation rail
(`surface-container`, 32px `label-medium` section headers, `NavigationMenuItem`
page items, `Separator` dividers) and the article column
(`Breadcrumb` + copy-page-link `IconButton`, `MarkdownRenderer` with
`headingAnchors`). fr/en switch as an xs `ButtonGroup` in the header, synced
with the URL. Entry: the Help Center icon in the global navigation rail.
When `contactSupportLink` is configured, the shared header displays a localized
"Contact support" link on every section and article page. It opens the configured
destination in a new tab with `noopener noreferrer`; the action is absent when
the URL is empty. Header actions wrap on narrower screens.

### `MarkdownRenderer` `headingAnchors` + `HeadingWithAnchor`

**Location:** `src/rework/components/shared/molecules/MarkdownRenderer/`
**Status:** `Functional`

Opt-in h2/h3 rendering with a slug `id` and a hover/focus-revealed copy-link
button (xs icon `IconButton`, `link` → `check` feedback). Off by default —
chat rendering unchanged.

### `HelpSearch` (HELP-01.B)

**Location:** `src/rework/components/pages/HelpCenterPage/HelpSearch.tsx`
**Status:** `Functional`

Global help search in the page header: a `SearchInput` (reused) with a
results dropdown. The index (`features/helpCenter/search.ts`) is built
client-side, lazily on the first keystroke, cached per language for the
session — nothing runs until the user types. Weighted scoring (title >
description > heading > body), AND semantics across terms, `<mark>`-highlighted
snippet; a heading hit carries the heading's anchor so selecting the result
lands on the exact section.

#### Open UX issues

- **Not yet design-reviewed** — sidebar density, header weight, article
  measure, the anchor-button hover affordance, and the search dropdown
  (result density, snippet length, keyboard navigation) need a designer pass
  once real content lands (HELP-01.C).

---

## Platform model binding admin UI (#2365, 2026-08-15)

### `PlatformModelBindingsPanel`

**Location:** `src/rework/components/pages/admin/FeaturesPage/PlatformModelBindingsPanel/`
**Status:** `Functional`

`InlineDrawer` opened from `FeaturesPage`'s Models tab, sibling to
`CapabilityTeamMatrixDrawer`. Renders exactly one row — chat — never a
4-capability list; V1 has no `language`/`embedding`/`image` binding to show.
Row states: bound (`{{provider}} / {{name}}`), unset ("Using pod default"),
loading, and load-error, each with its own translation key. Edit opens a
form with two `TextInput`s (`provider`, `name`) and a `TextArea` JSON
settings editor. `provider` is deliberately a free-text input, not a
generated-enum picker — the server's `ModelBinding` validator (provider
restricted to `fred_core.model.models.ModelProvider`) is the actual
authority and 422s an unsupported value; the generated client only supplies
a closed TypeScript union for the request payload's type, not a picker
widget. The settings editor parses JSON explicitly, reports invalid JSON
inline, and disables Save while invalid — it does not re-implement the
server's typed/credential-shape validation client-side, since
`ModelBindingSettings` is the real security boundary. Reset ("delete")
clears the binding back to "Using pod default".

#### Open UX issues

- **Not yet design-reviewed.** Functional and covered by tests, but no
  designer pass yet on the drawer layout, the raw-JSON settings editor (vs.
  a structured form), or the provider free-text input's error affordance
  when a 422 comes back.

---

## Platform announcements: banners and patch notes (2026-08-19 as the config-driven info banner, replaced 2026-09-25, issue #2805; patch notes 2026-10-09; patch-note history 2026-10-13)

### `AnnouncementStack` / `AnnouncementBanner`

**Location:** `src/rework/features/announcements/` (stack, dismissal) and
`src/rework/components/shared/molecules/AnnouncementBanner/` (one banner)
**Status:** `Functional`

Full-width banners for the announcements a platform admin authors at
`/admin/annonces`. The stack is mounted once at the app root
(`src/app/App.tsx`) as the first flex child of the shell, so banners push the
app content down instead of overlaying it (the shell is a `100vh` flex column;
routed pages size with `height: 100%`, never `100vh` — see
`FRONTEND_CODING_GUIDELINES.md` §2.5). It renders nothing, and issues no
request, until the user is authenticated: unlike the config-driven banner it
replaces, an announcement never appears on the GCU-acceptance or
root-bootstrap screens.

Every enabled announcement renders, stacked, ordered by severity (`error`,
`warning`, `success`, `info`) then oldest-first within a severity. Each banner
carries its severity icon and left accent rule, the localized title, and the
short description through `MarkdownRenderer`. Severity drives both colour and
icon from the shared map in `shared/utils/severity.ts` — the same
severity → accent tokens Toast and `UploadWarningBanner` use. Nothing about the
appearance is authorable, which is what retired the previous banner's
configured background colour.

**Actions.** A "Plus d'info" text button appears only when the announcement has
a long description for the resolved locale; it opens the central `Dialog`
molecule with the full markdown and a single "Fermer" button (backdrop
dismissal works as usual). Closing the dialog is not a dismissal — the banner
stays. A close `IconButton` appears only when the announcement is
`dismissible`; it plays a 300 ms eased collapse (opacity +
`grid-template-rows` 1fr→0fr, so the content below slides up instead of
jumping; snaps under `prefers-reduced-motion`) and the node is removed on a
fixed timeout rather than `transitionend`, which never fires when the
transition is suppressed. The banner is `aria-hidden` as soon as the exit
starts. `role="status"` + `aria-live="polite"`.

**Dismissal** is per-browser, in `localStorage`, keyed by announcement id plus
`content_version` — so re-editing an announcement, or switching a disabled one
back on, brings it back for everyone who closed the previous run. Switching one
off does not. Storage failures degrade to "never dismissed".

### Admin page

**Location:** `src/rework/components/pages/admin/AnnouncementsPage/`
**Status:** `Functional`

`/admin/annonces`, platform-admin only. Three tabs: "Bandeaux", "Patch notes"
and "Historique" (see below for the last two). One row per banner, rendered
with the real `AnnouncementBanner` in preview mode — the component itself, not a
lookalike, so what an admin sees is what users get — with the delivery switch
and edit/delete actions beside it. In preview the close button still renders
(an admin must see whether users will get one) but does nothing: collapsing a
row would leave a hole. The header reports how many are live, since that is the
number an admin loses track of once several stack. Delete goes through
`ConfirmationDialog` as a critical action.

The compose/edit dialog carries a FR/EN language switch rather than six
stacked fields, so an unwritten translation is visible instead of silently
shipping a half-translated banner. The switch sits on one line with the
severity strip and the closable toggle; the strip's active segment takes the
corresponding banner's own container pair, so picking a severity shows the
colour it will produce. Both descriptions are plain textareas — the banner
still renders them through `MarkdownRenderer`, so hand-typed emphasis and links
work; what a WYSIWYG toolbar bought was not worth its weight for two fields
that hold a sentence and a paragraph. Composing never publishes — an admin
enables from the list once the wording is right.

### `PatchNoteDialog` / `PatchNoteGate`

**Location:** `src/rework/components/shared/molecules/PatchNoteDialog/` (the
dialog and `PatchNoteBody`) and `src/rework/features/announcements/`
(`PatchNoteGate`, `usePatchNoteHistory`)
**Status:** `Functional`

One dialog for announced patch notes, wherever it opens: the shared `Dialog`
at `maxWidth` 720, `dividers`, `initialFocus="dialog"`, one "Fermer" button,
titled with the current note's title. It takes an ordered list of readable
notes and opens on the first one. What users read is the package frozen by
the last announcement, never the live notes. `PatchNoteBody` renders the
markdown for both this dialog and the editor's inline preview: first heading
on a neutral `surface-container` band, `h2` sections ruled with
`outline-muted`, links in a new tab.

- **`Dialog` `dense` prop.** Optional, off by default: tighter header and
  action bar (`--spacing-xs` block padding) and `size="small"` action buttons,
  for a tall reading dialog. `PatchNoteDialog` uses it, with a fixed surface
  height through `className` (capped to the viewport by `Dialog`), so the
  dialog does not resize between notes of different lengths.
- **Navigation.** With more than one note, `Dialog`'s `footerStart` holds an
  `IconButton` (`chevron_left`, towards the first note), the position
  (`1 / 4`, `--font-label-large`, `on-surface-retreat`, tabular figures) and a
  second `IconButton` (`chevron_right`, towards the following ones); both are
  `size="small"` in the default `on-surface-retreat`. The button that cannot
  move further is disabled and hands the keyboard focus to the other one.
  Moving replaces title and body and shows the note from its top. A single
  note shows no navigation. There is no "Ne plus afficher" control.
- **Gate.** Mounted once in `App.tsx` above the router. It opens the dialog
  only when the read at load carries a pending announcement and at least one
  readable note; closing (Close, Escape, scrim) records that announcement as
  seen and keeps the dialog closed for the page view even if the record
  fails. An announcement made later in the same page view waits for the next
  load.
- **Profile menu.** "Nouveautés" opens the same dialog on request, and is
  absent when no announcement is in effect.
- **Admin uses.** The preview (a single note) and the history's "view the
  announced patch notes" (a past package, with navigation) are this same
  component; neither records anything.

### Patch notes tab, editor and exposure history

**Location:** `src/rework/components/pages/admin/AnnouncementsPage/`
**Status:** `Functional`

- **Header and tabs.** A `ButtonGroup` tabs switch: "Bandeaux", "Patch notes",
  "Historique" (not remembered; opens on banners). Each list tab has its own
  filled create button ("Nouveau bandeau" / "Nouveau patch note") that opens
  its editor directly, and its own empty state.
- **Patch-note card (`PatchNoteList`).** The tab is a working area: nothing
  done on a card reaches users. Neutral `surface-container` card with an
  `outline-muted` border: drag handle at the left (`drag_indicator`), a
  `Checkbox` right after it, title over a `--font-body-small` line reading
  "Inclus dans la prochaine annonce" (primary) or "Non inclus"
  (`on-surface-retreat`), then Preview, Edit, Delete at the right. The
  checkbox sits in a round click target the size of a medium icon button
  (2.5rem, `state-on-surface-hover` on hover), and the title and status are
  its `<label>`: clicking the text toggles it and gives it its accessible
  name, so it carries no `aria-label`. Any number can be included, the
  checkbox never asks for confirmation, and a new note starts not included.
- **Reordering.** `@dnd-kit` sortable list, vertical only. While a card is
  moved, a lifted copy (`surface-container-high`, `--shadow-m`) follows the
  pointer, its slot stays as a dashed `outline-variant` placeholder and the
  other cards slide to show where it will land; the copy then settles into
  place. Keyboard: Space or Enter on the handle, arrows, Space or Enter again,
  Escape to cancel, with spoken instructions and positions in French and
  English. One request on drop carries the whole order; the list shows the new
  order at once and goes back, with an error toast, if the server refuses it.
  Motion is dropped under `prefers-reduced-motion`.
- **Announce (`PatchNoteAnnouncer`).** Above the list, and above the empty
  state when the list holds no patch note, a tonal "Annoncer
  la mise à jour (X/10)" button (`campaign` icon) whose label carries the
  number of included patch notes against the cap of 10 per announcement
  ("(0/10)" when none is), disabled when nothing is included
  (a short line then says to include a note), and beside it the date and time
  of the announcement in effect with the administrator's name. It is also
  disabled above 10 included patch notes, the line then saying to deselect
  some, and while a toggle, a reorder or a list reload is under way, so the
  confirmation always lists the settled order. Confirming sends that list; if
  the server answers that it changed meanwhile, the list reloads and an error
  toast says so. The plain
  `ConfirmationDialog` asks whether this is the list to send: its `details`
  slot holds the included titles as a numbered list, in order, under a
  sentence saying users see exactly this list at their next sign-in and in
  "Nouveautés", and that later edits wait for the next announcement.
- **Withdraw.** While an announcement is in effect, a text button "Retirer
  l'annonce en cours" in the `error` colour sits at the far right of the
  announce row, apart from the announce button and its last-use line. It goes
  through the critical `ConfirmationDialog`, whose text is the explanation:
  "Nouveautés" becomes empty for everyone and nobody gets the dialog until the
  next announcement.
- **`PatchNoteEditorDialog`.** `maxWidth` 1200; FR/EN tabs (opens on the first
  language with content), title `TextInput`, `PromptEditor` beside the
  `PatchNoteBody` preview (stacked under 900 px). Save needs a title and body
  in the same languages. "Enregistrer et inclure" (outlined, `actionsAddon`)
  on a note that is not included, with no confirmation. Escape, scrim or
  Cancel with unsaved changes ask through `ConfirmationDialog`. Other dialogs
  (preview, discard confirmation) replace the editor rather than stack on it.
- **History.** One line per exposure, newest first, in a
  `LocalizedDataTable` (`size="small"`): Type (a banner's chip takes its
  severity tone, "Patch notes" stays neutral), Titre (a patch-note line shows
  its first note's title and "+ N autres"), Activation, Désactivation (empty
  while users still see it), Par. No action column. `FilterChips` filter by
  type (named group; remembered per browser, unknown values ignored). A
  patch-note line that kept its package ends with a `visibility` `IconButton`
  opening that package in `PatchNoteDialog`; other lines have none.
  Client-side pagination (20 per page); the table fills the page body and
  scrolls its rows, the page never scrolls (server-side paging: #3015).

#### Open UX issues

- **No cap on the stack.** Four enabled announcements take real vertical space
  at the top of every page. Deliberate for now — silently truncating would hide
  exactly the announcement someone published — and the live banner count in
  the admin header is the mitigation. Revisit alongside scheduling, which will
  bound how long a banner lingers.

---

## UX review agenda

_Priority order for the next UX session. Update before each session._

**CHAT-05 new components (first design review needed):**

1. **RichInputField — composer-control chips** — define final visual density for `Hybrid`, `Corpus + web`, `3 libraries`, and attachment chips so they stay quieter than replies and textarea content.
2. **InlineDrawer — mobile width** — `480px` covers most of a phone screen; need a `100vw` breakpoint (code change, blocked on breakpoint decision)
3. **InlineDrawer — WCAG / screen reader** — no focus trap; need `aria-live` region or `aria-label` on the drawer (accessibility review)
4. **ContextualPicker — keyboard navigation** — `ArrowUp`/`ArrowDown` not wired; `aria-activedescendant` missing (code change needed)
5. **SourceCard — active state** — no visual change when the corresponding source is selected (design decision: border? background?)
6. **IndicatorDot — pulse speed** — 1.2 s pulse; validate not distracting during long streaming turns
7. **ActionBar — touch / mobile** — hover-reveal invisible on touch; need a long-press or always-visible variant (design decision)
8. **FaviconIcon — fallback icon** — `description` vs `language` for web URLs (design decision)
9. **NumberedChip — active state** — no ring when the corresponding source is active (design decision)

**Existing components — pending decisions:**

13. **AgentCard — gradient colours** (are the hardcoded conic-gradient hex stops final branding or should they be tokenised?)
14. **AgentCard — disabled card affordance** (`cursor: default` + dimmed icon — confirm whether a label or overlay is needed)
15. **ThoughtTrace — mobile column collapse** (210px column stacks badly on small viewports — breakpoint decision needed)
16. **ThoughtTrace — collapse behaviour** for history-loaded turns (product decision needed)
17. **TraceEntryRow — primary text truncation** (one line vs two lines for `thought` entries)
18. **TraceDetailDrawer — theme wiring** (quick code change once design decision is made)
19. **SourcesPanel — grouping by document** (flat hits vs. grouped by UID — product decision)
20. **Session title fallback** — `"abc12345…"` vs `"New conversation"` (PM decision, no code change needed)
21. **AgentFormModal — tuning field groups** — accordion vs. flat scroll for agents with many fields (UX decision — still open)
22. **AgentFormModal — template browser on mobile** — single-column grid vs. list layout on narrow viewports (UX decision)
24. **HitlPrompt — focus management** — closed 2026-10-10 without autofocus; keyboard answers replace it (see component section).

## Composer model and reasoning control (2026-10-09)

### `ReasoningChip`

**Location:** `src/rework/features/capabilities/ReasoningChip.tsx`
**Status:** `Functional`

A text button + chevron at the composer's right edge, before the mic: the
current model's name, then the reasoning mode one step fainter
(`--on-surface-retreat`; Faible / Élevé, EN Low / High). Its menu opens above,
right-aligned, with two sections:

- **Models** — `EffectiveChatModel.selectable_models` as check-circle rows.
  Picking one sets the conversation's `chat_profile_id`
  (`useComposerSettings`, session storage `chat.composer.{sessionId}`); picking
  the recommended model clears it. A new conversation starts on the
  recommended model.
- **Effort** — Faible / Élevé (Raisonnement), no hint line (removed
  2026-10-09: it took too much room). For a model without reasoning the section
  stays, with a muted "Aucun niveau d'effort disponible" line. Rows shown only
  when the platform emitted the `reasoning_toggle` control and the current
  model's `reasoning_enabled` is true. The row starts in that model's
  `reasoning_default_on` (the team's default), at conversation start and on
  every model switch. Never an effort level (`RUNTIME-EXECUTION-CONTRACT.md`
  §8.48).

| Condition                                            | Renders                                                                     |
| ---------------------------------------------------- | --------------------------------------------------------------------------- |
| Two or more selectable models, or a reasoning row    | Interactive button and menu                                                 |
| `choice_locked` (platform binding, pod override)     | No model rows; the menu keeps only the reasoning row, if any                |
| One model and no reasoning row                       | Static `<span>` with the model name, same metrics, not a disabled button    |
| Nothing resolved and no reasoning row                | Nothing (`null`)                                                            |

**Stale choice.** When a refetch no longer lists the chosen model, or the user
switches to a conversation whose stored choice the current list does not offer,
the choice is dropped and a snackbar names it ("… is no longer available"). An
empty `selectable_models` (locked, pod down) keeps the choice: the pod ignores
an invalid one anyway. The page reads the agent's `currentData`, so another
agent's list never judges this agent's choice.
The page re-reads the list on mount, on window focus and when another
conversation opens, so an admin change made in another browser lands without a
reload (no polling). Mount and focus skip the read within 30 s of the last one:
each read also fetches the pod catalog.

**Menu name.** The popover's accessible name follows its sections: "Model and
reasoning" with both, "Models" or "Reasoning" with one.

**Unavailable model.** When `enabled_for_team` is `false` the model name takes
`--error` + `line-through` (`.model[data-unavailable]`), with an
`error_outline` icon, and the reason reaches the accessible name and `title`.

**Label fallback:** `modelLabel(display_name, name, capability_id)` prefers the
ops-authored `model_display_name`, then prettifies the model `name`, then the
capability id.

### `TeamSettingsRouting` — team Models section

**Location:** `src/rework/components/shared/organisms/TeamSettingsPanel/TeamSettingsRouting/`
**Status:** `Functional`

Team settings "Models" entry. One row per model the platform allows the team,
following the admin UI themes page grammar: a "Default" badge or a "Set as
default" `Button`, an "enabled for the team" `Switch` (disabled on the
default), and a "Reasoning on by default" `Switch` only when
`reasoning_available`. The default row says, in visible helper text tied to its
switch by `aria-describedby`, that the default cannot be disabled (a tooltip on
a disabled switch is unreachable by keyboard). Disabling a model opens a
critical `ConfirmationDialog` (filled primary Cancel, text error confirm, like
deleting an agent; confirm does nothing until the impact is loaded) listing the
agents that use it as their recommended model (disable-impact read), naming the
model that takes over (the team default; body-medium text)
and the conversation fallback line: those conversations go back to the agent's
recommended model; cancel writes nothing. Editable by team admins and a
personal space's owner; read-only for editors and analysts.

Writes are locked while a save or a refetch is in flight; each save sends the
policy `version` it was built on, and its response is written straight into the
cache so a switch never snaps back. A 409 (someone saved meanwhile) reloads the
policy and shows a warning toast. A failed read of the policy or of the
available models shows a `ServiceNotice` and no controls, never the
"platform allows no model" empty state. A stored default no longer served
shows a generic "no longer available" line.

### `RecommendedModelField` — agent form

**Location:** `src/rework/components/pages/TeamAgentsPage/AgentFormModal/RecommendedModelField/`
**Status:** `Functional`

"Recommended model" `Select` in the agent form's General section. First option
"Team default model" (helper line: "Currently <name>. Follows changes made by
the team admin.") saves `null`; then every team-enabled model, today's default
included, which pins it. If the stored model is no longer selectable, the
form selects the team default and saves `null` when edited. The form's former
Reasoning card is removed. Saving waits for model reads when a recommendation
is stored; a failed read is shown explicitly and leaves that value unchanged.

### `PlatformRolesPage` (`/admin/platform-roles`, 2026-08-21, #2405)

**Status:** `Functional`

Admin-sidebar entry "Platform roles" (`admin_panel_settings` icon), gated
`Protected requires="admin"`. Layout: a 760px column and
uppercase section titles: a holders table then a grant form. (A dedicated
root card above the table was tried on 2026-08-21 and removed the same day
— the pinned first row with its badge is prominence enough.)

- **Holders table** — one row per user holding `platform_admin` /
  `platform_observer`; roles render as full-label `Chip`s kept on **one
  line** (developer decision 2026-08-21: full labels, same line, page width
  staying at the 760px admin default — the roles column takes `3fr` vs the
  user column's `2fr` and the cell is `nowrap`, so a two-role holder never
  stacks). The remove affordance
  follows the backend rules (PLATFORM-ADMIN-DELEGATION-RFC.md §3): observer
  chips are removable by any platform admin, admin chips only when
  `caller_is_bootstrap_root`, and never on the bootstrap root's own row. The
  root row is **pinned first** (backend sort) and carries a small filled
  **crown icon** in `--primary` next to the name (tooltip + aria-label
  "Admin principal"/"Primary admin" — a text badge was tried 2026-08-21 and
  replaced by the crown the same day). Product wording is "primary admin";
  "bootstrap root" stays a backend/docs term.
- **Grant form** — `Autocomplete` over the admin user list, then a two-button
  segmented choice (observer/admin). The admin option renders **disabled**
  (not hidden) for non-root callers, with a persistent hint line explaining
  the root-only rule — the restriction stays discoverable instead of the
  option silently missing. **Several users (2026-09-14):** the picker keeps a
  wrapping row of removable `Chip`s, and one submit grants the chosen role to
  each of them (one call per user, settled together). Users whose grant failed
  stay picked and are named in the error toast; the others get one success toast.
- All affordances are display-only mirrors; every action is re-checked
  server-side (403/404/409 mapped to toasts via `useApiErrorToast`).

## Team applications host

### `TeamApplicationsPage`

**Location:** `src/rework/components/pages/TeamApplicationsPage/`

The collaborative-team application index renders one responsive card per
authorized application, each carrying the catalog's localized name and
description and a validated Material icon with a `widgets` fallback. Every
listed application is already registered and granted, so cards have no
partially-available state. Loading, load-error, empty, and personal-space
states are explicit.

The team sidebar adds exactly one **Apps** entry when the deployment gate is on,
the space is collaborative, and the catalog returned at least one application.
It never adds one navigation item per application.

### `TeamApplicationHostPage`

**Location:** `src/rework/components/pages/TeamApplicationHostPage/`

The wildcard host fills the normal Fred content area and keeps the Fred shell
mounted. It renders the application in an iframe and reaches it only over
postMessage: catalog loading, unavailability, handshake in progress, protocol
mismatch, and unreachable frame each have a distinct contained state, and an
error boundary keeps a failing frame from taking down the shell. A frame that
never completes the handshake is treated as broken rather than pending, and
concurrent proxied requests are capped so one frame cannot exhaust the tab.

The platform-admin Capabilities page exposes applications through its **Apps**
filter, which appears only while the deployment gate is on. App rows reuse
default-on and collaborative-team matrix controls but omit personal-space and
agent-health controls.

#### Host constraints

- Application-owned information architecture remains outside the generic host
  contract; the host specifies containment and failure behavior only.
- The framework-independent `@fred/iframe-sdk` child client is generated from the
  canonical protocol source in
  `src/rework/features/applications/applicationProtocol.ts`. It replaces hand-written
  consumer messaging, not the host's source/origin checks, authorization, routing,
  authenticated request broker, refresh policy, or frame/team teardown.
- Route notifications are events rather than route-value state: returning to a
  previously observed sub-path must notify the current child subscribers again.

---

### Chat launcher rail (2026-08-28, generalised 2026-09-04)

**Location:** `src/rework/features/capabilities/ChatLauncherRail.tsx`,
`src/rework/features/capabilities/<id>/plugin.ts`

**Status:** `Functional`

The launcher rail on the chat page's right edge, one small icon button per side panel
the conversation can open. **Since 2026-09-01 it is a page-root in-flow column** — a
flex sibling of `.pageBody`, not inside it — `flex-shrink: 0`, full page height, 12px
top/right/bottom margin, so it reserves its own space at the far right and reflows the
chat body left rather than floating over it.

**Two sources feed it (2026-09-04).** It was `CapabilityLauncherRail`, built only from
`sidePanelsForCapabilities()`. It now also takes a `launchers` array of first-party
descriptors (`key`, `label`, `icon`, optional `badgeCount`, `onOpen`) that the page
owns, rendered **above** the capability-derived ones — session attachments is the first,
and a future native panel plugs in the same way. The rename followed: the old name
would have lied about what the rail renders.

A first-party launcher may carry a count, shown through `IconButton`'s `badgeCount`
(M3 large badge — see `IconButton` below), and reads as selected while its panel is
the one showing.

`footerLaunchers` is the same descriptor pushed to the rail's foot (`margin-top: auto`)
— for tooling rather than conversation content. The raw-debug panel is the first: it
was an admin-only `build` button in the chat header opening an overlay drawer, and is
now a rail-footer launcher opening a `ChatSidePanel` like the rest, inside the single
push-drawer slot so it never stacks with another panel.

**The rail outlives an open panel (2026-09-04).** It used to return `null` the moment a
capability viewer opened, so the body-side drawer took the full width and reaching
another launcher meant closing the open one first. Now it keeps its own in-flow column
beside the viewer, exactly as it already did for the attachments, prompt-library and
document-scope panels — which also closes the hole the previous change opened, where
losing the attachments' top-bar trigger left its files unreachable while a viewer was up.

The open panel's launcher reads as selected through `IconButton`'s M3 filled `tonal`
variant plus `aria-pressed`, and clicking it closes the panel — the launcher is both the
way in and the way out. Clicking a different launcher switches viewers directly.

The trade-off accepted here: a viewer is ~48px narrower, the rail keeping its column.
One behavioural side effect worth knowing — the early return used to unmount every
`useHasContent` hook while a viewer was open; they now stay mounted.

Earlier behaviour (#2459):

- **A launcher appears only once its panel has something to show.** The rail used to
  render one button per DECLARED panel, so activating `ppt_filler` + `writable_document`
  put two buttons onto empty panels from the first message. Each plugin now answers for
  the open conversation through a `useHasContent` hook on its `sidePanels` spec
  (ppt_filler: a deck was rendered; writable_document: the list API or a live snapshot
  holds a document); a panel that omits the hook stays always-on. The rail is invisible
  chrome until the agent actually produces something.
- **Each panel carries its own glyph** instead of the `edit_note` the host hardcoded for
  every one of them. `ppt_filler` → `slideshow`, `writable_document` → `edit_document`
  (a new entry in `materialIcons`, the page-with-a-pencil glyph) - each the one that
  capability's own card and pane header already carry, so the launcher reads as the
  thing it opens. The whole writable_document surface moved off `edit_note` to
  `edit_document` in the same pass (2026-08-28). Colour stays the rail's neutral
  `on-surface-retreat`: the launchers sit in the same floating-chrome band as the trace
  and attachments buttons, and tinting only these two would break that band.
- **The rail dropped to 68px from the top** (2026-08-28, superseded 2026-09-01). Back when
  the rail was absolutely positioned, its top offset was tuned against the two-line top bar;
  in-flow at the page root this offset is gone (the 12px top margin replaces it).
- **The rail retires entirely while a panel is open** (2026-08-28, still current). When it was
  an absolutely-positioned overlay this avoided landing on the open drawer's close button;
  now that it is an in-flow column, retiring also hands its width back to the body so the
  drawer fills the page. Moving the remaining launchers into the drawer's `headerActions` was
  tried the same day and dropped: closing the open panel to reach another one is cheap, and
  one home for the launchers beats two (developer decision).
- **The drawer's own title band is gone for both panes** (2026-08-28). A pane that
  names the artefact it holds does not also need the drawer naming the panel above
  it - two title rows said the same thing twice and ate the top of the column. A
  panel declares `ownsHeader: true` on its `sidePanels` spec; the host then passes
  `InlineDrawer`'s new `hideHeader` (the drawer keeps `title` as its accessible
  name) plus `flushBody`, and the pane renders its own close button. A panel with
  no header of its own keeps the drawer's.
- **Switching conversations closes any open push drawer**. New conversation
  closes the panel immediately and preserves the previous conversation's
  choice for the next visit. Panel requests carry their originating session
  so a late preview cannot reopen in another chat. The capability host resets
  its pending slide and mounted content on navigation. A draft can keep a
  panel open when the first send assigns the conversation its ID.
- **Both panes' header bands were trimmed** (2026-08-28) - `PptPreviewPane` and
  `WritableDocumentPane` share the same title + actions row, padded down from
  `8px/16px` to `4px/12px`; the editor toolbar under it lost the same 4px. Two
  stacked bands (the drawer's own header, then the pane's) were eating the top of
  the panel. The download controls keep `size="small"`: those components are shared
  with the chat cards, where the smaller tier would have broken alignment.

Both capability slices now stamp the conversation their state belongs to, so a deck or a
document from a previous conversation can no longer light a launcher up on a fresh chat.
The writable_document editor applies the same scoping to its TAB STRIP (2026-08-28): its
document set merges the API list with the live snapshots, and the snapshots outlive the
conversation that produced them (the slice only drops them when the next conversation
upserts one of its own). A conversation whose documents all come from the API never
upserts, so the previous conversation's document showed up as an extra tab - someone
else's document, in an editor that autosaves.

---

## Team wiki (2026-09-06, WIKI-02, issue #2572)

### `TeamWikiPage`

**Location:** `src/rework/components/pages/TeamWikiPage/`
**Status:** `Functional` — all four delivery slices shipped (RFC §14): human
CRUD, revision history and restore, agent read, and agent proposals gated
behind a human's HITL approval.

`/team/:teamId/wiki` and `/team/:teamId/wiki/:slug`. Three columns: the page
tree, the article, and the version history when it is open. The layout is
`HelpCenterPage`'s, which already solves this shape; reading uses
`MarkdownRenderer` and editing uses `MDXEditor`, the same component
`writable_document` uses. Nothing new was built where something existed.

**The slug is in the URL**, so a wiki page is deep-linkable and the browser's
back button walks the pages. A rename does not change the slug, so links
survive it — nothing here maps an old slug to a page, so re-minting one would
be a hard 404 for every link already shared.

**Titles are unique among siblings** (2026-09-07): creating, renaming or
moving a page onto a sibling's title is refused with a translated message. That
is what makes a page's path — its titles from the root — a unique address, which
is how an agent names one; the slug never reaches the model at all.

**The slug is opaque** (2026-09-07): eight random hex characters, minted at
creation and never derived from the title. Because a rename cannot change it, a
title-derived slug outlives the title it was named for — a page renamed to "Les
Shinigamis" kept the URL `sous-page-11`. That mismatch misleads every reader,
and it misled a model too: handed `Les Shinigamis — sous-page-11` in its index,
it read the pair as one name and called back with a slug that did not exist. An
identifier that never claimed to mean anything cannot go stale. Pages created
before this keep the slugs they have; changing them would break their links.

**Every editor-only control is absent, not disabled**, for a member — except
the version history, which is deliberately open to everyone: the endpoint is
member-readable, and who wrote a page and when is exactly what a reader needs
to judge one an agent may have touched. Restore stays editor-only, inside the
panel. Hiding is courtesy; the server decides either way.

**The rules page is not a node of the tree.** It sits below a separator with its
own icon, because it is not content the team browses — it is the instruction
sheet every agent reads — and putting it in the tree would invite moving or
deleting it like an ordinary page. Its article carries a one-line notice saying
what it does and that no agent can write to it.

**The review mark** shows as a dot in the rail and a chip on the article, with a
filter above the tree that lists every page waiting for a human read. The filter
control stays rendered while the filter is ON even when the count reaches zero —
clearing the last mark would otherwise remove the only way to turn the filter
off and strand the reader on an empty rail.

### The rules page's starting draft (2026-09-07, WIKI-05)

Opening the rules page for the first time seeds the editor with a short
outline: three empty headings for the team's own material, and two rules that
are true for any team and that the capability's prompt block does not already
say. Nothing is written until the editor saves, so a team that never opens the
page keeps no rules — agents are told about rules the team actually wrote,
never about a default nobody chose.

**Emptiness is not the test** — `revision_id` is. A page saved empty was
emptied on purpose, and handing the outline back would undo that decision every
time it is reopened.

**Placeholders would have been worse than nothing.** This page's text is
injected verbatim into every agent's system prompt, under a heading saying to
follow it and never act against it. A conventional template of the
`_(describe your team here)_ ` kind would reach the model as a standing
instruction on every question, for every team that never cleaned it up. That
is why the guidance on how to fill the page sits in the editor UI
(`rules.templateHint`) instead of in the page's own content.

### Version history (2026-09-07, WIKI-05)

Each tile says in words what happened — `Édition manuelle`, `Édition par agent
(<name>)`, `Validation de l'édition de l'agent` — because a column of
timestamps and names does not tell a reader which changes were an agent's, and
that is the one thing they open the history to find out. The agent's display
name is resolved from the team's instances, and only fetched once a page
actually has an agent revision.

**A validation is its own entry**, not a line inside the edit it approves. The
approval happens later than the write and often by someone else, so folding the
two together would lose both facts. Event entries carry no preview and no
restore: no content of their own belongs to them.

**The whole tile opens the version**, and restore is a small icon button in the
corner the current-version tag would otherwise occupy — the two never appear on
the same tile. A row of text buttons under every entry cost more height than
the history it was listing.

### Paged history (2026-09-08, WIKI-05)

`GET .../revisions` is bounded server-side (`CONTROL-PLANE-PRODUCT-CONTRACT.md`
§49), so `WikiRevisions` owns the walk backward through it rather than
receiving a finished list. Pagination logic is pulled into pure functions in
`historyPages.ts` (`mergeHistoryPage`), matching this feature's existing
convention (`historyEntries.ts`, `wikiTree.ts`) of testing the logic without
rendering the component.

**A base page (`cursor` omitted) always replaces the accumulated state
outright**, never merges with an older tail. This is both the first load and
every later re-arrival of that same query — a restore, an edit, another
viewer's write invalidating the `HISTORY-*` tag while the reader is still
parked on it. Replacing is what keeps a stale second/third page from surviving
next to a freshly-invalidated first one.

**"Load older" is disabled while a request for it is in flight**, the
codebase's usual guard against a second click firing a concurrent duplicate.
Three terminal states share one area below the list: a `Réessayer` (`common.
retry`) button on error, `Charger les versions antérieures` while
`next_cursor` is non-null, and `Début de l'historique.` once it is null —
never more than one at a time.

**Follow-up (2026-09-08, WIKI-05): three gaps in "every later re-arrival"
above.** The paragraph's claim only held while the reader stayed on the base
page — walking to an older one unsubscribes it, so nothing was left to
re-arrive on. (1) Closing and reopening the panel left `fetchCursor` and the
accumulated `pages` exactly where they were; `WikiRevisions` now resets both
on the close→open transition (a ref tracking the previous `open`). Resetting
state alone is not enough when the panel was already on the base page:
`fetchCursor` staying `undefined` is a no-op that triggers no request, so
reopening explicitly calls the query's own `refetch()` once it is confirmed
bound to `cursor: undefined` — the one case a plain state reset cannot reach.
The merge effect also gained `fulfilledTimeStamp` as a dependency, since RTK
Query's structural sharing can keep the same object reference when a refetch
returns byte-identical content, and reopening must still show it. (2) A local
mutation this page's OWNER knows about but
`WikiRevisions` does not (the review mark, an edit or rules save) is handled
by `TeamWikiPage` remounting the panel on a `key` of
`` `${pageId}-${historyGeneration}` `` — a full remount resets the walk the
same way a fresh page does, so "the page changed" and "a save changed this
page's history" are one mechanism, not two. Restore's own explicit reset
(inside `WikiRevisions`) still fires directly, since restore is this
component's own mutation. (3) The merge effect read RTK Query's `data`, which
keeps the PREVIOUS args' value while a new one is in flight; pairing it with
the `fetchCursor` that had just changed could merge a response into the walk
under the wrong cursor. It now reads `currentData`, which is only ever set
from the args the hook was just called with. None of the three add polling, a
second cache, or a reconciliation layer — an explicit reset stays the
accepted trade-off over merging two walks.

### Conflict handling in the editor

A stale save returns 409 carrying the current text and revision. The editor
shows a banner and keeps the user's own draft on screen and editable: nothing is
discarded for them, and "Load their version" is a choice, not a consequence.

Two things that had to be right for it to work at all:

- **The editor remounts on a new `key`** when the server's version is loaded.
  `MDXEditor` reads `markdown` only at mount (`WritableDocumentPane` documents
  the same constraint), so changing the prop alone would leave the user's text
  on screen while claiming to have loaded someone else's.
- **The conflict's `current_revision_id` becomes the next save's base.** Without
  it every retry after a conflict conflicts again, and the banner promises an
  outcome the code cannot reach.

Navigating to another page closes the editor. Left open, its draft would still
be in state while the save now targets the new page id — one click from
overwriting page B with page A's text.

### Cache tags

The page read is addressed by slug but tagged by `page_id` off the **result**:
every mutation knows the page id and none of them knows the slug, so tagging by
slug leaves a write unable to invalidate the page it just changed — the article
keeps rendering pre-save text and, with it, a stale `revision_id`, which makes
the _next_ save conflict every time.

---

## Conversation outline rail (2026-09-09, CHAT-OUTLINE-01, issue #2602)

### `ConversationOutlineRail`

**Location:** `src/rework/components/shared/molecules/ConversationOutlineRail/`
**Status:** `Functional` — V1. Design and the deferred parts: RFC
`CONVERSATION-OUTLINE-RAIL-RFC.md`.

A rail of graphical marks along the left edge of `ManagedChatPage`'s
conversation, one per turn. No text: the marks sit in the gutter left by the
720px message lane, so they take no width from the reading column. Hovering one
magnifies it and its two neighbours each side and opens a preview tile to its
right — the question's first sentence over the answer's first two. Clicking one
jumps to that turn.

**The rail sits against the page's left edge**, at the top bar's inset, not
against the reading column: it is chrome for the page, and anchoring it to the
lane made it drift inward with the column instead of staying where the eye
learns to find it. On a column barely wider than the lane it therefore overlaps
the first characters of each line — a known cost, and the case to answer when
narrow viewports are taken on.

**Every mark is the same size.** Encoding the answer's length in a mark's
height was built and then dropped: it turned the rail into a second thing to
read rather than a place to aim. The rail says where the turns are, and nothing
about them.

**The rail has no gaps.** Each mark's button is a full-width row with no gap
between rows and no padding around the list, and the visible bar is a
pseudo-element inside it. Anywhere the pointer lands on the rail it is on
exactly one mark — otherwise travelling down the rail crosses slivers where the
tile closes and the magnification collapses.

**The rail is inert while a turn is live** (`isStreaming || pendingHitl`):
visible but dimmed, clicks dead, no tooltip mounted. That is not a nicety, it is
what makes the whole feature safe. `useChatAutoScroll` re-decides the
conversation's scroll position every animation frame while a turn runs, so a
jump written from outside would be overwritten a frame later — a frame-timing
bug, therefore intermittent. The hook writes _only_ while live, so a rail that
can only be clicked when it is quiescent never overlaps it: the single-owner
invariant holds by construction rather than by timing. `useChatAutoScroll`'s
ownership comment states the refined rule.

**The active mark** (`--primary`) follows two rules, and the second is not a
special case — it is the common one. _At the bottom of the conversation, the
last turn is active_: a short final turn never climbs to any reading line,
because there is not enough content below it to push it there, so without this
the rail points at the previous turn while the reader sits on the newest one.
Otherwise, _the last turn whose question has passed a line 35% down the
viewport_ — not the topmost anchor still on screen, since the anchors sit on the
user message and partway through a long answer none is visible at all.

This is driven by a scroll listener, not an `IntersectionObserver`. An observer
only fires when something crosses a boundary, and the first rule turns on the
scroll position: no anchor crosses anything over the last stretch to the bottom,
so an observer stays silent through precisely the case that has to be right. The
cost is paid off instead by binary search — anchors are in document order, so
their positions are monotonic and the line is found in about eight measurements
for a two-hundred-turn conversation — and by not measuring at all while a turn
is live, which is when the autoscroll is writing every frame.

**Streaming costs the rail nothing.** The message list is replaced on every
token, so: the fold's result is handed back by identity when it describes the
same rail (keeping the component's `memo` alive), the preview callback is
ref-backed so its identity never changes, and extracts are derived on hover for
the hovered turn only, from a bounded 500-character slice.

**Sized to its marks, not full height.** The rail is a sibling of the scroll
container, so a wheel gesture over it has no scrollable ancestor to chain to and
the conversation would not move — the dead left gutter of #654. Hugging the
marks keeps that surface to the few pixels the reader is deliberately pointing
at. Once the marks outgrow the available height the rail scrolls itself, and
follows the active mark.

**`aria-hidden`, and the marks are out of the tab order.** Keyboard access is a
V1 omission, and the RFC says what taking it on would involve: with no labels or
tab order a screen reader would announce a row of silent marks, and a focusable
control inside an aria-hidden subtree is a trap. The conversation itself stays fully readable in the thread.

### `Tooltip` — `gapPx`, `placement="right"`, and closing on window blur

Three additions, all made for the rail and all useful beyond it:

- an optional `gapPx` (default 4, `--spacing-2xs`, unchanged for every existing
  caller) — the rail's preview tile reads as its own card rather than a hint
  stuck to its trigger, and takes 12;
- `placement="right"`, the mirror of `"left"`: beside the trigger, vertically
  centred, flipping to the other side when there is no room;
- **the panel now closes when the window loses focus or the page is hidden.**
  Leaving the window produces no `mouseleave`, so a tooltip hovered at the
  moment of an alt-tab was still open on return and — its own leave event
  having been lost for good — stayed open alongside the next one hovered. On a
  rail of many triggers that meant two panels on screen at once.

### Ingestion actions — 2026-09-23

`DocumentWorkspace` offers no user cancellation while ingestion is pending or
running. Delete remains disabled until the task settles; its tooltip explains
that ingestion is active. A durable terminal event refreshes document state and
quota. Cancellation scope and cleanup are deferred to a separate design.

### Ingestion failure explanations — 2026-09-23

Ingestion task steps display localized preparation, extraction and indexing
labels. Failures show the backend's stage/cause explanation; task-detail copy
includes the document name, task/document references, stage and error. Resources
shows the durable failure even if its browse snapshot still looks ready, with
an explicit fallback when no reason was recorded and a copyable document ID.
Personal Resources loads both failures and successes so an old failure does not
return after a successful retry. Existing tooltip, copy and task components are
reused. These changes have static review only; runtime/visual checks are pending.

### Ingestion relaunch — 2026-09-26

Resources offers row and bulk relaunch for raw or failed documents, excluding
active tasks and any document with an in-progress stage. A missing local task
never makes a processing document relaunchable. Relaunch registers the returned
per-document tasks in the same Redux/SSE flow as upload; there is no temporary
90-second status override. Server admission is the final concurrency guard.

Known ingestion profiles are preserved. A dialog asks for an explicit profile
only for documents whose original profile is unknown; in a mixed selection this
choice applies only to those documents. Cancel submits nothing. Pending requests
suppress repeated clicks. Completed relaunches supply a new terminal task outcome
so an earlier failure does not outlive a successful retry.

## Prompt commands in the composer — 2026-09-28

### `RichInputField` — command trigger and placeholder

The trigger is an opt-in prop, not a behaviour of the field: without it a
leading `/` or `$` is ordinary text and the component is the plain textarea it has
always been. Available prompt commands and skills support whitespace-boundary
completion near the caret in every managed chat, preserving surrounding request
text and either invocation order. Ordinary paths
and slashes in prose remain text unless they match an available command or catalog skill. A trailing
space imports a complete skill name and closes its suggestions.

The composer is modelled as a combobox pointing at a listbox it never gives
focus to: the caret stays in the textarea, which is what frees `Tab` to mean
"complete". The focused entry reaches assistive technology through the
textarea's active descendant. The consequence to know: while the menu is open
`Tab` no longer moves focus, so `Esc` always closes it and the menu is never
dismissable by pointer alone.

The field carries a placeholder naming both what it is for and the `/` and `$` triggers,
shown whenever it is empty — focused or not. The same sentence is repeated on
the field's accessible description, because a placeholder is neither reliably
announced nor durable past the first keystroke.

### `CommandMenu`

The menu lists its entries in up to four sections, always in this order, each
under its own heading: the conversation's team (`Team "<name>"`), the caller's
personal space (`Personal space`), then the platform skills of the selected
agent's runtime catalog (`Platform skills`), then `Commands` for a standalone
slash query. `/new` starts a fresh conversation with the same agent. `/clear`
first asks to delete the current conversation and revokes any shared support
access on confirmation. The existing retention window and retry policy apply.
`/fork` uses the latest assistant reply and the same checkpoint as Branch.
Submitting the command clears the input. During a turn it waits silently in
the current tab for that turn and earlier queued messages, including any
approval steps. It never enters the runtime message queue. Stopping the turn
or leaving the conversation drops the command. If the last checkpoint remains unavailable,
show an error without falling back to an older reply.

Clicking a conversation action or selecting it with `Enter` or `Tab` runs it
immediately through the same handler as a typed command. Typing the complete
name closes the menu and waits for submission, even when a longer prompt matches. Inline text
and `$` can never run these actions. Use `$` for a prompt or skill with a
conflicting name. Personal prompt commands are
offered whatever the agent's kind. A section with no entry, or no match for the
typed text, is hidden with its heading; a personal chat shows one commands
section, the personal one. Headings are sentence case, on one line, truncated
with an ellipsis (the full label is in the tooltip); until the team's name is
known the team heading reads `Team`. Rows carry no source label: the heading,
which also labels the section for assistive technology, says where they come
from. Arrow keys walk every displayed row as one list, across sections.

The typed text is matched against the command name only (not the prompt's
name or description), anywhere inside it and whatever the case. Inside each
section the names that start with the typed text come first, the others
follow, each group in the order the server returned. Sections keep their
order, so the flat list stays grouped by source. The focus always starts on
the first row shown, even when a later section holds a name starting with the
text: one rule, no jump between sections while typing. For prompts and skills,
`Enter`, `Tab` and a click insert the selection without sending a message.

Entries preserve their owning team and id; choosing either
homonymous prompt runs that exact prompt after completion. A typed prompt
command without an explicit row prefers the chat team's match, then the personal
one; the submit waits for the team's command catalog to answer first. An invalidated completed
prompt requires command editing or reselection rather than dispatching a homonym.
Explicit personal selections are usable while team discovery is pending.
In the managed-chat composer, a completed recognized prompt command uses the same
inline icon-and-name container as platform skills, in the same colours
(`--secondary-container` / `--on-secondary-container`), its name shown with the typed prefix. Its hover hint gives the full
prompt title, its source worded like the menu's section heading (`Personal space`, `Team "<name>"`) and its description. The token is a button that opens the prompt's preview (see below). The document retains
`/command` for editing, copying and undo; the visual follows the exact prompt
selected for submission, including homonyms. Incomplete, removed or invalidated
prompt selections receive no prompt visual.
`/` lists the available skills directly alongside prompt
commands without a standalone `/skill` dispatcher; `/gra` filters `graph`
and `/meet` filters the explicitly selected `meeting-minutes` workflow.
`analyze-data`, `compare-options` and `summarize-document` are model-only and
remain absent from user commands. Choosing a skill completes the existing
canonical invocation and preserves the request, without sending a turn.
Direct skill-name prefixes also work at the caret within existing text; only
names from the current runtime catalog enable these inline suggestions.
Homonymous prompt and skill entries remain separate, with prompt commands first.

Dressed in the shared menu grammar (`MenuPopover`): `--shadow-m`, `1px solid
--outline-muted`, `--radius-s`, `--surface-floating` fill,
`--on-surface-retreat` heading on a `--surface-container-high` band (`--radius-xs`), `--state-on-surface-hover` on the focused row.
It is anchored above the composer field rather than floating free. Keyboard
focus and hover share that one highlight, so a pointer never leaves two rows
looking active.

Prompt and skill rows share the same two-line layout. Prompt commands retain
their typed prefix. Skills show their localized title and, when different,
the canonical English name in parentheses without a slash. The description
appears in italics directly below, with no gap
between the two. The description stays on one line and is cut with an ellipsis.
Prompts and skills share one tile, `--secondary-container` with an
`--on-secondary-container` glyph; only the icon tells them apart (the prompt
icon, the platform pictogram). The arrow keys stop at the first and last row,
they do not wrap. Focusing the first row of a section brings its
heading into view with it, and the very first row scrolls the list to its top. A skill's argument hint is not shown in the menu: it only
appears in the composer once the skill is selected. The list scrolls within
its existing limit. A prompt row's native tooltip gives its full description
(the name when there is none). Skills use a dedicated hexagon/book pictogram.
Menu rows, composer tokens and sent-message badges share a native tooltip
formatted as localized title, colon and description, or just the title when
no description is available. It contains no origin label or slash command.
Missing catalog entries retain the canonical name and preview action without
a new fetch.

The focused entry's prompt detail is prefetched as the focus moves, which
warms the connection and the preview. It is not what gets sent: submit reads
each prompt again, so the turn carries the text its library holds at that
moment.
The focused row is scrolled into view on every move (the list passes 40vh and
the caret never moves, so nothing would bring it back on its own).

The menu belongs to the **focused** composer: it closes when focus leaves and
comes back when focus returns, so it never floats over the thread. A pointer
activation suppresses its own default, so clicking an entry is not a focus loss.
`Esc` outlives a focus round trip — a menu dismissed stays dismissed for that
query.

With nothing to offer, the panel still appears and says why, in one of four
lines: the commands are loading (a catalog has not answered yet, so nothing is
claimed about what exists), the commands could not be loaded (a catalog failed
and has never answered; it is asked again each time a command is started, so
typing `/` again is the retry), there is no command at all (true in a team and in
the personal space: anyone can add one to a personal prompt, an editor to a
team prompt), or the query matches none of the existing ones. Rows that have
already arrived are shown while another catalog loads.
The placeholder has just invited the user to type `/`, so a silent nothing would
read as a broken hint. Such a panel is a `role="status"` line rather than an
empty listbox (the swap `Menu` already makes) and claims no key but `Esc`: the
typed token still submits as ordinary text and `Tab` still moves focus.

### Inline skill invocation

A completed `/<name>` stays at its invocation position within the editable text. Prompt commands display `/name` or `$name`; skills display their localized title or canonical name without a slash. The displayed label and icon form a small clickable container: `--secondary-container` fill with `--on-secondary-container` icon and name, for a platform skill and for a prompt (team or personal) alike, so that every command has one colour and the two differ by their icon only; `--radius-xs`, `--spacing-2xs` horizontal padding and no vertical padding, so a line holding one is exactly as tall as a plain line. No border, removal cross or separate row. Chat uses a CodeMirror plain-text document with an inline replacement decoration; ordinary textarea consumers are unchanged. Wrapped lines and explicit newlines start at the normal text inset, and the label scrolls with its line. A token is one block (a CodeMirror atomic range): Left/Right and a selection cross it in one step, Backspace right after it or Delete right before it removes the whole `/name` together with the space that would otherwise be left doubled or leading, and undo brings it back. The command menu does not reopen on that deletion, and it stays closed whenever the caret sits right after a rendered token, prompt or skill, picked or typed by hand, even at the very end of the draft: the text under a token is no longer a command being typed. A new `/` further on opens it for that new command only. A programmatic edit that breaks the name still drops recognition while preserving surrounding text. A `/name` is a token only while whitespace or a text boundary delimits it on both sides: a character typed right before or right after it turns it back into plain text for good, which then reads like any name typed by hand (removing the character does not bring back the prompt or skill that had been picked). Tokens follow the edit the editor made, not a comparison of the text before and after, so removing one of two tokens that read the same leaves the other with its own prompt. A message can hold several prompt tokens, up to 16, the same command more than once included; each is its own block with its own source hint, and removing or editing one leaves the other prompt and skill tokens recognised. A skill can be sent alone. Its advisory argument hint appears after a bare selected invocation without becoming document content. The placeholder is not part of the editable line: it is an `aria-hidden` element sharing the editor's grid cell, under it, with the same inset, font and line height, shown while the document is empty (`aria-placeholder` carries it for assistive technology). The empty line then holds only its line break, so the native caret is drawn at its normal height with nothing against it; a long placeholder still wraps and sizes the field.

Skill suggestions use the command range at the caret, including before, after or within existing text. Completion replaces only that range and preserves its position. An exact catalog name followed by whitespace also imports on typing or paste. Neither action sends. Available prompt commands also complete inline without erasing surrounding text, before or after selected skills in every managed execution family, and the menu keeps offering them, from the team and from the personal space, when the message already holds one or more prompt commands. A complete delimited skill name takes precedence, while choosing the prompt entry explicitly preserves prompt dispatch.

Sent attributed user messages render the same inline token at its stored position. Full copy, native selection-copy and edit preserve each original `/name` or `$name`. Older request-only and `/skill name` turns normalize to this canonical form for display/copy/edit without a backend schema change. Several skills and several prompts can coexist in any selection order. Draft and history show the same prompt and skill containers. The user bubble is itself `--secondary-container`, the fill of every container, so sent containers add an inset 1px `--secondary` hairline (a shadow, not a border: no size change). Each occurrence remains independently editable; repeated names load once. A catalog refresh invalidating a completed selection fails submission rather than dropping it. Canonical prompt draft text and its selected occurrence preserve mixed history, copying and editing.
Agent-selected skills appear in the reasoning trace rather than labeling the user
message. The inline icon/name is a keyboard-accessible button that opens the
existing exclusive right-hand chat panel; activating the same skill again closes
it, while activating another skill replaces the preview. The header reads
`Skill: <name>` with the large title token and normal text color, without an icon.
`Description:` and its localized text appear first, followed by the optional
`Arguments:` hint, a divider and sanitized authored Markdown instructions without
a redundant content heading. YAML metadata is presented separately. Technical runtime-version
labels are omitted. Loading, unavailable and retry states never display another
skill’s cached content. Opening and closing preserve
the draft and invoke no agent tool.
Skill-local reference links are readable labels rather than application routes.
A successful reference tool row is localized as “Reading skill file” and names
the relative path. Pointer/Enter/Space activation replaces the skill panel body
with the exact stored reference text; another activation closes it. One shared
panel preserves its width across skill/reference switching, and session/scope
changes clear the view. Pending/failed reads use ordinary tool details.

Team, platform and personal analytics share a dedicated skill-usage subsection
with a table showing Skill, User, Model
and Total columns, sortable within the returned top 100. It follows the existing
date selector and cache/access rules, and distinguishes loading/error/empty
states and truncated results. Counts cover successful procedure loads, starting
at instrumentation deployment; references and context reuse are excluded.
Personal usage includes only the authenticated user’s conversations across teams,
including model-selected loads in those conversations. Each space shows only
its matching skill subsection: personal usage in personal space, team usage in
team space and platform usage in platform analytics. Team space does not query
personal skill counts; team aggregates retain elevated-role gating.

Deep skill selections retain their inline badge and preview after reopening through
name-only user-message `metadata.extras.skill_invocations` (legacy singular metadata remains readable). This metadata records
the user's selection, not a skill load. DeepAgents loads explicit selections
through native pins before inference; model-selected skills use native filesystem
reads. A successful pin or an actual instruction read matching a current selected
name displays user origin, including child reads; other skill
reads display model origin. Legacy ReAct attribution remains supported for
existing history.

Initial user-requested parent skill loads appear before the reasoning toggle,
including while the turn is streaming and when its reasoning is collapsed.
Later loads, autonomous loads and child loads remain in chronological order
inside the reasoning trace. Successful skill loads share the tools' compact
step-number marker and chronological numbering. A load followed by two tools is
numbered 1, 2, 3; reasoning and ordinary notes remain unnumbered. Attribution and
the header’s tool-execution count retain their existing meaning. Each skill-load
row is a native button that opens the same skill preview, including agent and
child loads, and toggles it closed on a second activation.

A native instruction read with incomplete or unproven full-file coverage is
labeled "Skill partiellement chargé" / "Skill partially loaded", including its
accessible name and trace label. The disclosure survives history reload and
describes that read; it does not track cumulative coverage across later pages.
Complete loads and older history retain the existing skill-loaded label.

### Running a command, and the turn it leaves

The menu never sends a message. `Enter` on a prompt row inserts it like `Tab` and a
click; a second `Enter`, with the menu closed, sends the message. Resolution
happens on that ordinary submit only, so every way of picking a row reaches the
same send, with the same pinned prompt and the same turn descriptor. A token no
prompt holds is sent as typed: the user may genuinely have meant to write it.

When a command cannot run, the toast names it (`/command`) and says which case
it is. If its prompt was deleted or renamed, or the token was picked for
another agent or team, it asks the user to remove the command and choose it
again. "Try again in a moment" is kept for a read that failed. A catalog that
has not answered yet is no error: when the draft holds a `/name` that was not
picked from the menu, the submit waits for it, then sends. Only a catalog that
still fails after being asked once more holds the message back, with that same
toast. A `/name` no catalog knows is sent as typed, silently. With several prompt commands the message is sent whole or
not at all: one command that cannot run holds everything back, the draft is
kept, and the toast names the first such command of the line. A message with
more than 16 prompt commands is refused with a toast stating the limit.

What goes on the wire is the **prompt's text**, never the command: the text does
not pass through the composer and the user never sees it there. In ReAct, text
before and after the token stays on its respective side of the expanded prompt,
including other selected skills. Several prompts and several skills share the
turn: each prompt's text takes the place of its own command, in the order of
the line, each prompt is read once even when its command is repeated, and all
skill names travel together in the turn's runtime context. The length limit
applies to the assembled text.

The turn itself renders as its command rather than as the assembled text
(`UserMessage` + `CommandTurn`), which keeps a transcript of long prompts
readable, with one badge per prompt command at its position in the typed line. Sent prompt tokens use the composer's prompt container and
decorative `edit_note` icon, with the same compact inline presentation as skill
badges; keyboard focus draws a `--primary` outline around the container. The panel a sent prompt opens (`CommandPromptPanel`) stacks its header: the prompt's name on top (`--on-surface`, label-large), its `/command` below (`--on-surface-retreat`, body-medium), then the text that was sent; no description is shown. A badge opens the panel on its own prompt alone: that prompt's name, its `/command`, and the part of the sent text that came from it, without the user's own words or another prompt's text. A turn stored before prompts were listed one by one, or whose list does not fit its stored text, shows a single badge and the whole sent text, as before. Each prompt token of the composer opens the same panel before anything is sent: same header, then that prompt's current text read on opening, with a short line while it loads or when it cannot be read (deleted, or no longer accessible); activating the same token again closes it, activating another one replaces the preview. Legacy appended text keeps the bubble's text colour. Hover and press tint
the badge with the secondary container state layers, like a tonal button (no underline), for prompt and skill badges alike and for the clickable composer token; keyboard focus is visible. The slash is display only: stored text, recognition, offsets, `data-skill-name` and accessible labels keep the bare name, and a selection-copy never adds a second slash. Selection-copy omits decorative glyph
names and preserves the command and skill prefixes.
The command and the text typed after it are laid out as one inline
sentence, not as a flex row: they are one string and have to reflow as one when
the bubble narrows (opening a side panel), where flex items would each wrap on
their own and read as two unrelated texts. Each badge on that turn opens the text that was actually sent, read
from the turn's own stored copy: the prompt behind it may since have been
edited or deleted, so it cannot be re-fetched by id.

That control carries **no fill and no border** — the bubble's
`--secondary-container` shows through and the hover state layer
(`--state-on-secondary-container-hover`, mixed from the bubble's own content
colour) is what marks it actionable. `--radius-xs`, well inside the bubble's
`--radius-m`, so it reads as nested rather than as a second bubble.

A command-launched conversation takes its **title from what was run** — the
name of the first prompt of the line, plus the user's own text, falling back to
`/<command>`. Not the composer's contents, which may hold only the partial
query `Enter` matched, and not the prompt's body, which would name every run of
one command identically. Nothing retitles a session afterwards.

### Recalling sent messages — 2026-10-10

ArrowUp in an empty composer puts back the last message sent in the current
conversation; further presses go back, ArrowDown goes forward, and ArrowDown
past the newest empties the composer. Browsing lasts only while the recalled
line is untouched: any edit hands the arrows back to the caret, so a draft is
never replaced. The list is the thread itself, never browser storage, and a
command turn comes back as the typed `/command` line, not the prompt it ran,
with every prompt command restored as a token bound to the prompt it was sent
with.

The command menu answers typing, not a recall: a recalled `/command` keeps it
shut (its query starts out dismissed, as after `Esc`), and the first edit
opens it as usual. A dismissal lasts only while the query is unchanged, so
deleting then retyping a character after `Esc` reopens the menu too. The
field only exposes `onRecallKeyDown`, offered each key the menu did not
consume; the history itself lives in `useComposerRecall`.

### `TextInput` — `prefix`

Fixed, non-editable text before the input's own text, mirroring the existing
`suffix`: presentational only, never part of the value, and it cannot be
deleted. `--on-surface-retreat`, with the input padded out of its way. Its first
use is the `/` on the prompt library's command field, so the field reads as the
thing the user will type in the chat.

### Agent questions in managed chat (2026-09-29)

The tune menu contains a platform-owned on/off row for agent questions. It
starts enabled, persists by conversation, and affects new turns. A pending
question stays answerable after the row is switched off. The existing HITL
card shows a single-choice list, a free-text field, or both. For an agent
question with two or more choices, free text is always available. It appears
as the final row in the centered choice column, styled like the outlined
choices with a fixed gray "Other" / "Autre" label to the left of the editable text; Enter submits that text. The question uses the shared Markdown renderer, so emphasis displays as formatting.
A choice may carry the typed comment. Text-only questions retain the multiline
field and Ctrl+Enter or Cmd+Enter submission. Tool approvals keep their choice
layout. An optional choice description appears beneath its label inside the
same button. After an agent question is answered or skipped, a compact card below
the matching `ask_user` trace line shows the question and response immediately.
The tool drawer lists the offered choices and highlights the selected one.
For a free-text answer, it shows one highlighted "Other: <answer>" / "Autre : <réponse>"
row among the offered choices, including when an offered option is also named
Other. A choice with an optional comment keeps its selected option and separate
comment. While the person is answering, the `ask_user` tool line stays in progress.
Active agent-question cards use a compact width, spacing, and text size; choice
descriptions and actions stay readable. Simultaneous questions share one card
with short subject tabs that scroll horizontally when needed. The mouse wheel
and trackpad scroll overflowing titles without dragging the scrollbar; page
scrolling continues at the ends. A choice or Skip records a local draft and advances
to the next unanswered tab. Typed text counts as an answer once validated with
the small Confirm action or its shortcut, which also advances; editing it withdraws
the answer until it is validated again. The person can revisit any tab and revise the choice
or text. Send all becomes available only when every tab has an answer or skip;
it sends one request for the complete set. Closing the grouped card skips all
pending questions in one request, replacing any local drafts. The card stays
visible until the runtime accepts the batch, then removes the submitted tabs
while the resumed stream continues. New questions in that stream appear without
the answered tabs. A failed submission keeps the drafts.
For free text, a compact filled Send button sits directly left of Skip in the
card footer. Choice-only questions keep Skip at the bottom right.
The chat composer blocks new messages and commands in that conversation while
the question or its resume is in progress, then becomes available again.
Approval actions use the same neutral outline style and offer a conversation-scoped
choice; the browser answers later matching approval pauses through the existing
resume flow. After the runtime accepts an approval, refusal, or skip, the chat
shows that localized user response below the confirmation card immediately and
after history reload. A rejected resume does not show a response. Skip at the
bottom right and close at the top right appear only
for `stage="agent_question"`. For one question, both resume it as skipped. With
grouped questions, Skip records a draft for the active tab, while close skips
the entire group in one request. Skipped answers appear in the same cards,
including after history reload.

### Unfinished Graph execution card (revised 2026-10-04)

**Location:** `useChatSse.ts`, `useManagedChat.ts`, existing `HitlPrompt`.

The next message on unfinished non-HITL Graph work restores the user's draft and
shows the pending step. Wording explains that an external operation may already have
happened and other executions must have stopped before resuming.

- Continue uses saved state, preserves the draft and adds no user message.
- Restart resends the original text/command; it does not undo earlier external effects.
- Later dismisses locally without a request or checkpoint change. A later message
  rediscovers the work; opening the conversation alone does not.
- Preparation and HTTP refusal restore the controls. A failure after acceptance does
  not trigger automatic retry. Stop's session-local intent survives navigation, not
  reload, and is consumed only after HTTP acceptance.

Choices and explanation are localized in EN/FR. Safe external replay remains the
agent author's responsibility; a generic confirmation cannot make an unsafe call safe.

### `AvatarUploadCard` and `UserAvatar` image mode (2026-10-06)

**Location:** `shared/molecules/AvatarUploadCard/`, `shared/atoms/UserAvatar/`

**Status:** `Functional`

`AvatarUploadCard` is the team avatar card moved out of `TeamSettingsParameters`:
title, Import button, hint, 96px square preview, the client-side checks
(JPEG/PNG/WebP, 5 MB) and the `AvatarCropEditor` mount. A text `error` Delete
button sits under Import only when the caller passes `onDelete` and an image is
set; team settings pass none, user settings pass one behind the critical
`ConfirmationDialog`. Styles are unchanged from the team card. The card hands
`onUpload` a ready `File` named and typed after the crop output: WebP, or PNG
where the browser cannot encode WebP (Safari). A refused pick (type, size) or
a failed upload shows an error toast (`useToast` / `useApiErrorToast`); user
settings report a failed delete the same way.

`UserAvatar` takes an optional `imageUrl`: a round `<img>` with intrinsic size
and `decoding="async"`, initials when absent or when the image fails to load,
retried when the URL changes. Used for the nav-rail profile, user settings,
personal-space header, home team list and team-card / admin-teams admins.

## Shared hosted-application UI components

The alpha.3 package surface reuses canonical atoms and molecules in place;
see [the package README](../../../libs/frontend/ui/README.md) for exports and
neutral contracts. KPI/table primitives take caller labels, while FRED's thin
application adapters supply translations. Toast copying is application-owned.
The generic StatusBadge is available to hosted applications, which own their
domain-specific labels and tone mappings. Task/ingestion
badges and charts remain separate domain components.

### Hosted UI consumer interaction contracts

`DataTable.onRowClick`, `InlineDrawer.closeLabel` and `KpiStatCard.tone` complete
the evaluator's SDK integration. Defaults preserve current Fred consumers.
See the [frontend packaging design](../FRED-FRONTEND-PACKAGING-RFC.md).

### Evaluation application — built-in UI retired (#2904)

Evaluation campaigns are accessed through the registered application under Apps.
Team settings no longer contain an Evaluations section; old
`/team/:teamId/settings/evaluations` URLs follow the existing Members fallback.
Fred's Activity page, task rehydration and task event subscriptions query only
Fred's control-plane and knowledge-flow services. Evaluation progress belongs
to the external application's UI. Shared SDK components and backend evaluation
permissions remain available; no evaluation data is removed.

### Conversations after agent deletion (2026-10-07)

A saved conversation remains navigable after its managed agent is deleted. Its
preserved agent name carries a localized suffix, "(deleted)" in English and
"(supprimé)" in French, in the header and sidebar, including grouped headers.
The sidebar title and metadata use 70% opacity, as does the grouped agent label.
The suffix stays visible when a long name is truncated. The name is not struck
through, and the conversation title stays readable. Hovering or focusing the
entry reveals the full agent name and explains the deleted/read-only state in
the selected language; a durable
accessible description carries the same state. Status text, generic name fallback,
grouping and empty-list labels interpolate the configured `agentsNicknameSingular`.
The suffix and disabled composer show read-only mode without a separate
deletion banner. `chatbot.deletedAgentTooltip` is shared by tooltips and the
disabled composer's hidden accessible description. Names are snapshotted in
session metadata before deletion, including renamed agents.
Legacy names already lost use the existing localized generic agent fallback.
The composer stays visible and natively disabled with a read-only placeholder,
matching disabled surface/text tokens and no active elevation. Existing drafts
remain visible but cannot be submitted. In dark mode, selected sidebar rows use
a softer 8% secondary tint, including the matching delete-action hover overlay.
Grouped rows retain the full list width even when a tooltip wraps a short title.
History loads independently of execution preparation. Missing routing or a failed
history request shows an unavailable notice while retaining already cached text.

Send, commands, retries, new-conversation, voice, attachment edits and context
controls are disabled, including their retained callbacks. Pending human questions
and interrupted-execution cards remain readable without resume, skip, continue or
restart actions. Title editing, conversation deletion and attachment previews stay
available. Current owned session details drive the execution state; agent-list
errors never imply deletion. Existing query invalidation, bounded refresh and window
focus revalidation catch a deletion from the same client or another session.
See the [session contract](../design/CONTROL-PLANE-PRODUCT-CONTRACT.md#35-session-identity-metadata-and-observability).

## Platform access screens (2026-10-05, condensed, conditions grid and whitelist list 2026-10-13)

The page has one level of navigation, Rules | Users | Teams (2026-10-14), using the shared home-page ButtonGroup with tab semantics; Users and Teams are the two halves of the whitelist and were sub-tabs of a Whitelist tab before, a second navigation row removed to save vertical space. Panels retain local drafts, the user search and pagination. Text uses 14 px (`--font-body-medium`) like the sibling admin pages, with guidance in `on-surface-retreat`; the page is capped at 1080px. Each whitelist tab opens with an `h2` in `--font-title-small`, the style of the Conditions heading ("Utilisateurs de la liste blanche" / "Whitelisted users", "Équipes de la liste blanche" / "Whitelisted teams"), and a one-sentence description in `on-surface-retreat` grouped tightly under it, both above the tab's controls; the description says its entries always have access whatever the rule. Tables use `size="small"` (40px rows) and every control except the header action uses the small tier. A StatusBadge beside the page title states whether filtering is on. The filtering action remains available at the top right of the shared page header across all tabs. Enabling requires at least one saved rule, individual exception or eligible authorized/Free team, then opens a confirmation with counted Allowed and Blocked tabs under the saved configuration. The activation body uses the shared dialog-body gap; the missing-import warning uses the warning container colours and one spinner covers the review refresh. Blocked users appear first when present, otherwise Allowed; empty groups show a short message instead of an empty table. Populated dry-run tables have a bounded height; the shared DataTable scrolls only its rows while its column header and pagination remain fixed. The initial page size is 20, matching the shared selector's supported 20/50/100 options. Accounts that cannot be evaluated appear only in a separate shared Disclosure (Not checked). This indicates missing or unusable review evidence, not a third admission state; a missing field in a verified token is evaluated normally. A circular refresh icon beside the last-check timestamp refreshes the read-only population snapshot, reference policy and import status; stale rows disappear and confirmation stays disabled during loading, errors or revision conflicts. There is no separate Activation tab; the header action opens the reviewed confirmation. Unsaved rule edits are never applied by activation. If the initial import has not completed, this modal explicitly offers Continue without importing or Go to whitelist; the second choice opens the Users tab without activating. Import-status loading or failure prevents activation confirmation and offers retry, while disabling does not require that status.

`PlatformAccessPage` adds the platform-admin navigation entry when admission administration is available. The editor starts empty without a saved policy. Add condition and the selected field both open the connected administrator's own verified JSON directly. The exact field name appears in a `primary-container` monospace chip with a decorative edit glyph, aligned with the other condition inputs; clicking either opens the same picker, without a field dropdown or other users' observed fields. The picker defaults to flat root text attributes and blue selectable keys, hiding protocol metadata. Advanced fields exposes bounded nested paths and text arrays from the same account. Only the JSON region scrolls; search, selection and actions remain stationary and keyboard reachable. The picker is condensed: the shared SearchInput (`xs`) and the Advanced/Simple fields text button share one row, the list uses 12px monospace rows of about 26px, and the current path is a code chip in the dialog's action bar facing the buttons, so selecting a key does not resize the dialog. Field confirmation precedes a separate optional current-value reuse popup with labeled field and token-value details. Its alternate action returns to enter the filter value manually, preserving any existing draft value. Case sensitivity stays visible as a labelled switch, and the global AND/OR and allow/block controls preserve independent exceptions. Conditions form their own section: a header row holds the title (an `h2`, the first level under the page title, in `--font-title-small`), the AND/OR radio ButtonGroup (only with two or more conditions) and Add condition at its right end, so the button never moves; a new condition is appended and scrolled into view. Each condition is one block on `surface-main` with an `outline-muted` border and `--radius-s`, laid out as a single row - number, account field, comparison, value, case switch, delete - on column tracks shared with one heading line above the list, so fields line up like table rows. The heading line is visual only; every control carries its own accessible name, and per-condition labels replace it when the row wraps (container narrower than 700px). Controls use the 32px tier (`xs` Select and TextInput, small IconButton and Switch); the regex hint and the per-condition test result stay inside the block. The filter-mode Select is `compact`, with no reserved error line under it. The last draft condition can be removed without deleting the stored policy. Test/Save require a nonempty valid draft. Test, Discard and Save share one action row under the conditions, with the unsaved/saved state beside Save; conflicts preserve edits. The own-account test result sits directly under that row as one banner per tested fact, each in the success or error container colours of its own outcome: whether the tested rule accepts the account (judged for the selected mode: a match is accepted in Allow mode and blocked in Block mode; a rule that could not be checked never accepts), and whether the account keeps access once filtering is on. The second banner names what keeps the access - the tested rule, the platform administrator role, the individual access, each authorized or link-access team by name (a team without a name is counted in a neutral wording, never shown by its identifier) - using the administrator's own row from the existing whitelist user search, requested only after a test that keeps access; without that row it states the outcome alone. The reminder that whitelist entries always grant access is the description under the title of the Users and Teams tabs.

Users use the team-members table presentation with identifier, first name and last name, without a second email line beneath the identifier. Then come three whitelist columns: **Added on** (the grant date of the individual access, `toLocaleString` in the interface language like the invitation-links table, 11rem), **Origin** ("Manuel" or "Import" as plain text, 8rem) and **Other access** (9rem): a single shared Chip labelled "Autres accès" when the person has other sources, never the individual access itself. The shared Tooltip on it lists them as text grouped by kind, one line each and only those that apply: rule, platform administrator, authorized teams by name, link-access teams by name. The Chip takes neither focus nor ARIA attributes and has one size, so it sits in a `span role="note"` with `tabIndex=0` whose accessible name is the full list in a localized sentence (the TeamRoleChips / KpiStatCard pattern); the tooltip opens on hover and on keyboard focus. A cell with no other access is empty, with no chip and no "-": removing that person makes them lose access. The Users tab is the whitelist of people (2026-10-13): it lists only the people holding an individual exception (manual or initial import), most recent grant first (people added in one operation stay alphabetical among themselves), server-paginated with the real total and the table's rows-per-page selector, never every known user. Search uses the shared SearchInput (placeholder plus accessible name "Rechercher un utilisateur de la liste blanche") on one row with the import and the add button; it narrows that list, is debounced (300 ms), trimmed, and restarts at the first page. The request is skipped while the tab is not shown. Local user search ignores accents and case. In Keycloak mode, the add dialog uses provider search, while whitelist search folds accents and case in current Keycloak profiles resolved by exception ID. The teams filter and account-field picker still use `stripDiacritics`. An empty whitelist says so and points to the add button; a search without match has its own one-line message. The only row action is Remove, a small outlined button in the error colour, confirmed by a success toast; the table has no row selection and no bulk bar. Only the current page's own response supplies rows: while another page or search loads the rows are blank and the pagination stays in place, and a refresh of the same page after an action keeps its rows; when a removal empties the last page the shared DataTable snaps the offset back to the page before it (the page adds no step of its own), and after a successful add the search is cleared and the list returns to its first page, where the newest entries are. **Add users** (small filled button with the add icon, right of the import) opens `PlatformAccessAddUsersDialog`, built on the shared `AddPeopleDialog` shell that the team "Add members" dialog also renders, so both look and behave alike: a search field whose suggestions open from two characters, a bordered pending list, Cancel and Add. The search runs over known users, debounced (300 ms), one displayed page of 25; a Keycloak query matching more than 1000 raw records tries an exact username or email first, then asks for a narrower search. When more people match an accepted query, a last non-selectable line indicates that more results are available and asks to refine the search. Only the answer to the text currently typed is offered; the menu says "searching", "no match" or "search failed" otherwise. People who already hold individual access appear disabled with a second line saying so; people already in the pending list are left out of the suggestions. The pending list survives successive searches and has no ceiling. Add grants the whole selection in one call, confirms with a success toast worded from the number selected (the API returns no count), closes the dialog and refreshes the list; a failed grant keeps the dialog and its selection, and the dialog cannot be dismissed while the grant is being saved. Unknown identities reject an entire grant, without duplicating or overwriting existing exceptions. The explicit **Import existing users** action remains in the Users tab, at the right of the search row before Add users, as a small outlined button with the import counts, wrapping on narrow screens. The import counts human identities in the configured directory; Keycloak mode includes accounts created directly there and federated accounts known there, while local mode uses Fred users. Existing exception IDs without a resolvable profile remain visible and removable. Its guidance is available on the button's tooltip; completed imports show subdued status text with a small (`2xs`) refresh icon carrying a localized tooltip and accessible name ("Actualiser la liste blanche" / "Refresh the whitelist"). Visible import labels, warnings and success messages avoid the technical term T0. Completed status says "Initial import completed" / "Import initial terminé" to identify the base import; refresh actions and the origin ("Import") retain generic wording. The icon works with filtering on or off and leaves that switch unchanged. It is disabled while an operation is pending or state is loading/unavailable. It opens `PlatformAccessT0RefreshDialog`; opening it never starts an import. With reliable history, each opening starts on Preserve removals and offers Include removed people. The latter warns that manually removed people can regain access. Missing history requires inclusion and warns that the entire T0 population will be recalculated; preservation becomes available after a successful full refresh. The dialog shows estimates for the selected mode, hides stale counts, requires explicit confirmation, reports actual additions on success and retains errors/conflicts for another confirmation. Cancel sends no mutation. Both modes retain existing grants and provenance. Users contains import and individual exceptions; Teams contains independent team authorization, with its search, shared `FilterChips` "Toutes" / "Autorisées" (with the allowed count) and a sortable team name column (2026-10-14), which uses live membership rather than permanent copies, so membership removal withdraws that global source on the next request.

The platform administration Teams registry owns the Free toggle, labeled Link access (Accès par lien in French), and Manage links action for each team, visible only to platform administrators when admission administration is available. The Link access column reserves at least 9rem so its full label remains visible in both languages. Ordinary team managers do not request admission state or see these controls. Platform access keeps individual and team whitelist controls in its Users and Teams tabs. Free updates preserve that independent flag, and shared query invalidation refreshes both pages. Manage links opens paginated history with Opens (Ouvertures), creation/expiry dates, status and Copy link actions; last-access timestamps stay out of the table. Create link sits at the right of the status filter row; the filter takes a share of the dialog width rather than a fixed one. It opens a separate form with note followed by optional expiration, using the KPI selector's popover presentation and shared date/time input. The expiration panel provides one future timestamp, Apply, future duration shortcuts and No expiration; it stays inside the dialog, and Escape dismisses only the selector. Creation success shows the original URL in Fred's monospace font with Copy link and attempts to copy it automatically. History recovery writes the original URL to the clipboard; success is announced only after writing through the same shared ActionBar and useCopyConfirmation hook as chat turns: a two-second check on the corresponding copy icon and a screen-reader status. The icon button keeps its fixed dimensions and adds no success paragraph or local animation. Rejection retains a selectable URL with a manual-copy fallback. URLs and reusable mutation payloads are transient and cleared on dismissal. Revocation requires confirmation and stops future enrollment while preserving existing membership. Free suspension disables creation but retains history, copying and revocation.

`PlatformAccessDeniedPage` and `FreeEnrollmentPage` render outside the protected shell and its bootstrap/CGU guards, in one page-local card (`PlatformAccessCard`): the configured `siteDisplayName` as brand line, a single `h1` labelling the card, a body and an optional footer behind a divider, 28rem wide on `surface-container-high`, with account and team blocks on `surface-container-highest`. No error icon and no `PageError`. Admission refusal greets the person by first name (plain greeting when unknown), shows the signed-in account from the session token (shared UserAvatar, name, copyable email; the block is omitted when neither is known), two numbered steps, a text-link sign-out at the footer's left, an outlined "Check my access" and a filled "Request access" opening `contactSupportLink` in a new tab; that last action is hidden when no link is configured, and the first step drops its reference to the address when no email is shown. Enrollment announces an invitation, shows the shared TeamInitials tile and team name in an inner surface, no support link and a single filled "Join the team" action without icon; required terms still go through the common terms page first. A preview answered `404 free_enrollment_link_invalid` (also when it comes back from accepting terms or joining) shows "link no longer valid" with one sentence only, without support, retry or team name. Any other preview failure and a failed join show a temporary-problem card (`PlatformAccessError`) with a retry, no sign-out and no support link. The page scrolls within the application shell on small screens. Enrollment preserves the path through OIDC and reloads protected state after successful membership. Only the specific admission refusal triggers the denial route; service outages and unrelated authorization errors retain their own handling. See the [platform admission contract](../design/CONTROL-PLANE-PRODUCT-CONTRACT.md#platform-admission-control-2026-10-05).


Admission denial, every enrollment state and the transient admission-verification failure of `PlatformAdmissionGuard` share the card described above instead of PageError; sign-out appears on admission denial and on the guard's failure, never on the enrollment route. Ordinary error pages retain their home action. Picker values disappear on dismissal, unsupported numeric/boolean fields stay unselectable, and selecting a key only changes the draft.

Invitation history filtering and cleanup (2026-10-09): the shared Select filters All, Active, Revoked or Expired across server-paginated history. Suspended links appear in All with grayscale rows at reduced opacity, retaining copying and revocation actions; the status is available to screen readers without a visible Suspended label or explanatory paragraph. Suspension has no separate filter. A height-bounded shared DataTable (same rule as the activation review) keeps headers and pagination outside its scrolling body. Loading hides previous rows while retaining pagination totals until the requested page arrives. Cleanup is triggered from the history dialog's footer, away from the filter, and uses the shared destructive confirmation Dialog (revocation confirms in the error colour too) with the selected team in its title and the team-wide eligible count; the history dialog remains visible behind it, inert and hidden from assistive navigation while confirmation alone handles focus and keyboard dismissal; it preserves the filter and refreshes history after success. Copy keeps the chat ActionBar feedback without changing modal geometry.

### Pending chat messages (2026-11-02)

The pending list belongs to its conversation in browser-tab memory. Changing
conversation or leaving the page preserves it alongside a background generation,
including when that generation finishes before return. Ordinary queued turns send
only while the conversation is open, after history and human-input holds are
resolved. Steering deliveries received while detached remove their queued entries.
Stop, deletion, reload, tab close or genuine stream interruption discards that
conversation's queue. A normal human-input pause holds it until the user responds.
Other uncertain outcomes offer text-only Send again / Renvoyer and Remove /
Supprimer, without a delivery-status label or an additional delivery-check toast.
The retry tooltip retains its duplicate-message guidance.

If the active chat detects an unexpected transport failure or sees the stream
close before a terminal event, it displays a single localized connection
interruption message in English or French, including for a human-input resume.
The message omits the transport error text. The interrupted turn is not replayed
automatically. A deliberate Stop settles the turn silently, and a superseded
view stays quiet. HTTP rejections and received runtime errors retain their own
feedback.

The immediate Send / Envoyer action uses the small secondary tonal button with a
bent right-arrow icon. Sending / Envoi uses the same button, disabled and without
an icon to keep it compact. The action menu is hidden until the delivery outcome
is known. Send and Sending keep their natural widths and align by their right
edges, reserving the hidden menu slot while delivery is pending.

## Admin Analytics page (2026-10-28)

`AnalyticsPage` (`AnalyticsView`, shared with the team usage page): a fixed header card with the
title, `PageHeader`'s `filters` slot (scope, user filter, `TimeRangeSelector`, counted days, **Export**) and a
seven-tab `ButtonGroup`; only the tab body scrolls (at 900px and below the header scrolls too).
Each section is one `surface-container` card; tiles, funnel and ranked lists nest on
`surface-container-high` (`KpiStatCard` `nested`); charts and tables sit flat on the card. Info
icons are focusable spans with an `aria-label`, never buttons. Charts opt in to a token-coloured
grammar (values on bars and points instead of an axis, legend in the header, no animation);
other pages keep the defaults. A figure without team data reads "Not available for a team
selection". Page-local pieces: `AnalyticsScopeSelector`, `AnalyticsUserFilter` (reuses the
`ClaimConditionList` molecule of platform access), `InfoTile`, `AdoptionFunnel`, `CohortTable`,
`RankedBars.tsx` (`RankedList`, `BarCell`, `SplitCell`). Tiles and funnel rows with a per-bucket
series carry `KpiStatCard`'s `trendAction` (`show_chart` IconButton beside the info icon), which
opens `KpiTrendDialog`: a cumulative line for additive values, a per-bucket line plus a period
note for distinct counts.

#### Open UX issues

- Mockup sizes without a token (36px figures, 18px titles, 6/10/20 radii, the mockup's indigo,
  a sequential ramp for cohort cells) wait for the design-system update.

### Platform access whitelist cleanup and shared fixes — 2026-11-13

Whitelist > Users: "Add" with an attached `more` menu (`IconButtonMenu`, "Add all
existing accounts", always confirmed) on the left; filter chips (All, Admitted by
the rule, Whitelist only, To check, Pending), each with a count and a tooltip,
then a narrow search on the right, right above a full-height table. Checking a
row shows a right-aligned selection bar on its own line; the header checkbox
selects every matching row across pages. Empty listings use `PageEmptyState`.
Teams follows the same toolbar layout.

Shared changes made for it, kept for every consumer:

- `FilterChips`: optional `tooltip` per option and `allTooltip`; the active chip
  is `primary-container` / `on-primary-container`.
- `Tooltip`: a string `content` wraps at 250px. The limit is now applied inline
  while measuring and kept when placing; before, the measured height came from a
  narrower panel than the one rendered, and wrapping hints floated far above
  their trigger.
- `IconButtonMenu`: opt-in `align="start"` opens the menu from the trigger's
  left edge (used by the whitelist toolbar); every other menu keeps its
  right-edge alignment.
- `DataTable`: optional `headerSelection` overrides the page-scoped header
  checkbox, for selections spanning a server-paginated list.

#### Open UX issues

_(none)_

## Conversation traces in Admin (2026-11-19)

The catalog opens with All, Shared and All results selected by default. The
state and consent filters work alongside the searchable result picker. The
picker offers checkboxes to select all errors or all normal outcomes at once.
Content blocks are grouped with normal outcomes.
Table rows, filters, and the inspector use the same labeled badges.
The Result column omits the Partial data label. The inspector still reports
partial evidence on the affected turns.
The catalog and inspector show **Content blocked 400** or **Content blocked 422**
when the provider status is known. **Content blocked** covers unknown or other
statuses, and the outcome picker groups all three labels under that category.
A conversation with a recorded failure keeps its latest failed badge even
after a successful follow-up.
The catalog reuses the Analytics team and time controls and fetches filtered
and sorted pages from Control Plane. The team filter includes Personal spaces
and the calendar includes the last 24 hours. One search box covers users, agents,
conversations, error references, and outcome categories. If a search with
an outcome filter returns no rows, the catalog offers to search all
outcomes with the same query.
The catalog URL carries search text, filters, and sort order for sharing.
The browser remembers filters, sort, page size, column widths and the refresh
interval for each user. Explicit URL values take precedence. Pagination is
restored from the browser history entry.

The table uses compact rows with a 40 px minimum height and allows rows to grow
when their content wraps. It supports 20, 50, 100 or 200 conversations per page
and shows the visible range and total below the rows. The header checkbox selects all matches
across pages. Conversation displays the selected count beside its heading. Drag
column boundaries to resize them. When refresh detects fewer matches, the
catalog clears the selection and tells the operator. The Turns column counts
recorded exchanges. Last recording and Last error show the local time with
seconds above the date. Last error shows the start of the latest failed,
interrupted, or blocked turn. Select its heading to sort all matching
conversations, with undated rows at the end in both directions.
Hover or focus an error or block badge to see these diagnostics per turn. The
panel opens above the badge and aligns with the start of the Result column.
The result badge also opens the panel for technical errors recovered within a
completed turn. A conversation with only recovered errors displays None under
Last error.

An authorized title appears above the agent instance name on one line, with
an ellipsis when needed and the full title on hover. When Control Plane
withholds the title, both the row and the inspector heading show a blurred,
synthetic title. The localized "Masked conversation" label is available on
hover and to screen readers. Operators can filter by sharing consent. The
table fills the available content area and scrolls its rows. The capture
status badge appears beside the Capture settings button in both states. The
user column shows the person's name when available. Evidence availability
appears below the outcome. Partial evidence indicates that the recorded turn
is unfinished or has incomplete diagnostic evidence.

The inspector keeps the main navigation rail and uses the authorized
conversation title in its compact header, beside the consent, export and
delete actions. The labeled conversation ID and the chat link are copyable.
The left column groups the user, team, and agent above Turns and calls.
The agent's role stays visible. Expand the agent to see the description,
a shortened Agent ID, and the template key in that order. The copy button
copies the full ID. The built-in Deep assistant template also displays
the Deep label.
When the inspector regains focus, it refreshes the current evidence in the
background. Loaded views stay mounted while requests complete. If the refresh
removes access, the affected content is hidden or masked.
Operators can copy each identifier or the link to the owner's chat.
The chat link follows ordinary owner access and is available while the
conversation is still in the owner's history. Long metadata values stay on
one line and show their full text on hover. The card also shows the owner's
email where available. For a chat with a recorded failure whose owner has never granted consent,
the inspector toolbar opens a French or English contact draft that the operator
can copy or open in their mail app.

All turns start open and load their calls as they come into view. Without a
turn in the link, the last turn on the page is selected. Select anywhere on
a turn row to select that turn.
The chevron expands or collapses its calls independently. The call tree
pages long lists and opens the page containing a linked call.

Conversation replays the saved, authorized messages with the chat's user,
assistant, tool and source components. Reasoning stays expanded in the replay.
Selecting a sidebar event scrolls the replay to the corresponding saved item
when it can be identified, or to the recorded turn. Selecting the turn itself
highlights its opening user message when it is available. For a model call
linked to a saved tool request, the replay prefers the model reasoning
immediately preceding that request. A line
at the left edge of the conversation marks the selected item without resizing
it. Details retains each compatible technical tab while
browsing. Turn details offer Information, Saved history, Timeline and
Turn SSE stream when available. Saved history loads when its tab opens and
shows each message's category and stored local time to the millisecond. The
time's tooltip gives the full date. If all rows in a complete one-page
transcript share the same millisecond, the date and time appear once above
the list. The timestamp comes from the transcript row and can reflect
batch persistence at the end of the turn.
Turn information keeps call IDs in a collapsed list with model or tool names
when they are available. Each ID can be copied in full.
The turn header shows its outcome and adds a capture notice when evidence
is incomplete, limited to history or metadata, or still being saved.
Turn and call badges use the same success accent in the inspector. Badges
within a row share a height, with a compact size in the sidebar.
Model details offer Information,
LangChain, HTTP and SSE stream. Tool details include the original input,
actual output and result sent to the model when captured. Failed calls keep
the same ordering for shared fields, followed by their failure context and
known evidence gaps.

Tab switches between Details and Conversation from the inspector panel or
a sidebar event. Enter moves into the active view and enables ordinary Tab
navigation through its controls. Shift and Control
on their own select the previous and next sidebar event. Caps Lock advances
through the technical tabs from the page, the sidebar, or the evidence pane
while Details is active. Arrow keys navigate chronology or SSE frames and
scroll the evidence viewer.

The turn Timeline shows the recorded start and end times of the turn,
call durations and measured gaps. Each gap follows the call that starts the
interval and appears above any intervening tool rows. Select the gap to see
its start, duration and end. Model calls and tools appear in execution
order. Hovering over a truncated tool or model name reveals the full name.
Rows align SSE or HTTP to the right of the call-name column when provider
frames or an HTTP attempt were recorded. When provider indexes are
available within the chart's load limit, blue segments distinguish waiting,
reasoning and response. Markers
above and below the selected call's bar show the first text received and sent
when they can be located in its captured interval. Their delays from the call
start appear beside the call name. An event without a recorded position can
still show its captured duration.
The return link opens the catalog directly, restoring the originating filters
and page when available. A direct inspector link opens the default catalog on
return.

When an error interrupts a chat turn, a card explains why support needs access
and what it can see through that error. The card shows a selectable error
reference and lets the owner share directly. After sharing, it shows the access
status and offers the same withdrawal confirmation as the Debug panel.

The conversation owner's Debug panel explains what saved messages and file
details can be shared with support. It makes extensions and withdrawals
explicit, including saved content added when a paused turn resumes. In the
inspector, consent can be recorded when it extends the shared content or
renews consent for a renamed title at the same cutoff.
Escape and focus belong to the confirmation while it is
open above the Debug drawer. The inspector labels retained
uncaptured turns History only, shows which turns remain masked, and loads
saved messages and tool evidence when the reader opens a shared turn.
The tree groups turns under shaded local date headings showing the weekday,
day, and month, with the full year outside the current year. Numeric trace
dates use dd/mm and add a two-digit year outside the current year. Times use
a 24-hour clock in the browser's local timezone. History-only turns offer saved
history.
The catalog refreshes every five minutes by default. The interval
selector sits to the left of Refresh now, with both controls grouped separately from
export and delete.
Use the table header checkbox and **Export selection** to download trace
evidence for all conversations matching the current filters across pages. The
dialog offers **Masked export** and **Full export**. Full export
includes full evidence where consent covers it and masked evidence elsewhere.
Control Plane checks consent before delivering each batch to the browser.
Use **Failed** and **Masked export** to collect diagnostic evidence for failure
analysis. Choose **All** under Consent to include conversations regardless of
sharing status. The dialog reports progress and can cancel preparation. When
multiple batches are needed, the download contains one ordinary trace ZIP per
batch. If the combined batches exceed 128 MiB, use a shorter time range or
more specific filters.
Export uses the selected conversation IDs. If the evidence or access changes
during download preparation, refresh the list and retry.

The HTTP tab shows the method and URL with the request, and the status
and headers with the response. Stream responses place the link to the SSE
view before the HTTP status, followed by the raw and download actions. Large
captured bodies load in pages. The panels distinguish empty, unavailable and
truncated bodies.

JSON message blocks use a colored edge for system, user, assistant, and
tool roles. Wrap lines shows plain multiline strings with their indentation.
Copy keeps the captured text. The expanded viewer keeps the same formatting
and closes with Escape.

The provider request panel's **Copy as** menu offers Python, curl, and curl
for PowerShell when the complete UTF-8 request body fits on one page. A toast
reports the clipboard result. The snippet uses the selected method, URL, and
body, and prints the HTTP status and response body. For Python, put the replay
settings in a `.env` file in the same directory as the script:

- Bearer replay uses `OPENAI_API_KEY`.
- Azure APIM replay uses `AZURE_APIM_SUBSCRIPTION_KEY`. If the captured request
  also used bearer authentication, Python uses `AZURE_APIM_BEARER_TOKEN` if
  present. Otherwise it requests an Entra token using `AZURE_AD_TENANT_ID`,
  `AZURE_AD_CLIENT_ID`, `AZURE_AD_CLIENT_SECRET`, and `AZURE_AD_CLIENT_SCOPE`.
  The curl versions use shell variables and require a pre-acquired
  `AZURE_APIM_BEARER_TOKEN` for this case.
- When the URL is incomplete, use `FRED_REPLAY_URL` for the full endpoint,
  including any required gateway path and query parameters. In Python,
  `{model}` in the path is replaced with the request's model identifier so
  a single deployment URL template can be reused across captures.
- For an unknown scheme, set `AUTH_HEADER` and `API_KEY_ENV` to select the
  header and named key, or set `API_KEY` directly after setting the header.

Captured credentials are excluded. Existing captures can use their legacy
bearer flag; APIM detection applies to new captures.
The masked request panel offers the same formats using projected JSON and the
model when it matches the recorded metadata. Snippets include the provider
origin and any retained path. Operators replace required masked values.
For Chat Completions replay, Copy as assigns distinct placeholder names to
masked function tools and substitutes empty schemas for masked
`tools[*].function.parameters`. The JSON viewer and its Copy button still
show the original masked projection.

The SSE tab plots provider and interface events on one turn clock, with a
legend, zoom range, and a time cursor at the selected frame. Each lane's
count sits below its title to the left of the aligned plots.
The legend keeps each color swatch aligned with its label when it wraps.
Lane counts can wrap. The longest silence appears as a thin band centered on
its lane.
Fit data events sets the zoom around recorded activity. The zoom range can
also be adjusted with the slider.
The selected frame is displayed directly below the chart, with a raw view
in its toolbar. While navigating between frames within the same access scope,
the last preview stays visible during loading. The selected frame marker
indicates keyboard focus. Left
and right move along the current lane. Up and down
move between the provider and interface lanes at the nearest visible time.
A marker can show when headers arrived before any frame. Recorded headers
appear below the frame preview, with one capture per lane. When a lane has
several captures, arrow buttons switch between them. The relay P95 uses
confirmed fragment pairs on the selected HTTP attempt or the whole turn. The sample
count accompanies the value. Distribution opens a dialog with the minimum,
median, P95, maximum, and a vertical bar chart of the same relay samples. The
chart keeps a linear millisecond scale with up to 20 equally spaced ranges.
Focusing or pointing at a bar shows the count and share of its range.
Captures without confirmed pairs display the unavailable state.

The LangChain tab shows the messages and tools handed to the model, the
parsed or partial response, and any matching saved tool results in foldable
JSON. The masked invocation retains the input message colors and tool folding. The response status distinguishes a rejection before model output
from unavailable evidence. The tab shows corrections or incomplete
normalization evidence and provides links to the original provider frame and
the earliest matching retained turn when available.

Tool calls appear under their turn, following the requesting model call
when that link is available. Each tool shows
its source, individual attempt and outcome, call ID, and links to matching
model requests and results. The evidence pane opens to tool input, actual
output, and any matching result captured in the model input. The output
stays visible below the input on both argument views. The result sent to
the model uses JSON syntax highlighting alone.
The original input is captured before context such as document scope is
added. For a tool with MCP request evidence, the Tool input heading offers
a segmented control to select original or sent arguments. Both views use the
same JSON viewer with its standard toolbar. The sent view loads the selected
authorized HTTP attempt on demand and displays the arguments when the
complete request is available.
Remote tools with observed HTTP attempts also have an HTTP tab showing the
request below a compact summary. HTTP status remains separate from the tool
result and the turn outcome. The safe call tree remains visible when content
is masked.


### Conversation trace capture settings

The capture settings dialog shows the deployment switch, sampling percentage,
retention days, and the decimal GB storage limit. The limit form validates the
whole percentage, day range, and positive storage limit before saving.
The storage meter shows retained bytes against the cap, with in-flight
reserved bytes listed separately. The capture switch explains what happens
to turns already admitted. The status line
reports capacity, queue, or storage degradation so operators can see when
evidence may be missing.

The catalog supports checkbox selection for diagnostic removal. The
inspector offers the same action for the open conversation. The catalog's
capture panel includes Delete all captures and explains the deployment scope.
Confirmation identifies the selected conversation or selection count and
explains the effect on ordinary chats and standalone reports.

When a chat has an active grant, its delete dialog asks the owner whether
to erase it for everyone or remove it and keep the evidence already shared
with support. The option shows the approved turn cutoff. When consent changes
before deletion, the dialog refreshes the options for a new confirmation.
The inspector identifies a retained chat and omits its consent editor.

When the catalog page anchor changes, the list returns to the first page
with the operator's filters and selection still in place.

Export in the inspector and catalog opens the same ZIP dialog. Masked export
and Full export appear side by side when space permits, each with an icon,
title, and description. Choosing a card starts the export. Full export includes
original evidence where consent covers it and masked evidence elsewhere. For
a single unshared conversation, the Full export card is disabled and explains
why. The dialog reports a changed selection or grant and prompts for a retry.

## Admin Compliance (2026-12-15)

Platform administrators and holders of **Compliance officer** see
**Compliance** in Administration. Compliance is the landing page for a user
whose only platform role is Compliance officer. Platform administrators manage
the role from **Platform roles**.

Compliance uses the Analytics `TimeRangeSelector` with Europe/Paris calendar
dates. It offers the last completed month, the last 12 completed months, a
month timeline and a custom period with an inclusive end date or **Until now**
for usage through the download time.
**Download ZIP export** retrieves three workbooks with English data headers.
The teams inventory starts with the team name and uses one column for each
list. People who hold both administrator and editor roles appear in both
columns. Cells that exceed Excel's text or contact display capacity refer to
**List details**.
The agent inventory starts with the agent name and includes assigned
capabilities, active catalog tools and period totals. Its filename uses the
configured plural label in lowercase. Both inventories place administrator
names and emails in adjacent columns. `usage.xlsx` contains **Period** and
**By month** worksheets with one row per agent, plus **About** with generation
details. **Period** counts each user once per agent across the selected dates.
**By month** counts each user once per agent in each month of use.
