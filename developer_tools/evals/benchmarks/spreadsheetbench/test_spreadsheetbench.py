"""Offline contract tests, plus an opt-in check against the pinned public data."""

import os
import shutil
from pathlib import Path

import pytest
from runner.contracts import Config, Result
from runner.download import download

from benchmarks import spreadsheetbench as office


def test_cache_rejects_drift(tmp_path):
    path = tmp_path / "cached"
    path.write_bytes(b"edited")
    with pytest.raises(ValueError, match="Checksum mismatch"):
        download("unused", path, "0" * 64)


def test_formula_without_cached_result_needs_review(monkeypatch):
    def values(path, meta, cached):
        if path.name == "gold":
            return [(42, "n")]
        return [(None, "n")] if cached else [("=40+2", "f")]

    monkeypatch.setattr(office, "target_values", values)
    assert office.compare(Path("submission"), {"golden": "gold"}) is None


@pytest.mark.skipif(
    not os.getenv("FRED_TEST_PUBLIC_OFFICE"),
    reason="Requires public benchmark cache or network",
)
def test_real_records(tmp_path):
    for case in office.prepare(Config(Path(__file__).parents[2] / "runs/data")):
        meta = case["metadata"]
        for source in case["inputs"]:
            assert Path(source).parent.name == "inputs"
        outputs = tmp_path / case["id"]
        outputs.mkdir()
        file = outputs / "result.xlsx"
        shutil.copyfile(case["inputs"][0], file)
        assert (
            office.evaluate(case, Result("", outputs)).checks["target_values"] is False
        )
        shutil.copyfile(meta["golden"], file)
        assert (
            office.evaluate(case, Result("", outputs)).checks["target_values"] is True
        )
