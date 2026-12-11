"""One registry for planning, team setup, execution and offline replay."""

from dataclasses import dataclass
from importlib import import_module
from pathlib import Path
from typing import cast

from benchmarks import SUITES, registered_name

from .access import WRITE
from .contracts import Benchmark, Config, Requirements
from .download import digest


@dataclass(frozen=True)
class Entry:
    name: str
    requirements: Requirements

    @property
    def implementation(self) -> Benchmark:
        # Keep optional importer dependencies out of unrelated runs.
        return cast(Benchmark, import_module(f"benchmarks.{self.name}"))

    def pack(self, case, mode):
        if self.requirements.fixed_pack:
            return self.requirements.fixed_pack
        if mode == "all":
            return "all"
        if self.requirements.library:
            return "read"
        return WRITE[case["metadata"].get("suffix", ".xlsx")]


BENCHMARKS = {name: Entry(name, requirements) for name, requirements in SUITES.items()}


def benchmark_for(case):
    return BENCHMARKS[registered_name(case)]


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
        keys = [BENCHMARKS[benchmark].requirements.default_case or benchmark]
    requested = {key.partition("-")[0] for key in keys or []}
    if requested - BENCHMARKS.keys():
        raise ValueError("Unknown benchmark")
    selected = [
        b
        for b in BENCHMARKS.values()
        if (b.name in requested if keys else b.requirements.default_case is None)
        and (not default_library or b.requirements.library)
    ]
    libraries = {b.requirements.library for b in selected if b.requirements.library}
    if len(libraries) > 1 or (
        len(selected) > 1 and any(b.requirements.default_case for b in selected)
    ):
        raise ValueError("Run isolated benchmarks separately")
    # Include every member of a shared corpus even for a single question.
    result = {}
    for bench in BENCHMARKS.values():
        if bench not in selected and bench.requirements.library not in libraries:
            continue
        options = [k for k in keys or [] if k.startswith(bench.name + "-")]
        for case in bench.implementation.prepare(
            Config(root, tuple(options), corpus_size)
        ):
            key = case["id"]
            if (
                key in result
                or Path(key).name != key
                or not key.startswith(bench.name + "-")
            ):
                raise ValueError(key)
            case["source"] = bench.name
            result[key] = (case, bench)
    shared_inputs([c for c, b in result.values() if b.requirements.library])
    hashes = {}
    for case, _ in result.values():
        files = tuple(case["inputs"])
        if files not in hashes:
            hashes[files] = {Path(p).name: digest(Path(p)) for p in files}
        case["files"] = hashes[files]
    if benchmark:
        return {key: pair for key, pair in result.items() if pair[1].name == benchmark}
    return result
