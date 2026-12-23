# UI changelog

## 0.1.1-alpha.1

Review: approved
Changes: Add filters to PageHeader, search to Select and keyboard focus handoff to InlineDrawer. The package now declares Node.js `>=24.21.0 <25`.

Breaking change from `0.1.1-alpha.0`: remove the `sticky` prop from `PageHeader`. To keep a header pinned, wrap it in a container with `position: sticky` and `top: 0` inside the scrolling element.

Known limitations in this alpha:

- Pressing Escape inside an open `Select` or `Tooltip` can also close its parent `InlineDrawer`. Keep unsaved form state outside the drawer.
- Hosted `DataTable` does not support row selection. Avoid `headerSelection`, `rowSelectionMode` and `rangeSelection` even though the types accept them. Column resize buttons use English labels.

## 0.1.1-alpha.0

Review: approved
Changes: Prepare the developer-requested patch increment across all Fred libraries, retaining the alpha publication channel. Package behavior is unchanged from the preceding candidate, except that Chip accepts an optional `appearance` (`"outlined"` by default, `"tonal"` for a chip on a secondary-container surface) and never grows wider than its container. This version is prepared in source only; publication remains a separate release action.

## 0.1.0-alpha.4

Review: approved
Changes: Prepare the current Swift UI components, including the hosted-application extensions from the unpublished alpha.3 candidate, for the next alpha publication. Dialog accepts an optional `titleAddon` shown beside the title, and the Material Symbols list gains `drive_file_move`. Publication is deferred until after merge into Swift and requires the protected release workflow.

## 0.1.0-alpha.3

Review: approved
Changes: Extend the canonical UI archive with hosted-application form, progress, navigation, page, KPI, table/pagination, drawer, and toast components; add StatusBadge. Labels and toast copying are consumer-owned, public icons remain Material Symbols only, and FRED retains its translated behavior. Real-consumer validation adds typed row activation with embedded-action isolation, localized drawer close actions, and semantic KPI tones. Candidate preparation only; publication requires the protected release workflow.

## 0.1.0-alpha.2

Review: approved
Changes: Add canonical Dialog, Select, Chip, Tooltip, and Checkbox primitives, with neutral props and themed, accessible overlays. Published 2026-09-16; subsequently verified by the genuine public-registry workflow. See [RELEASE.md](../RELEASE.md#published-ui-alpha2-evidence-2026-09-16) for the release evidence.

## 0.1.0-alpha.1

Review: approved
Changes: Initial published React UI archive; factual first-release evidence is recorded in [RELEASE.md](../RELEASE.md#completed-first-release-evidence-historical-not-active-configuration).
