import json
from pathlib import Path

import pytest
from managed.dashboard import quality_view as view


def test_suite_shows_signed_criteria_and_private_files(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    gold = tmp_path / "private" / "Human example.xlsx"
    gold.parent.mkdir()
    gold.touch()
    gold.with_suffix(".pdf").touch()
    monkeypatch.setattr(
        view,
        "references",
        lambda *_: (
            gold,
            [dict(score=4, criterion="Correct"), dict(score=-2, criterion="<error>")],
        ),
    )
    html = view.scoring({}, "gdpval")
    assert "4 possible points, -2 penalty points" in html
    assert (
        "private/Human%20example.xlsx" in html and "private/Human%20example.pdf" in html
    )
    assert "&lt;error&gt;" in html
    for group in ("batch", "qasper", "finqa", "spreadsheetbench"):
        assert "Scoring" in view.scoring({}, group)


def test_changed_submission_cannot_inherit_a_score(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    gold = tmp_path / "gold.xlsx"
    gold.write_bytes(b"gold")
    monkeypatch.setattr(view, "references", lambda *_: (gold, []))
    folder = Path("run")
    output = folder / "attempt/outputs/file.xlsx"
    output.parent.mkdir(parents=True)
    output.write_bytes(b"original")
    result = dict(artifact=view.digest(output), gold_hash=view.digest(gold))
    report = Path("quality/run/attempt.json")
    report.parent.mkdir(parents=True)
    report.write_text(json.dumps(result))
    assert view.load_quality(folder, "attempt", {}) == result
    output.write_bytes(b"replacement")
    with pytest.raises(ValueError, match="Stale"):
        view.load_quality(folder, "attempt", {})


def test_explorer_preserves_failed_attempts_and_rejects_mixed_judges(
    tmp_path, monkeypatch
):
    from managed.dashboard import explorer

    monkeypatch.chdir(tmp_path)
    key = "gdpval-test"
    Path("plan.json").write_text(json.dumps([{"id": key}]))
    run = Path("replay-standard-small")
    run.mkdir()
    (run / "manifest.json").write_text(json.dumps(dict(profile="chat.mistral.small")))
    (run / "results.jsonl").write_text(
        "\n".join(
            json.dumps(
                dict(
                    path=a,
                    case=key,
                    agent=a,
                    verdict="collection_error",
                    detail="missing output",
                )
            )
            for a in ("react", "deep")
        )
    )
    monkeypatch.setattr(explorer, "build", lambda labels: None)
    monkeypatch.setattr(explorer, "details", lambda q: "")

    def quality(folder, attempt, case):
        return dict(
            model=attempt,
            effort="high",
            primary=dict(percent=50),
            gold=dict(percent=75),
            comparison=dict(result="loss"),
        )

    monkeypatch.setattr(explorer, "load_quality", quality)
    with pytest.raises(ValueError, match="Mixed judges"):
        explorer.build_reports()
    monkeypatch.setattr(
        explorer, "load_quality", lambda *args: quality(None, "same", None)
    )
    explorer.build_reports()
    html = Path("compare-traces.html").read_text()
    assert "collection error" in html and "missing output" in html and "50.0%" in html
