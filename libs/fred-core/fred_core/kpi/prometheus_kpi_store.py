# Copyright Thales 2025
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

from __future__ import annotations

import logging
import threading
from typing import Dict, Optional, Tuple, cast

from prometheus_client import REGISTRY, Counter, Gauge, Histogram

from fred_core.kpi.base_kpi_store import BaseKPIStore
from fred_core.kpi.kpi_reader_structures import KPIQuery, KPIQueryResult
from fred_core.kpi.kpi_writer_structures import KPIEvent

logger = logging.getLogger(__name__)

# Explicit allow-list, not a deny-list: Prometheus/Grafana serves platform
# operators, not team- or user-scoped product analytics (that's OBSERV-02's
# job, ReBAC-scoped, backed by OpenSearch — see
# docs/swift/platform/OBSERVABILITY-AND-AUDIT.md §3.1). A deny-list only
# protects against the specific fields someone remembered to list; any new
# per-call or per-user dim added to a KPI event later would silently leak
# into a scraped, platform-wide-visible label unless it's caught here too.
# An allow-list fails safe: a new dim needs a deliberate decision to appear
# as a label at all.
#
# Deliberately excluded, and why:
# - user_id, session_id, exchange_id: direct/pseudonymous identity.
# - team_id, agent_instance_id, agent_instance_name, agent_id: "usage by
#   team/agent instance" is a product-analytics question already answered,
#   correctly scoped, by OBSERV-02's presets — duplicating it here would
#   mean a second, unsynchronized access-control model for the same fact.
# - trace_id, correlation_id, checkpoint_id, doc_uid, scope_id: unique per
#   call/resource, no aggregate value as a label, and a pivot vector from a
#   wide-audience dashboard back into raw logs.
# - phase, operation: generic dims shared by many unrelated call sites (Graph,
#   checkpoint SQL, Knowledge Flow, LLM calls) with a wide, still-growing
#   value set — promoting either would surface far more than intended.
#   `runtime_stage` is the closed-set dimension for turn stages outside model
#   calls (see RuntimeStage).
# - store and op are emitted only by record_persist_metrics, typed as the
#   closed PersistStore/PersistOp sets (2 stores, 7 operations).
#   `pdf_stage` is the same pattern for the PDF image OCR/VLM loop (two closed
#   values, "image_loop"/"image_description" — see pdf_markdown_processor.py's
#   `_pdf_kpi_timer` call sites) — deliberately a distinct label from
#   `runtime_stage` so a Grafana `runtime_stage` variable/query never mixes
#   TURN-01's auth stages with Knowledge Flow's PDF pipeline stages.
# - conversation_fs_namespace identifies the runtime-owned storage area whose
#   quota was exceeded ("scratchpad" or ".deep"); conversation_fs_resource
#   identifies the exceeded quota ("bytes" or "files"). Both are closed sets.
PROMETHEUS_ALLOWED_LABELS = frozenset(
    {
        "tool_name",
        "status",
        "error_code",
        "exception_type",
        "http_status",
        "template_agent_id",
        "model",
        "model_name",
        "llm_role",
        "finish_reason",
        "runtime_id",
        "source_runtime_id",
        "service",
        "env",
        "cluster",
        "route",
        "method",
        "actor_type",
        "file_type",
        "agent_step",
        "runtime_stage",
        "store",
        "op",
        "pdf_stage",
        "conversation_fs_namespace",
        "conversation_fs_resource",
    }
)

# Only these counters export the additional investigation labels. Allocate them
# even when a producer omits them, so the first event cannot freeze them out.
_INVESTIGATION_LABELS = {
    "agent.turn_error_total": frozenset({"failure_reason"}),
    "llm.calls_total": frozenset(
        {"failure_reason", "model_capability_id", "model_route", "http_status"}
    ),
}


def _sanitize_metric_name(name: str) -> str:
    safe = "".join(ch if ch.isalnum() or ch == "_" else "_" for ch in name)
    if not safe or safe[0].isdigit():
        safe = f"kpi_{safe}"
    return safe


def _sanitize_label_name(name: str) -> str:
    safe = "".join(ch if ch.isalnum() or ch == "_" else "_" for ch in name)
    if not safe or safe[0].isdigit():
        safe = f"dim_{safe}"
    return safe


def _prometheus_label_dims(event: KPIEvent) -> Dict[str, str]:
    """
    Return the bounded subset of KPI dims that may become Prometheus labels.

    Why this exists:
    - KPI events can carry per-user/per-team/per-turn identifiers for
      structured stores (OpenSearch), but Prometheus labels must stay both
      low-cardinality and free of anything RGPD-relevant — see
      PROMETHEUS_ALLOWED_LABELS above for the reasoning per field.

    How to use it:
    - call before resolving or emitting Prometheus labels; do not mutate the
      original event because delegates such as OpenSearch still need full dims.
    """
    investigation_labels = _INVESTIGATION_LABELS.get(
        event.metric.name if event.metric else "", frozenset()
    )
    return {
        k: str(v)
        for k, v in (event.dims or {}).items()
        if v is not None
        and (k in PROMETHEUS_ALLOWED_LABELS or k in investigation_labels)
    }


# Buckets for metrics in milliseconds (e.g. LLM latencies).
# Default Prometheus buckets (0.005 to 10.0) are optimized for seconds.
MS_BUCKETS = (
    5.0,
    10.0,
    25.0,
    50.0,
    100.0,
    250.0,
    500.0,
    1000.0,
    1500.0,
    2000.0,
    2500.0,
    5000.0,
    10000.0,
    30000.0,
    60000.0,
    120000.0,
)

# Buckets for metrics in seconds (e.g. HTTP latencies).
SECONDS_BUCKETS = (
    0.005,
    0.01,
    0.025,
    0.05,
    0.075,
    0.1,
    0.25,
    0.5,
    0.75,
    1.0,
    2.5,
    5.0,
    7.5,
    10.0,
    30.0,
    60.0,
)


class PrometheusKPIStore(BaseKPIStore):
    """
    Prometheus-backed KPI sink.

    - Converts KPI events into Prometheus counters/gauges/histograms.
    - Optionally delegates to a primary store for persistence/query.
    """

    def __init__(self, delegate: Optional[BaseKPIStore] = None):
        self._delegate = delegate
        self._metrics: Dict[Tuple[str, str], Counter | Gauge | Histogram] = {}
        self._label_maps: Dict[Tuple[str, str], Dict[str, str]] = {}
        self._label_names: Dict[Tuple[str, str], Tuple[str, ...]] = {}
        self._metric_name_map: Dict[str, str] = {}
        self._lock = threading.Lock()

    def _resolve_metric_name(self, raw_name: str) -> str:
        base_name = _sanitize_metric_name(raw_name)
        cached = self._metric_name_map.get(base_name)
        if cached is not None:
            return cached

        existing = getattr(REGISTRY, "_names_to_collectors", {})
        resolved = base_name
        if resolved in existing:
            candidate = f"kpi_{resolved}"
            while candidate in existing:
                candidate = f"kpi_{candidate}"
            logger.warning(
                "[KPI][prometheus] Metric name '%s' collides with existing collector; "
                "using '%s' instead.",
                base_name,
                candidate,
            )
            resolved = candidate
        self._metric_name_map[base_name] = resolved
        return resolved

    def ensure_ready(self) -> None:
        if self._delegate:
            self._delegate.ensure_ready()

    def _get_metric(
        self,
        name: str,
        metric_type: str,
        label_names: Tuple[str, ...],
        unit: Optional[str] = None,
    ) -> Counter | Gauge | Histogram:
        key = (name, metric_type)
        with self._lock:
            existing = self._metrics.get(key)
            if existing is not None:
                return existing
            if metric_type == "counter":
                metric = Counter(
                    name, "KPI counter", list(label_names), registry=REGISTRY
                )
            elif metric_type == "gauge":
                metric = Gauge(name, "KPI gauge", list(label_names), registry=REGISTRY)
            else:
                # The emitted unit, not the name: agent.turn_completed is in ms.
                buckets = {"ms": MS_BUCKETS, "s": SECONDS_BUCKETS}.get(
                    unit or "", Histogram.DEFAULT_BUCKETS
                )
                if name in {
                    "llm_first_chunk_ms",
                    "llm_max_chunk_gap_ms",
                    "llm_terminal_silence_ms",
                }:
                    buckets = (*MS_BUCKETS, 300000.0, 600000.0, 1800000.0)
                metric = Histogram(
                    name,
                    "KPI timer",
                    list(label_names),
                    registry=REGISTRY,
                    buckets=buckets,
                )
            self._metrics[key] = metric
            return metric

    def _emit_value(
        self,
        metric_name: str,
        metric_type: str,
        value: float,
        label_values: Dict[str, str],
        unit: Optional[str] = None,
    ):
        label_names = self._label_names[(metric_name, metric_type)]
        metric = self._get_metric(metric_name, metric_type, label_names, unit)
        if metric_type == "counter":
            if value < 0:
                logger.warning(
                    "[KPI][prometheus] Skipping negative counter: %s=%s",
                    metric_name,
                    value,
                )
                return
            cast(Counter, metric).labels(**label_values).inc(value)
        elif metric_type == "gauge":
            cast(Gauge, metric).labels(**label_values).set(value)
        else:
            cast(Histogram, metric).labels(**label_values).observe(value)

    def _resolve_labeling(
        self, metric_name: str, metric_type: str, event: KPIEvent
    ) -> Dict[str, str]:
        """
        Resolve stable Prometheus labels for a KPI event.

        Why this exists:
        - Prometheus collectors require a fixed label set per metric name/type,
          while Fred KPI events may carry richer structured dimensions.

        How to use it:
        - pass the sanitized metric name, metric type, and original KPI event;
          this method filters high-cardinality labels for Prometheus only.

        Example:
        - `_resolve_labeling("agent_tool_latency_ms", "timer", event)` returns
          label values without per-session or per-user identifiers.
        """
        key = (metric_name, metric_type)
        label_names = self._label_names.get(key)
        label_map = self._label_maps.get(key)
        dims = _prometheus_label_dims(event)
        if label_names is None or label_map is None:
            raw_keys = dims.keys() | _INVESTIGATION_LABELS.get(
                event.metric.name if event.metric else "", frozenset()
            )
            label_map = {}
            for raw_key in sorted(raw_keys):
                safe_key = _sanitize_label_name(raw_key)
                if safe_key not in label_map:
                    label_map[safe_key] = raw_key
            label_names = tuple(label_map.keys())
            self._label_maps[key] = label_map
            self._label_names[key] = label_names
        label_values: Dict[str, str] = {}
        for safe_key, raw_key in label_map.items():
            value = dims.get(raw_key)
            label_values[safe_key] = "" if value is None else str(value)
        return label_values

    def _set_labeling(
        self,
        metric_name: str,
        metric_type: str,
        label_names: Tuple[str, ...],
        label_map: Dict[str, str],
    ) -> None:
        key = (metric_name, metric_type)
        if key not in self._label_names:
            self._label_names[key] = label_names
            self._label_maps[key] = label_map

    def _record_event(self, event: KPIEvent) -> None:
        if not event.metric or event.metric.value is None:
            return

        base_name = self._resolve_metric_name(event.metric.name)
        metric_type = event.metric.type
        label_values = self._resolve_labeling(base_name, metric_type, event)
        base_label_names = self._label_names[(base_name, metric_type)]
        base_label_map = self._label_maps[(base_name, metric_type)]

        self._emit_value(
            base_name,
            metric_type,
            float(event.metric.value),
            label_values,
            event.metric.unit,
        )

        if event.cost:
            costs = event.cost.model_dump(exclude_none=True)
            for key, value in costs.items():
                if value is None:
                    continue
                cost_name = f"{base_name}_cost_{_sanitize_metric_name(str(key))}_total"
                self._set_labeling(
                    cost_name, "counter", base_label_names, base_label_map
                )
                self._emit_value(cost_name, "counter", float(value), label_values)

        if event.quantities:
            # Quantities are counts/bytes, not milliseconds. Keep the timer name.
            quantity_base = (
                base_name.removesuffix("_duration_ms")
                if event.metric.name == "vectorization.duration_ms"
                else base_name
            )
            quantities = event.quantities.model_dump(exclude_none=True)
            for key, value in quantities.items():
                if value is None:
                    continue
                qty_name = (
                    f"{quantity_base}_quantity_{_sanitize_metric_name(str(key))}_total"
                )
                self._set_labeling(
                    qty_name, "counter", base_label_names, base_label_map
                )
                self._emit_value(qty_name, "counter", float(value), label_values)

    def index_event(self, event: KPIEvent) -> None:
        if self._delegate:
            self._delegate.index_event(event)
        if event.metric and event.metric.name.startswith("process."):
            # Process KPIs are already exported by the Prometheus client; keep them in
            # the KPI pipeline (logs/OpenSearch) but skip Prometheus to avoid clashes.
            return
        self._record_event(event)

    def bulk_index(self, events: list[KPIEvent]) -> None:
        if self._delegate:
            self._delegate.bulk_index(events)
        for event in events:
            self._record_event(event)

    def query(self, q: KPIQuery) -> KPIQueryResult:
        if self._delegate:
            return self._delegate.query(q)
        return KPIQueryResult(rows=[])
