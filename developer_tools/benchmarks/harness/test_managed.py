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


def test_platform_template_is_explicit_and_never_replaces_an_existing_library():
    from managed.template import install, SAMPLE
    from managed.download import digest

    current = {"active": None, "candidate": None}

    def handle(request):
        if request.method == "GET":
            return httpx.Response(200, json=current)
        assert request.method == "PUT"
        assert digest(SAMPLE).encode() in request.content
        assert SAMPLE.read_bytes() in request.content
        current["candidate"] = {"state": "pending"}
        return httpx.Response(200, json=current)

    with httpx.Client(transport=httpx.MockTransport(handle)) as client:
        assert install(client)["candidate"]["state"] == "pending"
        with pytest.raises(ValueError):
            install(client)
        current.update(active={"state": "succeeded"}, candidate=None)
        with pytest.raises(ValueError):
            install(client)


def test_rate_limit_is_visible_separately_from_task_failure():
    from managed.session import summarize

    result, _ = summarize(
        iter([dict(kind="execution_error", trace_failure_category="http_429")]),
        "team",
        "agent",
        "session",
    )
    assert result["status"] == "execution_error"
    assert result["failure_category"] == "http_429"


def test_first_pause_retains_usage_across_multiple_cards():
    from managed.session import summarize

    events = [
        dict(kind="awaiting_human", model_name="m", token_usage={"input_tokens": 8}),
        dict(kind="awaiting_human"),
    ]
    result, _ = summarize(iter(events), "team", "agent", "session")
    assert result["usage"] == {"input_tokens": 8}


def test_compare_rejects_duplicate_attempts(tmp_path):
    import json
    from managed.compare import compare

    item = dict(case="one", agent="react", pack="all", repeat=1)
    (tmp_path / "manifest.json").write_text(json.dumps(dict(matrix=[item, item])))
    (tmp_path / "results.jsonl").write_text("")
    with pytest.raises(ValueError, match="Duplicate"):
        compare([tmp_path])


def test_offline_regrade_preserves_original_and_failures(tmp_path):
    import json
    from managed.regrade import replay

    source = tmp_path / "original"
    attempt = source / "attempt"
    (attempt / "outputs").mkdir(parents=True)
    (attempt / "answer.md").write_text("Final answer: +688 million dollars")
    case = dict(
        id="income",
        source="managed.public_retrieval",
        provenance=dict(benchmark="FinQA"),
        metadata=dict(question="Change in millions?", references=["688"]),
    )
    (source / "manifest.json").write_text(
        json.dumps(dict(cases=[case], matrix=[{}, {}], profile="test"))
    )
    rows = [
        dict(
            agent="react",
            path="attempt",
            case="income",
            artifacts=[],
            status="completed",
            verdict="fail",
        ),
        dict(agent="deep", path="missing", case="income", verdict="execution_error"),
    ]
    original = "".join(json.dumps(r) + "\n" for r in rows)
    (source / "results.jsonl").write_text(original)
    dest = tmp_path / "replay"
    assert replay(source, dest) == {
        "react": {"pass": 1},
        "deep": {"execution_error": 1},
    }
    assert (source / "results.jsonl").read_text() == original
    assert (dest / "attempt" / "answer.md").read_text() == (
        attempt / "answer.md"
    ).read_text()


def test_replay_rejects_unknown_batch_rules(tmp_path):
    import json
    from managed.regrade import replay

    case = dict(id="batch", source="managed.batch", provenance={"version": -1})
    (tmp_path / "manifest.json").write_text(json.dumps(dict(cases=[case])))
    with pytest.raises(ValueError, match="fixture version"):
        replay(tmp_path, tmp_path / "new")


def test_guided_probe_changes_only_the_request_and_identity(tmp_path, monkeypatch):
    from managed import __main__ as runner

    monkeypatch.setattr(runner, "DATA", tmp_path)
    selected = runner.cases(["batch-80-guided"])
    original, module = selected["batch-80"]
    guided, grader = selected["batch-80-guided"]
    assert grader is module and guided["files"] == original["files"]
    assert guided["prompt"].startswith(original["prompt"])
    assert "subagents" in guided["prompt"] and "subagents" not in original["prompt"]
    assert "batch-80-guided" not in runner.cases(["batch-80"])
