import os
from pathlib import Path

import pytest
from runner import catalog
from runner.contracts import Benchmark, Config, Evaluation, Result
from runner.execution import runner_hashes
from runner.public_retrieval import prepare
from runner.retrieval import grade


def test_registered_benchmarks_have_one_entry_point_and_are_fingerprinted():
    hashes = runner_hashes()
    for name, bench in catalog.BENCHMARKS.items():
        assert isinstance(bench.implementation, Benchmark)
        assert callable(bench.implementation.prepare)
        assert callable(bench.implementation.evaluate)
        assert f"benchmarks/{name}/__init__.py" in hashes
        assert (Path(bench.implementation.__file__).parent / "README.md").is_file()


@pytest.mark.skipif(
    not os.getenv("FRED_TEST_PUBLIC_OFFICE"), reason="requires public cache or network"
)
def test_gdpval_selection_and_legacy_replay():
    root = Path(__file__).parents[1] / "runs/data"
    cases = catalog.prepare(root, benchmark="gdpval")
    assert len(cases) == 3
    for case, bench in cases.values():
        assert bench.name == "gdpval"
        assert (
            catalog.benchmark_for(dict(case, source="managed.public_office")) == bench
        )
        assert Path(case["metadata"]["rubric"]).read_text().strip()
        assert all(Path(path).parent.name == "inputs" for path in case["inputs"])


@pytest.mark.skipif(
    os.getenv("FRED_TEST_PUBLIC_RETRIEVAL") != "1",
    reason="requires dataset cache or network",
)
def test_pinned_import():
    cases = prepare(Path(__file__).parents[1] / "runs/data")
    assert len(cases) == len({c["id"] for c in cases}) == 5
    for case in cases:
        assert case["inputs"] == cases[0]["inputs"]
        assert {Path(p).suffix for p in case["inputs"]} == {".txt", ".pdf"}
        assert case["metadata"]["question"] in case["prompt"]
        for answer in case["metadata"]["references"]:
            assert grade(case, f"Final answer: {answer}", Path())["answer_exact"]


def test_empty_custom_selection_never_falls_back_to_defaults(tmp_path):
    from runner import public_office, public_retrieval

    selection = tmp_path / "empty.yaml"
    selection.write_text("")
    for importer in (public_office, public_retrieval):
        with pytest.raises(ValueError, match="selection mapping"):
            importer.prepare(tmp_path, selection)


@pytest.mark.skipif(
    os.getenv("FRED_TEST_PUBLIC_RETRIEVAL") != "1",
    reason="requires public cache or network",
)
def test_selecting_one_retrieval_benchmark_preserves_shared_corpus():
    root = Path(__file__).parents[1] / "runs/data"
    selected = catalog.prepare(root, benchmark="finqa")
    assert len(selected) == 2
    for case, bench in selected.values():
        assert bench.name == "finqa"
        assert {Path(p).suffix for p in case["inputs"]} == {".pdf", ".txt"}


def test_runner_contract_preserves_task_and_scores_saved_result(tmp_path):
    entry = catalog.BENCHMARKS["batch"]
    task = next(iter(entry.implementation.prepare(Config(tmp_path))))
    score = entry.implementation.evaluate(
        task, Result("no workbook", tmp_path / "empty")
    )
    assert isinstance(score, Evaluation)
    assert False in score.checks.values()
    assert score.metrics["covered"] == 0
