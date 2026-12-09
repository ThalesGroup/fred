from zipfile import ZipFile

from runner.contracts import Result

from . import evaluate


def test_gdpval_requires_artifact_and_review(tmp_path):
    case = {"metadata": {"suffix": ".docx", "rubric": "private/rubric.txt"}}
    assert evaluate(case, Result("I generated a file.", tmp_path)).checks == {
        "office_artifact": False
    }
    path = tmp_path / "proposal.docx"
    path.write_bytes(b"not a document")
    assert evaluate(case, Result("", tmp_path)).checks == {"office_artifact": False}
    with ZipFile(path, "w") as archive:
        archive.writestr("word/document.xml", "<document/>")
    assert evaluate(case, Result("", tmp_path)).checks == {
        "office_artifact": True,
        "review_official_rubric": None,
    }
