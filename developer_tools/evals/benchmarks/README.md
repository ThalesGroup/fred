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

From `developer_tools/evals`, run `python -m runner list` for the registry or
`python -m runner plan --benchmark gdpval` to inspect one benchmark. See
[deployment and commands](../README.md) before indexing or running.

## Follow one task through the code

1. **Prepare inputs.** The [catalog](../runner/catalog.py) selects the benchmark.
   Each package implements `prepare(config)` in
   `__init__.py`. It returns cases with an ID, prompt, agent-visible input
   paths, provenance and private grading metadata. Public imports keep pinned
   task IDs in a local `selection.yaml`.
2. **Set up the team.** The registry declares the library and capability
   policy. [Access checks](../runner/access.py) verify the existing team and corpus.
   The [runner](../runner/execution.py) enrolls matching instances. For library tasks,
   index once. Attachment tasks upload their inputs on each turn.
3. **Run the task.** The same [managed session](../runner/session.py) prepares a fresh
   chat, streams the real API, records tool calls and collects published files.
   Only the prompt and selected inputs go to the agent.
4. **Evaluate.** Each package exposes `evaluate(task, result)` returning
   checks and metrics. The runner maps checks to pass, fail or pending review.
   [Replay](../runner/regrade.py) uses the same evaluator on saved evidence. Benchmarks
   may validate saved references before replay. GDPval's optional paid
   [judge](gdpval/judge.py) runs separately.
5. **Compare.** [Comparison](../runner/compare.py) matches saved cases across runs.
   The [dashboard](../dashboard/) renders the original baseline and its
   configured variants. Registering a new benchmark does not add a chart.

## Add a benchmark

Implement the [Benchmark protocol](../runner/contracts.py) in a package named
after the case prefix. Register its [requirements](__init__.py) and add a guide
and tests next to the implementation. A minimal package has two functions.

```python
from runner.contracts import Config, Evaluation, Result, Task


def prepare(config: Config) -> list[Task]:
    return [Task(
        id="example-sum",
        prompt="Return only the sum of 18 and 24.",
        inputs=[],
        metadata={"expected": "42"},
        provenance={"version": 1},
    )]


def evaluate(task: Task, result: Result) -> Evaluation:
    correct = result.answer.strip() == task["metadata"]["expected"]
    return Evaluation(checks={"answer": correct}, metrics={})
```

Use `config.root` for cached inputs, `config.keys` for requested variants and
`config.corpus_size` when reproducing an indexed portfolio. `config.selection`
allows public importers to override their default YAML. Keep task fields JSON
serializable. The runner adds file hashes and the registered source name.
Use `result.outputs` to inspect published artifacts. A false check fails the
task. A pending check (`None`) requests review when no check failed. Metrics
preserve partial credit. Keep model calls out of these hooks.

Optional `validate_replay(task)` checks fixture compatibility before replay.
Optional `expected_output(task)` prepares private references for trace export.
Otherwise export uses task metadata. Reuse shared [retrieval](../runner/retrieval.py)
and [Office](../runner/office.py) helpers where appropriate.
