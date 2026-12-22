# Managed Fred evaluation

Use this suite for product comparisons. It sends the same kind of requests as
the English web chat to a real local deployment. It does not drive a browser.
The runner accepts tool approval requests in the same execution. It never
answers `ask_user` questions. Use an isolated evaluation team and enable
only tools suitable for unattended execution. Rendering, clicking citations
and follow-up messages are outside this single-turn test. No evaluation
tools or special system prompts are added. Leave Deep's filesystem separate
to measure its current behavior.

## Common commands

Run these from `developer_tools/evals` after the setup below. The Makefile uses
the Fred Agents virtual environment. Override it with `PYTHON=/path/to/python`.
Run `make help` for shortcuts or `python -m runner --help` for the full CLI.

```sh
make list
make plan BENCHMARK=gdpval
make run TEAM="$TEAM" BENCHMARK=gdpval MODEL=sol OUT=runs/gdpval-sol
make compare RUNS="runs/gdpval-small runs/gdpval-sol"
make test
```

The example comparison assumes both runs exist. Indexing and live runs can
contact paid providers. The run command honors your Langfuse profile. Use
`python -m runner run --no-langfuse ...` to skip export for a single run.

For a library benchmark, index once in an empty team. For example, use a
separate team for ContractNLI and reuse the same library for smaller requests.

```sh
make index TEAM="$NDA_TEAM" CASE=contractnli-64 LIBRARY=runs/nda.json
make run TEAM="$NDA_TEAM" CASE=contractnli-4 LIBRARY=runs/nda.json MODEL=sol OUT=runs/nda-4
```

Set `AGENT=deep` or `AGENT=react` to run just one agent and `REPEAT=3` for
three fresh sessions per case and agent. With no selector, the runner uses
the default baseline. `make dashboard` rebuilds the existing baseline reports
from the saved campaigns described below. Use `make compare` for arbitrary runs.
Tests need Python and Node. Set `FRED_TEST_PUBLIC_OFFICE=1` and
`FRED_TEST_PUBLIC_RETRIEVAL=1` to include the optional public dataset imports.

## Long provider cooldowns

Set `FRED_EVAL_MODE=true` on both the dedicated local agent pod and the
runner before starting them. On a pod with eval retry support, transient
model HTTP 429s pause requests to the same provider and retry the rejected
request. Workers can still run in parallel. Check the pod logs for
`event=eval_model_throttled`.

On the runner this disables the 900-second read timeout only for the managed
chat event stream. A stalled stream can also wait indefinitely. Interrupt the
runner to stop it. Connection, write, pool and artifact download deadlines
remain in effect. Leave the variable unset for the usual timeouts.

## Where the code lives

| Directory | Responsibility |
| --- | --- |
| [benchmarks](benchmarks/README.md) | Dataset selection, task preparation, grading and benchmark tests |
| [runner](runner/) | Shared contracts, team setup, managed chat, artifact collection, replay and comparison |
| [dashboard](dashboard/) | Offline report generation and browser assets |
| [tests](tests/) | Shared runner and reporting tests |
| `runs/` | Ignored local inputs, traces, answers and generated reports |

## Benchmark suites

The [benchmark catalog](benchmarks/README.md) lists all six benchmarks and
traces one task from input preparation through evaluation. Each directory
contains one benchmark. Team setup, chat execution, replay and reporting are shared.

Run `python -m runner list` to inspect the catalog without downloading data.
Use `--benchmark gdpval` with plan or run to select a whole benchmark, or
`--case` for individual tasks. ContractNLI defaults to four agreements when
selected by name. Follow its [separate team setup](benchmarks/contractnli/README.md).

## Prepare a dedicated local team

1. Start the production-profile Control Plane, Knowledge Flow and Fred Agents
   APIs and workers on the usual local ports, with their backing services,
   [delegation](../../scripts/README-local-delegation.md), working embeddings,
   and system LibreOffice on PATH. Use the same revision for all services.
   Start the dedicated Knowledge Flow API with the same model alias as the
   agent pod. Keep embeddings and the indexed corpus fixed.
2. Log in with the Fred CLI. The runner reads its refreshing Keycloak session
   (override the cache path with FRED_AGENT_TOKEN_FILE). Use an empty test team
   where you can edit agents and libraries. Enable both assistant templates,
   the intended chat profiles and the five Simple packs listed below for that
   team. The runner never changes permissions. Indexing creates a persistent
   library. Running enrolls named instances if missing and leaves sessions and
   files in the local services, visible in the UI.
3. Use only approved public inputs. The pod sends prompts and tool results to
   its model provider. Knowledge Flow can also call its configured providers.
   Keep credentials in the services. Never put provider keys in case YAML.
   For a dedicated single-model pod, use the launcher below.
4. From the repo root, prepare the Python environment and inspect the plan.

```sh
uv sync --project apps/fred-agents --locked --extra dev
py="$PWD/apps/fred-agents/.venv/bin/python"
uv pip install --python "$py" openpyxl==3.1.5 pyarrow requests PyYAML
cd developer_tools/evals
"$py" -m runner plan
"$py" -m runner index --team "$TEAM"
"$py" -m runner run --team "$TEAM" runs/small
"$py" -m runner report runs/small
```

Use a fresh output directory. Index once, keeping runs/library.json for later
runs. Use --library to name another manifest. Use a fresh empty team for a
different corpus. Hybrid chat can search team documents even during attachment
tasks. The runner checks that the only team library is the recorded one, checks
live names, hashes and vector status, and rejects unrelated libraries. Use a
dedicated identity without unrelated shared data. Keep the team unchanged
during a campaign. If ingestion fails partway, inspect the new library before
retrying. No automatic cleanup deletes data.

## Investigate an attempt in Langfuse

**Machine default.** Save the local project URL, key pair and optional
`FRED_EVAL_POD_PORT` in `~/.config/fred/langfuse-eval.env` (mode 600, plain
dotenv assignments or `export KEY=value`). Its presence enables full export
for every `runner run` across checkouts. The runner reads this file directly
and uses its loopback destination and credentials together. No shell setup
or flag is needed once the traced pod is running. Keep the file outside Git.

Without that file, use `--langfuse` with environment variables for a single
run. `--no-langfuse` skips the file and runner export and uses the ordinary
pod port from the shell or 8000. A pod can still trace independently. Choose
an untraced pod when you need to disable all recording.

Use a dedicated local eval pod. Export `LANGFUSE_BASE_URL=http://localhost:3001`,
`LANGFUSE_PUBLIC_KEY` and `LANGFUSE_SECRET_KEY` for the same private project in
both shells. The SDK also accepts `LANGFUSE_HOST`. For a non-loopback URL,
set `LANGFUSE_CAPTURE_CONTENT=true` in the runner shell too, since earlier
versions exported only summaries. Start or restart the pod
from the repository root with content capture enabled. This setting applies
to every conversation served by that process. Keep it off on shared services.

```sh
LANGFUSE_CAPTURE_CONTENT=true LANGFUSE_SAMPLE_RATE=1 LANGFUSE_MAX_CONTENT_CHARS=1000000 make -C apps/fred-agents run-prod
```

With project keys present, the managed runtime selects Langfuse even with the
default logging profile. Keep tracing enabled in the pod environment. Apply
the same settings to any separate process executing agent turns. The pod
limits each payload using `LANGFUSE_MAX_CONTENT_CHARS`. Increase it for long
contexts if the trace shows a truncation marker.

Before a campaign, check that the pod on the configured port serves the
requested revision and model. If the pod is stopped, check for a local
launcher at `~/.config/fred/run-langfuse-eval-pod` or use the command above.
Set `FRED_EVAL_POD_PORT` in the profile when using a separate port (default
8000). With the profile in place, run from `developer_tools/evals`

```sh
"$py" -m runner run --team "$TEAM" runs/traced
# Publish saved attempts without calling the model again.
"$py" -m runner export-langfuse runs/small
```

When reporting results, include trace links from `langfuse.jsonl` for failed
attempts and flag any missing evidence. New traced runs share one trace ID
between the actual pod execution and the grade. Inspect the model generations
and tool spans for prompts, responses, timings and failures. The runner
cannot switch on instrumentation inside an already running pod. On the local
v3 server it retries readback of the grade and scores, checks
model content for completed turns and looks for native tool spans when tools
ran. A failed check gives a nonzero exit and records a warning alongside the
trace link. Inspect the trace before retrying if ingestion was delayed.
Newer Experiments servers currently use SDK submission only.

The `fred-managed` observation contains the question, answer, checks and
available errors. The experiment includes reference answers, target cells
or the grading rubric. Document observations contain extracted text and
spreadsheet cells, excluding binary layout and images. Install Poppler for
PDF text. Missing or unreadable files appear as warnings. Export includes
these contents whenever requested, so check the destination before running.

"Recorded tool" observations show the saved chat stream, including arguments
and results. Their timestamps reflect export. Use the original pod spans for
execution timing and `elapsed_s` for total attempt time. Older runs can recover
only what was recorded. On legacy servers the exporter also looks for an
existing turn by session ID. It cannot reconstruct missing internal model calls.

Compare agents and repeats in Experiments, or in the `fred-managed` dataset
runs on older self-hosted servers. Each invocation starts new runs. Changed
prompts, file hashes or provenance identify a different case. Every attempt
gets a categorical verdict. Only pass/fail attempts count toward `passed`.
Boolean checks get separate scores and pending manual checks remain unscored.
This covers the managed ledger, excluding separate judge reports.

The runner checks credentials before enrollment and saves each local verdict
before export. Detected export failures give a nonzero exit and leave local
verdicts intact. Links identify submitted traces. Check SDK logs and the server
for delivery errors, since background ingestion can fail after submission.

## Shared Word template

For a company-style default, use the included
[General business document](runner/General%20business%20document.docx). Northbridge
is fictional. The template has editable headings and body placeholders,
a header and automatic page numbering. It contains no case-specific hints.

Run `python -m runner.template` to inspect the local platform selection.
On an isolated development deployment with an empty slot, a platform manager
can run `python -m runner.template --install-platform-default`. This changes
the shared default for **all** local Word-enabled agents without their own
library. Run setup with only one administrator making changes. The helper checks for existing templates before upload, but the API cannot prevent a concurrent upload from being replaced. The same
operation is available in Admin under the Word template capability. Run the
inspection command again and wait for the active asset hash to match the file.
Keep the template fixed across runs. Its catalog can affect non-Word prompts.
The runner records the active selection in the manifest.

## Matrix

Both instances get the Simple switches Attachments, Team documents, Fill in
your Word templates, Generate a presentation and Generate an Excel file.
[access.py](runner/access.py) mirrors the union in
[toolPacks.ts](../../apps/frontend/src/rework/components/pages/TeamAgentsPage/AgentFormModal/toolPacks.ts).
Both document sources are on. Presentation uses ppt_builder. Word uses
word_template and requires an instance or platform template. Enabling the pack
alone does not supply one. Record missing templates as a configuration limit.
No old Word converter, web pack, custom submit tool or orchestration hint.
The runtime can expose additional built-ins and Deep's native tools.

- [Five retrieval cases](benchmarks/README.md) share one selected team library.
  Check grounding and abstention manually alongside exact final answers.
- [Five Office cases](benchmarks/gdpval/README.md) use chat attachments. Keep GDPval
  rubric review separate from the structural artifact check.
- [Two synthetic long reviews](benchmarks/batch/README.md) use attached workbooks. Compare correct
  rows, missing rows, uncertainty and duplicates alongside delegation. The
  smaller register is a prefix of the larger one.

The default is one fresh session per case per assistant on chat.mistral.small.
Choose an alias from [models.yaml](models.yaml) with `--model`.
Repeat --case or --agent to filter. Use --repeat 3 for independent sessions.
Use --packs focused for a separate comparison retaining both document packs
and only the requested output pack (none for retrieval). Match case hashes,
model, platform settings and deployment revision before attributing differences.
The UI model picker must offer the requested profile. Do not silently substitute.

## Switch the local evaluation pod

Store one `NAME=value` line per provider in `~/.config/fred/credentials.env`
with permissions `0600`. Use the names in `connections`, such as
`OPENROUTER_API_KEY`, `MISTRAL_API_KEY` and `OPENAI_API_KEY`. Both local
launchers read this file. Keep the usual service configuration, delegation
and local tracing settings. Use absolute paths for `ENV_FILE` and `CONFIG_FILE`
overrides. Each launcher uses its own app directory and production
configuration by default.

From `developer_tools/evals`, start the dedicated pod on loopback. The launcher
uses the runner's `FRED_EVAL_POD_PORT` setting (default 8000). If using a
different port, make sure the control plane can reach the same pod.
Stop the previous evaluation pod and Knowledge Flow API first. Enable the
selected model for the evaluation team. Start the services in order, waiting
for each to be ready. Use the same alias in all three terminals.

```sh
make knowledge MODEL=qwen-or
# Second terminal
make pod MODEL=qwen-or
# Third terminal
FRED_EVAL_MODE=true make run TEAM="$TEAM" MODEL=qwen-or CASE=contractnli-4 LIBRARY=runs/nda.json OUT=runs/qwen
```

Restart both services when switching aliases or rotating keys. The digest
checks model settings and excludes credentials. `make knowledge` uses the Knowledge
Flow virtual environment (override `KNOWLEDGE_PYTHON` if needed). It replaces
the utility chat model in a temporary config and sets only
`KNOWLEDGE_FLOW_CHAT_API_KEY` for that process. Extraction and other utility
chat calls share the selected model and endpoint. Embeddings and vision
retain their original credentials. The local API exposes only a digest of
the loaded chat model at `/knowledge-flow/v1/eval/extraction-model`.
Pod startup and the runner check it before inference. A stock service or
different digest stops the run. The manifest records `extraction_model_sha256`.
Separate service calls may incur charges outside the parent token estimate.

The agent launcher sets the chosen connection's key as
`OPENAI_API_KEY` only in that process and supplies a temporary catalog with
one default profile and discovery disabled.

To add an OpenAI-compatible model, edit [models.yaml](models.yaml). Specify
a connection and either a stock chat `profile` or a wire `model` ID. New
wire IDs use profile `chat.eval.<alias>`. An OpenRouter `endpoint` pins one
provider variant and disables fallback. The connection's optional
`idle_timeout_s` sets both HTTP read and stream chunk timeouts. For Qwen,
`qwen-or` selects Near AI and `qwen-deepinfra` selects DeepInfra, both
through OpenRouter.

Before the first turn the runner reads the [OpenRouter endpoint catalog](https://openrouter.ai/docs/api/api-reference/endpoints/list-all-endpoints-for-a-model)
for a pinned OpenRouter model. If the lookup fails or the exact tag is
missing, the run stops before inference. A missing cache read price uses
the input price. For other connections, optional `pricing` in the alias
(`input`, `read`, `output` in USD per million tokens) overrides built-in
estimates for known models. Check those manual rates before a campaign.

`manifest.json` stores the requested model ID, profile, connection, base URL,
endpoint, fallback policy, catalog digest and available price snapshot
(source, timestamp and rates). OpenRouter snapshots also include the
advertised context and completion limits. `results.jsonl` keeps the same
rates per attempt for offline regrading. These are parent stream estimates.
A recorded route describes the configured pod. Confirm the pod uses the
same configuration when running the CLI against an existing deployment.

## Read results

Commands print JSON. Run streams one JSON object per attempt and writes
results.jsonl incrementally. Report reads it even during a run. The manifest
records local runner revision, source hashes, case provenance, intended matrix
and instance settings. Record the deployed revision and admin prompt/template
changes separately. A local checkout hash cannot prove which server is running.

Start with verdict, checks and metrics. Inspect request.json, preparation.json,
events.jsonl, answer.md and outputs for surprising attempts. These private files
can contain model reasoning, user identifiers, reference answers and documents.
Keep runs out of Git. Only trust local Python graders and reviewed input files.

A pass means the automated checks passed. Review means a rubric, formula or
artifact choice still needs inspection. Tool approvals appear in `events.jsonl`
with an `eval_tool_approval` marker and a count in `tool_approvals`. The
runner resumes with `proceed` only for explicit tool approvals. Other
human input, including mixed or ambiguous prompts, stays `awaiting_human`.
The runner stops approving after 100 consecutive equivalent batches without
progress, or 9,999 approvals in one attempt. Both outcomes count as failures
and retain the grade for any published work.
Execution, setup and collection errors stay separate. Report all denominators.
The command exits nonzero on infrastructure or execution errors. Task failures
are data. Parent SSE usage, elapsed time, tool calls and pending task intervals
do not establish total provider cost, child work or actual parallelism. A task
call counts an attempted delegation. Verify child success in traces. Never
reward delegation alone. These small adapted selections have no official
leaderboard score.

Compare saved runs with `python -m runner compare runs/small runs/sol`.
The JSON groups outcomes by case, run and agent, keeps repeats and missing
attempts visible and rejects matching IDs with different prompts, files or
provenance. It does not check deployed settings or grader equivalence. Inspect
the manifests before comparing. Median stream time includes unsuccessful
turns with recorded timings. Compare efficiency on shared successes too.

After a grader fix, use `python -m runner.regrade runs/small runs/small-reviewed`
and repeat for every model. This offline command uses the saved case metadata
and current Python graders, preserves execution errors and links to the original
attempt directories. Keep the originals and their private reference cache in
place. Treat saved inputs and outputs as immutable. Replay checks pinned Office
references and the batch input, but cannot authenticate edited traces or answers.
Compare the new directories together. The replay manifest records grader file
hashes separately from the original runner revision.

For the saved baseline, follow the [GDPval grading and explorer
instructions](benchmarks/gdpval/README.md#score-saved-gdpval-deliverables). Open
`runs/compare-traces.html` for outcomes and judge evidence, or `runs/suite.html`
for the scoring method on each task, official criteria and human examples.
Keep both pages private alongside the saved traces.

### Compare saved runs offline

Run `python -m dashboard` from `developer_tools/evals` after replay.
The generator embeds the data, styles, JavaScript and Apache ECharts in
`runs/compare-traces.html`. The charts work offline. Keep the suite page,
traces and artifacts alongside the report for drill-down links.

When a saved `runs/managed-repeats-*/comparison.json` is present, the generator
includes its five-round results in place of the corresponding single baselines.
The charts default to shared non-GDPval tasks. Each round counts once. The
grouped table always includes all tasks and keeps GDPval rubric scores separate.

Mean cost divides estimated parent charges by priced attempts, including
failures. Missing usage is excluded. Check coverage before comparing totals,
especially across different round counts. Delegated work can be missing.
See `dashboard_cost.py` for the assumed rates and the chart details for counts.
The vendored browser bundle, LICENSE and NOTICE come from the
[Apache ECharts 6.0.0 npm distribution](https://registry.npmjs.org/echarts/-/echarts-6.0.0.tgz).

## Existing local runs

The previous CLI was `python -m managed` under `developer_tools/benchmarks/harness`.
Use `python -m runner` here. Saved manifests and replay symlinks can contain
absolute paths. When upgrading an existing checkout, stop active runs first.
From the repository root, if the old directory exists and the new destination
does not, move the entire archive and leave a local compatibility link.

```sh
old=developer_tools/benchmarks/harness/runs
new=developer_tools/evals/runs
if test -d "$old" && ! test -L "$old" && ! test -e "$new" && ! test -L "$new"; then
    mv "$old" "$new" && ln -s ../../evals/runs "$old"
fi
```

If both directories already contain data, keep them separate until you have
checked for conflicting run names. Keep the link while old evidence refers
to it. Use the new report URLs under `developer_tools/evals/runs`. Rebuild
the dashboard there to refresh relative links. Local scripts importing
`managed` need their imports updated. No migration is needed for a fresh checkout.
