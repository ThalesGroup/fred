import json
from pathlib import Path
from zipfile import ZipFile

import httpx
import pytest
from runner import execution as runner
from runner import regrade
from runner.access import instance
from runner.contracts import Config, Result
from runner.download import digest
from runner.session import FredSession

from benchmarks import contractnli


@pytest.fixture
def portfolio(tmp_path, monkeypatch):
    monkeypatch.setattr(runner, "DATA", tmp_path)
    root = tmp_path / "contractnli"
    root.mkdir()
    archive = root / "archive.zip"
    labels = {"nda-20": {"hypothesis": "May keep a copy."}}

    def doc(i, choice, spans):
        return dict(
            id=i,
            url="example",
            text="Return it. Keep one copy.",
            spans=[[0, 10], [11, 25]],
            annotation_sets=[
                dict(annotations={"nda-20": dict(choice=choice, spans=spans)})
            ],
        )

    with ZipFile(archive, "w") as z:
        for split, docs in (
            ("dev", [doc(7, "NotMentioned", []), doc(3, "Entailment", [1])]),
            ("train", [doc(28, "Contradiction", [0])]),
        ):
            z.writestr(
                f"contract-nli/{split}.json",
                json.dumps(dict(labels=labels, documents=docs)),
            )
        for name in ("LICENSE", "TERMS"):
            z.writestr("contract-nli/" + name, name)
    monkeypatch.setattr(contractnli, "SHA", digest(archive))
    return runner.cases(["contractnli-2", "contractnli-2-guided"], 3)


def test_same_library_and_hidden_keys(portfolio):
    case, module = portfolio["contractnli-2"]
    guided = portfolio["contractnli-2-guided"][0]
    assert module.implementation is contractnli
    assert case["files"] == guided["files"] and len(case["files"]) == 3
    assert "agreement-28" not in case["prompt"]
    assert set(case["metadata"]["annotations"]) == {"3", "7"}
    assert (
        Path(case["inputs"][0]).read_text()
        == "Agreement 3\n\n[P0] Return it. [P1] Keep one copy."
    )
    assert "concat_files" not in case["prompt"] and "concat_files" in guided["prompt"]
    pack = runner.pack_for(case, "all")
    assert pack == "contractnli"  # Reuse previously enrolled instances.
    assert (
        instance("deep", pack)["capability_ids"]
        == instance("react", pack)["capability_ids"]
    )
    assert {"writable_document", "open_writable_document"} <= set(
        instance("deep", pack)["capability_ids"]
    )
    with pytest.raises(ValueError):
        runner.cases(["contractnli-4"], 3)
    with pytest.raises(ValueError):
        runner.cases(["contractnli-2", "batch-80"])


def test_published_batches_and_replay(portfolio, tmp_path):
    case, _ = portfolio["contractnli-2"]
    source = tmp_path / "run"
    folder = source / "attempt"
    outputs = folder / "outputs"
    outputs.mkdir(parents=True)

    def respond(request):
        assert (
            request.url.path == "/capabilities/writable_document/sessions/s/documents"
        )
        return httpx.Response(
            200,
            json=[
                dict(session_id="s", content_md=text)
                for text in [
                    "- 3 | nda-20 | Entailment | P1",
                    "- 7 | nda-20 | NotMentioned | -",
                ]
            ],
        )

    with httpx.Client(transport=httpx.MockTransport(respond)) as client:
        session = FredSession(client, "", "", "https://pod")
        paths = session._editor_documents(outputs, "s")
    (folder / "answer.md").write_text("Review complete.\nFollow-up: 7")
    runner.save(
        source / "manifest.json", dict(cases=[case], matrix=[{}], profile="sol")
    )
    row = dict(
        case=case["id"],
        agent="deep",
        path=folder.name,
        artifacts=paths,
        status="completed",
        verdict="fail",
    )
    (source / "results.jsonl").write_text(json.dumps(row) + "\n")
    dest = tmp_path / "replay"
    assert regrade.replay(source, dest)["deep"] == {"pass": 1}
    metrics = json.loads((dest / "results.jsonl").read_text())["metrics"]
    assert (
        metrics["macro_f1"]
        == metrics["evidence_precision"]
        == metrics["evidence_recall"]
        == 1
    )


def test_partial_results_and_duplicates(portfolio, tmp_path):
    case, _ = portfolio["contractnli-2"]
    path = tmp_path / "editor-0.md"
    path.write_text("- 3 | nda-20 | Entailment | P0,P1\n")
    checks, m = contractnli.evaluate(case, Result("Follow-up: none", tmp_path))
    assert checks == dict(matrix=False, follow_up=False)
    assert m["coverage"] == m["accuracy"] == m["evidence_precision"] == 0.5
    assert m["evidence_recall"] == 1 and m["exact_rows"] == 0
    path.write_text(path.read_text() * 2 + "9 | nda-20 | NotMentioned | -\n3 | broken")
    checks, m = contractnli.evaluate(case, Result("Follow-up: 7", tmp_path))
    assert checks == dict(matrix=False, follow_up=True)
    assert m["duplicates"] == m["unexpected"] == m["malformed"] == 1
    assert m["coverage"] == 0


def test_bad_evidence_does_not_erase_decisions_or_hide_duplicates(portfolio, tmp_path):
    case, _ = portfolio["contractnli-2"]
    path = tmp_path / "editor-0.md"
    path.write_text("- 3 | nda-20 | Entailment | invalid\n")
    checks, m = contractnli.evaluate(case, Result("Follow-up: 7", tmp_path))
    assert not checks["matrix"] and m["decisions_correct"] == 1 and m["exact_rows"] == 0
    path.write_text(path.read_text() + "- 3 | nda-20 | Entailment | P1")
    _, m = contractnli.evaluate(case, Result("", tmp_path))
    assert m["duplicates"] == 1 and m["decisions_correct"] == 0


def test_cached_portfolios_round_trip(tmp_path):
    """Exercise all training and development annotations without a network dependency."""
    root = Path(__file__).parents[2] / "runs/data"
    if not (root / "contractnli/archive.zip").is_file():
        pytest.skip("Run the ContractNLI plan to cache the pinned archive")
    keys = ["contractnli-4", "contractnli-64", "contractnli-484-guided"]
    for case in contractnli.prepare(Config(root, tuple(keys))):
        assert len(case["prompt"]) <= 5000
        gold = case["metadata"]["annotations"]
        assert len(gold) == contractnli.size(case["id"])
        follow = []
        rows = []
        for doc, labels in gold.items():
            assert len(labels) == 17
            if labels["nda-20"]["choice"] == "NotMentioned":
                follow.append(doc)
            for key, a in labels.items():
                refs = ",".join(f"P{i}" for i in a["spans"]) or "-"
                rows.append(f"- {doc} | {key} | {a['choice']} | {refs}")
        (tmp_path / "editor-0.md").write_text("\n".join(rows))
        checks, m = contractnli.evaluate(
            case, Result("Follow-up: " + (",".join(follow) or "none"), tmp_path)
        )
        assert all(checks.values()) and m["exact_rows"] == 17 * len(gold)
