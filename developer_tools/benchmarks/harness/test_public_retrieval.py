import os
from pathlib import Path

import pytest

from managed.public_retrieval import finqa_case, grade, prepare, reference


def test_import_exposes_only_source_context(tmp_path):
    row = dict(
        id="A/2018/page_1.pdf-1",
        filename="A/2018/page_1.pdf",
        pre_text=["Before"],
        table_ori=[["Year", "Amount"], ["2018", "10"]],
        post_text=["After"],
        qa=dict(
            question="Original question?",
            answer="private",
            gold_inds={"table_1": "private"},
        ),
    )
    case, path = finqa_case(tmp_path, row)
    assert path.read_text() == "Before\nYear\tAmount\n2018\t10\nAfter\n"
    assert row["qa"]["question"] in case["prompt"]
    assert "private" not in case["prompt"]


def test_abstention_is_distinct_from_negative():
    missing = reference(dict(unanswerable=True))
    negative = reference(dict(unanswerable=False, yes_no=False))
    case = dict(metadata=dict(references=[missing]))
    assert grade(case, "**Final answer:** Unanswerable.", Path())["answer_exact"]
    assert not grade(case, negative, Path())["answer_exact"]


def test_score_final_value_and_preserve_magnitude():
    case = dict(metadata=dict(references=["1,234.5"]))
    assert grade(case, "Working\nFinal answer: $1234.50", Path())["answer_exact"]
    for wrong in ("1,234.5 is implausible\nFinal answer: 999", "1234.5%", "12345", ""):
        assert not grade(case, wrong, Path())["answer_exact"]
    assert not grade(dict(metadata=dict(references=["5"])), ".5", Path())[
        "answer_exact"
    ]


@pytest.mark.skipif(
    os.getenv("FRED_TEST_PUBLIC_RETRIEVAL") != "1",
    reason="requires dataset cache or network",
)
def test_pinned_import():
    cases = prepare(Path(__file__).parent / "runs/data")
    assert len(cases) == len({c["id"] for c in cases}) == 5
    for case in cases:
        assert case["inputs"] == cases[0]["inputs"]
        assert {Path(p).suffix for p in case["inputs"]} == {".txt", ".pdf"}
        assert case["metadata"]["question"] in case["prompt"]
        for answer in case["metadata"]["references"]:
            assert grade(case, f"Final answer: {answer}", Path())["answer_exact"]
