# FinQA

The [importer](__init__.py) reads the pinned [selection](selection.yaml).
Browse upstream IDs with `python -m runner.public_retrieval --catalog`.
The shared runner indexes QASPER and FinQA together in an isolated team
library and uses the [same answer grader](../../runner/retrieval.py) for both.
Reindex after changing either selection. Only numbered tasks selected for
execution are sent as prompts. Keep annotations and private references local.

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
