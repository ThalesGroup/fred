from pathlib import Path

from managed.retrieval import grade

from . import finqa_case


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


def test_score_final_value_and_preserve_magnitude():
    case = dict(metadata=dict(references=["1,234.5"]))
    assert grade(case, "Working\nFinal answer: $1234.50", Path())["answer_exact"]
    for wrong in ("1,234.5 is implausible\nFinal answer: 999", "1234.5%", "12345", ""):
        assert not grade(case, wrong, Path())["answer_exact"]
    assert not grade(dict(metadata=dict(references=["5"])), ".5", Path())[
        "answer_exact"
    ]


def test_millions_only_when_requested_and_without_changing_scale():
    case = dict(
        provenance=dict(benchmark="FinQA"),
        metadata=dict(question="Change in millions of revenue?", references=["688"]),
    )
    for value in ("+$688 million", "+688 million dollars", "688"):
        assert grade(case, "Final answer: " + value, Path())["answer_exact"]
    for wrong in (
        "688 billion",
        "688000000 million",
        "-688 million",
        "688%",
        "688 million or less",
    ):
        assert not grade(case, wrong, Path())["answer_exact"]
    case["metadata"]["question"] = "Change in dollars?"
    assert not grade(case, "688 million", Path())["answer_exact"]
