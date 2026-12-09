import json

import httpx
import pytest
from runner.tracing import exporter, publish

MANIFEST = dict(
    profile="small",
    revision="rev",
    cases=[
        dict(
            id=k,
            prompt="actual question",
            files={},
            provenance={},
            metadata={"references": ["expected answer"]},
        )
        for k in ("one", "two")
    ],
)


@pytest.fixture
def tracing_client(monkeypatch, request):
    monkeypatch.delenv("LANGFUSE_TRACING_ENABLED", raising=False)
    monkeypatch.delenv("LANGFUSE_SAMPLE_RATE", raising=False)
    from langfuse import Langfuse
    from opentelemetry.sdk.trace import TracerProvider
    from opentelemetry.sdk.trace.export.in_memory_span_exporter import (
        InMemorySpanExporter,
    )

    spans = InMemorySpanExporter()
    client = Langfuse(
        public_key="pk-test-" + request.node.name,
        secret_key="test",
        base_url="http://localhost:1",
        tracer_provider=TracerProvider(),
        span_exporter=spans,
    )
    monkeypatch.setattr(client, "_get_project_id", lambda: "project")
    return client, spans


def test_experiment_correlates_failed_session_and_scores_with_evidence(
    tmp_path, monkeypatch, tracing_client
):
    client, spans = tracing_client
    scores = []
    monkeypatch.setattr(client, "create_score", lambda **kw: scores.append(kw))
    (tmp_path / "session.json").write_text(json.dumps(dict(session_id="fred-session")))
    row = dict(
        path=".",
        case="one",
        agent="deep",
        repeat=1,
        pack="all",
        verdict="fail",
        checks=dict(correct=False, manual=None),
        detail="grade failed",
    )

    def send(**changes):
        return publish(client, "campaign", MANIFEST, tmp_path, dict(row, **changes))

    (tmp_path / "answer.md").write_text("actual answer")
    (tmp_path / "events.jsonl").write_text(
        "\n".join(
            map(
                json.dumps,
                [
                    dict(
                        kind="tool_call",
                        call_id="a",
                        tool_name="search",
                        arguments={"query": "needle"},
                    ),
                    dict(
                        kind="tool_result",
                        call_id="a",
                        content="missing document",
                        is_error=True,
                    ),
                    dict(kind="execution_error", message="lookup failed"),
                ],
            )
        )
    )
    first = send()
    assert first["trace_id"] in first["trace_url"]
    assert {s["name"]: s["value"] for s in scores} == dict(
        verdict="fail", passed=False, correct=False
    )
    assert all(s["trace_id"] == first["trace_id"] for s in scores)
    attrs = [s.attributes for s in spans.get_finished_spans()]
    assert attrs and all(a.get("session.id") == "fred-session" for a in attrs)
    assert any(a.get("langfuse.observation.level") == "ERROR" for a in attrs)
    for text in (
        "actual question",
        "expected answer",
        "actual answer",
        "needle",
        "missing document",
        "lookup failed",
    ):
        assert text in repr(attrs)
    scores.clear()
    second = send(case="two", verdict="review", checks=dict(manual=None))
    assert [s["name"] for s in scores] == ["verdict"]
    assert second["experiment_url"] == first["experiment_url"]
    assert second["trace_id"] != first["trace_id"]
    assert send(repeat=2)["experiment_url"] != first["experiment_url"]


def test_requires_explicit_destination(tmp_path, monkeypatch):
    for key in ("LANGFUSE_BASE_URL", "LANGFUSE_HOST"):
        monkeypatch.delenv(key, raising=False)
    with pytest.raises(ValueError, match="LANGFUSE_BASE_URL"), exporter(tmp_path):
        pytest.fail("unexpected export")


def test_self_hosted_export_links_scores_and_reports_partial_failure(
    tmp_path, monkeypatch, tracing_client
):
    import langfuse

    client, spans = tracing_client
    monkeypatch.setattr(langfuse, "Langfuse", lambda **kw: client)
    monkeypatch.setenv("LANGFUSE_BASE_URL", "http://localhost:1")
    monkeypatch.setenv("LANGFUSE_PUBLIC_KEY", "pk-test-legacy")
    monkeypatch.setenv("LANGFUSE_SECRET_KEY", "test")
    monkeypatch.delenv("LANGFUSE_TRACING_ENABLED", raising=False)
    requests = []

    def handle(request):
        route = request.url.path.removeprefix("/api/public/")
        requests.append((route, json.loads(request.content or b"{}")))
        if route.startswith("traces/"):
            observation = next(
                body["observationId"]
                for route, body in reversed(requests)
                if route == "dataset-run-items"
            )
            return httpx.Response(
                200,
                json=dict(
                    observations=[dict(id=observation, output="result")],
                    scores=[body for route, body in requests if route == "scores"],
                ),
            )
        if route == "projects":
            return httpx.Response(200, json=dict(data=[dict(id="legacy")]))
        if route == "traces":
            return httpx.Response(
                200,
                json=dict(
                    meta={"totalPages": 1},
                    data=[
                        dict(
                            id="a" * 32,
                            sessionId="session",
                            name="fred-managed",
                            metadata={"fred_session_id": "session"},
                            tags=["fred-eval"],
                        )
                    ],
                ),
            )
        if route in ("experiments", "v2/datasets/fred-managed"):
            return httpx.Response(404)
        if route == "dataset-run-items" and sum(r == route for r, _ in requests) == 1:
            return httpx.Response(503)
        return httpx.Response(200, json=dict(id="item"))

    real = httpx.Client
    monkeypatch.setattr(
        httpx, "Client", lambda **kw: real(transport=httpx.MockTransport(handle), **kw)
    )
    (tmp_path / "manifest.json").write_text(json.dumps(MANIFEST))
    row = dict(
        path="attempt",
        case="one",
        agent="deep",
        repeat=1,
        pack="all",
        verdict="execution_error",
        checks={},
        failure_category="timeout",
        session_id="session",
        detail="deadline exceeded",
    )
    with exporter(tmp_path) as send:
        assert not send(row)
        assert send(dict(row, case="two", verdict="pass", checks=dict(correct=True)))
    error, link = map(
        json.loads, (tmp_path / "langfuse.jsonl").read_text().splitlines()
    )
    assert error["http_status"] == 503
    assert link["trace_id"] == "a" * 32
    assert "/project/legacy/traces/" in link["trace_url"]
    assert ("v2/datasets", {"name": "fred-managed"}) in requests
    assert link["verified"]
    requests.pop()  # Trace readback follows the dataset link.
    assert requests[-1][1]["observationId"] == requests[-2][1]["observationId"]
    assert requests[-1][1]["datasetItemId"] == "item"
    assert requests[-1][1]["traceId"] == link["trace_id"]
    assert [body["value"] for route, body in requests if route == "scores"] == [
        "execution_error",
        "pass",
        1,
        1,
    ]
    item = next(body for route, body in requests if route == "dataset-items")
    assert item["input"]["prompt"] == "actual question"
    assert item["expectedOutput"] == {"references": ["expected answer"]}
    first, second = spans.get_finished_spans()
    assert first.attributes["session.id"] == "session"
    assert "timeout" in first.attributes["langfuse.observation.output"]
    assert format(second.context.trace_id, "032x") == link["trace_id"]


def test_grade_joins_real_runtime_model_and_tool_spans(
    tmp_path, monkeypatch, tracing_client
):
    from fred_runtime.integrations.v2_runtime.adapters import LangfuseTracerAdapter
    from fred_sdk.contracts.context import PortableContext, PortableEnvironment
    from fred_sdk.contracts.execution import RuntimeExecuteRequest
    from runner.download import digest

    client, spans = tracing_client
    monkeypatch.setattr(client, "create_score", lambda **kw: None)
    request = dict(
        agent_instance_id="instance",
        session_id="session",
        input="question",
        runtime_context=dict(team_id="team", trace_id="session"),
    )
    (tmp_path / "request.json").write_text(json.dumps(request))
    ctx = RuntimeExecuteRequest.model_validate(request).to_legacy_context()
    context = PortableContext(
        request_id="request",
        correlation_id="correlation",
        actor="eval",
        tenant="local",
        environment=PortableEnvironment.DEV,
        session_id=ctx["session_id"],
        trace_id=ctx["trace_id"],
        baggage={"exchange_id": "exchange"},
    )
    tracer = LangfuseTracerAdapter(client, capture_content=True)
    root = tracer.start_span("agent.stream", context=context)
    for name in ("v2.react.model", "tool.invoke"):
        child = tracer.start_span(name, context=context, parent=root)
        child.set_io(input="runtime input", output="runtime output")
        child.end()
    root.end()
    doc = tmp_path / "policy.txt"
    doc.write_text("source document text")
    case = dict(MANIFEST["cases"][0], inputs=[str(doc)], files={doc.name: digest(doc)})
    (tmp_path / "error.txt").write_text("collection traceback")
    row = dict(
        path=".",
        case="one",
        agent="react",
        repeat=1,
        pack="all",
        verdict="error",
        checks={},
        session_id="session",
    )
    link = publish(client, "campaign", dict(MANIFEST, cases=[case]), tmp_path, row)
    recorded = {s.name: s for s in spans.get_finished_spans()}
    assert {format(s.context.trace_id, "032x") for s in recorded.values()} == {
        link["trace_id"]
    }
    for name in ("v2.react.model", "tool.invoke"):
        assert (
            "runtime output" in recorded[name].attributes["langfuse.observation.output"]
        )
    assert (
        "source document text"
        in recorded["input document: policy.txt"].attributes[
            "langfuse.observation.output"
        ]
    )
    assert (
        "collection traceback"
        in recorded["fred-managed"].attributes["langfuse.observation.output"]
    )


def test_changed_reference_is_not_published_as_ground_truth(tmp_path):
    from runner.download import digest
    from runner.trace_evidence import expected_output

    rubric = tmp_path / "rubric.txt"
    rubric.write_text("original grading guide")
    case = dict(
        id="case",
        source="gdpval",
        metadata=dict(rubric=str(rubric)),
        provenance=dict(rubric_sha256=digest(rubric)),
    )
    assert expected_output(case) == {"rubric": "original grading guide"}
    rubric.write_text("different grading guide")
    assert "reference_error" in expected_output(case)


def test_remote_summary_users_must_enable_content_before_upload(tmp_path, monkeypatch):
    monkeypatch.setenv("LANGFUSE_BASE_URL", "https://example.org")
    monkeypatch.setenv("LANGFUSE_PUBLIC_KEY", "test")
    monkeypatch.setenv("LANGFUSE_SECRET_KEY", "test")
    monkeypatch.delenv("LANGFUSE_CAPTURE_CONTENT", raising=False)
    with pytest.raises(ValueError, match="full eval content"), exporter(tmp_path):
        pytest.fail("unexpected export")


def test_local_profile_defaults_on_without_inheriting_other_destinations(
    tmp_path, monkeypatch
):
    from runner.access import pod_url
    from runner.tracing import settings_for_run

    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("LANGFUSE_BASE_URL", "https://example.org")
    assert settings_for_run(None) is None
    assert settings_for_run(True)["LANGFUSE_BASE_URL"] == "https://example.org"
    profile = tmp_path / ".config/fred/langfuse-eval.env"
    profile.parent.mkdir(parents=True)
    profile.write_text(
        "export LANGFUSE_HOST=http://localhost:3001\nexport FRED_EVAL_POD_PORT=18000\n"
    )
    settings = settings_for_run(None)
    assert "LANGFUSE_BASE_URL" not in settings
    assert pod_url(settings).startswith("http://localhost:18000/")
    assert settings_for_run(False) is None
    profile.write_text("LANGFUSE_HOST=https://example.org\n")
    with pytest.raises(ValueError, match="loopback"):
        settings_for_run(None)


def test_verification_retries_and_flags_missing_runtime_content(monkeypatch):
    from runner.tracing import verify_delivery

    monkeypatch.setattr("runner.tracing.sleep", lambda delay: None)
    trace = dict(
        observations=[dict(id="grade", output="result")],
        scores=[
            dict(name=name, observationId="grade") for name in ("verdict", "passed")
        ],
    )
    row = dict(
        verdict="pass",
        checks={},
        tool_calls=[{}],
        turn_status="completed",
        status="collection_error",
    )
    link = dict(trace_id="trace", observation_id="grade")
    with httpx.Client(
        base_url="http://localhost",
        transport=httpx.MockTransport(lambda req: httpx.Response(200, json=trace)),
    ) as api:
        verify_delivery(api, link, row, live=True)
        assert not link["verified"] and "model" in link["warning"]
        trace["observations"].append(
            dict(id="model", type="GENERATION", input="question", output="answer")
        )
        verify_delivery(api, link, row, live=True)
        assert not link["verified"] and "tool" in link["warning"]
        trace["observations"].append(dict(id="tool", type="TOOL"))
        verify_delivery(api, link, row, live=True)
        assert link["verified"]
