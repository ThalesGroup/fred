"""Offline contract tests, plus an opt-in check against the pinned public data."""

import os
from pathlib import Path
import shutil
from zipfile import ZipFile

import pytest

from managed import public_office as office
from managed.download import download


def test_cache_rejects_drift(tmp_path):
    path = tmp_path / "cached"
    path.write_bytes(b"edited")
    with pytest.raises(ValueError, match="Checksum mismatch"):
        download("unused", path, "0" * 64)


def test_gdpval_requires_artifact_and_review(tmp_path):
    case = {"metadata": {"suffix": ".docx", "rubric": "private/rubric.txt"}}
    assert office.grade(case, "I generated a file.", tmp_path) == {
        "office_artifact": False
    }
    path = tmp_path / "proposal.docx"
    path.write_bytes(b"not a document")
    assert office.grade(case, "", tmp_path) == {"office_artifact": False}
    with ZipFile(path, "w") as archive:
        archive.writestr("word/document.xml", "<document/>")
    assert office.grade(case, "", tmp_path) == {
        "office_artifact": True,
        "review_official_rubric": None,
    }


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
    for case in office.prepare(Path(__file__).parents[2] / "runs/data"):
        meta = case["metadata"]
        for source in case["inputs"]:
            assert Path(source).parent.name == "inputs"
        if "rubric" in meta:
            assert Path(meta["rubric"]).read_text().strip()
            continue
        outputs = tmp_path / case["id"]
        outputs.mkdir()
        file = outputs / "result.xlsx"
        shutil.copyfile(case["inputs"][0], file)
        assert office.grade(case, "", outputs)["target_values"] is False
        shutil.copyfile(meta["golden"], file)
        assert office.grade(case, "", outputs)["target_values"] is True
