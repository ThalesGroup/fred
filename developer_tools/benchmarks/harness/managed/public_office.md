# Import office tasks

From `developer_tools/benchmarks/harness`, use the Fred Agents Python environment
with `pyarrow`, `openpyxl`, `requests` and `PyYAML` installed.

```sh
python -m managed.public_office --catalog > /tmp/office-catalog.jsonl
python -m managed.public_office
FRED_TEST_PUBLIC_OFFICE=1 python -m pytest test_public_office.py
```

Browse the JSONL catalog locally. Add upstream IDs to [public_office.yaml](public_office.yaml)
and rerun the importer, or pass a separate selection with `--selection path.yaml`.
Inspect the original request, input files and scoring assumptions before using
another case. For GDPval, copy verified reference hashes from the import report
into the YAML keyed by upstream path. Source revisions and index hashes are in
[public_office.py](public_office.py). The first import downloads the two indexes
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
