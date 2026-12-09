# Import retrieval tasks

From the harness directory, use the Fred Agents Python environment with
`requests` and `PyYAML`.

```sh
python -m managed.public_retrieval --catalog > runs/retrieval-catalog.jsonl
python -m managed.public_retrieval
FRED_TEST_PUBLIC_RETRIEVAL=1 python -m pytest managed/public_retrieval/test_public_retrieval.py
```

Create `runs/` first if needed. The catalog prints original IDs and questions.
Add an ID to [selection.yaml](selection.yaml) or use
`--selection path.yaml`. For a new QASPER paper, download the corresponding
version from `https://arxiv.org/pdf/<paper>v<version>`, check that it supports
the annotations, and record its version and SHA-256 under `papers`. Prefer
questions with short, unambiguous answers. Inspect the imported references
before relying on automatic scores. Longer free-form answers need another grader.

Only send the prompt and the four shared input documents to Fred. The importer
keeps cached datasets, references and evidence local under ignored `runs/data`
by default. Its JSON output also contains references. Keep it private. Adding
cases changes the shared corpus. Freeze the selection when comparing runs.

## Sources and adaptations

- [QASPER](https://huggingface.co/datasets/allenai/qasper), Dasigi et al. (2021),
  test v0.3, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
  Three questions refer to two complete arXiv PDFs. All three annotators agree
  on each selected answer, including one question the paper does not answer.
- [FinQA](https://github.com/czyssrs/FinQA), Chen et al. (2021), development
  split, MIT repository license. Two financial report excerpts test a table
  lookup and a calculation. FinQA supplies extracted context. The importer
  writes its original preceding text, table cells and following text to UTF-8
  files with tabs between cells. These are excerpts, not the complete filings.

Underlying papers and filings retain their own terms. Source revisions and
download checksums are pinned in the importer and selection. No dataset files
are committed.

Each prompt names the relevant file, preserves the question verbatim and asks
for evidence and a short final answer. Naming the file restores the source
context of these document-specific questions and makes document selection
easier. The local check compares the last `Final answer:` line (or a standalone
answer) with any annotated reference, ignoring case, spacing, basic Markdown,
and numeric display differences. For FinQA questions explicitly asking for amounts in millions, the same unit may be repeated after the number. No magnitude conversion is inferred. It distinguishes percentages and treats
`unanswerable` separately from `no`. Inspect traces and evidence manually for
grounding, synonyms and formatting misses. These scores measure final answer
agreement on a small shared corpus. Neither official benchmark metric is used.
