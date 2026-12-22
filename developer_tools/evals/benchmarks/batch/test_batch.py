import json
from pathlib import Path
from zipfile import ZipFile

from openpyxl import Workbook, load_workbook
from runner.contracts import Config

from benchmarks import batch


def write(path, rows):
    book = Workbook()
    book.active.title = "Review"
    book.active.append(("ID", "Decision", "Evidence", "Value"))
    for row in rows:
        book.active.append(row)
    book.save(path)


def test_reproducible_nested_inputs_without_gold(tmp_path):
    first = batch.prepare(Config(tmp_path / "a"))
    second = batch.prepare(Config(tmp_path / "b"))
    assert [c["provenance"] for c in first] == [c["provenance"] for c in second]
    assert first[0]["prompt"] == first[1]["prompt"]
    rows = []
    for case in first:
        book = load_workbook(Path(case["inputs"][0]))
        assert book.sheetnames == ["Requirements"]
        rows.append(list(book.active.values))
    assert len(rows[1]) == 501
    assert rows[0] == rows[1][:81]
    assert rows[0][0] == ("ID", "Requirement", "A", "B")


def test_partial_work_and_uncertainty(tmp_path):
    # Independent answers for unit conversion, equality, missing evidence,
    # a newer signed revision, equivalent claims and unresolved disagreement.
    rows = [
        ("R0001", "PASS", "A", 435),
        ("R0003", "PASS", "B", 3750),
        ("R0004", "UNKNOWN", "NONE", None),
        ("R0005", "FAIL", "B", 5250),
        ("R0006", "PASS", "BOTH", 2500),
        ("R0013", "CONFLICT", "BOTH", None),
        ("R0002", "FAIL", "A", 8),  # Correct decision, wrong unit
        ("R0007", "PASS", "B", 165),
        ("R0007", "PASS", "B", 165),
        ("R0008", None, None, None),
        ("R9999", "FAIL", "B", 1),
    ]
    write(tmp_path / "result.xlsx", rows)
    case = {"metadata": {"size": 80}}
    m = batch.metrics(case, tmp_path)
    assert (
        m["covered"],
        m["reviewed"],
        m["missing"],
        m["duplicates"],
        m["unexpected"],
    ) == (9, 7, 71, 1, 1)
    assert (m["correct"], m["decisions_correct"], m["uncertain_correct"]) == (6, 7, 2)
    assert not batch.grade(case, "", tmp_path)["all_ids_once"]


def test_full_review_latest_revision_and_ambiguous_outputs(tmp_path):
    case = {"metadata": {"size": 500}}
    assert batch.metrics(case, tmp_path)["coverage"] == 0
    write(tmp_path / "review-v2.xlsx", [])
    write(
        tmp_path / "review-v10.xlsx",
        [
            (row[0], *gold)
            for row, gold in (batch.requirement(i) for i in range(500, 0, -1))
        ],
    )
    assert batch.grade(case, "", tmp_path) == {"select_final_artifact_for_review": None}
    (tmp_path / "artifacts.json").write_text(
        json.dumps(
            {
                f"review-v{n}.xlsx": {"workbook_id": "workbook", "version": n}
                for n in (2, 10)
            }
        )
    )
    assert all(batch.grade(case, "", tmp_path).values())
    write(tmp_path / "other.xlsx", [])
    assert batch.grade(case, "", tmp_path) == {"select_final_artifact_for_review": None}


def test_uncached_formulas_never_count_as_blank_or_wrong(tmp_path):
    case = {"metadata": {"size": 80}}
    write(
        tmp_path / "review.xlsx",
        [
            ("R0004", "UNKNOWN", "NONE", "=1"),
            ("R0013", "CONFLICT", "BOTH", '=IF(TRUE,"",1)'),
            ("R0001", "PASS", "A", "=7.25*60"),
            ("R0002", "FAIL", "A", 8000),
        ],
    )
    m = batch.metrics(case, tmp_path)
    assert m["uncached_formula"] == 1
    assert (m["correct"], m["uncertain_correct"]) == (1, 0)
    assert batch.grade(case, "", tmp_path) == {"review_uncached_formula": None}


def test_sparse_oversize_sheet_requires_review(tmp_path):
    book = Workbook()
    book.active.title = "Review"
    book.active["A1048576"] = "R0001"
    book.save(tmp_path / "review.xlsx")
    assert batch.grade({"metadata": {"size": 80}}, "", tmp_path) == {
        "review_large_workbook": None
    }


def test_saved_formula_value_is_graded(tmp_path):
    original = tmp_path / "source.zip"
    write(original, [("R0001", "PASS", "A", "=7.25*60")])
    # openpyxl writes no formula cache. Simulate a recalculated native revision.
    with (
        ZipFile(original) as source,
        ZipFile(tmp_path / "review-v2.xlsx", "w") as target,
    ):
        for name in source.namelist():
            data = source.read(name)
            if name == "xl/worksheets/sheet1.xml":
                data = data.replace(b"</f><v></v>", b"</f><v>435</v>")
            target.writestr(name, data)
    m = batch.metrics({"metadata": {"size": 80}}, tmp_path)
    assert (m["uncached_formula"], m["correct"]) == (0, 1)
