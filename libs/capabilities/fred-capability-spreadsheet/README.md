# fred-capability-spreadsheet

A Fred agent capability (`spreadsheet`, shown as "Generate an Excel file" /
"Générer un fichier Excel") whose tool `create_spreadsheet` turns tabular data
into a downloadable Excel workbook (`.xlsx`).

Design discussion: [issue #3208](https://github.com/ThalesGroup/fred/issues/3208).

## What it ships

- **Tool** `create_spreadsheet(file_name?, sheets | changes, language?)`: sheets with typed
  columns (text, number, integer, percent, currency with an optional symbol,
  date in Excel's built-in short-date format, which follows the reader's locale),
  a bold frozen header, an auto filter, column widths and an optional totals row
  written as Excel formulas. Its label names the functions in the conversation
  language (`language`, `fr` by default): Total, Moyenne/Average, Min, Max,
  Nombre/Count.
  A data row labelled like a total ("Total", "Sous-total"...) that repeats
  or leaves empty the totals is kept, and the success result names it.
- Add a sheet `layout` to style a typed table. Omit `columns` to place values
  from A1, with room for multiple blocks and blank rows. A plain grid can also
  omit `layout`. Use `merges` and `formats` with A1 ranges and
  `row_heights` (points) and `column_widths` (characters) for dimensions.
  A merge takes its value and style from the top-left cell. `autofilter` on the
  free-form sheet keeps an explicit data range filterable. Merges must be
  disjoint and outside the filter range. When a full `sheets` request includes
  a free-form merge that covers a value or formula or spans a single cell, the
  tool leaves those cells separate and reports the skipped range. The resulting
  layout is saved for later edits.
  Static formats include fills, font color and emphasis, alignment, wrapping,
  borders and common number formats. Percentage formats such as `0.0%` set the
  number of displayed decimals. Send identifiers with leading zeros as strings
  and apply `text` to format their cells as Excel text. Later rules override the fields
  they set. The file and read-only preview use the same validated layout.
  The tool accepts an omitted or empty merge list and reports the grid size,
  merge count and first few ranges so the agent can verify a visual reference.
- For a styled sheet, `edit_cell` preserves the layout. To change its structure
  or formatting, send the full `sheets` request with the original file name.
- Derived columns use a column `formula` (row 2, filled down). A literal column
  whose values match a difference, ratio or share of total of earlier columns is
  kept, and the success result names the `formula` to use next time.
- Invalid input or a size limit (10 sheets, 50 columns, 5000 rows per sheet,
  50000 cells) returns an error naming the sheet, row and column; no file is
  written, and a limit error asks the model to tell the user and suggest
  splitting. An ambiguous number such as `"1,234"` is refused: numbers travel
  as JSON numbers.
- Formulas: a column `formula` (written for row 2, filled down) and formula cells
  `{"formula": "=..."}`, checked against an allow-list (math, statistics,
  finance, logical, information, text, date, lookups, `LET`, dynamic arrays
  `FILTER`/`SORT`/`UNIQUE`/`SEQUENCE`) and against the
  workbook's sheets and ranges (`formulas.py`); every formula is evaluated
  server-side (`evaluator.py`, pure Python, cell-read budget) and its value is
  cached in the file (`TODAY`/`NOW` with one build time, reported in the
  preview and the success text). `RAND*`, `INDIRECT`/`OFFSET`, network, link and environment functions,
  external workbooks and DDE are refused; plain text starting with `=`, `+`, `-`
  or `@` stays literal, DDE-looking text is refused. No macros.
- Revisions: `changes` (add/remove/edit columns, rows and cells, rename, add or
  remove sheets, move rows) apply to the last delivered request. A live row in
  `cap_spreadsheet_workbook` points to immutable request content in
  `cap_spreadsheet_workbook_specs`. Live workbooks and conversation checkpoints
  reuse identical content within the same conversation. A fork copies each
  required spec once to its own conversation, and erasure removes that
  conversation's workbook state and specs. Existing formulas follow the rows,
  columns and sheets (`revisions.py`). Unsafe structural edits are refused,
  including row shifts affecting relative
  cross-sheet column formulas; provide a replacement formula in the same changes.
  Overlapping dynamic arrays and spills into cells already read as empty are
  refused rather than cached with incorrect values.
- Each call writes a new file and a new card; nothing is overwritten. Revisions
  are named `-v2`, `-v3`, and the chat marks the latest version.
- The workbook records the requesting user's display name as its author and
  last modifier, falling back to their user ID when no display name is available.
- The file and a JSON preview (up to 2,000 rows per sheet and computed totals)
  are written through `RuntimeServices.workspace_fs`. The chat shows a
  `spreadsheet_preview` card that opens a read-only side panel, or a download
  chip when the preview could not be stored. The side panel reveals preview
  rows in groups of 500.

`tools()` only, so it works on ReAct, Deep and Graph agents. Admin-gated: a
platform administrator opens it per team.

## Registration

Installing this package IS the registration: the `fred.capabilities` entry point
points the fred-agents pod at `SpreadsheetCapability`. It is wired into the pod
as an editable path dependency of `apps/fred-agents`.

The capability's Alembic tree is `spreadsheet_migrations/` and uses
`cap_spreadsheet_alembic_version`.

## Dev

```
make code-quality   # ruff + format + bandit + detect-secrets + type-check
make test           # offline unit tests
```
