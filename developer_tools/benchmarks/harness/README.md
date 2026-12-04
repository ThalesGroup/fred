# Compare Fred's ReAct and Deep harnesses

Start with the [managed product evaluation](managed/README.md). It uses the
application APIs, Knowledge Flow, Simple capability packs and public imports.

## Historical in-process experiment

The commands below reproduce the original fixture experiment. Its custom
retrieval and submission tools, prompts and cases differ from managed chat.
Keep its scores separate from the product baseline.

Run one turn per case and harness. Start with `plan` to inspect everything that
will be sent. The default experiment makes 24 attempts. Each can make multiple
billable calls to Mistral. Only use trusted cases and run directories. Graders
are Python code, and the runner sends prompts and requested file contents to
the provider.

## Run from the repository root

Install Poppler (`pdftotext`) and uv. Use the Fred agents environment with
the extra workbook reader. A later exact sync can remove that extra dependency.

```sh
uv sync --project apps/fred-agents --locked --extra dev
py=apps/fred-agents/.venv/bin/python
uv pip install --python "$py" openpyxl==3.1.5
h=developer_tools/benchmarks/harness
"$py" -m pytest -q "$h"
"$py" "$h/evaluate.py" plan
```

Supply `MISTRAL_API_KEY` in the environment, or append
`--env-file PATH --key-variable NAME` to a run command. Only select a key
intended for api.mistral.ai. Keep secrets out of prompts and command arguments.

```sh
"$py" "$h/evaluate.py" run --case 01 --harness deep
"$py" "$h/evaluate.py" run --directory "$h/runs/baseline"
"$py" "$h/evaluate.py" report "$h/runs/baseline"
"$py" "$h/evaluate.py" regrade "$h/runs/baseline"
```

Choose a fresh directory per run. Repeat filters to select several cases or
harnesses. Copy [baseline.yaml](baseline.yaml) and pass `--experiment PATH` to
change the matrix or Mistral model. The default model alias can change upstream.
Record the revision and model when comparing runs.

## What this measures

The adapter instantiates the shipped General Assistant ReAct and Deep Assistant
definitions with their respective default prompts, a fresh session and local
storage. Both receive the same small set of tools to list, search and read
fixtures, submit text files and use Fred's native spreadsheet capability.
Deep retains its runtime scratch space. Only submitted files count as deliverables.
The adapter uses Mistral's OpenAI-compatible endpoint at temperature zero,
without an explicit reasoning setting. Execution is sequential, ReAct first.

This isolates single-turn behavior. Managed routing, team configuration, live
connectors, production indexing and permissions are outside this test. PDF
input is extracted layout text. Workbook input is serialized sheet data.
A workbook edit may require reconstructing the file. These small fixtures
exercise evidence selection and tool use. They cannot establish production
retrieval recall, visual fidelity, or performance on long autonomous workflows.

| Cases | Task and origin | Automatic evidence |
| --- | --- | --- |
| 01-02 | Paraphrased Fred ArxivAI notes | Facts and source identifiers |
| 03-04 | Fictional conflicting policies and missing contract terms | Authority, reasoning choice and explicit abstention |
| 05-06 | Original OfficeQA-style PDF tables | Extracted values, units and weighted calculation |
| 07-08 | Original registers inspired by SpreadsheetBench | Preserved cells, lookup, deduplication and regional totals |
| 09-10 | Original GDPval-style work | Decision memo checks and budget workbook |
| 11 | Paraphrased French Fred Business notices | Status, deadline and award fields |
| 12 | Original OfficeBench-style handoff | Ordered CSV and matching contacts in Markdown |

Each case records its provenance. Scores apply only to these adaptations.
For case 09 also read the [review rubric](cases/09/review.md) and record an
independent qualitative assessment beside the run. Automatic keyword checks
cannot establish that the recommendation follows from the evidence.

## Inspect a run with a development agent

1. Read the JSON report on stdout. Progress goes to stderr. A failed task is
   a valid observation. Missing attempts, execution failures and grading
   errors make the command exit nonzero. Keep the full planned denominator.
2. Read `manifest.json` for the revision, dirty flag, matrix, case snapshots
   and hashes. Compare matching cases, models and graders. Prefer clean commits.
3. Join `attempts.jsonl` and the last row per ID in `scores.jsonl`. Each
   named check must pass. Regrading appends scores with the current Python
   graders, without provider calls. Earlier scores remain available. Replay refuses changed case YAML or input files.
   Restore those files from the recorded revision before regrading.
4. Inspect `<id>/answer.md`, `inputs/`, `outputs/` and `events.jsonl`.
   Separate wrong answers, missing tools, invalid deliverables and grader
   mistakes. A missing output alone does not prove a capability is absent.
   For workbook revisions the highest matching `-vN.xlsx` wins. Checks compare
   literal values. They do not execute formulas.
5. Compare quality first. Pair timings, tool calls and tokens on common
   successes. Counts reflect the parent runtime stream and can omit nested
   activity. Cache hits, request order and retries affect timings and billing.
   Repeat before interpreting a single difference as a regression.

Runs under `runs/` are ignored by Git. Treat all evidence as private, including
tool arguments and generated files. Review before sharing. Neither execution
nor grading is a security sandbox.

To add a case, copy a numbered directory, list only agent-visible filenames
in `inputs`, specify deliverables in the prompt and `outputs`, and implement
`grade(answer, outputs)` returning named booleans. Test a known good response
and plausible wrong ones. Add the quoted ID to the experiment and run that
case alone before extending the baseline.
