import httpx
import pytest
from managed.__main__ import pack_for, verdict
from managed.access import instance, verify_corpus


def test_simple_packs_and_focused_subset():
    both = instance("deep", "all")
    assert both["capability_ids"] == instance("react", "all")["capability_ids"]
    assert set(both["capability_ids"]) == {
        "document_access",
        "document_extract",
        "document_verbatim",
        "document_similarity",
        "document_summarize",
        "mcp-knowledge-flow-mcp-tabular",
        "spreadsheet",
        "ppt_builder",
        "word_template",
    }
    assert both["capability_config_values"]["document_access"] == dict(
        attachments=True, team_documents=True
    )
    assert pack_for(dict(source="managed.public_retrieval"), "focused") == "read"
    assert (
        pack_for(dict(source="managed.batch", metadata={}), "focused") == "spreadsheet"
    )
    assert (
        pack_for(
            dict(source="managed.public_office", metadata=dict(suffix=".pptx")),
            "focused",
        )
        == "ppt_builder"
    )


def test_pending_and_errors_never_pass():
    assert verdict("completed", {"check": True}) == "pass"
    assert verdict("completed", {"check": None}) == "review"
    assert verdict("completed", {"check": False, "other": None}) == "fail"
    for status in ("awaiting_human", "execution_error", "collection_error"):
        assert verdict(status, {"check": True}) == status


def test_reject_unrelated_or_changed_team_documents():
    tags = [{"id": "lib"}]
    doc = dict(
        identity=dict(document_name="paper"),
        file=dict(sha256="hash"),
        processing=dict(stages=dict(vector="done")),
    )

    def handle(request):
        return httpx.Response(
            200,
            json=tags
            if request.url.path.endswith("/tags")
            else dict(total=1, documents=[doc]),
        )

    record = dict(team="team", ids=["lib"], files={"paper": "hash"})
    with httpx.Client(transport=httpx.MockTransport(handle)) as client:
        assert verify_corpus(client, "team", record) == [doc["identity"]]
        with pytest.raises(ValueError):
            verify_corpus(client, "team", None)
        doc["file"]["sha256"] = "changed"
        with pytest.raises(ValueError):
            verify_corpus(client, "team", record)
        tags.append({"id": "other"})
        with pytest.raises(ValueError, match="isolated"):
            verify_corpus(client, "team", record)


def test_compare_keeps_missing_attempts_and_rejects_changed_inputs(tmp_path):
    import json
    from managed.compare import compare

    plan = dict(case="one", agent="deep", pack="all", repeat=1)
    case = dict(id="one", prompt="question", files={"input": "hash"}, provenance={})
    manifest = dict(
        profile="model",
        revision="rev",
        cases=[case],
        matrix=[plan, dict(plan, repeat=2)],
    )
    (tmp_path / "manifest.json").write_text(json.dumps(manifest))
    (tmp_path / "results.jsonl").write_text(
        json.dumps(dict(plan, verdict="review", delegations=2))
    )
    result = compare([tmp_path])
    assert result["runs"][0]["agents"]["deep"]["observed_task_calls"] == 2
    assert [r["verdict"] for r in next(iter(result["cases"]["one"].values()))] == [
        "review",
        "missing",
    ]
    other = tmp_path / "other"
    other.mkdir()
    case["prompt"] = "different"
    (other / "manifest.json").write_text(json.dumps(manifest))
    (other / "results.jsonl").write_text("")
    with pytest.raises(ValueError, match="Different task"):
        compare([tmp_path, other])
