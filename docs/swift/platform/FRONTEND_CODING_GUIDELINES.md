# Frontend Coding Guidelines

Mandatory rules for all frontend work in the `frontend/` directory.
Read this before touching any `.tsx`, `.css`, or `.scss` file under `src/rework/`.

This document is the frontend equivalent of [`PYTHON_CODING_GUIDELINES.md`](./PYTHON_CODING_GUIDELINES.md).

---

## 1. Component Architecture

### Hierarchy rule — atoms → molecules → organisms → pages

All new components live under `src/rework/components/shared/` or
`src/rework/components/pages/`. The placement determines what the component
may import:

| Level    | Folder              | May import from                                                     |
| -------- | ------------------- | ------------------------------------------------------------------- |
| Atom     | `shared/atoms/`     | Other atoms; nothing else from rework (only tokens + external libs) |
| Molecule | `shared/molecules/` | Atoms + other molecules                                             |
| Organism | `shared/organisms/` | Atoms + Molecules                                                   |
| Layout   | `shared/layouts/`   | Atoms + Molecules + Organisms                                       |
| Page     | `pages/`            | Atoms + Molecules + Organisms + Layouts                             |

**Ruling — atom→atom:** a composite atom (e.g. `IconButton` using `Icon`) may import
sibling atoms. This is an explicit allowance, not a violation.

**Ruling — molecule→molecule:** composable molecules (e.g. `Autocomplete`, `Select`,
`IconButtonMenu`) may import `Menu` and other molecules. Prefer direction: simpler →
more complex; never circular.

**Violation:** importing an organism from a molecule, a molecule from an atom,
or an organism from a shared organism breaks the hierarchy and creates circular
dependency risk.

### No MUI in the rework tree

Do not import from `@mui/material`, `@mui/icons-material`, or any other MUI
package inside `src/rework/`. Use existing design system atoms:

- Icons → `@shared/atoms/Icon/Icon.tsx`
- Buttons → `@shared/atoms/Button/Button.tsx`
- Menus → `@shared/molecules/Menu/Menu.tsx`

MUI is only permitted in the legacy `src/components/` tree, which is being
retired.

### Trusted application boundary

Applications are the one supported product extension outside `src/`, and they
are not in this repository at all. Each ships as its own container image, built
and released by the team that owns it, and the deployment registers it (see
[`FORKING_GUIDE.md`](FORKING_GUIDE.md)). Nothing about an application enters
Fred's build, so none of the rules in this document apply to application code.

The boundary is a `postMessage` handshake with a frame served from a configured
prefix — never a shared build, a compiled module, or same-origin DOM access.
Fred code on this side of it must keep it that way: reaching into the frame,
or handing it anything beyond the plain cloneable context in
`features/applications/applicationProtocol.ts`, is a defect even while the frame
happens to be same-origin. An application never receives a bearer token; the
authenticated request stays on the host side of the channel.

---

## 2. CSS Rules — Non-Negotiable

### 2.1 CSS modules only

Every component has its own `ComponentName.module.css` or
`ComponentName.module.scss`. No global styles in module files. No `!important`.

### 2.2 Never use hardcoded color values

This is the single most common source of design system breakage.

**Forbidden in any `.module.css` / `.module.scss` file:**

```css
/* ALL of these are forbidden */
color: black;
color: #1a1a2e;
background: rgba(0, 0, 0, 0.4);
box-shadow: 0 4px 12px rgba(0, 0, 0, 0.3);
border: 1px solid #d6d6de;
```

**Required — use design tokens for everything:**

```css
color: var(--on-surface);
background: var(--scrim);
box-shadow: var(--shadow-m);
border: 1px solid var(--outline-variant);
```

The only accepted exceptions are **decorative** elements with no semantic
meaning (e.g., an animated rainbow gradient whose specific hue values are
deliberately part of the visual design). Such exceptions must have a comment
referencing the design spec entry that justifies them.

### 2.3 Never use `var(token, fallback)` with a color or dimension fallback

Fallbacks mask undefined tokens silently. This is how bugs survive code review.

```css
/* Forbidden — fallback masks a missing or misspelled token */
color: var(--on-surface-retreat, #666);
background: var(--surface-container-high, rgba(0, 0, 0, 0.06));
border-radius: var(--radius-s, 0.75rem);

/* Required — if the token is missing, find or add it */
color: var(--on-surface-retreat);
background: var(--surface-container-high);
border-radius: var(--radius-s);
```

If a token appears to be missing, check the token files before inventing a
fallback. If it genuinely does not exist, add it to the token file.

### 2.4 Always set `color` explicitly on components with their own background

`body` sets `color: var(--on-surface)`, but any component that sets its own
`background-color` must also set its `color` explicitly. Do not rely on
inheritance when the background changes.

```css
/* Wrong — inherits black if ancestor resets color */
.banner {
  background: var(--secondary-container);
}

/* Correct — text is always readable on its background */
.banner {
  background: var(--secondary-container);
  color: var(--on-secondary-container);
}
```

The M3 pairing rule: every `--foo` background pairs with `--on-foo` text.

### 2.5 Never size a page or layout against the viewport

Since the platform announcement banners, the app shell (`.appShell` in
`src/app/App.module.css`) is the **only** element that sizes against the
viewport (`height: 100vh`). Routed pages and layouts render inside
`.routedContent`, whose height is the viewport minus whatever banners are
live, so a page declaring `height: 100vh` / `min-height: 100vh` /
`width: 100vw` overflows the shell by the banner height the moment a platform
admin enables an announcement —
and the overflow is unreachable (`html` is `overflow: hidden` and scroll is
reset). Use `height: 100%` / `width: 100%` instead; the failure is invisible
in dev because the banner ships disabled by default.

Viewport units remain fine where they are genuinely viewport-relative:
portaled overlays (dialogs, popovers) using `max-height: calc(100vh - …)` or
`min()` clamps.

---

## 3. Token Reference

Verify that a token exists before using it. The authoritative token files are:

| File                                   | Contains                                          |
| -------------------------------------- | ------------------------------------------------- |
| `src/styles/themes/<id>.css`           | One UI theme: colors (light + dark), font, radii  |
| `src/styles/colors-state-semantic.css` | Hover / pressed / disabled / focused state tokens |
| `src/styles/shadow-dark.css`           | Shadow + elevation tokens (dark theme)            |
| `src/styles/shadow-light.css`          | Shadow + elevation tokens (light theme): `--shadow-xs` to `--shadow-l` |
| `src/styles/spacings.css`              | `--spacing-*` tokens                              |
| `src/styles/radius.css`                | `--radius-full` and `--border-radius-*` aliases   |
| `src/styles/typography.css`            | `--font-*` composite tokens (size, weight, line)  |

### UI themes

Every UI theme (`pebble`, `cobalt`, `cloud`) is a peer: one file in
`src/styles/themes/` with a `[data-ui-theme="<id>"]` block (font family,
radius scale, emphasized headline weights; not bound to `:root`, so an element
can preview another theme's shapes and font) and one block per mode
(`[data-ui-theme="<id>"][data-theme="light|dark"]`, semantic colors and
`color-scheme`). All themes declare the same tokens and the base stylesheets
declare none of them; `src/styles/themes/themes.test.ts` enforces both. The
catalog lives in `src/app/uiThemes.ts`, and `public/theme-boot.js` applies the
stored theme and mode to `<html>` before the first paint (its copy of the
catalog is checked by `src/app/uiThemes.test.ts`). The `@fred-oss/design-tokens`
package publishes Pebble only, under plain `[data-theme]` selectors.

The active theme resolves to the user's choice if the platform offers it, else
the platform default (admin page "User interface", served in the public
`/frontend/config`), else the first offered theme. `resolveUiTheme` in
`src/app/uiThemes.ts` is the one implementation; `theme-boot.js` repeats it on
the cached platform settings and `index.tsx` re-applies it with the fresh ones
before the first render. Adding a theme means a theme file, a catalog entry
(both lists) and a label key in `UI_THEME_LABEL_KEYS`.

### Available shadow and overlay tokens

| Token        | Use case                                    |
| ------------ | ------------------------------------------- |
| `--shadow-s` | Small elevation: tooltips, chips            |
| `--shadow-m` | Medium elevation: dropdowns, menus, drawers |
| `--shadow-l` | Large elevation: modals, dialogs            |
| `--scrim`    | Modal / drawer backdrop overlay             |

### Semantic color pairing rule

| Background token        | Text token                 |
| ----------------------- | -------------------------- |
| `--primary`             | `--on-primary`             |
| `--primary-container`   | `--on-primary-container`   |
| `--secondary`           | `--on-secondary`           |
| `--secondary-container` | `--on-secondary-container` |
| `--tertiary`            | `--on-tertiary`            |
| `--tertiary-container`  | `--on-tertiary-container`  |
| `--surface-*`           | `--on-surface`             |
| `--error-container`     | `--on-error-container`     |
| `--success-container`   | `--on-success-container`   |
| `--warning-container`   | `--on-warning-container`   |

### Surface tokens

`--surface-main` is the background of a surface that shows main content (the
page, a reading pane): it carries the strongest text contrast, and its tone is
the designer's choice per theme for that contrast (just under
`surface-container-highest` in light, under every container in dark). In both
themes the `surface-container-*` levels get lighter from `-lowest` to
`-highest`. `surface-floating` is for everything that floats above the page. Tones (CIE L\*) of the neutral ramp:

| Token                         | Light | Dark |
| ----------------------------- | ----- | ---- |
| `--surface-container-highest` | 100   | 18   |
| `--surface-main`              | 99.5  | 6    |
| `--surface-container-high`    | 97.5  | 15   |
| `--surface-container`         | 96    | 12   |
| `--surface-container-low`     | 94.5  | 10   |
| `--surface-container-lowest`  | 93    | 8    |
| `--surface-floating`          | 100   | 20   |

Design a page with `--surface-main` and `--surface-container` first; reach for
the other levels only when those two are not enough. Pick the token by the
element's role, not by how it looks in one theme:

| Role                                                                      | Token                                      |
| ------------------------------------------------------------------------- | ------------------------------------------ |
| Background of a surface showing main content (page, reading pane)         | `--surface-main`                           |
| Bordered content sheet                                                    | `--surface-container-lowest`               |
| Form fields (bordered), chips, zebra rows                                 | `--surface-container-low`                  |
| Tiles and cards (small components) on `--surface-main`, `-low`, `-lowest` | `--surface-container`                      |
| Inset wells (code, raw output, tables), nav rail                          | `--surface-container`                      |
| List rows, hover, chat side panels (push, floating card)                  | `--surface-container-high`                 |
| Tracks, badges, focus of raised search bars                               | `--surface-container-highest`              |
| Menus, popovers, tooltips, dialogs, toasts, overlay drawers               | `--surface-floating` (with a `--shadow-*`) |

In dark every container level reads darker than `--surface-floating`; in light
`--surface-container-highest` matches it. Inside a floating element, never fill
with `-highest`: a badge or a list row there uses `-high`, a chip `-low`.

Token renames and remaps for consumers of `@fred-oss/design-tokens` are listed
in `libs/frontend/design-tokens/README.md` (Token migrations).

### Text and outline tokens

| Token                  | Role                                           | Light | Dark |
| ---------------------- | ---------------------------------------------- | ----- | ---- |
| `--on-surface`         | Primary text and icons                         | 10    | 95   |
| `--on-surface-retreat` | Secondary text and icons (AA on every surface) | 40    | 75   |
| `--on-surface-muted`   | Meta text, placeholders (AA on the page)       | 45    | 60   |
| `--outline`            | Form control hover, focus outlines (3:1)       | 50    | 60   |
| `--outline-variant`    | Form control borders, scrollbar thumb          | 80    | 40   |
| `--outline-muted`      | Default borders and dividers                   | 88    | 25   |

Borders and dividers use an `--outline-*` token, never a surface token.

### Disabled state tokens

| Token                         | Use case                          |
| ----------------------------- | --------------------------------- |
| `--state-text-disabled`       | Text color on disabled components |
| `--state-on-surface-disabled` | Background of disabled components |

---

## 4. Positioning and Browser API Rules

### No experimental CSS APIs without compatibility check

The following APIs are **not yet safe** to use as the primary implementation
mechanism:

- **CSS Anchor Positioning** (`anchor()`, `position-anchor`, `anchor-name`) —
  limited browser support; use `position: absolute` with explicit `top`/`left`
  instead.
- **CSS Popover API** (`popover`, `popovertarget`) on non-`<button>` elements —
  behaviour is inconsistent on `<div>` targets; prefer CSS `:hover` visibility
  control for tooltips.

For tooltips: `position: absolute` + CSS `:hover` on the parent is reliable,
requires no JavaScript, and works in all browsers.

---

## 5. Token Completeness Rule

If a token you need does not exist, **add it to the token files** — do not
work around it with a hardcoded value or a fallback. This is always the right
answer.

When adding a token:

- A theme token goes in every file of `src/styles/themes/`, in both mode
  blocks (the theme test fails otherwise); a theme-independent token goes in
  the matching base file (shadow, spacing, radius alias, typography).
- Choose a value consistent with the M3 elevation or colour scale already
  present in the file.
- Use the existing naming convention: `--category-variant` or
  `--on-category-variant`.

---

## 6. UX Design Standard — Claude.com as canonical reference

`claude.com` (Claude AI chat) is the canonical visual reference for all chat page UX decisions.

### Principle: conversation-first sizing

The conversation is the product. Every chrome element (titles, labels, controls) must have minimal visual weight so the user's attention stays on the replies.

| Element type                                | Maximum font                       | Rationale                                           |
| ------------------------------------------- | ---------------------------------- | --------------------------------------------------- |
| Page-shell title (session name, agent name) | `--font-body-medium`               | Not a content heading — never uses `--font-title-*` |
| Icon buttons in the top bar                 | 20px icon, `--spacing-2xs` padding | Compact; not a primary action                       |
| Section labels in panels                    | `--font-label-large`               | Panels are secondary to the thread                  |

### Audit before reuse

Before using any existing atom, molecule, or organism:

1. **Read its CSS.** Describe its visual states — including open/edit/hover states — before wiring it in.
2. **Flag design system gaps.** If the component uses raw HTML elements (native `<input>`, `<select>`) or hardcoded font sizes instead of tokens, fix those gaps first.
3. **Never let the user discover a visual problem in the browser.** The audit happens before the PR, not after.

### Editing short values

The chat title is edited in place. The trigger and field share the same position,
typography and padding. Enter or blur saves the title, and Escape cancels editing.

For other short values, use the popup card pattern when an inline input would shift the layout:

- Trigger: a subtle `<button>`.
- Popup: `position: absolute`, `background: var(--surface-container-high)`, `border-radius: var(--radius-l)`, subtle `box-shadow`
- Content: label (`--font-label-large`) + `TextInput` atom + `Button` atoms (Cancel / Save)
- Dismiss: click outside, Escape, or Save

### No dedicated header bar

The chat page has no persistent header bar. Session title and panel controls float as `position: absolute` elements over the conversation (`pointer-events: none` on the container; `pointer-events: auto` on interactive children). The scrollbar always runs the full height of the column.

---

## 7. Pre-Merge Checklist

Before marking any frontend PR ready for review, verify:

- [ ] No hardcoded `rgba()`, `rgb()`, `#hex`, or `hsl()` in module CSS (except
      documented decorative exceptions)
- [ ] No `var(token, #fallback)` or `var(token, rgba(...))` patterns
- [ ] Every component with its own `background-color` also sets `color`
      explicitly using the correct M3 pairing
- [ ] All token references resolve (check the token files — do not guess)
- [ ] No MUI imports in `src/rework/`
- [ ] Component placed at the correct hierarchy level (atom/molecule/organism)
- [ ] No experimental browser API used as the sole implementation path
- [ ] `src/styles/` token files updated if a new token was needed
- [ ] Any reused component was audited (CSS read, visual states described) before wiring in
- [ ] Chat page chrome elements use `--font-body-medium` or smaller — never `--font-title-*`
