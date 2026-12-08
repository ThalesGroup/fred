import json

import httpx
import pytest

from managed.tracing import exporter, publish

MANIFEST = dict(
    profile="small",
    revision="rev",
    cases=[
        dict(id=k, prompt="PRIVATE", files={}, provenance={}) for k in ("one", "two")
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


def test_experiment_correlates_failed_session_and_scores_without_content(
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
        detail="PRIVATE",
        answer="PRIVATE",
    )

    def send(**changes):
        return publish(client, "campaign", MANIFEST, tmp_path, dict(row, **changes))

    first = send()
    assert first["trace_id"] in first["trace_url"]
    assert {s["name"]: s["value"] for s in scores} == dict(
        verdict="fail", passed=False, correct=False
    )
    assert all(s["trace_id"] == first["trace_id"] for s in scores)
    attrs = [s.attributes for s in spans.get_finished_spans()]
    assert attrs and all(a.get("session.id") == "fred-session" for a in attrs)
    assert any(a.get("langfuse.observation.level") == "ERROR" for a in attrs)
    assert "PRIVATE" not in repr(attrs)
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
        detail="PRIVATE",
    )
    with exporter(tmp_path) as send:
        assert not send(row)
        assert send(dict(row, case="two", verdict="pass", checks=dict(correct=True)))
    error, link = map(
        json.loads, (tmp_path / "langfuse.jsonl").read_text().splitlines()
    )
    assert error["http_status"] == 503
    assert ("v2/datasets", {"name": "fred-managed"}) in requests
    assert requests[-1][1]["observationId"] == requests[-2][1]["observationId"]
    assert requests[-1][1]["datasetItemId"] == "item"
    assert requests[-1][1]["traceId"] == link["trace_id"]
    assert [body["value"] for route, body in requests if route == "scores"] == [
        "execution_error",
        "pass",
        1,
        1,
    ]
    assert "PRIVATE" not in repr(requests)
    first, second = spans.get_finished_spans()
    assert first.attributes["session.id"] == "session"
    assert "timeout" in first.attributes["langfuse.observation.output"]
    assert format(second.context.trace_id, "032x") == link["trace_id"]
