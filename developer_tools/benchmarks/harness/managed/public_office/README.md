# Import office tasks

From `developer_tools/benchmarks/harness`, use the Fred Agents Python environment
with `pyarrow`, `openpyxl`, `requests` and `PyYAML` installed.

```sh
python -m managed.public_office --catalog > /tmp/office-catalog.jsonl
python -m managed.public_office
FRED_TEST_PUBLIC_OFFICE=1 python -m pytest managed/public_office/test_public_office.py
```

Browse the JSONL catalog locally. Add upstream IDs to [selection.yaml](selection.yaml)
and rerun the importer, or pass a separate selection with `--selection path.yaml`.
Inspect the original request, input files and scoring assumptions before using
another case. For GDPval, copy verified reference hashes from the import report
into the YAML keyed by upstream path. Source revisions and index hashes are in
[the importer](__init__.py). The first import downloads the two indexes
(including the Verified archive) and selected GDPval references. Cached imports
work offline. Keep downloads and reports in ignored `runs/`. Only expose each
case's prompt and `inputs` to the agent.

## What the scores mean

- [SpreadsheetBench Verified](https://huggingface.co/datasets/KAKA22/SpreadsheetBench)
  is published under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/).
  We use the authors' variant 1 workbook and instruction, appending a request for
  an XLSX artifact and the upstream answer range. The local check compares the
  single rectangular target range on the expected sheet against the private
  golden workbook. It compares text exactly and numbers with floating point
  tolerance. It uses saved formula values and leaves uncached formulas pending
  review. Check stale caches manually. It does not execute formulas, assess
  formatting, enforce a particular solution or check edits outside the range.
  Select tasks where target values are meaningful. This is a local diagnostic,
  not an official benchmark score.
- [OpenAI GDPval](https://huggingface.co/datasets/openai/gdpval) lists no explicit
  dataset license on the pinned card. We keep its prompts, files and rubrics
  local. The request and reference attachments are unchanged, including any
  differences between filenames in the prose and the published files. The
  importer supports one Word, Excel or PowerPoint deliverable. A missing
  deliverable fails. A matching Office package only clears a structural check.
  Review its content against the original weighted `metadata.rubric` text and
  keep pending cases separate from passes. For one workbook ID the highest
  version recorded in `outputs/artifacts.json` wins. Multiple distinct files need
  review. We do not send reference solutions or rubrics to the agent.

## Score saved GDPval deliverables

Run from the harness directory in the Fred Agents environment with the OpenAI
SDK, LibreOffice and Poppler (pdftotext and pdftoppm) installed. Use the same
plan, private data cache and saved runs. Keep all generated files in ignored
runs/. Only process trusted benchmark files in an isolated environment.
Office conversion opens documents locally. The judge sends rendered pages,
extracted content, the request, source evidence and private evaluation material
to the configured OpenAI API. Set OPENAI_API_KEY for that provider only.

```sh
test -f runs/plan.json || python -m managed plan > runs/plan.json
python -m managed.judge replay-standard-small replay-verified-sol
python -m managed.judge_cost --model gpt-6.2-sol
python -m managed.explorer
```

Preserve the original plan if already saved. The two named directories are
the default baseline. Other saved run names can be passed to the judge.
The default judge is gpt-6.2-sol with high reasoning effort. Changing the
judge starts a separate set of paid calls. The explorer rejects mixed judges.
Regrade all displayed runs together when changing models. To restore a
previous Astra evaluation from cache, run
`python -m managed.judge --model gpt-6.2-astra --cached-only` and rebuild
the explorer. The explorer reads the two default baseline directories and
the optional guided, retry and focused variants listed in explorer.py. Saved repeat
campaigns are included automatically as described in the
[offline comparison guide](../README.md#compare-saved-runs-offline).
This local CLI runs up to three tasks concurrently. Run one
writer per output tree. It does not start a service or change agent sessions.

The primary score sums applicable signed weights and divides by all positive
weights. Each criterion is binary. A negative criterion applies when the
defect is present. The judge sees one anonymous submission, the task, source
evidence and the official criteria. The human example gets its own score.
The work study source is summarized by activity hours. Other inputs and
submissions use rendered text and page images. Excel evidence includes
formulas, formats and stored results. Rendering and stale formula caches can
affect judgments. Inspect the evidence before drawing conclusions.

For the secondary score, two fresh comparisons see both anonymous submissions
in opposite orders. Both must agree after mapping back to the agent. Report
disagreement separately and exclude it from the win-or-tie denominator.
Disagreement can also reflect sampling variability. These are automated
estimates. [GDPval](https://evals.openai.com/gdpval/grading) uses human experts
for its reference preference metric. Validate agreement with human reviewers
before using the scores for consequential decisions.

The original execution ledger stays immutable. The explorer overlays reports
from runs/quality, including any scorable file from a failed turn. Such a score
describes the file only. Ambiguous or absent files remain unscored. Gold files
and rubrics stay outside agent inputs. Add a verified gold_sha256 pin when
extending the selection. New source workbook layouts need an evidence adapter.

Resume by repeating the command. Add --cached-only to rebuild reports without
allowing any new model calls. A missing rubric stops the rebuild. Missing
comparison votes leave the rubric visible and the comparison pending.
Completed judgments are cached by request
content including images, instructions, model and settings. API retries are
disabled. A timeout without returned usage may require checking the provider
invoice. Without --model, the cost command totals the entire local usage ledger,
including calibration, and breaks out each judge. It uses December 2026
standard short-context list prices for Sol and Astra.
It counts cached reads, writes by retention, ordinary input and output
(including reasoning) separately. Account discounts and taxes are excluded.
