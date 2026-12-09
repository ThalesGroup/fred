from pathlib import Path

from managed.retrieval import grade

from . import reference


def test_abstention_is_distinct_from_negative():
    missing = reference(dict(unanswerable=True))
    negative = reference(dict(unanswerable=False, yes_no=False))
    case = dict(metadata=dict(references=[missing]))
    assert grade(case, "**Final answer:** Unanswerable.", Path())["answer_exact"]
    assert not grade(case, negative, Path())["answer_exact"]
