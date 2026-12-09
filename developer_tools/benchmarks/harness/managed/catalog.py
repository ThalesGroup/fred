"""One registry for planning, team setup, execution and offline replay."""

from dataclasses import dataclass
from importlib import import_module
from pathlib import Path

from .access import WRITE
from .download import digest


@dataclass(frozen=True)
class Benchmark:
    name: str
    library: str | None = None  # Same name means cases search the same corpus.
    fixed_pack: str | None = None
    default_case: str | None = None  # Explicit selection only when set.

    @property
    def implementation(self):
        # Keep optional importer dependencies out of unrelated runs.
        return import_module(f".benchmarks.{self.name}", package=__package__)

    def pack(self, case, mode):
        if self.fixed_pack:
            return self.fixed_pack
        if mode == "all":
            return "all"
        if self.library:
            return "read"
        return WRITE[case["metadata"].get("suffix", ".xlsx")]


BENCHMARKS = {
    item.name: item
    for item in (
        Benchmark("qasper", "retrieval"),
        Benchmark("finqa", "retrieval"),
        Benchmark("spreadsheetbench"),
        Benchmark("gdpval"),
        Benchmark("batch"),
        Benchmark(
            "contractnli",
            "agreements",
            fixed_pack="contractnli",
            default_case="contractnli-4",
        ),
    )
}


def benchmark_for(case):
    # Old manifests named the combined Python module. Never import a path
    # supplied by a saved run. Resolve only registered implementations.
    source = case["source"].split(".")[-1]
    if source == "public_retrieval":
        source = (
            "finqa"
            if case.get("provenance", {}).get("benchmark") == "FinQA"
            else "qasper"
        )
    elif source == "public_office":
        source = "gdpval" if "rubric" in case["metadata"] else "spreadsheetbench"
    return BENCHMARKS[source]


def shared_inputs(cases):
    paths = sorted({p for case in cases for p in case["inputs"]})
    if len({Path(p).name for p in paths}) != len(paths):
        raise ValueError("Duplicate filenames in team library")
    for case in cases:
        case["inputs"] = paths
    return cases


def prepare(
    root, keys=None, corpus_size=None, *, default_library=False, benchmark=None
):
    if benchmark:
        keys = [BENCHMARKS[benchmark].default_case or benchmark]
    requested = {key.partition("-")[0] for key in keys or []}
    if requested - BENCHMARKS.keys():
        raise ValueError("Unknown benchmark")
    selected = [
        b
        for b in BENCHMARKS.values()
        if (b.name in requested if keys else b.default_case is None)
        and (not default_library or b.library)
    ]
    libraries = {b.library for b in selected if b.library}
    if len(libraries) > 1 or (
        len(selected) > 1 and any(b.default_case for b in selected)
    ):
        raise ValueError("Run isolated benchmarks separately")
    # Include every member of a shared corpus even for a single question.
    result = {}
    for bench in BENCHMARKS.values():
        if bench not in selected and bench.library not in libraries:
            continue
        options = [k for k in keys or [] if k.startswith(bench.name + "-")]
        for case in bench.implementation.prepare(root, options, corpus_size):
            key = case["id"]
            if (
                key in result
                or Path(key).name != key
                or not key.startswith(bench.name + "-")
            ):
                raise ValueError(key)
            case["source"] = bench.name
            result[key] = (case, bench)
    shared_inputs([c for c, b in result.values() if b.library])
    hashes = {}
    for case, _ in result.values():
        files = tuple(case["inputs"])
        if files not in hashes:
            hashes[files] = {Path(p).name: digest(Path(p)) for p in files}
        case["files"] = hashes[files]
    if benchmark:
        return {key: pair for key, pair in result.items() if pair[1].name == benchmark}
    return result
