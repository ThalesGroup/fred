"""Declarative registry. Import dataset code only when that benchmark is selected."""

from runner.contracts import Requirements

EXTRA_PACKS = {"contractnli": ["writable_document", "open_writable_document"]}

SUITES = {
    "qasper": Requirements(library="retrieval"),
    "finqa": Requirements(library="retrieval"),
    "spreadsheetbench": Requirements(),
    "gdpval": Requirements(),
    "batch": Requirements(),
    "contractnli": Requirements(
        library="agreements", fixed_pack="contractnli", default_case="contractnli-4"
    ),
}


def registered_name(case):
    # Older manifests used a combined importer as their source.
    source = case["source"].split(".")[-1]
    if source == "public_retrieval":
        return (
            "finqa"
            if case.get("provenance", {}).get("benchmark") == "FinQA"
            else "qasper"
        )
    if source == "public_office":
        return "gdpval" if "rubric" in case["metadata"] else "spreadsheetbench"
    return source
