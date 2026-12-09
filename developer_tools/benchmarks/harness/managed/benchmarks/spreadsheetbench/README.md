# SpreadsheetBench Verified

The [importer and grader](__init__.py) use the pinned [selection](selection.yaml).
Browse IDs with `python -m managed.public_office --catalog`. The shared runner
attaches the input workbook to a fresh chat. The reference stays private.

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
