# Copyright Thales 2026
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

"""
Tests for PrometheusKPIStore label cardinality and dimension handling.

Ref: docs/swift/platform/OBSERVABILITY-AND-AUDIT.md §3.1 — Prometheus/Grafana
     labels are an explicit allow-list (PROMETHEUS_ALLOWED_LABELS), not a
     deny-list: team_id and agent_instance_id are deliberately excluded
     (OBSERV-02's ReBAC-scoped presets already answer "usage by team/agent"),
     not just user_id/session_id/exchange_id.
"""

from __future__ import annotations

from uuid import uuid4

from fred_core.kpi.base_kpi_store import BaseKPIStore
from fred_core.kpi.kpi_reader_structures import KPIQuery, KPIQueryResult
from fred_core.kpi.kpi_writer_structures import KPIEvent, Metric, Trace
from fred_core.kpi.prometheus_kpi_store import (
    MS_BUCKETS,
    SECONDS_BUCKETS,
    PrometheusKPIStore,
)


class _RecordingKPIStore(BaseKPIStore):
    """Capture delegated KPI events for offline Prometheus store tests."""

    def __init__(self) -> None:
        """Initialize the in-memory event list used by assertions."""
        self.events: list[KPIEvent] = []

    def ensure_ready(self) -> None:
        """Satisfy the KPI store contract without external infrastructure."""
        return None

    def index_event(self, event: KPIEvent) -> None:
        """Record one delegated event exactly as received."""
        self.events.append(event)

    def bulk_index(self, events: list[KPIEvent]) -> None:
        """Record a batch of delegated events exactly as received."""
        self.events.extend(events)

    def query(self, q: KPIQuery) -> KPIQueryResult:
        """Return an empty query result because assertions inspect captured events."""
        return KPIQueryResult(rows=[])


def test_prometheus_store_filters_unbounded_identity_labels_for_scrape() -> None:
    """
    Ensure Prometheus labels stay low-cardinality and RGPD-safe, without
    losing structured dims on the delegate (OpenSearch) store.

    Why this exists:
    - runtime tool and graph KPI events carry `session_id`, `user_id`,
      `exchange_id`, `team_id`, `agent_instance_id`, `trace_id`,
      `correlation_id`, and `checkpoint_id` — none of those must become
      Prometheus label series (see PROMETHEUS_ALLOWED_LABELS for why each
      one specifically is excluded).
    - `tool_name` and `template_agent_id` (the catalog blueprint, not a
      team's configured instance) are legitimate operational-health labels
      and must still pass through.

    How to use it:
    - run in the default offline `fred-core` test suite.

    Example:
    - `pytest fred_core/tests/test_prometheus_kpi_store.py -q`
    """
    delegate = _RecordingKPIStore()
    store = PrometheusKPIStore(delegate=delegate)
    metric_name = f"test.prometheus_identity_filter_{uuid4().hex}"
    event = KPIEvent(
        metric=Metric(name=metric_name, type="timer", value=12.0, unit="ms"),
        dims={
            "tool_name": "search",
            "template_agent_id": "customer-support-bot",
            "team_id": "fredlab",
            "agent_instance_id": "instance-1",
            "session_id": "session-1",
            "user_id": "alice",
            "exchange_id": "exchange-1",
            "trace_id": "trace-1",
            "correlation_id": "correlation-1",
            "checkpoint_id": "checkpoint-1",
        },
    )

    store.index_event(event)

    resolved_name = store._resolve_metric_name(metric_name)
    label_names = store._label_names[(resolved_name, "timer")]
    assert "tool_name" in label_names
    assert "template_agent_id" in label_names
    assert "team_id" not in label_names
    assert "agent_instance_id" not in label_names
    assert "session_id" not in label_names
    assert "user_id" not in label_names
    assert "exchange_id" not in label_names
    assert "trace_id" not in label_names
    assert "correlation_id" not in label_names
    assert "checkpoint_id" not in label_names
    # The delegate (OpenSearch, backing OBSERV-02's ReBAC-scoped analytics)
    # still receives every dim, full fidelity — filtering is Prometheus-only.
    assert delegate.events == [event]
    assert delegate.events[0].dims["team_id"] == "fredlab"
    assert delegate.events[0].dims["session_id"] == "session-1"
    assert delegate.events[0].dims["user_id"] == "alice"
    assert delegate.events[0].dims["exchange_id"] == "exchange-1"


def test_prometheus_store_filters_generic_phase_and_operation_dims() -> None:
    """
    The generic `phase` (app.phase_latency_ms — Graph, checkpoint SQL, KF) and
    `operation` (e.g. llm.call_latency_ms) dims stay excluded: their value sets
    are wide and shared across unrelated call sites. TURN-01's three pre-LLM
    stages use the dedicated, closed-set `runtime_stage` label instead —
    `phase`/`operation` themselves are never promoted.
    """
    delegate = _RecordingKPIStore()
    store = PrometheusKPIStore(delegate=delegate)
    metric_name = f"test.generic_dim_filter_{uuid4().hex}"
    event = KPIEvent(
        metric=Metric(name=metric_name, type="timer", value=3.0, unit="ms"),
        dims={"phase": "planning", "operation": "check", "status": "ok"},
    )

    store.index_event(event)

    resolved_name = store._resolve_metric_name(metric_name)
    label_names = store._label_names[(resolved_name, "timer")]
    assert "phase" not in label_names
    assert "operation" not in label_names
    assert "status" in label_names


def test_prometheus_store_promotes_runtime_stage() -> None:
    """Pre-LLM stages remain a closed-set label after OpenFGA removal."""
    delegate = _RecordingKPIStore()
    store = PrometheusKPIStore(delegate=delegate)
    metric_name = f"test.runtime_stage_promotion_{uuid4().hex}"
    event = KPIEvent(
        metric=Metric(name=metric_name, type="timer", value=3.0, unit="ms"),
        dims={
            "runtime_stage": "pod_authz",
            "status": "ok",
            "service": "fred-runtime",
        },
    )

    store.index_event(event)

    resolved_name = store._resolve_metric_name(metric_name)
    label_names = store._label_names[(resolved_name, "timer")]
    assert "runtime_stage" in label_names
    assert "status" in label_names
    assert "service" in label_names


def test_prometheus_store_promotes_persist_store_and_op() -> None:
    store = PrometheusKPIStore(delegate=_RecordingKPIStore())
    metric_name = f"test.persist_labels_{uuid4().hex}_ms"
    store.index_event(
        KPIEvent(
            metric=Metric(name=metric_name, type="timer", value=3.0, unit="ms"),
            dims={"store": "checkpoint", "op": "owner", "session_id": "private"},
        )
    )

    resolved_name = store._resolve_metric_name(metric_name)
    assert store._label_names[(resolved_name, "timer")] == ("op", "store")


def test_prometheus_store_chooses_buckets_from_the_emitted_unit() -> None:
    """agent.turn_completed is in ms although its name has no `_ms` suffix."""
    store = PrometheusKPIStore(delegate=_RecordingKPIStore())
    names = {unit: f"test.bucket_unit_{unit}_{uuid4().hex}" for unit in ("ms", "s")}
    for unit, name in names.items():
        store.index_event(
            KPIEvent(
                metric=Metric(name=name, type="timer", value=1.0, unit=unit),
                dims={"status": "ok"},
            )
        )

    def bounds(name: str) -> list[float]:
        metric = store._metrics[(store._resolve_metric_name(name), "timer")]
        return [
            float(s.labels["le"])
            for s in next(iter(metric.collect())).samples
            if s.name.endswith("_bucket")
        ]

    assert bounds(names["ms"]) == [*MS_BUCKETS, float("inf")]
    assert bounds(names["s"]) == [*SECONDS_BUCKETS, float("inf")]


def test_prometheus_store_promotes_pdf_stage_as_a_distinct_label_from_runtime_stage() -> (
    None
):
    """
    `pdf_stage` (knowledge_flow.pdf.image_loop_latency_ms /
    image_description_latency_ms) is a separate closed-set dim from
    `runtime_stage` on purpose — see PROMETHEUS_ALLOWED_LABELS — so a Grafana
    `runtime_stage` query never mixes TURN-01's auth stages with Knowledge
    Flow's PDF pipeline stages, even though both dims exist on the same
    Prometheus label allow-list.
    """
    delegate = _RecordingKPIStore()
    store = PrometheusKPIStore(delegate=delegate)
    metric_name = f"test.pdf_stage_promotion_{uuid4().hex}"
    event = KPIEvent(
        metric=Metric(name=metric_name, type="timer", value=3.0, unit="ms"),
        dims={"pdf_stage": "image_loop", "file_type": "pdf"},
    )

    store.index_event(event)

    resolved_name = store._resolve_metric_name(metric_name)
    label_names = store._label_names[(resolved_name, "timer")]
    assert "pdf_stage" in label_names
    assert "runtime_stage" not in label_names


def test_prometheus_store_gives_each_runtime_stage_value_a_distinct_series() -> None:
    delegate = _RecordingKPIStore()
    store = PrometheusKPIStore(delegate=delegate)
    metric_name = f"test.runtime_stage_series_{uuid4().hex}"

    for stage in ("pod_authz", "runtime_binding", "runtime_binding_internal"):
        store.index_event(
            KPIEvent(
                metric=Metric(name=metric_name, type="timer", value=1.0, unit="ms"),
                dims={"runtime_stage": stage},
            )
        )

    resolved_name = store._resolve_metric_name(metric_name)
    metric = store._metrics[(resolved_name, "timer")]
    samples = {
        s.labels["runtime_stage"]
        for s in next(iter(metric.collect())).samples
        if "runtime_stage" in s.labels
    }
    assert samples == {"pod_authz", "runtime_binding", "runtime_binding_internal"}


def test_prometheus_store_label_schema_is_stable_regardless_of_arrival_order() -> None:
    """
    Prometheus requires a fixed label set per metric name/type. Emitting the
    three runtime_stage values in any order
    must resolve to the same label schema — not a schema that depends on
    which dims the first event happened to carry.
    """
    delegate = _RecordingKPIStore()
    store = PrometheusKPIStore(delegate=delegate)
    metric_name = f"test.label_schema_order_{uuid4().hex}"

    order_a = ["runtime_binding_internal", "pod_authz", "runtime_binding"]
    for stage in order_a:
        store.index_event(
            KPIEvent(
                metric=Metric(name=metric_name, type="timer", value=1.0, unit="ms"),
                dims={"runtime_stage": stage},
            )
        )
    resolved_name = store._resolve_metric_name(metric_name)
    label_names_a = store._label_names[(resolved_name, "timer")]

    # A second, freshly-ordered store must resolve to the identical schema.
    delegate_b = _RecordingKPIStore()
    store_b = PrometheusKPIStore(delegate=delegate_b)
    for stage in reversed(order_a):
        store_b.index_event(
            KPIEvent(
                metric=Metric(name=metric_name, type="timer", value=1.0, unit="ms"),
                dims={"runtime_stage": stage},
            )
        )
    resolved_name_b = store_b._resolve_metric_name(metric_name)
    label_names_b = store_b._label_names[(resolved_name_b, "timer")]

    assert label_names_a == label_names_b


def test_prometheus_store_trace_id_never_becomes_a_label_even_when_set() -> None:
    """
    Item B: trace.trace_id must survive to the OpenSearch delegate (for
    joining runtime_binding/runtime_binding_internal across the pod/
    control-plane boundary) but never leak into Prometheus labels — trace is a
    structurally separate field from dims, never read by the label filter.
    """
    delegate = _RecordingKPIStore()
    store = PrometheusKPIStore(delegate=delegate)
    metric_name = f"test.trace_id_isolation_{uuid4().hex}"
    event = KPIEvent(
        metric=Metric(name=metric_name, type="timer", value=1.0, unit="ms"),
        dims={"runtime_stage": "runtime_binding"},
        trace=Trace(trace_id="corr-shared-123"),
    )

    store.index_event(event)

    assert delegate.events[0].trace is not None
    assert delegate.events[0].trace.trace_id == "corr-shared-123"
    resolved_name = store._resolve_metric_name(metric_name)
    label_names = store._label_names[(resolved_name, "timer")]
    assert "trace_id" not in label_names
    assert "trace" not in label_names


def test_prometheus_store_never_promotes_any_identity_label() -> None:
    """
    Item D: explicit, exhaustive privacy test — none of these identifiers may
    ever become a Prometheus label, even alongside the newly-promoted
    runtime_stage dimension.
    """
    forbidden = {
        "trace_id",
        "correlation_id",
        "request_id",
        "user_id",
        "session_id",
        "team_id",
        "agent_id",
        "agent_instance_id",
        "checkpoint_id",
    }
    delegate = _RecordingKPIStore()
    store = PrometheusKPIStore(delegate=delegate)
    metric_name = f"test.identity_privacy_{uuid4().hex}"
    dims: dict[str, str | None] = {name: f"value-{name}" for name in forbidden}
    dims["runtime_stage"] = "pod_authz"
    event = KPIEvent(
        metric=Metric(name=metric_name, type="timer", value=1.0, unit="ms"),
        dims=dims,
    )

    store.index_event(event)

    resolved_name = store._resolve_metric_name(metric_name)
    label_names = set(store._label_names[(resolved_name, "timer")])
    assert label_names.isdisjoint(forbidden)
    assert "runtime_stage" in label_names


def test_llm_diagnostics_export_fixed_labels_and_long_buckets(monkeypatch):
    from prometheus_client import CollectorRegistry, generate_latest

    from fred_core.kpi import prometheus_kpi_store as module

    registry = CollectorRegistry()
    monkeypatch.setattr(module, "REGISTRY", registry)
    store = PrometheusKPIStore()
    for status, error in [("ok", "none"), ("error", "provider_http_error")]:
        dims: dict[str, str | None] = {
            "model_name": "synthetic-model",
            "llm_role": "child",
            "status": status,
            "error_code": error,
            "llm_call_id": "private-call",
            "x_request_id": "private-upstream",
            "parent_run_id": "private-parent",
        }
        store.index_event(
            KPIEvent(
                metric=Metric(name="llm.calls_total", type="counter", value=1),
                dims={
                    **dims,
                    **(
                        {
                            "model_capability_id": "model.openai__synthetic",
                            "model_route": "Medium",
                            "http_status": "502",
                            "failure_reason": "http_5xx",
                        }
                        if status == "error"
                        else {}
                    ),
                },
            )
        )
        store.index_event(
            KPIEvent(
                metric=Metric(
                    name="llm.first_chunk_ms", type="timer", value=180000, unit="ms"
                ),
                dims=dims,
            )
        )
    text = generate_latest(registry).decode()
    assert (
        'llm_calls_total{error_code="provider_http_error",failure_reason="http_5xx",'
        'http_status="502",llm_role="child",model_capability_id="model.openai__synthetic",'
        'model_name="synthetic-model",model_route="Medium",status="error"} 1.0' in text
    )
    assert 'failure_reason="",http_status="",llm_role="child"' in text
    assert 'le="300000.0"' in text
    assert "private-" not in text
    assert "llm_first_chunk_ms_sum" in text


def test_vectorization_quantities_do_not_claim_millisecond_units(monkeypatch):
    from prometheus_client import CollectorRegistry, generate_latest

    from fred_core.kpi import prometheus_kpi_store as module
    from fred_core.kpi.kpi_writer_structures import Quantities

    registry = CollectorRegistry()
    monkeypatch.setattr(module, "REGISTRY", registry)
    store = PrometheusKPIStore()
    store.index_event(
        KPIEvent(
            metric=Metric(
                name="vectorization.duration_ms", type="timer", value=12, unit="ms"
            ),
            quantities=Quantities(bytes_in=42, chunks=2, vectors=2),
            dims={"file_type": "pptx"},
        )
    )
    text = generate_latest(registry).decode()
    labels = {"file_type": "pptx"}
    assert registry.get_sample_value("vectorization_duration_ms_count", labels) == 1
    assert (
        registry.get_sample_value("vectorization_quantity_bytes_in_total", labels) == 42
    )
    assert registry.get_sample_value("vectorization_quantity_chunks_total", labels) == 2
    assert (
        registry.get_sample_value("vectorization_quantity_vectors_total", labels) == 2
    )
    assert "duration_ms_quantity" not in text
