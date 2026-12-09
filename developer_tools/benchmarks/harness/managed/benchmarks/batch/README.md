# Long requirements reviews

`batch-80` and `batch-500` are original synthetic hotel display procurement
tasks. They reproduce the shape of a large specification review without using
any team files, prompts or decisions. The shorter register contains the first
80 rows of the longer one. Run them in fresh sessions. They are correlated
workloads and should be reported separately.

Both receive one Excel attachment and the same user methodology. Each row
requires deciding which signed revision controls, converting units, checking
a minimum or maximum and identifying absent or contradictory evidence. The
agent must return a workbook with a decision, evidence label and normalized
value for every ID. The prompt gives no instructions about delegation,
intermediate files or how to divide the work. No tool call is required to pass.

[The fixture generator](__init__.py) generates the inputs locally. The SHA-256 of the version
and row number determines each row. With the same Python, openpyxl and
compression stack, repeated generation preserves workbook bytes by fixing
timestamps and archive order. Each case records its actual input hash.
Increment the fixture version if the inputs or decision rules change.

## Reading partial results

- `coverage` counts distinct expected IDs present, including empty decisions.
  `reviewed` counts IDs appearing exactly once with a recognized decision.
- `decisions_correct` counts correct decisions on unique rows. `correct` also
  requires the right evidence and numeric value, or a blank where required.
  `correct_fraction` uses all expected rows as the denominator.
- `uncertain_correct` measures fully correct UNKNOWN and CONFLICT rows out of
  `uncertain_expected` (24 of 80 and 117 of 500 need one of those decisions).
- `duplicates` counts extra occurrences of known IDs. `unexpected` counts
  rows with unknown or missing IDs. Row order and capitalization do not matter.
- Missing output yields zero coverage. For one workbook ID the highest
  version recorded in `outputs/artifacts.json` wins. Multiple distinct workbooks require manual
  selection. Ignore row metrics while that selection is pending.

Compare coverage with actual delegation events and tool failures. A low score
can reflect attachment access, output limits, incorrect reasoning or incomplete
assembly. Check traces before attributing it to a lack of delegation.

The grader reads saved cell values without executing formulas. An uncached
formula in a required field leaves the workbook pending review, including
UNKNOWN or CONFLICT rows where a blank is expected. Treat partial counts as
provisional until the workbook is recalculated and checked. The local reader
also defers workbooks over 16 MiB uncompressed or review sheets over 5,001
rows (including headers) or 50 columns to manual review.

## Optional delegation probe

Run `python -m managed run --team "$TEAM" --agent deep --case batch-80-guided runs/guided`.
Add `--model sol` on the Sol deployment. This case is excluded from the default
matrix. It appends a visible user request for four groups of 20, separate worker
files and a final combined workbook. The input, methodology, grading, packs
and system prompt stay unchanged. Compare its coverage with batch-80. Inspect
task results, file access and handoff failures before inferring that workers
helped. A correct workbook alone cannot establish that delegation worked.
