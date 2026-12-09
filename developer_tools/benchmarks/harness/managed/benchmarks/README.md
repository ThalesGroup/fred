# Managed benchmarks

Each directory owns one benchmark. Open its guide for the data source, expected
answer and scoring rules. The default comparison uses the first five. ContractNLI
uses a separate team library.

| Benchmark | Agent inputs | Evaluation |
| --- | --- | --- |
| [QASPER](qasper/README.md) | Papers in the shared retrieval library | Short answer against annotated alternatives |
| [FinQA](finqa/README.md) | Financial excerpts in the same library | Numeric answer and units |
| [SpreadsheetBench](spreadsheetbench/README.md) | Attached workbook | Target cells against the reference workbook |
| [GDPval](gdpval/README.md) | Original task and reference attachments | Package check, then optional separate rubric judging |
| [Batch](batch/README.md) | Generated procurement workbook | Coverage, decisions, evidence and values |
| [ContractNLI](contractnli/README.md) | Numbered agreements in a dedicated library | Published decisions, evidence and follow-up IDs |

From the harness directory, run `python -m managed list` for the registry or
`python -m managed plan --benchmark gdpval` to inspect one benchmark. See
[deployment and commands](../README.md) before indexing or running.

## Follow one task through the code

1. **Prepare inputs.** The [catalog](../catalog.py) selects the benchmark.
   Each package implements `prepare(root, keys, corpus_size)` in
   `__init__.py`. It returns cases with an ID, prompt, agent-visible input
   paths, provenance and private grading metadata. Public imports keep pinned
   task IDs in a local `selection.yaml`.
2. **Set up the team.** The registry declares the library and capability
   policy. [Access checks](../access.py) verify the existing team and corpus.
   The [runner](../__main__.py) enrolls matching instances. For library tasks,
   index once. Attachment tasks upload their inputs on each turn.
3. **Run the task.** The same [managed session](../session.py) prepares a fresh
   chat, streams the real API, records tool calls and collects published files.
   Only the prompt and selected inputs go to the agent.
4. **Evaluate.** Each package exposes `evaluate(case, answer, outputs)` returning
   checks and metrics. The runner maps checks to pass, fail or pending review.
   [Replay](../regrade.py) uses the same evaluator on saved evidence. Benchmarks
   may validate saved references before replay. GDPval's optional paid
   [judge](gdpval/judge.py) runs separately.
5. **Compare.** [Comparison](../compare.py) matches saved cases across runs.
   The [dashboard](../dashboard/) renders the original baseline and its
   configured variants. Registering a new benchmark does not add a chart.

To add a benchmark, implement the two hooks, register its case prefix and
team settings in the catalog, and include a guide and focused tests. Reuse
the shared [retrieval](../retrieval.py) and [Office](../office.py) checks when
appropriate. Keep provider calls out of offline evaluation.
