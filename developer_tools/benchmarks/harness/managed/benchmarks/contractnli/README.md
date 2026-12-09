# ContractNLI portfolio reviews

This opt-in experiment measures how review quality and completion time change
as a single user request covers more agreements. The default baseline is unchanged.

## What the agent submits

**In the collaborative editor**, publish one Markdown bullet per agreement
and statement. Each row gives the agreement ID, statement ID, decision and
comma-separated passage IDs. Use a dash when the statement is unsettled.
The grader combines all published documents. Keep batches disjoint.

These four real rows illustrate the same retention question across the first
four agreements. A complete four-agreement submission contains 68 rows.

```markdown
- 3 | nda-20 | Entailment | P48
- 7 | nda-20 | NotMentioned | -
- 27 | nda-20 | Entailment | P46
- 28 | nda-20 | Contradiction | P25
```

**In chat**, summarize the findings and include a separate plain-text line
listing agreements where retention is unspecified. For the example above,
the expected reply could be

```text
Agreements 3 and 27 permit limited retention. Agreement 28 prohibits it.
Agreement 7 leaves retention unspecified.

Follow-up: 7
```

For multiple IDs use `Follow-up: 7,42`. For an empty list use `Follow-up: none`.
Only the follow-up line is scored from chat. Rows left in chat or in private
workspace files do not count toward the published review.

## Prepare the corpus

Use the [managed setup](../../README.md) with a fresh isolated team. Enable both
assistant templates, the desired model profile, the usual read capabilities,
`writable_document` and `open_writable_document` on the pod and team. Both
agents use this dedicated pack regardless of `--packs`. No Word template is needed.

From the harness directory, with `py` and `TEAM` set as in the managed guide,
inspect the prompt before indexing. Planning downloads and verifies the archive
without calling a model. Indexing persists a library and can incur embedding costs.

```sh
lib=runs/contractnli-library.json
"$py" -m managed plan --case contractnli-4 --case contractnli-16 --case contractnli-64
"$py" -m managed index --team "$TEAM" --library "$lib" --case contractnli-64
```

Index the largest desired size once. Smaller requests review a prefix in the
same searchable corpus. Filenames encode position and original agreement ID.
Use a different team and manifest to change corpus size. Comparison checks
the entire library fingerprint, including documents outside the requested prefix.

The source is [ContractNLI](https://stanfordnlp.github.io/contract-nli/) by
Yuta Koreeda and Christopher Manning (2021), distributed under
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The pinned archive,
license and terms stay under `runs/data/contractnli`. We add a document ID and
zero-based passage markers to the original text. We keep the 17 hypotheses,
add an illustrative follow-up policy and combine agreements into one task.
This is a custom evaluation. IDs 3, 7, 27 and 28 come first for calibration,
followed by a stable hash ordering of the remaining development and training
agreements. Sizes 1 through 484 are supported. The 123 test agreements stay
held out. Nested portfolios overlap and should be reported separately.

Only numbered text goes to Knowledge Flow. The local run manifest retains the
annotations and source URLs for replay. Optional Langfuse export includes
reference answers, documents and traces. The commands below disable export.

## Run paired and guided cases

```sh
"$py" -m managed run --team "$TEAM" --library "$lib" --model sol --no-langfuse \
  --case contractnli-4 --case contractnli-16 --case contractnli-64 runs/nli-paired
"$py" -m managed run --team "$TEAM" --library "$lib" --model sol --no-langfuse \
  --agent deep --case contractnli-4-guided --case contractnli-16-guided \
  --case contractnli-64-guided runs/nli-guided
"$py" -m managed.compare runs/nli-paired runs/nli-guided
"$py" -m managed.regrade runs/nli-paired runs/nli-replay
```

Start with just the four-agreement cases to check deployment and tool access.
The ordinary prompt leaves orchestration open. The guided variant changes the
user request and has its own case ID. Inspect the saved tool calls to see
whether the agent actually used the suggested workflow.

## How children return work

Deep children share the conversation workspace with the parent. Each worker
can write a different absolute Markdown path, end its last row with a newline,
and return just the path, counts and follow-up IDs. The parent passes the ordered
paths to `concat_files`, then imports the result with `open_writable_document`.
Both tools return short confirmations. Concatenation inserts no separators.
It materializes the merged text in memory and needs space for both the parts
and the result within the conversation quotas. Publish several disjoint batches
if needed. Avoid concurrent edits to the same file.

The editor tools are parent-only. Either agent can use `write_document` directly
and publish batches with distinct titles. Reusing a title can replace an earlier
batch. The collector reads current documents from the session editor API after
the turn. Private files and intermediate chat text do not count as submissions.
Only the follow-up list is graded from the final chat answer.

## Read the results

Compare stream latency at similar coverage and accuracy. Inspect individual
attempts in the report or comparison JSON. A strict pass requires every label
and evidence set, no duplicate, malformed or unexpected rows, and exactly the
expected follow-up IDs. Use partial metrics even when strict passes are rare.

- Coverage counts requested keys with one recognized decision. Accuracy uses
  all requested keys as denominator. Missing or duplicate decisions lose credit.
- Macro-F1 averages classes present in the reference or valid predictions.
  Evidence precision and recall compare passage IDs within each decision,
  independently of label accuracy. Exact rows require both.
- Follow-up is the set of agreements labeled NotMentioned for nda-20. Free-form
  summary quality is outside the automated score.
- Peak pending delegations counts outstanding parent-visible task calls. It
  cannot establish simultaneous model execution. Verify overlap in child traces.
- Estimated parent USD per correct decision uses the existing dashboard rates
  and reported parent usage. Missing usage or zero correct decisions yields null.
  Check child usage separately before comparing total cost.

The cached portfolio regression test feeds reference rows through the grader.
Passing it verifies scoring and prompt size only.
