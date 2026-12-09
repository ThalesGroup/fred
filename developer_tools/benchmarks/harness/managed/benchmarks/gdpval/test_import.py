from zipfile import ZipFile

from . import evaluate


def test_gdpval_requires_artifact_and_review(tmp_path):
    case = {"metadata": {"suffix": ".docx", "rubric": "private/rubric.txt"}}
    assert evaluate(case, "I generated a file.", tmp_path)[0] == {
        "office_artifact": False
    }
    path = tmp_path / "proposal.docx"
    path.write_bytes(b"not a document")
    assert evaluate(case, "", tmp_path)[0] == {"office_artifact": False}
    with ZipFile(path, "w") as archive:
        archive.writestr("word/document.xml", "<document/>")
    assert evaluate(case, "", tmp_path)[0] == {
        "office_artifact": True,
        "review_official_rubric": None,
    }
