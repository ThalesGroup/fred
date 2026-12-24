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
Small adapters that make the v2 runtime usable immediately.

Why this file exists:
- The core v2 contracts should stay platform-agnostic.
- Fred still needs a small bridge to exercise those contracts today.
- These adapters are intentionally thin and explicit so they do not become a
  hidden second runtime framework.

Current scope:
- `DefaultFredChatModelFactory` bridges the shared Fred chat model into the
  v2 `ChatModelFactoryPort`.
- `InProcessToolInvoker` lets developers run new v2 agents locally or in tests
  before a full transport-backed tool invoker is wired.
- `FredWorkspaceFs` writes technical capability outputs under the verified agent path.
"""

from __future__ import annotations

import asyncio
import inspect
import json
import logging
import os
import re
from collections.abc import Awaitable, Callable, Generator, Mapping, Sequence
from contextlib import contextmanager, nullcontext
from functools import lru_cache, partial
from typing import Any, Protocol, TypedDict, cast
from urllib.parse import quote
from uuid import UUID, uuid4

import httpx
from fred_core.common import OwnerFilter
from fred_core.common.fastapi_handlers import (
    ACCOUNT_STATUS_UNAVAILABLE_CAUSE,
    DENIAL_CAUSE_HEADER,
)
from fred_core.common.team_id import is_personal_team_id
from fred_core.documents.selection import DocumentScope
from fred_core.documents.transport import DocumentAccessContext
from fred_core.filesystem.structures import BaseFilesystem
from fred_core.kpi.base_kpi_writer import BaseKPIWriter
from fred_core.kpi.kpi_writer_structures import KPIActor
from fred_core.logs.propagation import outbound_context_headers
from fred_core.portable import LoggingTracer, MetricsProvider, Tracer, get_tracer
from fred_core.security.backend_to_backend_auth import M2MBearerAuth
from fred_core.security.oidc import get_keycloak_client_id, get_token_endpoint
from fred_core.store.vector_search import (
    VectorSearchHit,
    select_citable_sources,
    select_content_document_uids,
)
from fred_core.technical_tracing import TechnicalTracer
from fred_sdk.contracts.builtin_tool_refs import canonical_builtin_tool_ref
from fred_sdk.contracts.capability import AgentCapability
from fred_sdk.contracts.context import (
    BoundRuntimeContext,
    JsonScalar,
    LinkKind,
    LinkPart,
    PortableContext,
    PortableEnvironment,
    PublishedArtifact,
    RuntimeContext,
    ToolContentBlock,
    ToolContentKind,
    ToolFailure,
    ToolFailureCode,
    ToolInvocationRequest,
    ToolInvocationResult,
)
from fred_sdk.contracts.runtime import (
    WIKI_AGENT,
    WIKI_CONVERSATION,
    AgentAssetPort,
    ChatModelFactoryPort,
    ConversationFileContent,
    ConversationFileEntry,
    DocumentContentPort,
    DocumentExtractionPort,
    DocumentExtractionResult,
    DocumentFolderPort,
    DocumentMarkdownPort,
    DocumentMarkdownResult,
    DocumentPortCallError,
    DocumentRawContent,
    DocumentScopeRefusedError,
    DocumentSearchPort,
    DocumentSearchResult,
    DocumentSimilarityPort,
    DocumentSummarizePort,
    DocumentSummaryResult,
    DocumentTreePort,
    DocumentTreeResult,
    FolderDocumentEntry,
    MemoryNote,
    MemoryPort,
    MemoryPortError,
    MemoryProposal,
    RememberedMemoryNote,
    SpanPort,
    TeamWikiPort,
    TeamWikiPortError,
    ToolInvokerPort,
    ToolProviderPort,
    TracerPort,
    WikiFileUnreadableError,
    WikiName,
    WikiPageContent,
    WikiPageRef,
    WikiPreparedPage,
    WikiProposalRef,
    WikiProposalStatus,
    WikiSearchResult,
    WikiSpace,
    WorkspaceFsPort,
    unwrap_run_stop_error,
)
from fred_sdk.contracts.services import FredService
from fred_sdk.support.builtins import (
    TOOL_REF_KNOWLEDGE_SEARCH,
    TOOL_REF_READ_IMAGE,
    TOOL_REF_SIMILARITY_SEARCH,
    TOOL_REF_TRACES_SUMMARIZE_CONVERSATION,
    BuiltinToolBackend,
    get_builtin_tool_spec,
)
from langchain_core.tools import BaseTool
from langfuse import Langfuse
from langfuse.types import TraceContext as LangfuseTraceContext
from opentelemetry import trace as otel_trace

from fred_runtime.app.conversation_trace_otel import (
    ManagedCaptureTracer,
    build_trace_provider,
)
from fred_runtime.common.kf_base_client import reported_failure
from fred_runtime.common.kf_document_client import (
    KfDocumentClient,
    MarkdownDocumentResult,
)
from fred_runtime.common.kf_tag_client import KfTagClient
from fred_runtime.common.kf_vectorsearch_client import VectorSearchClient
from fred_runtime.common.kf_workspace_client import (
    KfWorkspaceClient,
    WorkspaceRetrievalError,
)
from fred_runtime.common.mcp_runtime import MCPRuntime
from fred_runtime.common.outbound_credentials import (
    DelegatedCredentialProvider,
    OutboundCredentialProvider,
    attach_grant,
    resolve_credential_provider,
)
from fred_runtime.common.structures import AgentSettingsLike
from fred_runtime.common.table_hits import repair_table_hits
from fred_runtime.model_routing.turn import current_turn
from fred_runtime.react.react_tracing import RUNTIME_TOOL_SPAN_NAME
from fred_runtime.runtime_context import get_runtime_context
from fred_runtime.runtime_support import (
    get_document_uids,
    get_rag_knowledge_scope,
    get_search_policy,
    refresh_user_access_token_from_keycloak,
)
from fred_runtime.runtime_support.authority import AuthorityLostError
from fred_runtime.runtime_support.run_scope import RunScope

logger = logging.getLogger(__name__)

_TRACE_MODEL_SPAN_NAMES = frozenset(
    {"v2.graph.model", "v2.graph.structured_model", "v2.react.model"}
)
_TRACE_AWAIT_HUMAN_SPAN_NAMES = frozenset({"v2.graph.await_human"})
_TRACE_TOOL_SPAN_NAMES = frozenset(
    {"v2.graph.tool", "v2.graph.runtime_tool", RUNTIME_TOOL_SPAN_NAME, "tool.invoke"}
)
_TRACE_AGENT_SPAN_NAMES = frozenset({"agent.invoke", "agent.stream"})
# Tool-shaped spans that are not the generic tool invoker.
_TRACE_EXTRA_TOOL_SPAN_NAMES = frozenset({"artifact.publish", "resource.fetch"})

# Langfuse renders an observation according to its declared type: only a
# `generation` shows model/tokens/cost columns, only `tool` and `agent` get
# their dedicated icons and the agent-graph view. Fred's runtime tracing
# contract is backend-agnostic and knows nothing about those types, so the
# mapping lives here, keyed by the span names the runtime already emits —
# the same names `_extract_interesting_spans` reads back when summarizing a
# conversation.
_LANGFUSE_OBSERVATION_TYPE_BY_SPAN_NAME: dict[str, str] = {
    **{name: "generation" for name in _TRACE_MODEL_SPAN_NAMES},
    **{name: "tool" for name in _TRACE_TOOL_SPAN_NAMES},
    **{name: "tool" for name in _TRACE_EXTRA_TOOL_SPAN_NAMES},
    **{name: "agent" for name in _TRACE_AGENT_SPAN_NAMES},
}

# Observation types on which Langfuse keeps model/usage/cost. Mirrors
# `langfuse._client.constants.ObservationTypeGenerationLike`; every other type
# discards those fields without warning (see `LangfuseSpanAdapter.end`).
_LANGFUSE_GENERATION_LIKE_TYPES = frozenset({"generation", "embedding"})

# Total characters exported per payload when content capture is on. Generous
# on purpose: content capture is a laptop-only debugging affordance, and one
# agent's tool schemas alone can run past 20k characters — a budget that cuts
# them defeats the reason the developer turned it on. Its job is to stop a
# pathological multi-MB payload, not to be stingy.
DEFAULT_MAX_CONTENT_CHARS = 100_000

# OpenTelemetry attribute names Langfuse promotes to trace-level fields.
# `propagate_attributes()` — the SDK's public helper — ultimately just sets
# these on every span in its context (see langfuse/_client/propagation.py).
# Fred cannot use that helper: it is a context manager backed by contextvars,
# and Fred's spans are started and ended explicitly across await boundaries,
# so the enter/exit pair would not bracket a span's real lifetime. Setting the
# attributes directly on each span is the same operation without that
# constraint, and it keeps every span of a turn attributable, which is what
# Langfuse's per-session and per-user aggregations require.
_OTEL_TRACE_SESSION_ID = "session.id"
_OTEL_TRACE_USER_ID = "user.id"
_OTEL_TRACE_NAME = "langfuse.trace.name"
_OTEL_TRACE_TAGS = "langfuse.trace.tags"
_OTEL_TRACE_INPUT = "langfuse.trace.input"
_OTEL_TRACE_OUTPUT = "langfuse.trace.output"


# Strings at or below this length are never truncated — see `_truncate_payload`.
# Sized to hold the structural fields of a trace payload (roles, tool names,
# tool-call ids) plus a short answer, without being large enough for a handful
# of them to matter against the budget.
_MIN_TRUNCATABLE_CHARS = 64


def _truncate_payload(value: object, limit: int) -> object:
    """
    Bound a trace payload to `limit` characters **in total**, not per string.

    Why the total matters, not just each string:
    - a ReAct turn's transcript grows with every tool round, and every model
      call of that turn re-exports the whole transcript. Capping each string
      alone leaves the payload unbounded in the number of strings: twenty tool
      results just under the cap is still hundreds of KB per model call, walked
      and JSON-serialized on the event loop each time
    - truncating the serialized JSON instead would produce invalid JSON, so the
      structure is preserved and the budget is spent string by string

    Once the budget is exhausted the remaining strings collapse to a marker
    rather than being dropped, so a reader can see the payload was cut and
    never mistakes it for a complete one.

    **Lists spend the budget from the end backwards** (output order is
    unchanged). A message list starts with the system prompt, which in an agent
    with several tools carries every tool's JSON schema and can run to tens of
    thousands of characters. Spending front-to-back let that boilerplate eat the
    whole budget and blank out the actual question and answer — the two things
    anyone opening a trace is looking for. Recency wins instead.
    """

    remaining = max(limit, 0)

    def _walk(value: object) -> object:
        nonlocal remaining
        if isinstance(value, str):
            if not value:
                return value
            # Short strings are emitted verbatim even past the budget. They are
            # the payload's structure — roles, tool names, ids, call ids — and
            # replacing one with a ~24-character marker makes the payload BIGGER
            # while destroying the field's meaning (`"system"` became
            # `"sys…[truncated 3 chars]"`). Truncation only ever applies where it
            # actually saves space. They still consume budget, so the bound holds.
            if len(value) <= _MIN_TRUNCATABLE_CHARS:
                remaining = max(remaining - len(value), 0)
                return value
            if remaining <= 0:
                return f"…[truncated {len(value)} chars]"
            if len(value) <= remaining:
                remaining -= len(value)
                return value
            kept, cut = value[:remaining], len(value) - remaining
            remaining = 0
            return f"{kept}…[truncated {cut} chars]"
        if isinstance(value, dict):
            return {key: _walk(item) for key, item in value.items()}
        if isinstance(value, (list, tuple)):
            items = list(value)
            walked: list[object] = [None] * len(items)
            for index in range(len(items) - 1, -1, -1):
                walked[index] = _walk(items[index])
            return walked
        return value

    return _walk(value)


def _serialize_trace_attribute(value: object) -> str:
    """
    Render a payload as the JSON string an OTel attribute can carry.

    OpenTelemetry attributes accept only scalars and sequences of scalars, so
    trace-level input/output must be serialized before being set. `default=str`
    keeps a stray non-JSON value (a datetime, a Pydantic model) from raising on
    the tracing path.
    """

    if isinstance(value, str):
        return value
    try:
        return json.dumps(value, ensure_ascii=False, default=str)
    except (TypeError, ValueError):
        return str(value)


class LangfuseSpanAdapter(SpanPort):
    """
    Thin `SpanPort` adapter over a Langfuse span.

    Everything a caller records is buffered and flushed in a single `update()`
    at `end()`. One flush per span keeps the runtime tracing contract generic
    and side-effect free, and costs one SDK call per span instead of one per
    attribute on the agent hot path.
    """

    def __init__(
        self,
        span: "_LangfuseSpanLike",
        *,
        capture_content: bool = False,
        max_content_chars: int = DEFAULT_MAX_CONTENT_CHARS,
        is_root: bool = False,
        observation_type: str = "span",
        trace_id: str | None = None,
    ):
        self._span = span
        self._metadata: dict[str, object] = {}
        self._capture_content = capture_content
        self._max_content_chars = max_content_chars
        self._is_root = is_root
        self._observation_type = observation_type
        self._trace_id = trace_id
        self._input: object | None = None
        self._output: object | None = None
        self._model: str | None = None
        self._usage: dict[str, int] | None = None
        self._cost: dict[str, float] | None = None
        self._ended = False

    @property
    def otel_span(self) -> otel_trace.Span | None:
        span = getattr(self._span, "_otel_span", None)
        return span if isinstance(span, otel_trace.Span) else None

    @property
    def span_id(self) -> str:
        return self._span.id

    @property
    def trace_id(self) -> str | None:
        return self._trace_id

    def set_attribute(self, key: str, value: JsonScalar) -> None:
        if self._ended:
            return
        self._metadata[key] = value

    def set_io(self, *, input: object = None, output: object = None) -> None:
        # Dropped unless the pod explicitly opted into content capture
        # (OBSERVABILITY-AND-AUDIT.md §7). Callers are expected to check
        # `tracer.captures_content` first and skip building the payload at all;
        # this second check makes the guarantee hold even if one does not.
        if self._ended or not self._capture_content:
            return
        if input is not None:
            self._input = _truncate_payload(input, self._max_content_chars)
        if output is not None:
            self._output = _truncate_payload(output, self._max_content_chars)

    @property
    def _is_generation_like(self) -> bool:
        """
        Whether Langfuse will keep model/usage/cost on this observation.

        Only `generation` and `embedding` are generation-like
        (`langfuse._client.constants.ObservationTypeGenerationLike`); every
        other type silently discards those fields on `update()`.
        """

        return self._observation_type in _LANGFUSE_GENERATION_LIKE_TYPES

    def set_usage(
        self,
        *,
        model: str | None = None,
        usage: Mapping[str, int] | None = None,
        cost: Mapping[str, float] | None = None,
    ) -> None:
        if self._ended:
            return
        if model is not None:
            self._model = model
        if usage:
            self._usage = dict(usage)
        if cost:
            self._cost = dict(cost)

    def end(self) -> None:
        if self._ended:
            return
        # The two steps are guarded separately and `end()` runs in a `finally`:
        # if flushing the payload fails — a Langfuse outage, a payload the
        # exporter rejects, an SDK signature change — the span must still be
        # closed. Sharing one try block would leave it open forever, which
        # renders as a turn that never finished and skews every duration in the
        # trace. Tracing degrades the trace, never the agent turn.
        try:
            update: dict[str, object] = {}
            metadata = dict(self._metadata)
            if "fred.capture.ref" in metadata:
                otel_span = getattr(self._span, "_otel_span", None)
                if otel_span is not None:
                    otel_span.set_attributes(
                        {
                            key: value
                            for key, value in metadata.items()
                            if key.startswith("fred.") and isinstance(value, str)
                        }
                    )
            # Langfuse keeps `model`/`usage_details`/`cost_details` ONLY on
            # generation-like observations; on a span-like one (`agent`, `tool`,
            # `span`) `update()` routes through `create_span_attributes` and
            # drops them without a warning. A turn total recorded on the
            # `agent.stream` root therefore vanished silently. Rather than let
            # `set_usage` be a no-op on those spans, fall back to metadata so
            # the numbers stay readable. Langfuse still computes the trace's own
            # token and cost totals by aggregating the child generations, which
            # is where the authoritative per-call usage lives.
            if self._is_generation_like:
                if self._model is not None:
                    update["model"] = self._model
                if self._usage is not None:
                    update["usage_details"] = self._usage
                if self._cost is not None:
                    update["cost_details"] = self._cost
            else:
                if self._model is not None:
                    metadata.setdefault("model_name", self._model)
                for key, value in (self._usage or {}).items():
                    metadata[f"usage_{key}"] = value
                for key, value in (self._cost or {}).items():
                    metadata[f"cost_{key}"] = value
            if metadata:
                update["metadata"] = metadata
            if self._input is not None:
                update["input"] = self._input
            if self._output is not None:
                update["output"] = self._output
            # Surface failures as Langfuse's own error level so a broken turn is
            # visible in the trace list without opening every span. The runtime
            # records status as a plain attribute; only this adapter knows what
            # the backend does with it.
            if self._metadata.get("status") in ("error", "cancelled"):
                update["level"] = "ERROR"
            if update:
                self._span.update(**update)
            # The trace row in Langfuse's list view shows the trace-level
            # input/output, not the root span's. Mirroring them here is what
            # makes a conversation scannable: question in, answer out, without
            # drilling into the span tree.
            if self._is_root and (self._input is not None or self._output is not None):
                self._set_trace_io()
        except Exception:
            logger.warning("Failed to flush Langfuse span payload.", exc_info=True)
        finally:
            try:
                self._span.end()
            except Exception:
                logger.warning("Failed to end Langfuse span.", exc_info=True)
            self._ended = True

    def _set_trace_io(self) -> None:
        otel_span = getattr(self._span, "_otel_span", None)
        if otel_span is None:
            return
        attributes: dict[str, str] = {}
        if self._input is not None:
            attributes[_OTEL_TRACE_INPUT] = _serialize_trace_attribute(self._input)
        if self._output is not None:
            attributes[_OTEL_TRACE_OUTPUT] = _serialize_trace_attribute(self._output)
        if attributes:
            otel_span.set_attributes(attributes)


class LangfuseTracerAdapter(TracerPort):
    """
    Fred observation mapping for the standalone Langfuse backend.

    Trace shape produced here:
    - **one trace per turn**, seeded on `exchange_id` so every span of one
      user message shares it, and so a HITL resume rejoins the trace of the
      exchange it resumes instead of starting an orphan
    - **grouped into a session** through Langfuse's native `session.id`, which
      is what makes its Sessions view show a conversation as a whole rather
      than a pile of unrelated traces
    - **attributed to a user** through the native `user.id`, enabling per-user
      cost and latency aggregation
    - **typed observations**: model calls become `generation` (model, tokens,
      cost), tool calls become `tool`, the turn's root becomes `agent`

    Identity metadata stays on every span as before, so the read-back path in
    `_summarize_langfuse_conversation` keeps working unchanged.
    """

    def __init__(
        self,
        client: Langfuse | None = None,
        *,
        capture_content: bool = False,
        max_content_chars: int = 20000,
    ):
        self._client = client
        self._capture_content = capture_content
        self._max_content_chars = max_content_chars

    @property
    def captures_content(self) -> bool:
        return self._capture_content

    @property
    def propagator(self):  # type: ignore[override]
        """
        Return a no-op propagator for Langfuse spans.

        Why this exists:
        - the SDK tracer contract expects a propagator even when unused

        How to use it:
        - accessed implicitly by runtime code that propagates context

        Example:
        - `headers = {}; tracer.propagator.inject_to_carrier(headers)`
        """

    def shutdown(self) -> None:
        """
        Shutdown hook for API symmetry.

        Why this exists:
        - the tracer contract expects a safe cleanup hook

        How to use it:
        - call at process shutdown; Langfuse has no explicit flush here

        Example:
        - `tracer.shutdown()`
        """

        return None

    def start_span(
        self,
        name: str,
        *,
        context: object | None = None,
        attributes: Mapping[str, object] | None = None,
        parent: "SpanPort | None" = None,
        **kwargs: object,
    ) -> SpanPort:
        portable_context = (
            context
            if isinstance(context, PortableContext)
            else PortableContext(
                request_id="unknown",
                correlation_id="unknown",
                actor="unknown",
                tenant="unknown",
                environment=PortableEnvironment.DEV,
            )
        )
        # `exchange_id` comes first so one trace covers one user turn end to
        # end. It is the only seed that survives a HITL resume: the resume is a
        # new request with a fresh `request_id` but the same exchange, and
        # seeding on `request_id` (the previous first choice after `trace_id`)
        # split it into a second, parentless trace. Seeding on `session_id`
        # would go too far the other way and collapse a whole conversation into
        # a single unreadable trace — sessions are grouped by `session.id`
        # below, which is what Langfuse's Sessions view is built on.
        trace_seed = (
            portable_context.trace_id
            or portable_context.baggage.get("exchange_id")
            or portable_context.request_id
            or portable_context.correlation_id
            or portable_context.session_id
            or portable_context.actor
        )
        # A propagated W3C identity is already a trace ID, never a seed.
        active = otel_trace.get_current_span().get_span_context()
        explicit = getattr(parent, "otel_span", None)
        if isinstance(explicit, otel_trace.Span):
            active = explicit.get_span_context()
        if active.is_valid:
            trace_id = otel_trace.format_trace_id(active.trace_id)
        elif (
            portable_context.trace_id
            and re.fullmatch(r"[0-9a-f]{32}", portable_context.trace_id)
            and int(portable_context.trace_id, 16)
        ):
            trace_id = portable_context.trace_id
        else:
            trace_id = (
                self._client.create_trace_id(seed=trace_seed)
                if self._client is not None
                else Langfuse.create_trace_id(seed=trace_seed)
            )
        metadata: dict[str, object] = {
            "agent_id": portable_context.agent_id,
            "agent_name": portable_context.agent_name,
            "session_id": portable_context.session_id,
            "fred_session_id": portable_context.session_id,
            "exchange_id": portable_context.baggage.get("exchange_id"),
            "correlation_id": portable_context.correlation_id,
            "trace_id": portable_context.trace_id,
            "request_id": portable_context.request_id,
            "actor": portable_context.actor,
            "user_id": portable_context.user_id,
            "user_name": portable_context.user_name,
            "space_id": portable_context.space_id,
            "team_id": portable_context.team_id,
            "agent_instance_id": portable_context.baggage.get("agent_instance_id"),
            "template_agent_id": portable_context.baggage.get("template_agent_id"),
            "execution_action": portable_context.baggage.get("execution_action"),
            "tenant": portable_context.tenant,
            "environment": portable_context.environment.value,
        }
        if portable_context.baggage:
            metadata["baggage"] = dict(portable_context.baggage)
        if attributes:
            metadata.update(attributes)
        if kwargs:
            metadata.update(kwargs)
        trace_context: LangfuseTraceContext = {"trace_id": trace_id}
        parent_span_id = parent.span_id if parent is not None else None
        if parent_span_id is not None:
            trace_context["parent_span_id"] = parent_span_id
        elif active.is_valid:
            trace_context["parent_span_id"] = otel_trace.format_span_id(active.span_id)
        observation_type = _LANGFUSE_OBSERVATION_TYPE_BY_SPAN_NAME.get(name, "span")
        if isinstance(parent, LangfuseSpanAdapter):
            # trace_context marks a new application root in the SDK, even
            # with a parent_span_id. Native child creation preserves the root
            # that owns the trace's input/output.
            span = parent._span.start_observation(
                name=name,
                as_type=observation_type,
                metadata=metadata,
            )
        elif self._client is not None:
            # Passing trace_context to the SDK reconstructs a sampled remote
            # parent. Inherit the real OTel context instead, including its flags.
            with (
                otel_trace.use_span(
                    explicit, record_exception=False, set_status_on_exception=False
                )
                if isinstance(explicit, otel_trace.Span)
                else nullcontext()
            ):
                span = cast(
                    "_LangfuseSpanLike",
                    self._client.start_observation(
                        name=name,
                        as_type=cast(Any, observation_type),
                        trace_context=None if active.is_valid else trace_context,
                        metadata=metadata,
                    ),
                )
        else:
            return SpanPort()
        self._apply_trace_attributes(
            span, portable_context=portable_context, span_name=name
        )
        # The Fred agent is the application root even under an HTTP/W3C parent.
        if name in _TRACE_AGENT_SPAN_NAMES and parent is None:
            native_span = getattr(span, "_otel_span", None)
            if isinstance(native_span, otel_trace.Span):
                native_span.set_attribute("langfuse.internal.as_root", True)
        return LangfuseSpanAdapter(
            span,
            capture_content=self._capture_content,
            max_content_chars=self._max_content_chars,
            is_root=parent_span_id is None
            and (name in _TRACE_AGENT_SPAN_NAMES or not active.is_valid),
            observation_type=observation_type,
            trace_id=trace_id,
        )

    def _apply_trace_attributes(
        self,
        span: "_LangfuseSpanLike",
        *,
        portable_context: PortableContext,
        span_name: str,
    ) -> None:
        """
        Promote Fred's session/user identity to Langfuse's native trace fields.

        Without this, `session_id` and `user_id` reach Langfuse only as
        free-form metadata: the Sessions and Users views stay empty and a
        conversation cannot be reassembled from its individual turns. These are
        opaque platform identifiers, not content — the category
        `OBSERVABILITY-AND-AUDIT.md` §7 explicitly allows in an identity-bearing
        stream — so they are set unconditionally, independently of
        `capture_content`.
        """

        otel_span = getattr(span, "_otel_span", None)
        if otel_span is None:
            return
        attributes: dict[str, object] = {}
        if portable_context.session_id:
            attributes[_OTEL_TRACE_SESSION_ID] = portable_context.session_id
        if portable_context.user_id:
            attributes[_OTEL_TRACE_USER_ID] = portable_context.user_id
        # Name the trace after the agent rather than after whichever span
        # happened to open it, so the Langfuse trace list reads as a list of
        # agent turns.
        agent_label = portable_context.agent_name or portable_context.agent_id
        if agent_label and span_name in _TRACE_AGENT_SPAN_NAMES:
            attributes[_OTEL_TRACE_NAME] = agent_label
            tags = [
                tag
                for tag in (
                    portable_context.team_id,
                    portable_context.baggage.get("execution_action"),
                    portable_context.environment.value,
                )
                if tag
            ]
            if tags:
                attributes[_OTEL_TRACE_TAGS] = tags
        if not attributes:
            return
        try:
            otel_span.set_attributes(attributes)
        except Exception:
            # Never let a tracing detail break a turn.
            logger.debug("Could not set Langfuse trace attributes.", exc_info=True)


_LANGFUSE_TRACER: TracerPort | None | bool = False


class _LangfuseSpanLike(Protocol):
    id: str

    def start_observation(self, **kwargs: Any) -> _LangfuseSpanLike:
        raise NotImplementedError

    # Kept fully open (`**kwargs`) because the adapter flushes a span in one
    # call whose keys depend on what the caller recorded — metadata, input,
    # output, model, usage_details, cost_details, level. Naming a subset here
    # only forces a cast at the single call site without adding safety.
    def update(self, **kwargs: Any) -> object:
        pass

    def end(self, *, end_time: int | None = None) -> object:
        pass


def langfuse_content_capture_enabled(default: bool = False) -> bool:
    """
    Resolve whether prompts and answers may be exported to Langfuse.

    `LANGFUSE_CAPTURE_CONTENT` overrides the configuration.yaml value so a
    developer can flip content capture for one local run without editing
    committed config — the only setting where enabling it is legitimate (see
    `LangfuseObservabilityConfig.capture_content`).
    """

    raw = os.getenv("LANGFUSE_CAPTURE_CONTENT")
    if raw is None:
        return default
    return raw.strip().lower() in {"1", "true", "yes", "on"}


def langfuse_max_content_chars(default: int = DEFAULT_MAX_CONTENT_CHARS) -> int:
    """
    Resolve the per-payload export budget, with an env override.

    Why the env var matters more than it looks: `build_default_tracer` builds
    the Langfuse tracer whenever credentials exist, even when
    `observability.tracer` is not `langfuse` — and that path never sees
    configuration.yaml. On a pod configured with `tracer: logging` plus Langfuse
    keys in `.env` (the common local setup), the env var is the ONLY way to
    change this budget.

    A non-numeric or non-positive value falls back to the default rather than
    disabling truncation, so a typo cannot turn a debugging knob into an
    unbounded export.
    """

    raw = os.getenv("LANGFUSE_MAX_CONTENT_CHARS")
    if raw is None:
        return default
    try:
        parsed = int(raw.strip())
    except ValueError:
        logger.warning(
            "LANGFUSE_MAX_CONTENT_CHARS=%r is not an integer — using %d.",
            raw,
            default,
        )
        return default
    if parsed <= 0:
        logger.warning(
            "LANGFUSE_MAX_CONTENT_CHARS must be positive — using %d.",
            default,
        )
        return default
    return parsed


def build_langfuse_tracer(
    *,
    capture_content: bool = False,
    max_content_chars: int = DEFAULT_MAX_CONTENT_CHARS,
) -> TracerPort | None:
    """
    Return a shared Langfuse tracer when credentials are configured.

    The instance is memoized: `bootstrap_observability` builds it first, with
    the pod's configuration, so later argument-less calls from
    `build_default_tracer` reuse that configured tracer rather than silently
    rebuilding a default-configured one.
    """

    global _LANGFUSE_TRACER
    if _LANGFUSE_TRACER is not False:
        return _LANGFUSE_TRACER if isinstance(_LANGFUSE_TRACER, TracerPort) else None

    has_public = bool(os.getenv("LANGFUSE_PUBLIC_KEY"))
    has_secret = bool(os.getenv("LANGFUSE_SECRET_KEY"))
    if (
        has_public
        and has_secret
        and os.getenv("LANGFUSE_TRACING_ENABLED", "true").lower() != "false"
    ):
        try:
            export_rate = float(os.getenv("LANGFUSE_SAMPLE_RATE", "1"))
            _LANGFUSE_TRACER = LangfuseTracerAdapter(
                Langfuse(tracer_provider=build_trace_provider(export_rate)),
                capture_content=langfuse_content_capture_enabled(capture_content),
                max_content_chars=langfuse_max_content_chars(max_content_chars),
            )
        except Exception:
            logger.exception("Failed to initialize Langfuse tracer.")
            _LANGFUSE_TRACER = None
    else:
        _LANGFUSE_TRACER = None
    return _LANGFUSE_TRACER if isinstance(_LANGFUSE_TRACER, TracerPort) else None


def build_default_tracer() -> TracerPort:
    """
    Resolve the runtime tracer with a clear fallback order.

    Why this exists:
    - keep tracing always-on and understandable in dev environments

    How to use it:
    - call when assembling `RuntimeServices`

    Example:
    - `services = RuntimeServices(tracer=build_default_tracer(), ...)`
    """

    configured = get_tracer()
    if isinstance(configured, TechnicalTracer):
        return configured
    langfuse = build_langfuse_tracer()
    if langfuse is not None:
        return langfuse

    return _managed_capture_tracer(get_tracer())


@lru_cache(maxsize=1)
def _managed_capture_tracer(configured: TracerPort) -> TracerPort:
    return ManagedCaptureTracer(
        LoggingTracer() if type(configured) is Tracer else configured
    )


class DefaultFredChatModelFactory(ChatModelFactoryPort):
    """
    Thin adapter over Fred's current global default chat model.

    This keeps the v2 runtime executable today without baking the global model
    lookup directly into the runtime implementation itself.
    """

    def build(self, definition, binding):  # type: ignore[override]
        """
        Build the default chat model for v2 runtimes.

        Why this exists:
        - v2 runtime needs a default model without binding to agentic-backend

        How to use it:
        - call via the `ChatModelFactoryPort` interface

        Example:
            >>> model = DefaultFredChatModelFactory().build(None, None)
        """
        return get_runtime_context().get_default_chat_model()


ToolHandler = Callable[
    [ToolInvocationRequest], ToolInvocationResult | Awaitable[ToolInvocationResult]
]


class InProcessToolInvoker(ToolInvokerPort):
    """
    Minimal local tool invoker keyed by declared tool ref.

    This is a development bridge, not a final transport layer. Its value is to
    let the new v2 definitions run against typed tool contracts immediately
    while Fred's longer-term registry or MCP-backed invocation path is designed.
    """

    def __init__(self, *, handlers: Mapping[str, ToolHandler]):
        self._handlers = dict(handlers)

    def has_exact_handler(self, tool_ref: str) -> bool:
        return tool_ref in self._handlers

    async def invoke(self, request: ToolInvocationRequest) -> ToolInvocationResult:
        handler = self._handlers.get(request.tool_ref)
        if handler is None:
            raise RuntimeError(
                f"No in-process tool handler registered for {request.tool_ref!r}."
            )
        result = handler(request)
        if inspect.isawaitable(result):
            return await result
        return result


class CompositeToolInvoker(ToolInvokerPort):
    """
    Dispatch local registered tool refs first, then fall back to Fred defaults.

    This is the runtime bridge that lets a declarative v2 definition expose
    domain-specific tool refs without teaching the shared runtime about each
    business tool individually.
    """

    def __init__(
        self,
        *,
        handlers: Mapping[str, ToolHandler],
        fallback: ToolInvokerPort | None = None,
    ) -> None:
        self._handlers = dict(handlers)
        self._fallback = fallback

    def has_exact_handler(self, tool_ref: str) -> bool | None:
        if tool_ref in self._handlers:
            return True
        if self._fallback is None:
            return False
        return self._fallback.has_exact_handler(tool_ref)

    async def invoke(self, request: ToolInvocationRequest) -> ToolInvocationResult:
        handler = self._handlers.get(request.tool_ref)
        if handler is not None:
            result = handler(request)
            if inspect.isawaitable(result):
                return await result
            return result
        if self._fallback is None:
            raise RuntimeError(f"No tool handler registered for {request.tool_ref!r}.")
        return await self._fallback.invoke(request)


class _TraceAggregate(TypedDict):
    name: str
    count: int
    total_ms: int
    max_ms: int


class FredKnowledgeSearchToolInvoker(ToolInvokerPort):
    """
    First concrete Fred-side tool invoker for v2 agents.

    Current scope:
    - exposes transport-independent built-in tool refs from `builtin_tools.py`

    Why this limited shape is intentional:
    - it makes the new RAG agent immediately useful from the UI
    - it keeps the first production integration small
    - it leaves room for a later registry/MCP-backed invoker without changing the
      agent definition contract again
    """

    def __init__(
        self,
        *,
        binding: BoundRuntimeContext,
        settings: AgentSettingsLike,
        credentials: OutboundCredentialProvider | None = None,
        document_scope: DocumentScope = DocumentScope(),
        bound_library_ids: Sequence[str] | None = None,
    ) -> None:
        self._document_scope = document_scope
        self._credentials = credentials
        self._settings = settings
        # The agent instance's library binding, resolved server-side from its
        # stored capability config: the client's selection can only narrow it.
        self._bound_library_ids = (
            list(bound_library_ids) if bound_library_ids is not None else None
        )
        self.rebind(binding)

    def rebind(self, binding: BoundRuntimeContext) -> None:
        self._binding = binding
        self._search_client = VectorSearchClient(
            agent=_VectorSearchAgentShim(
                binding=binding,
                settings=self._settings,
                credentials=self._credentials,
            )
        )
        self._similarity_port = DocumentSimilarityAdapter(
            binding=binding,
            settings=self._settings,
            credentials=self._credentials,
        )
        self._builtins: dict[str, ToolHandler] = {
            TOOL_REF_READ_IMAGE: self._invoke_read_image,
            TOOL_REF_KNOWLEDGE_SEARCH: self._invoke_knowledge_search,
            TOOL_REF_SIMILARITY_SEARCH: self._invoke_similarity_search,
            TOOL_REF_TRACES_SUMMARIZE_CONVERSATION: self._invoke_traces_summarize_conversation,
        }

    async def _invoke_read_image(
        self, request: ToolInvocationRequest
    ) -> ToolInvocationResult:
        images = current_turn().images
        if images is None:
            raise AuthorityLostError()
        return await images.read(str(request.payload["document_uid"]))

    def has_exact_handler(self, tool_ref: str) -> bool:
        return False

    async def invoke(self, request: ToolInvocationRequest) -> ToolInvocationResult:
        tool_ref = canonical_builtin_tool_ref(request.tool_ref)
        handler = self._builtins.get(tool_ref)
        if handler is not None:
            if tool_ref != request.tool_ref:
                request = request.model_copy(update={"tool_ref": tool_ref})
            try:
                result = handler(request)
                return await result if inspect.isawaitable(result) else result
            except (DocumentPortCallError, httpx.HTTPStatusError) as exc:
                run_stop = unwrap_run_stop_error(exc)
                if run_stop is not None:
                    raise run_stop from None
                status = (
                    exc.response.status_code
                    if isinstance(exc, httpx.HTTPStatusError)
                    else exc.status_code
                )
                if status != 403:
                    raise
                return ToolInvocationResult(
                    tool_ref=tool_ref,
                    failure=reported_failure(FredService.KNOWLEDGE_FLOW, status, None),
                    blocks=(
                        ToolContentBlock(
                            kind=ToolContentKind.TEXT,
                            text="Access to the requested resource was refused.",
                        ),
                    ),
                )
        spec = get_builtin_tool_spec(request.tool_ref)
        if spec is not None and spec.backend == BuiltinToolBackend.LOCAL:
            return spec.invoke_local(request.payload)
        raise RuntimeError(f"Unsupported Fred tool ref: {request.tool_ref!r}")

    async def _invoke_knowledge_search(
        self, request: ToolInvocationRequest
    ) -> ToolInvocationResult:
        payload = request.payload
        nested_payload = payload.get("payload")
        nested_dict = nested_payload if isinstance(nested_payload, dict) else None
        query = payload.get("query")
        if not isinstance(query, str) and nested_dict is not None:
            query = nested_dict.get("query")
        if not isinstance(query, str) or not query.strip():
            raise RuntimeError("knowledge_search requires a non-empty query")

        top_k_raw = payload.get("top_k", 8)
        if not isinstance(top_k_raw, int) and nested_dict is not None:
            top_k_raw = nested_dict.get("top_k", 8)
        top_k = top_k_raw if isinstance(top_k_raw, int) and top_k_raw > 0 else 8

        def _no_hits(note: str) -> ToolInvocationResult:
            return ToolInvocationResult(
                tool_ref=request.tool_ref,
                blocks=(
                    ToolContentBlock(
                        kind=ToolContentKind.JSON,
                        data={"sources": [], "note": note},
                    ),
                ),
                sources=(),
            )

        runtime_context = self._binding.runtime_context
        document_context = current_turn().document_context(
            runtime_context,
            self._document_scope.intersect(
                DocumentScope.from_ids(self._bound_library_ids)
            ),
        )
        if (
            document_context.document_scope.is_empty
            and not document_context.attachment_ids
        ):
            return _no_hits("The document selection is empty.")
        client = self._search_client

        async def chunks(*, document_uid: str, limit: int) -> list[VectorSearchHit]:
            return await client.get_document_chunks(
                document_uid=document_uid,
                limit=limit,
                document_context=document_context,
            )

        hits = await client.search(
            question=query,
            document_context=document_context,
            top_k=top_k,
            search_policy=get_search_policy(runtime_context),
        )
        hits = await repair_table_hits(hits, chunks)

        # Only expose the fields the LLM needs for citation and reasoning.
        # URL and operational fields are excluded to prevent the model from
        # reproducing broken or internal paths in its reply.
        _LLM_FIELDS = {
            "uid",
            "title",
            "content",
            "file_name",
            "folder_path",
            "is_attachment",
            "page",
            "section",
            "score",
        }

        def _llm_slice(hit: VectorSearchHit) -> dict[str, object]:
            return {
                k: v for k, v in hit.model_dump(mode="json").items() if k in _LLM_FIELDS
            }

        # `sources` is narrowed separately from the model-visible content: never
        # a dataset pointer chunk (no real content to cite), and never a hit
        # that's noise relative to the best match in this call
        # (RAG-DATASET-DISCOVERY-RFC.md §7). This builtin tool predates
        # capability config fields, so unlike document_access's
        # `min_source_score_ratio`, the ratio here is the shared default, not
        # yet independently tunable per agent instance.
        return ToolInvocationResult(
            tool_ref=request.tool_ref,
            blocks=(
                ToolContentBlock(
                    kind=ToolContentKind.JSON,
                    data={
                        "query": query,
                        "hits": [_llm_slice(hit) for hit in hits],
                    },
                ),
                ToolContentBlock.document_context(select_content_document_uids(hits)),
            ),
            sources=select_citable_sources(hits),
        )

    async def _invoke_similarity_search(
        self, request: ToolInvocationRequest
    ) -> ToolInvocationResult:
        payload = request.payload
        nested_payload = payload.get("payload")
        nested_dict = nested_payload if isinstance(nested_payload, dict) else None

        def _field(key, default=None):
            value = payload.get(key, default)
            if value is None and nested_dict is not None:
                value = nested_dict.get(key, default)
            return value

        anchor = _field("anchor")
        if not isinstance(anchor, str) or not anchor.strip():
            raise RuntimeError(
                "knowledge_similarity_search requires a non-empty anchor"
            )

        document_uids = _field("document_uids")
        if not isinstance(document_uids, list) or not document_uids:
            raise RuntimeError(
                "knowledge_similarity_search requires a non-empty document_uids list"
            )

        top_k_raw = _field("top_k", 10)
        top_k = top_k_raw if isinstance(top_k_raw, int) and top_k_raw > 0 else 10
        rerank = bool(_field("rerank", True))
        min_score = _field("min_score")
        min_score = min_score if isinstance(min_score, (int, float)) else None

        # Delegates to RuntimeServices.document_similarity — the same port the
        # document_similarity capability uses (RUNTIME-EXECUTION-CONTRACT.md
        # §8.60) — so scope-narrowing and general_only enforcement live once.
        try:
            result = await self._similarity_port.find_similar(
                anchor,
                document_uids=[str(uid) for uid in document_uids],
                top_k=top_k,
                rerank=rerank,
                min_score=min_score,
            )
        except DocumentScopeRefusedError as exc:
            raise RuntimeError(
                "knowledge_similarity_search: none of the requested documents "
                f"are in scope for this conversation ({', '.join(exc.requested_uids)})"
            ) from exc
        hits = result.hits

        _LLM_FIELDS = {
            "uid",
            "title",
            "content",
            "file_name",
            "page",
            "section",
            "score",
        }

        def _llm_slice(hit: VectorSearchHit) -> dict[str, object]:
            return {
                k: v for k, v in hit.model_dump(mode="json").items() if k in _LLM_FIELDS
            }

        return ToolInvocationResult(
            tool_ref=request.tool_ref,
            blocks=(
                ToolContentBlock(
                    kind=ToolContentKind.JSON,
                    data={
                        "anchor": anchor,
                        "hits": [_llm_slice(hit) for hit in hits],
                    },
                ),
                ToolContentBlock.document_context(select_content_document_uids(hits)),
            ),
            # min_score_ratio=0.0: every hit here already matched the caller's
            # explicit anchor/document_uids, so only the dataset-pointer filter
            # applies — mirrors document_similarity/capability.py's same call.
            sources=select_citable_sources(hits, min_score_ratio=0.0),
        )

    async def _invoke_traces_summarize_conversation(
        self, request: ToolInvocationRequest
    ) -> ToolInvocationResult:
        payload = request.payload
        session_id = (
            _coerce_optional_string(payload.get("fred_session_id"))
            or _coerce_optional_string(payload.get("session_id"))
            or self._binding.runtime_context.session_id
        )
        trace_limit = _positive_int(payload.get("trace_limit"), default=50, maximum=200)
        top_spans = _positive_int(payload.get("top_spans"), default=10, maximum=50)
        include_timeline = bool(payload.get("include_timeline", True))

        query_filters = {
            "space_id": self._binding.portable_context.space_id,
            "fred_session_id": session_id,
            "agent_name": _coerce_optional_string(payload.get("agent_name")),
            "agent_id": _coerce_optional_string(payload.get("agent_id")),
            "team_id": _coerce_optional_string(payload.get("team_id"))
            or self._settings.team_id,
            "user_name": _coerce_optional_string(payload.get("user_name")),
            "trace_limit": trace_limit,
            "top_spans": top_spans,
            "include_timeline": include_timeline,
        }

        if _langfuse_credentials() is None:
            logger.info(
                "summarize_conversation skipped: Langfuse credentials are not configured."
            )
            return ToolInvocationResult(
                tool_ref=request.tool_ref,
                blocks=(
                    ToolContentBlock(
                        kind=ToolContentKind.TEXT,
                        text=(
                            "Performance trace summary is not enabled in this environment "
                            "(Langfuse is not configured)."
                        ),
                    ),
                    ToolContentBlock(
                        kind=ToolContentKind.JSON,
                        data={
                            "status": "disabled",
                            "reason": "langfuse_not_configured",
                            "query_filters": query_filters,
                        },
                    ),
                ),
            )

        try:
            digest = await asyncio.to_thread(
                _summarize_langfuse_conversation,
                query_filters=query_filters,
            )
        except Exception as exc:
            logger.warning(
                "summarize_conversation failed: %s",
                exc,
                exc_info=True,
            )
            return ToolInvocationResult(
                tool_ref=request.tool_ref,
                blocks=(
                    ToolContentBlock(
                        kind=ToolContentKind.TEXT,
                        text=(
                            "Langfuse summary failed. Check LANGFUSE_HOST/"
                            "LANGFUSE_PUBLIC_KEY/LANGFUSE_SECRET_KEY and trace filters."
                        ),
                    ),
                    ToolContentBlock(
                        kind=ToolContentKind.JSON,
                        data={
                            "status": "error",
                            "error": str(exc),
                            "query_filters": query_filters,
                        },
                    ),
                ),
                failure=ToolFailure(code=ToolFailureCode.unexpected),
            )

        return ToolInvocationResult(
            tool_ref=request.tool_ref,
            blocks=(
                ToolContentBlock(
                    kind=ToolContentKind.TEXT,
                    text=_render_trace_digest_summary(digest),
                ),
                ToolContentBlock(
                    kind=ToolContentKind.JSON,
                    data=digest,
                ),
            ),
        )


def _narrow_scope_ids(
    outer: Sequence[str] | None, inner: Sequence[str] | None
) -> list[str] | None:
    """
    Bound one scope level (`inner`) by a broader one (`outer`) — the pilot's
    scoping-precedence primitive (CAPAB-01 #1906).

    Semantics (empty/None = "no bound at this level"):
    - `inner` empty  → inherit `outer` unchanged;
    - `outer` empty  → `outer` is unbounded, so keep `inner` as-is;
    - both present   → intersection, so the result is a subset of BOTH.

    Used at the adapter seam to enforce `params ⊆ session_binding`; the
    capability uses the same primitive to enforce
    `turn_option ⊆ capability_config`. Chained, they give
    `turn_option ⊆ capability_config ⊆ session_binding`.
    """

    if not inner:
        return list(outer) if outer else None
    if not outer:
        return list(inner)
    allowed = set(outer)
    return [value for value in inner if value in allowed]


def _ensure_uid_in_turn_scope(
    runtime_context: RuntimeContext | None,
    document_uid: str,
    bound: DocumentScope = DocumentScope(),
) -> DocumentAccessContext:
    """Reject obvious misses locally; KF verifies placement and live document facts."""
    if runtime_context is None:
        raise AuthorityLostError()
    authority = current_turn()
    context = authority.document_context(runtime_context, bound)
    if document_uid in {str(uid) for uid in context.attachment_ids}:
        return context
    if document_uid in {
        str(item.document_id) for item in authority.binding.attachments
    }:
        raise DocumentScopeRefusedError(
            "Attachment access is disabled for this turn", requested_uids=[document_uid]
        )
    for selection in context.document_scope.selections:
        # A selection with folders or exempt spaces needs placement: KF decides.
        if (
            not selection.folder_ids
            and not selection.exempt_space_ids
            and document_uid not in {str(id) for id in selection.document_ids}
        ):
            raise DocumentScopeRefusedError(
                "the requested document is outside the document selection",
                requested_uids=[document_uid],
            )
    return context


class DocumentSearchAdapter(DocumentSearchPort):
    """Corpus search through Knowledge Flow, in the space of the admitted turn.

    The binding and token stay private (`_VectorSearchAgentShim`); the capability
    passes scope parameters, never identity. Knowledge Flow applies the admitted
    corpus and returns published documents only.
    """

    def __init__(
        self,
        *,
        binding: BoundRuntimeContext,
        settings: AgentSettingsLike,
        credentials: OutboundCredentialProvider | None = None,
        document_scope: DocumentScope = DocumentScope(),
    ) -> None:
        self._document_scope = document_scope
        self._credentials = credentials
        self._settings = settings
        self.rebind(binding)

    def rebind(self, binding: BoundRuntimeContext) -> None:
        self._binding = binding
        self._search_client = VectorSearchClient(
            agent=_VectorSearchAgentShim(
                binding=binding,
                settings=self._settings,
                credentials=self._credentials,
            )
        )

    async def search(
        self,
        query: str,
        *,
        top_k: int = 8,
        document_scope: DocumentScope | None = None,
        library_tag_ids: Sequence[str] | None = None,
        document_uids: Sequence[str] | None = None,
        search_policy: str | None = None,
        include_attachments: bool = True,
        include_team_documents: bool = True,
        rerank: bool = False,
    ) -> DocumentSearchResult:
        runtime_context = self._binding.runtime_context
        document_context = current_turn().document_context(
            runtime_context,
            self._document_scope.intersect(document_scope or DocumentScope()).intersect(
                DocumentScope.from_ids(library_tag_ids, document_uids)
            ),
            include_attachments=include_attachments,
            include_corpus=include_team_documents,
        )
        if (
            document_context.document_scope.is_empty
            and not document_context.attachment_ids
        ):
            return DocumentSearchResult(hits=())
        client = self._search_client

        async def chunks(*, document_uid: str, limit: int) -> list[VectorSearchHit]:
            return await client.get_document_chunks(
                document_uid=document_uid,
                limit=limit,
                document_context=document_context,
            )

        try:
            hits = await client.search(
                question=query,
                document_context=document_context,
                top_k=top_k if isinstance(top_k, int) and top_k > 0 else 8,
                search_policy=search_policy or get_search_policy(runtime_context),
                rerank=rerank,
            )
            hits = await repair_table_hits(list(hits), chunks)
        except Exception as exc:
            raise _wrap_document_port_error(exc) from exc
        return DocumentSearchResult(hits=tuple(hits))


class DocumentSimilarityAdapter(DocumentSimilarityPort):
    """
    Runtime adapter behind `RuntimeServices.document_similarity`
    (KF-SIMILARITY-SEARCH).

    Same private-binding doctrine as `DocumentSearchAdapter`: the binding and
    access token stay inside the shim/client and never cross into
    `CapabilityContext`; the capability passes scope PARAMETERS only.

    The scope seam differs in one way that matters. Under `search(...)` the
    document uids come from the capability's own config, so narrowing them is a
    formality. Here they come from the MODEL, on the call - so this seam is the
    only thing standing between an LLM-named uid and a document outside the
    conversation's scope. Knowledge Flow's per-document ReBAC still gates real
    authorization, but that would leave the agent reading documents the user
    did not put in this conversation. An intersection that comes back empty
    therefore raises a scope refusal rather than calling Knowledge Flow untargeted,
    which is what an empty target list would mean downstream.
    """

    def __init__(
        self,
        *,
        binding: BoundRuntimeContext,
        settings: AgentSettingsLike,
        credentials: OutboundCredentialProvider | None = None,
    ) -> None:
        self._credentials = credentials
        self._settings = settings
        self.rebind(binding)

    def rebind(self, binding: BoundRuntimeContext) -> None:
        self._binding = binding
        self._search_client = VectorSearchClient(
            agent=_VectorSearchAgentShim(
                binding=binding,
                settings=self._settings,
                credentials=self._credentials,
            )
        )

    async def find_similar(
        self,
        anchor: str,
        *,
        document_uids: Sequence[str],
        top_k: int = 10,
        rerank: bool = True,
        min_score: float | None = None,
    ) -> DocumentSearchResult:
        runtime_context = self._binding.runtime_context
        # Corpus retrieval turned off for the turn is off for every corpus tool;
        # naming target uids does not opt back in.
        if get_rag_knowledge_scope(runtime_context) == "general_only":
            return DocumentSearchResult(hits=())

        valid_uids = []
        for uid in document_uids:
            try:
                UUID(uid)
            except ValueError:
                logger.debug("Ignoring invalid document similarity identifier: %r", uid)
            else:
                valid_uids.append(uid)
        if not valid_uids:
            return DocumentSearchResult(hits=())

        effective_uids = _narrow_scope_ids(
            get_document_uids(runtime_context), valid_uids
        )
        if not effective_uids:
            # Raising, not returning no hits: an empty result is
            # indistinguishable from a genuine no-match, and the model would
            # report "nothing resembles this" about a document never searched.
            raise DocumentScopeRefusedError(
                "none of the requested documents are in scope for this conversation",
                requested_uids=document_uids,
            )

        top_k = top_k if isinstance(top_k, int) and top_k > 0 else 10

        try:
            document_context = current_turn().document_context(
                runtime_context,
                DocumentScope.from_ids(document_ids=effective_uids),
                include_attachments=False,
                include_corpus=True,
            )
            hits = await self._search_client.search(
                question=anchor,
                document_context=document_context,
                top_k=top_k,
                rerank=rerank,
                min_score=min_score,
                read_timeout=float(
                    get_runtime_context().config.timeouts.similarity_read
                ),
                transient_retry=True,
            )
        except Exception as exc:
            # Same SDK-typed mapping the other document adapters apply, so the
            # capability can render a `failure` result without importing httpx.
            raise _wrap_document_port_error(exc) from exc
        return DocumentSearchResult(hits=tuple(hits))


class AgentConfigAssetsAdapter(AgentAssetPort):
    """
    Runtime adapter behind `RuntimeServices.agent_assets` (#1903, RFC §3.4/§3.8).

    Stores one agent instance's capability config assets under the KF path
    `teams/{team}/agents/{agent_instance_id}/config/{key}` through the unified
    `/fs` routes. The team and agent instance come from the privately-captured
    binding/settings — a capability only ever names the slot-relative `key`, so
    it can never write outside its own instance's config area. KF-side, reads
    are team-membership-gated (any user chatting with the agent) and writes
    require the team resource-update permission (`ScopedAreaFilesystem`).

    The frontend mirrors this path in one place to let an administrator download
    a configured asset (`features/capabilities/ppt_filler/templateDownload.ts`).
    Each side pins the literal for itself — here in
    `test_agent_config_assets_path.py`, there in `templateDownload.test.ts` — so
    neither can drift unnoticed. No test compares the two, so a deliberate change
    here means editing that helper as well; its own test names this one.
    """

    def __init__(
        self,
        *,
        binding: BoundRuntimeContext,
        settings: AgentSettingsLike,
        credentials: OutboundCredentialProvider | None = None,
    ) -> None:
        self._credentials = credentials
        self._settings = settings
        self._binding = binding
        self._client = KfWorkspaceClient(
            agent=_WorkspaceAgentShim(
                binding=binding,
                settings=settings,
                credentials=self._credentials,
            )
        )

    def _config_path(self, key: str) -> str:
        team = (
            getattr(self._binding.runtime_context, "team_id", None)
            or self._settings.team_id
        )
        instance = getattr(self._binding.runtime_context, "agent_instance_id", None)
        if not team or not instance:
            raise RuntimeError(
                "Agent-config assets require a team and an agent instance in "
                "the session context."
            )
        parts = [p for p in key.strip().replace("\\", "/").split("/") if p]
        if not parts or ".." in parts:
            raise ValueError(f"Invalid agent asset key: {key!r}")
        return f"teams/{team}/agents/{instance}/config/{'/'.join(parts)}"

    async def store(
        self,
        key: str,
        content: bytes,
        *,
        content_type: str | None = None,
        filename: str | None = None,
    ) -> str:
        await self._client.fs_upload(
            self._config_path(key),
            content,
            filename or key.rsplit("/", 1)[-1],
            content_type=content_type,
        )
        return key

    async def fetch(self, key: str) -> bytes:
        blob = await self._client.fs_download_blob(self._config_path(key))
        return blob.bytes

    async def delete(self, key: str) -> None:
        try:
            await self._client.fs_delete(self._config_path(key))
        except WorkspaceRetrievalError:
            # Idempotent: deleting an asset that's already gone is a no-op, not an error.
            pass


class DocumentContentAdapter(DocumentContentPort):
    """
    Runtime adapter behind `RuntimeServices.document_content` (#1903).

    Fetches a corpus document's ORIGINAL bytes by uid with the acting user's
    identity (KF enforces document-level access). Same doctrine as
    `DocumentSearchAdapter`: the binding/token stay private; the capability
    passes only the document uid.
    """

    def __init__(
        self,
        *,
        binding: BoundRuntimeContext,
        settings: AgentSettingsLike,
        credentials: OutboundCredentialProvider | None = None,
    ) -> None:
        self._binding = binding
        self._credentials = credentials
        self._client = KfDocumentClient(
            agent=_VectorSearchAgentShim(
                binding=binding,
                settings=settings,
                credentials=self._credentials,
            )
        )

    async def fetch_image_preview(self, document_uid: str):
        return await self._client.fetch_image_preview(
            document_uid=document_uid,
            document_context=current_turn().document_context(
                self._binding.runtime_context
            ),
        )

    async def fetch_raw(self, document_uid: str) -> DocumentRawContent:
        blob = await self._client.fetch_raw_content(document_uid=document_uid)
        return DocumentRawContent(
            content=blob.bytes,
            content_type=blob.content_type,
            filename=blob.filename,
        )


class DocumentFolderAdapter(DocumentFolderPort):
    """
    Runtime adapter behind `RuntimeServices.document_folders` (#1903).

    Resolves an author folder string to a DOCUMENT tag id in the bound space:
    the agent's team when one is set, else the acting user's personal space —
    the same scoping rule Kea's `_KfTagFolderResolver` applied.
    """

    def __init__(
        self,
        *,
        binding: BoundRuntimeContext,
        settings: AgentSettingsLike,
        credentials: OutboundCredentialProvider | None = None,
    ) -> None:
        self._credentials = credentials
        self._settings = settings
        self._client = KfTagClient(
            agent=_VectorSearchAgentShim(
                binding=binding,
                settings=settings,
                credentials=self._credentials,
            )
        )

    async def resolve_folder(self, folder: str) -> str | None:
        team_id = self._settings.team_id
        scoped_team = bool(team_id) and not is_personal_team_id(team_id)
        return await self._client.resolve_folder(
            folder,
            owner_filter=OwnerFilter.TEAM if scoped_team else OwnerFilter.PERSONAL,
            team_id=team_id if scoped_team else None,
        )

    async def list_folder_documents(
        self, folder_tag_id: str
    ) -> tuple[FolderDocumentEntry, ...]:
        pairs = await self._client.browse_documents_by_tag(folder_tag_id)
        return tuple(
            FolderDocumentEntry(document_uid=uid, document_name=name)
            for uid, name in pairs
        )


_URL_IN_TEXT = re.compile(r"https?://\S+")
_REDACTED_URL = "[redacted url]"


def _redact_urls(text: str) -> str:
    """Strip absolute URLs from text destined for the model or chat history.

    Why it exists:
    - downstream error strings name internal service hosts, ports and routes.
      They travel further than a log line: `_document_tool_failure` renders them
      into the tool result the LLM reads and the trace block that is persisted.

    The placeholder is not angle-bracketed: the chat renderer treats
    `<redacted-url>` as an unknown HTML tag and drops it, leaving what looks
    like a truncated error.

    How to use it:
    - `detail = _redact_urls(str(exc))`
    """
    return _URL_IN_TEXT.sub(_REDACTED_URL, text).strip()


def _wrap_document_port_error(exc: Exception) -> DocumentPortCallError:
    """
    Map an httpx transport failure onto the SDK-typed `DocumentPortCallError`
    so capabilities can render an actionable `failure` tool result without
    importing the adapter's HTTP stack.
    """

    run_stop = unwrap_run_stop_error(exc)
    if run_stop is not None:
        raise run_stop from None

    timed_out = isinstance(exc, httpx.TimeoutException)
    status_code = None
    body: object = None
    if isinstance(exc, httpx.HTTPStatusError):
        status_code = exc.response.status_code
        try:
            body = exc.response.json()
        except (ValueError, httpx.ResponseNotRead):
            body = None
    # Every document port calls Knowledge Flow through `KfBaseClient`, whose
    # address is the configured Knowledge Flow service.
    failure = reported_failure(
        FredService.KNOWLEDGE_FLOW,
        status_code,
        body,
        timed_out=timed_out,
        unreachable=isinstance(exc, httpx.ConnectError),
    )
    # `str(exc)` on an httpx error embeds the full request URL — for
    # HTTPStatusError, "Client error '401 Unauthorized' for url
    # 'http://knowledge-flow:8111/knowledge-flow/v2/documents/search'". This detail
    # is rendered into the model-facing tool message AND persisted in chat
    # history, so the internal service host, port and route would reach the LLM
    # context and the trace of every user who triggers a downstream failure.
    # Status and exception type carry the diagnosis without the topology.
    detail = _redact_urls(str(exc).strip()) or type(exc).__name__
    return DocumentPortCallError(
        detail, timed_out=timed_out, status_code=status_code, failure=failure
    )


class DocumentTreeAdapter(DocumentTreePort):
    """Corpus-only tree with the same private turn authority as document search."""

    def __init__(
        self,
        *,
        binding: BoundRuntimeContext,
        settings: AgentSettingsLike,
        credentials: OutboundCredentialProvider | None = None,
    ) -> None:
        self._credentials = credentials
        self._settings = settings
        self.rebind(binding)

    def rebind(self, binding: BoundRuntimeContext) -> None:
        self._binding = binding
        self._client = KfDocumentClient(
            agent=_VectorSearchAgentShim(
                binding=binding,
                settings=self._settings,
                credentials=self._credentials,
            )
        )

    async def tree(
        self,
        *,
        folder_id: str | None = None,
        document_scope: DocumentScope | None = None,
        limit: int = 1000,
    ) -> DocumentTreeResult:
        runtime_context = self._binding.runtime_context
        if get_rag_knowledge_scope(runtime_context) == "general_only":
            return DocumentTreeResult()
        document_context = current_turn().document_context(
            runtime_context,
            document_scope or DocumentScope(),
            include_attachments=False,
            include_corpus=True,
        )
        try:
            return await self._client.tree(
                folder_id=folder_id,
                document_context=document_context,
                limit=limit,
            )
        except Exception as exc:
            raise _wrap_document_port_error(exc) from exc


def _document_source(document_uid: str, context: DocumentAccessContext) -> LinkPart:
    """Describe a successful read; attachments retain their conversation boundary."""
    uid = str(UUID(document_uid))
    if UUID(uid) in context.attachment_ids:
        attachment = next(
            item
            for item in current_turn().binding.attachments
            if str(item.document_id) == uid
        )
        return LinkPart(
            kind=LinkKind.download,
            href=(
                f"/control-plane/v1/spaces/{context.space_id}"
                f"/sessions/{context.conversation_id}/attachments/{uid}/content"
            ),
            title=attachment.name,
            file_name=attachment.name,
            mime=attachment.mime,
            document_uid=uid,
            content_id=str(attachment.content_id),
        )
    return LinkPart(
        kind=LinkKind.citation,
        href=f"/documents/{uid}",
        title="Document",
        document_uid=uid,
    )


class DocumentSummarizeAdapter(DocumentSummarizePort):
    """Summarize within the turn selection; KF checks space and publication."""

    def __init__(
        self,
        *,
        binding: BoundRuntimeContext,
        settings: AgentSettingsLike,
        credentials: OutboundCredentialProvider | None = None,
        document_scope: DocumentScope = DocumentScope(),
    ) -> None:
        self._document_scope = document_scope
        self._credentials = credentials
        self._settings = settings
        self.rebind(binding)

    def rebind(self, binding: BoundRuntimeContext) -> None:
        self._binding = binding
        self._client = KfDocumentClient(
            agent=_VectorSearchAgentShim(
                binding=binding,
                settings=self._settings,
                credentials=self._credentials,
            )
        )

    async def summarize(
        self,
        document_uid: str,
        *,
        instruction: str | None = None,
        max_chars: int = 2000,
    ) -> DocumentSummaryResult:
        document_context = _ensure_uid_in_turn_scope(
            self._binding.runtime_context, document_uid, self._document_scope
        )
        try:
            result = await self._client.summarize(
                document_uid=document_uid,
                document_context=document_context,
                instruction=instruction,
                max_chars=max_chars,
            )
        except httpx.HTTPError as exc:
            raise _wrap_document_port_error(exc) from exc
        return DocumentSummaryResult(
            document_uid=result.document_uid,
            source=_document_source(document_uid, document_context),
            summary=result.summary,
            shrunk_for_budget=result.shrunk_for_budget,
            keywords=tuple(result.keywords),
        )


# Built-in page size when a caller (or its capability config) requests none.
DEFAULT_MARKDOWN_PAGE_CHARS = 8000


_MARKDOWN_SMALL_TAIL_FRACTION = 0.10


def _slice_window(
    text: str, *, offset: int, max_chars: int
) -> tuple[str, int, int | None, int]:
    """Pure `[start:start+max_chars]` slice of `text`, shared by every port
    that paginates a whole-text fetch (`DocumentMarkdownPort`, `TeamWikiPort`).
    Clamped defensively: a negative offset starts at 0, a non-positive
    `max_chars` falls back to `DEFAULT_MARKDOWN_PAGE_CHARS`, and an offset past
    the end yields an empty final slice with `next_offset=None` (never an
    exception). Returns `(slice, actual_start, next_offset, total_chars)`.
    """

    if offset < 0:
        offset = 0
    if max_chars <= 0:
        max_chars = DEFAULT_MARKDOWN_PAGE_CHARS
    total = len(text)
    start = min(offset, total)
    end = min(start + max_chars, total)
    if end < total and total - end <= int(max_chars * _MARKDOWN_SMALL_TAIL_FRACTION):
        end = total
    return text[start:end], start, (end if end < total else None), total


def paginate_markdown(
    *, document_uid: str, full: str, offset: int, max_chars: int
) -> DocumentMarkdownResult:
    """Slice one page out of a document's full markdown (DOCREAD-01).

    Pure function (no I/O) so the pagination contract — clamped bounds and the
    `next_offset` end-of-document signal — is unit-testable without a live
    Knowledge Flow.
    """

    text, start, next_offset, total = _slice_window(
        full, offset=offset, max_chars=max_chars
    )
    return DocumentMarkdownResult(
        document_uid=document_uid,
        text=text,
        offset=start,
        next_offset=next_offset,
        total_chars=total,
    )


class DocumentMarkdownAdapter(DocumentMarkdownPort):
    """Read published markdown in the turn space; cache pages until rebind."""

    def __init__(
        self,
        *,
        binding: BoundRuntimeContext,
        settings: AgentSettingsLike,
        credentials: OutboundCredentialProvider | None = None,
        document_scope: DocumentScope = DocumentScope(),
    ) -> None:
        self._document_scope = document_scope
        self._credentials = credentials
        self._settings = settings
        self.rebind(binding)

    def rebind(self, binding: BoundRuntimeContext) -> None:
        self._binding = binding
        self._client = KfDocumentClient(
            agent=_VectorSearchAgentShim(
                binding=binding,
                settings=self._settings,
                credentials=self._credentials,
            )
        )
        self._cache: dict[
            tuple[str, DocumentAccessContext], MarkdownDocumentResult
        ] = {}

    async def fetch_markdown(
        self,
        document_uid: str,
        *,
        offset: int = 0,
        max_chars: int = DEFAULT_MARKDOWN_PAGE_CHARS,
    ) -> DocumentMarkdownResult:
        document_context = _ensure_uid_in_turn_scope(
            self._binding.runtime_context, document_uid, self._document_scope
        )
        cache_key = (document_uid, document_context)
        full = self._cache.get(cache_key)
        if full is None:
            try:
                full = await self._client.fetch_markdown(
                    document_uid=document_uid,
                    document_context=document_context,
                )
            except httpx.HTTPError as exc:
                raise _wrap_document_port_error(exc) from exc
            self._cache[cache_key] = full
        source = _document_source(document_uid, document_context)
        if full.file_name:
            source = source.model_copy(
                update={"title": full.file_name, "file_name": full.file_name}
            )
        return paginate_markdown(
            document_uid=document_uid,
            full=full.content,
            offset=offset,
            max_chars=max_chars,
        ).model_copy(update={"source": source})


class DocumentExtractionAdapter(DocumentExtractionPort):
    """Extract within the turn selection; KF owns the exhaustive map-reduce."""

    def __init__(
        self,
        *,
        binding: BoundRuntimeContext,
        settings: AgentSettingsLike,
        credentials: OutboundCredentialProvider | None = None,
        document_scope: DocumentScope = DocumentScope(),
    ) -> None:
        self._document_scope = document_scope
        self._credentials = credentials
        self._settings = settings
        self.rebind(binding)

    def rebind(self, binding: BoundRuntimeContext) -> None:
        self._binding = binding
        self._client = KfDocumentClient(
            agent=_VectorSearchAgentShim(
                binding=binding,
                settings=self._settings,
                credentials=self._credentials,
            )
        )

    async def extract(
        self, document_uid: str, *, instruction: str
    ) -> DocumentExtractionResult:
        document_context = _ensure_uid_in_turn_scope(
            self._binding.runtime_context, document_uid, self._document_scope
        )
        try:
            result = await self._client.extract(
                document_uid=document_uid,
                document_context=document_context,
                instruction=instruction,
            )
        except httpx.HTTPError as exc:
            raise _wrap_document_port_error(exc) from exc
        return DocumentExtractionResult(
            document_uid=result.document_uid,
            source=_document_source(document_uid, document_context),
            extraction=result.extraction,
            item_count=result.item_count,
            chunks_processed=result.chunks_processed,
            truncated=result.truncated,
        )


class FredMcpToolProvider(ToolProviderPort):
    """Expose configured MCPs and the selected, space-bound native Control Plane MCP services."""

    def __init__(
        self,
        *,
        binding: BoundRuntimeContext,
        settings: AgentSettingsLike,
        credentials: OutboundCredentialProvider | None = None,
        document_scope: DocumentScope = DocumentScope(),
        process_authoring: bool = False,
        project_process: bool = False,
        document_organization: bool = False,
        control_plane_url: str | None = None,
        capabilities: Sequence[AgentCapability] = (),
        filesystem: BaseFilesystem | None = None,
    ) -> None:
        self._settings = settings
        # The agent's capabilities and the conversation files, which hold the
        # drafts a proposed action may name.
        self._capabilities = tuple(capabilities)
        self._filesystem = filesystem
        # Native Control Plane MCP services: (URL segment, trusted server id).
        self._native_services = tuple(
            service
            for service, selected in (
                (("process-assistant", "process_authoring"), process_authoring),
                (("project-process", "project_process"), project_process),
                (("documents", "document_organization"), document_organization),
            )
            if selected
        )
        self._native = bool(self._native_services)
        self._control_plane_url = control_plane_url
        self._native_tools: tuple[BaseTool, ...] | None = None
        self._agent = _McpRuntimeAgentShim(
            binding=binding,
            settings=settings,
            credentials=credentials,
            document_scope=document_scope,
        )
        self._mcp_runtime: MCPRuntime | None = None

    def bind(self, binding: BoundRuntimeContext) -> None:
        self._agent.rebind(binding)
        self._native_tools = None

    async def activate(self) -> None:
        if self._has_configured_servers():
            if self._mcp_runtime is None:
                self._mcp_runtime = MCPRuntime(agent=self._agent)
            await self._mcp_runtime.init()
        if self._native and self._native_tools is None:
            from fred_runtime.common.context_aware_tool import ContextAwareTool
            from fred_runtime.common.native_service_mcp import (
                load_native_service_tools,
            )
            from fred_runtime.conversation_filesystem import (
                ConversationFilesystemService,
            )
            from fred_runtime.runtime_support.conversation_drafts import (
                conversation_drafts,
            )

            context = self._agent.runtime_context
            if (
                not self._control_plane_url
                or not context.space_id
                or not context.session_id
            ):
                raise RuntimeError(
                    "Native Control Plane services require Control Plane and a bound conversation."
                )
            workspace = (
                ConversationFilesystemService(
                    self._filesystem, context.session_id
                ).scratchpad()
                if self._filesystem is not None
                else None
            )
            drafts = (
                partial(
                    conversation_drafts,
                    self._capabilities,
                    workspace,
                    session_id=context.session_id,
                    user_id=context.user_id,
                    agent_instance_id=context.agent_instance_id,
                )
                if context.user_id and context.agent_instance_id
                else None
            )
            credentials = resolve_credential_provider(
                explicit=self._agent.credential_provider,
                person_token_getter=partial(_workspace_access_token, context),
            )
            native_tools: tuple[BaseTool, ...] = ()
            for service, server_id in self._native_services:
                native_tools += await load_native_service_tools(
                    control_plane_url=self._control_plane_url,
                    space_id=context.space_id,
                    session_id=context.session_id,
                    credentials=credentials,
                    service=service,
                    server_id=server_id,
                    language=context.language,
                    drafts=drafts,
                )
            # Use the same result/error boundary as other MCP tools: the raw
            # LangChain MCP artifact is not a Fred ToolInvocationResult.
            self._native_tools = tuple(
                ContextAwareTool(
                    tool,
                    lambda: self._agent.runtime_context,
                    lambda: self._settings,
                )
                for tool in native_tools
            )

    def get_tools(self) -> tuple[BaseTool, ...]:
        if self._has_configured_servers() and self._mcp_runtime is None:
            raise RuntimeError(
                "FredMcpToolProvider must be activated before requesting tools."
            )
        if self._native and self._native_tools is None:
            raise RuntimeError(
                "Native Control Plane MCP must be activated before requesting tools."
            )
        return (
            tuple(self._mcp_runtime.get_tools())
            if self._mcp_runtime is not None
            else ()
        ) + (self._native_tools or ())

    async def aclose(self) -> None:
        if self._mcp_runtime is not None:
            await self._mcp_runtime.aclose()
            self._mcp_runtime = None
        self._native_tools = None

    def _has_configured_servers(self) -> bool:
        return bool(
            getattr(self._settings, "active_mcp_servers", ())
            or getattr(self._settings, "managed_mcp_bindings", ())
        )


class FredWorkspaceFs(WorkspaceFsPort):
    """Publish conversation deliverables through the authoritative CP catalogue."""

    def __init__(
        self,
        *,
        binding: BoundRuntimeContext,
        credentials: OutboundCredentialProvider | None = None,
    ) -> None:
        self._binding = binding
        self._credentials = credentials

    def bind(self, binding: BoundRuntimeContext) -> None:
        self._binding = binding

    def _base(self) -> str:
        context = self._binding.runtime_context
        # Files belong to the conversation's space, where the agent runs.
        space_id = context.space_id
        if not context.session_id or not space_id:
            raise RuntimeError("Publishing requires a bound conversation")
        return (
            f"/spaces/{quote(space_id, safe='')}"
            f"/sessions/{quote(context.session_id, safe='')}/files"
        )

    def _target(self, path: str) -> tuple[str, str]:
        base = self._base()
        prefix = f"outputs/{self._binding.runtime_context.session_id}/"
        if not path.startswith(prefix):
            raise PermissionError("Artifacts must belong to the bound conversation")
        return base, path.removeprefix(prefix)

    async def _request(
        self,
        method: str,
        url: str,
        *,
        params: dict[str, str],
        files: dict[str, tuple[str, bytes, str]] | None = None,
        request_key: str | None = None,
        max_bytes: int = 16 * 1024 * 1024,
    ) -> httpx.Response:
        runtime = get_runtime_context().config
        client = runtime.control_plane_http_client
        provider = self._credentials
        if client is None or provider is None or not runtime.control_plane_url:
            raise RuntimeError(
                "Conversation files require the admitted workload credentials"
            )
        credentials = await provider.credentials()
        if not credentials.delegated:
            raise PermissionError("Conversation files require an admitted workload")
        kwargs = attach_grant({"params": params}, credentials.parameters)
        headers = outbound_context_headers()
        if credentials.authorization:
            headers["Authorization"] = credentials.authorization
        if request_key is not None:
            headers["Idempotency-Key"] = request_key

        url = f"{runtime.control_plane_url.rstrip('/')}{url}"

        # A lost response may hide a committed write. Replay once with the same
        # key, bytes and expected content; CP arbitrates pending/failed attempts.
        async def send() -> httpx.Response:
            async with client.stream(
                method,
                url,
                headers=headers,
                files=files,
                auth=M2MBearerAuth(provider)
                if isinstance(provider, DelegatedCredentialProvider)
                else httpx.USE_CLIENT_DEFAULT,
                follow_redirects=False,
                timeout=360.0,
                **kwargs,
            ) as response:
                if response.status_code == 401:
                    raise AuthorityLostError()
                if response.status_code == 403:
                    raise httpx.HTTPStatusError(
                        "Access to the requested resource was refused.",
                        request=response.request,
                        response=response,
                    )
                response.raise_for_status()
                length = response.headers.get("content-length")
                if length is not None and int(length) > max_bytes:
                    raise ValueError(
                        "Conversation file response exceeds the byte limit"
                    )
                content = bytearray()
                async for chunk in response.aiter_bytes():
                    if len(content) + len(chunk) > max_bytes:
                        raise ValueError(
                            "Conversation file response exceeds the byte limit"
                        )
                    content.extend(chunk)
                # aiter_bytes has already decoded any HTTP content encoding.
                decoded_headers = dict(response.headers)
                decoded_headers.pop("content-encoding", None)
                decoded_headers.pop("content-length", None)
                return httpx.Response(
                    response.status_code,
                    headers=decoded_headers,
                    content=bytes(content),
                    request=response.request,
                )

        try:
            return await send()
        except httpx.TransportError:
            if request_key is None and method != "GET":
                raise
            return await send()

    async def list(
        self, *, limit: int = 100, offset: int = 0
    ) -> tuple[ConversationFileEntry, ...]:
        if not 1 <= limit <= 100 or not 0 <= offset <= 10000:
            raise ValueError("Conversation file list bounds exceeded")
        response = await self._request(
            "GET", self._base(), params={"limit": str(limit), "offset": str(offset)}
        )
        rows = response.json()
        if not isinstance(rows, list) or len(rows) > limit:
            raise ValueError("Invalid conversation file list")
        return tuple(ConversationFileEntry.model_validate(row) for row in rows)

    async def read(
        self, document_id: str, *, max_bytes: int
    ) -> ConversationFileContent:
        if not 1 <= max_bytes <= 32 * 1024 * 1024:
            raise ValueError("Conversation file read bounds exceeded")
        response = await self._request(
            "GET",
            f"{self._base()}/{quote(document_id, safe='')}/content",
            params={},
            max_bytes=max_bytes,
        )
        return ConversationFileContent(
            document_id=document_id,
            content_id=str(UUID(response.headers["x-content-id"])),
            content=response.content,
        )

    async def snapshot(self, path: str) -> str | None:
        base, relative = self._target(path)
        result = await self._request(
            "GET", f"{base}/write-target", params={"path": relative}
        )
        return result.json()["current_content_id"]

    async def write(
        self,
        path: str,
        content: bytes,
        *,
        expected_content_id: str | None,
        source_content_id: str | None = None,
        request_key: str | None = None,
        content_type: str | None = None,
        title: str | None = None,
    ) -> PublishedArtifact:
        base, relative = self._target(path)
        file_name = relative.rsplit("/", 1)[-1]
        params = {"path": relative}
        if expected_content_id is not None:
            params["expected_content_id"] = expected_content_id
        if source_content_id is not None:
            params["source_content_id"] = source_content_id
            file_name = title or f"{file_name}.pdf"
        result = await self._request(
            "POST",
            base,
            params=params,
            request_key=request_key if request_key is not None else str(uuid4()),
            files={
                "file": (file_name, content, content_type or "application/octet-stream")
            },
        )
        receipt = result.json()
        document_id = receipt["document_id"]
        return PublishedArtifact(
            key=document_id,
            document_uid=document_id,
            content_id=receipt["content_id"],
            file_name=file_name,
            size=len(content),
            href=f"/control-plane/v1{base}/{document_id}/{'preview' if source_content_id else 'content'}",
            mime=content_type,
            title=title or file_name,
        )

    async def convert_office_to_pdf(
        self, content: bytes, *, suffix: str
    ) -> bytes | None:
        from fred_runtime.conversation_filesystem import ConversationFilesystemService

        session_id = self._binding.runtime_context.session_id
        runtime = get_runtime_context().config
        if not session_id or runtime.filesystem is None:
            raise RuntimeError("Conversion requires a conversation filesystem")
        return await ConversationFilesystemService(
            runtime.filesystem, session_id, fence=runtime.session_fence
        ).convert_office_to_pdf(content, suffix=suffix)


class _VectorSearchAgentShim:
    """
    Minimal object accepted by the existing Knowledge Flow clients.

    This is a deliberate bridge:
    - the new v2 runtime should not inherit from legacy agent base classes
    - the existing HTTP clients still expect an agent-like object for token and
      KPI context
    """

    def __init__(
        self,
        *,
        binding: BoundRuntimeContext,
        settings: AgentSettingsLike,
        credentials: OutboundCredentialProvider | None = None,
    ) -> None:
        self.runtime_context = binding.runtime_context
        self.agent_settings = settings
        # The provider object itself, never a credential read off it: the client
        # asks it per call, so this turn's changes are seen by calls in flight.
        self.credential_provider = credentials

    async def refresh_user_access_token(self) -> str:
        return await _refresh_runtime_context_access_token(self.runtime_context)


class _McpRuntimeAgentShim:
    """
    Minimal agent-like bridge expected by the existing MCP runtime/toolkit.

    This stays internal to the v2 adapter layer so the author-facing SDK remains
    unaware of MCP lifecycle details.
    """

    def __init__(
        self,
        *,
        binding: BoundRuntimeContext,
        settings: AgentSettingsLike,
        credentials: OutboundCredentialProvider | None = None,
        document_scope: DocumentScope = DocumentScope(),
    ) -> None:
        self._document_scope = document_scope
        self.runtime_context = binding.runtime_context
        self.agent_settings = settings
        self.credential_provider = credentials

    def document_context(self) -> str:
        return (
            current_turn()
            .document_context(self.runtime_context, self._document_scope)
            .model_dump_json()
        )

    def rebind(self, binding: BoundRuntimeContext) -> None:
        self.runtime_context = binding.runtime_context

    async def refresh_user_access_token(self) -> str:
        return await _refresh_runtime_context_access_token(self.runtime_context)


class _WorkspaceAgentShim:
    """
    Minimal bridge expected by the existing Fred workspace client.

    The v2 runtime should talk in terms of "publish this artifact". This shim
    lets Fred reuse its real workspace storage path without turning definitions
    into storage-aware classes.
    """

    def __init__(
        self,
        *,
        binding: BoundRuntimeContext,
        settings: AgentSettingsLike,
        credentials: OutboundCredentialProvider | None = None,
    ) -> None:
        self.runtime_context = binding.runtime_context
        self.agent_settings = settings
        self.credential_provider = credentials

    def rebind(self, binding: BoundRuntimeContext) -> None:
        self.runtime_context = binding.runtime_context

    async def refresh_user_access_token(self) -> str:
        return await _refresh_runtime_context_access_token(self.runtime_context)


async def _workspace_access_token(runtime_context: RuntimeContext) -> str:
    current = runtime_context.access_token
    if isinstance(current, str) and current:
        return current
    return await _refresh_runtime_context_access_token(runtime_context)


async def _refresh_runtime_context_access_token(runtime_context: RuntimeContext) -> str:
    refresh_token = runtime_context.refresh_token
    if not refresh_token:
        raise RuntimeError(
            "Cannot refresh user access token: refresh_token missing from runtime context."
        )

    token_url = get_token_endpoint()
    client_id = get_keycloak_client_id()
    if not token_url:
        raise RuntimeError("User security token endpoint is not configured.")
    if not client_id:
        raise RuntimeError("User security client_id is not configured for Keycloak.")

    payload = await refresh_user_access_token_from_keycloak(
        token_url=token_url,
        client_id=client_id,
        refresh_token=refresh_token,
    )

    new_access_token = payload.get("access_token")
    raw_refresh = payload.get("refresh_token")
    new_refresh_token: str = (
        raw_refresh if isinstance(raw_refresh, str) and raw_refresh else refresh_token
    )
    # Defence in depth only — `_validated_token_payload` inside the refresher
    # already guarantees a non-empty string `access_token`, so this cannot fire
    # today; it exists for a future caller that bypasses that validation.
    if not isinstance(new_access_token, str) or not new_access_token:
        raise RuntimeError(
            "Keycloak refresh response did not include a valid access_token."
        )

    runtime_context.access_token = new_access_token
    runtime_context.refresh_token = new_refresh_token

    expires_at = payload.get("expires_at_timestamp")
    if isinstance(expires_at, (int, float)):
        runtime_context.access_token_expires_at = int(expires_at)

    return new_access_token


def _coerce_optional_string(value: object) -> str | None:
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, str):
        cleaned = value.strip()
        return cleaned or None
    if isinstance(value, int | float):
        return None if value == 0 else str(value)
    return str(value)


def _positive_int(value: object, *, default: int, maximum: int | None = None) -> int:
    if not isinstance(value, int) or value <= 0:
        return default
    if maximum is not None and value > maximum:
        return maximum
    return value


def _render_trace_digest_summary(digest: dict[str, object]) -> str:
    status = str(digest.get("status") or "unknown")
    if status != "ok":
        return (
            f"Langfuse conversation summary status={status}. "
            "No matching trace was found with the requested filters."
        )

    selected = digest.get("selected_trace")
    selected_trace = selected if isinstance(selected, dict) else {}
    trace_id = str(selected_trace.get("trace_id") or "n/a")
    agent_name = str(selected_trace.get("agent_name") or "n/a")
    session_id = str(selected_trace.get("fred_session_id") or "n/a")
    bottleneck = str(digest.get("bottleneck") or "unknown")
    bottleneck_ms = _safe_int(digest.get("bottleneck_ms"))
    tool_total_ms = _safe_int(digest.get("tool_total_ms"))
    model_total_ms = _safe_int(digest.get("model_total_ms"))
    await_total_ms = _safe_int(digest.get("await_human_total_ms"))
    trace_total_ms = _safe_int(digest.get("trace_total_ms"))
    unclassified_total_ms = _safe_int(digest.get("unclassified_total_ms"))
    instrumentation_gap = bool(digest.get("instrumentation_gap_detected"))
    return (
        "Conversation trace summary:\n"
        f"- trace_id: {trace_id}\n"
        f"- agent: {agent_name}\n"
        f"- fred_session_id: {session_id}\n"
        f"- bottleneck: {bottleneck} ({bottleneck_ms} ms)\n"
        f"- trace_total_ms: {trace_total_ms}\n"
        f"- model_total_ms: {model_total_ms}\n"
        f"- tool_total_ms: {tool_total_ms}\n"
        f"- await_human_total_ms: {await_total_ms}\n"
        f"- unclassified_total_ms: {unclassified_total_ms}\n"
        f"- instrumentation_gap_detected: {str(instrumentation_gap).lower()}"
    )


def _summarize_langfuse_conversation(
    *,
    query_filters: dict[str, object],
) -> dict[str, object]:
    credentials = _langfuse_credentials()
    if credentials is None:
        raise RuntimeError(
            "Langfuse credentials are not configured. Expected LANGFUSE_HOST, "
            "LANGFUSE_PUBLIC_KEY and LANGFUSE_SECRET_KEY."
        )
    host, public_key, secret_key = credentials
    trace_limit = _positive_int(
        query_filters.get("trace_limit"), default=50, maximum=200
    )
    top_spans = _positive_int(query_filters.get("top_spans"), default=10, maximum=50)
    include_timeline = bool(query_filters.get("include_timeline", True))

    traces_payload = _langfuse_get_json(
        host=host,
        public_key=public_key,
        secret_key=secret_key,
        path="/api/public/traces",
        params={"limit": str(trace_limit)},
    )
    raw_traces = traces_payload.get("data")
    traces = raw_traces if isinstance(raw_traces, list) else []

    matched: list[dict[str, object]] = []
    for trace in traces:
        if not isinstance(trace, dict):
            continue
        metadata = trace.get("metadata")
        md = metadata if isinstance(metadata, dict) else {}
        if not _trace_matches_filters(md, query_filters):
            continue
        matched.append(trace)

    if not matched:
        return {
            "status": "not_found",
            "query_filters": query_filters,
            "candidate_trace_count": len(traces),
            "note": "No trace matched the requested conversation filters.",
        }

    selected_trace = max(
        matched,
        key=lambda trace: str(trace.get("timestamp") or trace.get("updatedAt") or ""),
    )
    trace_id = _coerce_optional_string(selected_trace.get("id"))
    if not trace_id:
        return {
            "status": "not_found",
            "query_filters": query_filters,
            "candidate_trace_count": len(traces),
            "note": "Selected trace did not expose a valid trace id.",
        }

    trace_detail = _langfuse_get_json(
        host=host,
        public_key=public_key,
        secret_key=secret_key,
        path=f"/api/public/traces/{trace_id}",
    )
    raw_observations = trace_detail.get("observations")
    observations = raw_observations if isinstance(raw_observations, list) else []
    span_rows = _extract_interesting_spans(observations)
    span_rows.sort(key=lambda row: str(row.get("start_time") or ""))

    top_latency_rows = sorted(
        span_rows,
        key=lambda row: _safe_int(row.get("latency_ms")),
        reverse=True,
    )[:top_spans]

    node_totals = _aggregate_by_key(span_rows, key_name="node_id")
    model_totals = _aggregate_by_key(
        [row for row in span_rows if row.get("category") == "model"],
        key_name="operation_label",
    )
    tool_totals = _aggregate_by_key(
        [row for row in span_rows if row.get("category") == "tool"],
        key_name="tool_label",
    )

    model_total_ms = sum(
        _safe_int(row.get("latency_ms"))
        for row in span_rows
        if row.get("category") == "model"
    )
    tool_total_ms = sum(
        _safe_int(row.get("latency_ms"))
        for row in span_rows
        if row.get("category") == "tool"
    )
    await_human_total_ms = sum(
        _safe_int(row.get("latency_ms"))
        for row in span_rows
        if row.get("category") == "await_human"
    )
    trace_total_ms = _trace_total_latency_ms(selected_trace=selected_trace)
    instrumented_total_ms = model_total_ms + tool_total_ms + await_human_total_ms
    unclassified_total_ms = max(0, trace_total_ms - instrumented_total_ms)
    bottleneck, bottleneck_ms = _classify_trace_bottleneck(
        model_total_ms=model_total_ms,
        tool_total_ms=tool_total_ms,
        await_human_total_ms=await_human_total_ms,
        trace_total_ms=trace_total_ms,
        unclassified_total_ms=unclassified_total_ms,
        interesting_span_count=len(span_rows),
    )

    selected_metadata = selected_trace.get("metadata")
    selected_md = selected_metadata if isinstance(selected_metadata, dict) else {}
    digest: dict[str, object] = {
        "status": "ok",
        "query_filters": query_filters,
        "selected_trace": {
            "trace_id": trace_id,
            "timestamp": selected_trace.get("timestamp"),
            "name": selected_trace.get("name"),
            "latency_s": selected_trace.get("latency"),
            "agent_id": selected_md.get("agent_id"),
            "agent_name": selected_md.get("agent_name"),
            "space_id": selected_md.get("space_id"),
            "team_id": selected_md.get("team_id"),
            "user_id": selected_md.get("user_id"),
            "user_name": selected_md.get("user_name"),
            "fred_session_id": selected_md.get("fred_session_id")
            or selected_md.get("session_id"),
            "correlation_id": selected_md.get("correlation_id"),
            "request_id": selected_md.get("request_id"),
        },
        "observation_count": len(observations),
        "interesting_span_count": len(span_rows),
        "top_spans_by_latency": top_latency_rows,
        "node_totals_ms": node_totals,
        "model_operation_totals_ms": model_totals,
        "tool_totals_ms": tool_totals,
        "model_total_ms": model_total_ms,
        "tool_total_ms": tool_total_ms,
        "await_human_total_ms": await_human_total_ms,
        "trace_total_ms": trace_total_ms,
        "instrumented_total_ms": instrumented_total_ms,
        "unclassified_total_ms": unclassified_total_ms,
        "instrumentation_gap_detected": bottleneck == "instrumentation_gap",
        "bottleneck": bottleneck,
        "bottleneck_ms": bottleneck_ms,
        "recommendations": _trace_recommendations(bottleneck),
    }
    if include_timeline:
        digest["timeline"] = span_rows
    return digest


def _trace_matches_filters(
    metadata: dict[str, object], query_filters: dict[str, object]
) -> bool:
    def _matches(key: str, metadata_keys: tuple[str, ...] = ()) -> bool:
        raw = query_filters.get(key)
        expected = _coerce_optional_string(raw)
        if not expected:
            return True
        values = [metadata.get(key), *[metadata.get(alias) for alias in metadata_keys]]
        return any(_coerce_optional_string(value) == expected for value in values)

    return (
        _matches("fred_session_id", metadata_keys=("session_id",))
        and _matches("agent_name")
        and _matches("agent_id")
        and _matches("space_id")
        and _matches("team_id")
        and _matches("user_name")
    )


def _extract_interesting_spans(observations: list[object]) -> list[dict[str, object]]:
    interesting_prefixes = ("v2.graph.", "v2.react.")
    interesting_names = {
        "agent.stream",
        "tool.invoke",
        "artifact.publish",
        "resource.fetch",
    }
    rows: list[dict[str, object]] = []
    for raw in observations:
        if not isinstance(raw, dict):
            continue
        obs_type = str(raw.get("type") or "")
        if obs_type == "GENERATION":
            latency_ms = _observation_latency_ms(raw.get("latency"))
            metadata = raw.get("metadata")
            md = metadata if isinstance(metadata, dict) else {}
            operation = _coerce_optional_string(raw.get("name"))
            model_name = _coerce_optional_string(
                raw.get("model")
            ) or _coerce_optional_string(md.get("model_name"))
            rows.append(
                {
                    "name": "langfuse.generation",
                    "start_time": raw.get("startTime"),
                    "end_time": raw.get("endTime"),
                    "latency_ms": latency_ms,
                    "node_id": _coerce_optional_string(md.get("node_id")),
                    "step_index": _safe_int(md.get("step_index")),
                    "operation": operation,
                    "tool_ref": None,
                    "tool_name": None,
                    "tool_label": "n/a",
                    "operation_label": operation or "generation",
                    "model_name": model_name,
                    "status": _coerce_optional_string(md.get("status")),
                    "stage": _coerce_optional_string(md.get("stage")),
                    "category": "model",
                }
            )
            continue
        if obs_type != "SPAN":
            continue
        name = str(raw.get("name") or "")
        if not (name.startswith(interesting_prefixes) or name in interesting_names):
            continue
        metadata = raw.get("metadata")
        md = metadata if isinstance(metadata, dict) else {}
        latency_ms = _observation_latency_ms(raw.get("latency"))
        node_id = _coerce_optional_string(md.get("node_id"))
        operation = _coerce_optional_string(md.get("operation"))
        tool_ref = _coerce_optional_string(md.get("tool_ref"))
        tool_name = _coerce_optional_string(md.get("tool_name"))
        model_name = _coerce_optional_string(md.get("model_name"))
        category = "other"
        if name in _TRACE_MODEL_SPAN_NAMES:
            category = "model"
        elif name in _TRACE_TOOL_SPAN_NAMES:
            category = "tool"
        elif name in _TRACE_AWAIT_HUMAN_SPAN_NAMES:
            category = "await_human"
        rows.append(
            {
                "name": name,
                "start_time": raw.get("startTime"),
                "end_time": raw.get("endTime"),
                "latency_ms": latency_ms,
                "node_id": node_id,
                "step_index": _safe_int(md.get("step_index")),
                "operation": operation,
                "tool_ref": tool_ref,
                "tool_name": tool_name,
                "tool_label": tool_ref or tool_name or "n/a",
                "operation_label": operation or "n/a",
                "model_name": model_name,
                "status": _coerce_optional_string(md.get("status")),
                "stage": _coerce_optional_string(md.get("stage")),
                "category": category,
            }
        )
    return rows


def _aggregate_by_key(
    rows: list[dict[str, object]],
    *,
    key_name: str,
) -> list[_TraceAggregate]:
    totals: dict[str, _TraceAggregate] = {}
    for row in rows:
        label = _coerce_optional_string(row.get(key_name)) or "n/a"
        latency_ms = _safe_int(row.get("latency_ms"))
        if label not in totals:
            totals[label] = {
                "name": label,
                "count": 1,
                "total_ms": latency_ms,
                "max_ms": latency_ms,
            }
        else:
            aggregate = totals[label]
            aggregate["count"] += 1
            aggregate["total_ms"] += latency_ms
            aggregate["max_ms"] = max(aggregate["max_ms"], latency_ms)
    return sorted(
        totals.values(),
        key=lambda aggregate: (aggregate["total_ms"], aggregate["max_ms"]),
        reverse=True,
    )


def _classify_trace_bottleneck(
    *,
    model_total_ms: int,
    tool_total_ms: int,
    await_human_total_ms: int,
    trace_total_ms: int,
    unclassified_total_ms: int,
    interesting_span_count: int,
) -> tuple[str, int]:
    instrumented_total_ms = model_total_ms + tool_total_ms + await_human_total_ms
    if instrumented_total_ms == 0:
        if trace_total_ms > 0 or interesting_span_count > 0:
            return "instrumentation_gap", max(trace_total_ms, unclassified_total_ms)
        return "unknown", 0
    if unclassified_total_ms > max(model_total_ms, tool_total_ms, await_human_total_ms):
        return "instrumentation_gap", unclassified_total_ms
    candidates = {
        "model_latency": model_total_ms,
        "tool_latency": tool_total_ms,
        "awaiting_human": await_human_total_ms,
    }
    bottleneck = max(candidates, key=lambda key: candidates[key])
    return bottleneck, candidates[bottleneck]


def _trace_recommendations(bottleneck: str) -> list[str]:
    if bottleneck == "instrumentation_gap":
        return [
            "Instrument model/tool calls as child spans to avoid opaque top-level latency.",
            "Capture model_name, tool_name/tool_ref, and operation on each child span.",
        ]
    if bottleneck == "model_latency":
        return [
            "Inspect analysis prompt/context size and reduce low-signal retrieved text.",
            "Split heavy analysis into smaller model operations when possible.",
        ]
    if bottleneck == "tool_latency":
        return [
            "Inspect downstream tool backend latency and scope filters.",
            "Validate retrieval query width (top_k, corpus scope, selected libraries).",
        ]
    if bottleneck == "awaiting_human":
        return [
            "Treat this as business wait time, not backend compute latency.",
            "Track HITL wait separately from runtime performance metrics.",
        ]
    return ["No dominant bottleneck found; inspect top span timeline manually."]


def _safe_int(value: object) -> int:
    if isinstance(value, bool):
        return 0
    if isinstance(value, int):
        return max(0, value)
    if isinstance(value, float):
        return max(0, int(value))
    if isinstance(value, str):
        try:
            return max(0, int(float(value.strip())))
        except ValueError:
            return 0
    return 0


def _observation_latency_ms(raw_latency: object) -> int:
    # Langfuse public API expresses observation latency in seconds (same as trace latency).
    if isinstance(raw_latency, bool):
        return 0
    if isinstance(raw_latency, int | float):
        return max(0, int(float(raw_latency) * 1000))
    if isinstance(raw_latency, str):
        try:
            return max(0, int(float(raw_latency.strip()) * 1000))
        except ValueError:
            return 0
    return 0


def _trace_total_latency_ms(*, selected_trace: dict[str, object]) -> int:
    raw_latency = selected_trace.get("latency")
    if isinstance(raw_latency, bool):
        return 0
    if isinstance(raw_latency, int | float):
        # Langfuse public trace latency is expressed in seconds.
        return max(0, int(float(raw_latency) * 1000))
    if isinstance(raw_latency, str):
        try:
            return max(0, int(float(raw_latency.strip()) * 1000))
        except ValueError:
            return 0
    return 0


def _langfuse_credentials() -> tuple[str, str, str] | None:
    host = _coerce_optional_string(os.getenv("LANGFUSE_HOST"))
    public_key = _coerce_optional_string(os.getenv("LANGFUSE_PUBLIC_KEY"))
    secret_key = _coerce_optional_string(os.getenv("LANGFUSE_SECRET_KEY"))
    if not host or not public_key or not secret_key:
        return None
    return host.rstrip("/"), public_key, secret_key


def _langfuse_get_json(
    *,
    host: str,
    public_key: str,
    secret_key: str,
    path: str,
    params: Mapping[str, str] | None = None,
) -> dict[str, object]:
    url = f"{host}{path}"
    try:
        response = httpx.get(
            url,
            params=dict(params) if params else None,
            auth=(public_key, secret_key),
            headers={"Accept": "application/json"},
            timeout=15.0,
        )
        response.raise_for_status()
        payload = response.text
    except httpx.HTTPStatusError as exc:
        body = (exc.response.text or "")[:300]
        raise RuntimeError(
            f"Langfuse API HTTP {exc.response.status_code} for {path}: {body}"
        ) from exc
    except httpx.HTTPError as exc:
        raise RuntimeError(f"Langfuse API connection failed for {path}: {exc}") from exc

    try:
        raw = json.loads(payload)
    except json.JSONDecodeError as exc:
        raise RuntimeError(
            f"Langfuse API returned non-JSON payload for {path}."
        ) from exc
    if not isinstance(raw, dict):
        raise RuntimeError(
            f"Langfuse API returned unexpected payload shape for {path}."
        )
    return raw


class KPIWriterMetricsAdapter(MetricsProvider):
    """
    Adapts a fred-core BaseKPIWriter to the MetricsProvider protocol.

    Why this exists:
    - RuntimeServices.metrics expects a MetricsProvider
    - Fred's existing KPI infrastructure (Prometheus, OpenSearch) implements BaseKPIWriter
    - this adapter bridges them without touching the KPI infrastructure

    How to use it:
    - wrap the result of get_kpi_writer() when constructing RuntimeServices
    - Example: `RuntimeServices(metrics=KPIWriterMetricsAdapter(get_kpi_writer()))`
    """

    def __init__(self, kpi: BaseKPIWriter) -> None:
        self._kpi = kpi

    @contextmanager
    def timer(
        self,
        name: str,
        *,
        dims: dict[str, str | None] | None = None,
    ) -> Generator[dict[str, str | None], None, None]:
        with self._kpi.timer(
            name,
            dims=dims,
            actor=KPIActor(type="system"),
        ) as recorded_dims:
            yield recorded_dims


# Control Plane routes the Wiki port calls, relative to `/spaces/{space_id}/wiki`.
# The one place to reconcile with the Control Plane contract.
_WIKI_ROUTES = {
    "format": "/format",
    "search": "/search",
    "pages": "/pages",
    "page": "/pages/{slug}",
    "rules": "/rules",
    "propose_page": "/proposals/page",
    "propose_edit": "/proposals/edit",
    "propose_file": "/proposals/file",
    "proposal": "/proposals/{proposal_id}",
    "revision_content": "/revisions/{revision_id}/content",
}
# Wiki files an agent reads as text in this increment, and the bytes it reads.
_WIKI_TEXT_EXTENSIONS = frozenset({"md", "csv", "txt", "json"})
WIKI_FILE_READ_MAX_BYTES = 4 * 1024 * 1024
# The Control Plane copies a file proposal's bytes before answering.
_WIKI_FILE_COPY_TIMEOUT_S = 360.0


def _wiki_route(name: str, **ids: str) -> str:
    return _WIKI_ROUTES[name].format(
        **{key: quote(value, safe="") for key, value in ids.items()}
    )


async def _session_bound_request_kwargs(
    binding: BoundRuntimeContext,
    credentials: OutboundCredentialProvider | None,
    *,
    missing_session: Exception,
) -> tuple[dict[str, Any], bool]:
    """Request options for a Control Plane call bound to this conversation.

    Shared by the conversation-bound Control Plane ports (wiki, memory): the
    person's token, or the delegated grant in the query beside `session_id`,
    which the Control Plane checks against the person, the space and the
    agent instance. Returns the options and whether the call is delegated.
    """

    provider = resolve_credential_provider(
        explicit=credentials,
        person_token_getter=partial(_workspace_access_token, binding.runtime_context),
    )
    outbound = await provider.credentials()
    session_id = binding.runtime_context.session_id
    if not session_id:
        raise missing_session
    request_kwargs: dict[str, Any] = attach_grant(
        {"params": {"session_id": session_id}},
        outbound.parameters,
    )
    headers = (
        {"Authorization": outbound.authorization} if outbound.authorization else {}
    )
    if outbound.delegated:
        headers.update(outbound_context_headers())
        request_kwargs["follow_redirects"] = False
    auth = httpx.USE_CLIENT_DEFAULT
    if isinstance(provider, DelegatedCredentialProvider):
        auth = M2MBearerAuth(provider)
    return {"headers": headers, "auth": auth, **request_kwargs}, outbound.delegated


def _raise_for_control_plane_status(response: httpx.Response, delegated: bool) -> None:
    if delegated and (
        response.status_code == 401
        or (
            response.status_code == 503
            and response.headers.get(DENIAL_CAUSE_HEADER)
            == ACCOUNT_STATUS_UNAVAILABLE_CAUSE
        )
    ):
        # Credential failures end the run; resource refusals stay with the tool.
        raise AuthorityLostError()
    response.raise_for_status()


class TeamWikiAdapter(TeamWikiPort):
    """
    Runtime adapter behind `RuntimeServices.team_wiki` (WIKI-03).

    Same private-binding doctrine as `DocumentSearchAdapter`: the turn's team
    and access token are captured here and never cross into
    `CapabilityContext`. The capability names a slug; it cannot name a team.

    Control Plane owns the Wiki in the admitted canonical space. Delegated
    calls retain admission authority and check the live private conversation;
    the parent team id of a project never grants access to that team's Wiki.

    Each call names its wiki (the conversation's, or the agent's own space's
    for an ancestor-space agent); nothing selects a wiki between calls.

    `read_page` memoises one page's content per (wiki, slug) on this per-turn instance
    (cleared on `rebind`, same doctrine as `DocumentMarkdownAdapter`), guarded
    by `_page_cache_lock` — a ReAct round can dispatch several tool calls from
    one model turn concurrently, and an unlocked check-then-fetch could still
    race two first reads of the same slug into two different snapshots. A long
    page read across several continuation calls costs one control-plane round
    trip, not one per segment, and every segment slices the SAME snapshot, so
    they can never disagree on revision. A real edit landing while that
    snapshot is held is caught later, at `propose_edit`'s existing
    `base_revision_id` conflict check. Two calls evict a slug's cache entry so
    the next offset-0 read renews it rather than replaying the pinned
    snapshot: a `proposal_status` that reports it published (a same-turn
    re-read must see what was just accepted), and a 409 from `propose_edit`
    (the snapshot the rejected proposal was anchored to is now known stale —
    without eviction, "read again from the start" would still be handed the
    same superseded content). `read_file` shares the same cache.
    """

    def __init__(
        self,
        *,
        binding: BoundRuntimeContext,
        control_plane_url: str | None,
        http_client: Any | None,
        credentials: OutboundCredentialProvider | None = None,
    ) -> None:
        self._control_plane_url = control_plane_url
        self._http_client = http_client
        self._credentials = credentials
        self.rebind(binding)

    def rebind(self, binding: BoundRuntimeContext) -> None:
        self._binding = binding
        # Keyed by (wiki, slug): slugs name pages of one wiki.
        self._page_cache: dict[tuple[WikiName, str], dict[str, Any]] = {}
        self._page_cache_lock = asyncio.Lock()

    def wikis(self) -> tuple[WikiName, ...]:
        names: list[WikiName] = [WIKI_CONVERSATION]
        scope = RunScope.current()
        if scope is not None and scope.turn_authority is not None:
            admitted = scope.turn_authority.binding
            names.extend(
                WIKI_AGENT
                if str(level.space_id) == self._binding.agent_space_id
                else cast(WikiName, level.kind)
                for level in reversed(admitted.space_contexts)
                if level.space_id in admitted.authorized_space_ids
                and str(level.space_id) != self._binding.runtime_context.space_id
                and level.kind in ("organization", "team")
            )
        elif self._binding.agent_space_id:
            names.append(WIKI_AGENT)
        return tuple(names)

    def wiki_space(self, wiki: WikiName = WIKI_CONVERSATION) -> WikiSpace | None:
        # Names come from the space chain admitted with the turn, which holds
        # the conversation's space and every ancestor, the agent's own included.
        if wiki not in self.wikis():
            return None
        space_id = self._space_id(wiki)
        scope = RunScope.current()
        if not space_id or scope is None or scope.turn_authority is None:
            return None
        for level in scope.turn_authority.binding.space_contexts:
            if str(level.space_id) == space_id:
                return WikiSpace(space_id=space_id, kind=level.kind, name=level.name)
        return None

    def _space_id(self, wiki: WikiName) -> str | None:
        # Aliases resolve only inside this turn's admitted corpus.
        if wiki not in self.wikis():
            raise TeamWikiPortError(f"No {wiki!r} wiki in this conversation.")
        if wiki == WIKI_AGENT:
            return self._binding.agent_space_id
        if wiki == WIKI_CONVERSATION:
            return self._binding.runtime_context.space_id
        return next(
            str(level.space_id)
            for level in current_turn().binding.space_contexts
            if level.kind == wiki
        )

    def _base(self, wiki: WikiName) -> str:
        if not self._control_plane_url:
            raise TeamWikiPortError(
                "The team wiki is unavailable: this pod has no control-plane URL "
                "configured."
            )
        space_id = self._space_id(wiki)
        if not space_id:
            raise TeamWikiPortError(
                "The team wiki is unavailable: this conversation has no bound space."
            )
        return (
            f"{self._control_plane_url.rstrip('/')}/spaces/"
            f"{quote(space_id, safe='')}/wiki"
        )

    async def _prepare(
        self, path: str, wiki: WikiName
    ) -> tuple[Any, str, dict[str, Any], bool]:
        url = f"{self._base(wiki)}{path}"
        client = self._http_client
        if client is None:
            raise TeamWikiPortError(
                "The team wiki is unavailable: this pod has no control-plane client."
            )
        request_kwargs, delegated = await _session_bound_request_kwargs(
            self._binding,
            self._credentials,
            missing_session=TeamWikiPortError(
                "The Wiki requires a bound conversation."
            ),
        )
        scope = RunScope.current()
        if delegated and scope is not None and scope.turn_authority is not None:
            request_kwargs["params"]["authorized_space_ids"] = ",".join(
                str(space)
                for space in scope.turn_authority.binding.authorized_space_ids
            )
        return client, url, request_kwargs, delegated

    async def _request(
        self,
        method: str,
        path: str,
        json: Any = None,
        *,
        idempotency_key: str | None = None,
        params: Mapping[str, str] | None = None,
        wiki: WikiName = WIKI_CONVERSATION,
    ) -> Any:
        if method != "GET" and wiki not in (WIKI_CONVERSATION, WIKI_AGENT):
            raise TeamWikiPortError("Inherited wikis are read-only.")
        client, url, request_kwargs, delegated = await self._prepare(path, wiki)
        if params:
            request_kwargs["params"] = {**params, **request_kwargs["params"]}
        if json is not None:
            request_kwargs["json"] = json
        if idempotency_key is not None:
            request_kwargs["headers"]["Idempotency-Key"] = idempotency_key
            request_kwargs["timeout"] = _WIKI_FILE_COPY_TIMEOUT_S
        try:
            try:
                response = await client.request(method, url, **request_kwargs)
            except httpx.TransportError:
                # A lost answer may hide a stored copy: replay once, same key.
                if idempotency_key is None:
                    raise
                response = await client.request(method, url, **request_kwargs)
            _raise_for_control_plane_status(response, delegated)
        except Exception as exc:
            raise _wrap_team_wiki_error(exc) from exc
        return response.json() if response.content else None

    async def _read_bytes(self, path: str, *, max_bytes: int, wiki: WikiName) -> bytes:
        client, url, request_kwargs, delegated = await self._prepare(path, wiki)
        content = bytearray()
        try:
            async with client.stream("GET", url, **request_kwargs) as response:
                if response.is_error:
                    await response.aread()
                _raise_for_control_plane_status(response, delegated)
                async for chunk in response.aiter_bytes():
                    content.extend(chunk)
                    if len(content) > max_bytes:
                        raise WikiFileUnreadableError(
                            "This file is too large for an agent to read."
                        )
        except Exception as exc:
            raise _wrap_team_wiki_error(exc) from exc
        return bytes(content)

    async def _get(self, path: str, wiki: WikiName = WIKI_CONVERSATION) -> Any:
        return await self._request("GET", path, wiki=wiki)

    async def search(
        self,
        query: str,
        *,
        page_type: str | None = None,
        tag: str | None = None,
        offset: int = 0,
        wiki: WikiName = WIKI_CONVERSATION,
    ) -> WikiSearchResult:
        params = {"q": query, "limit": "10", "offset": str(offset)}
        if page_type:
            params["type"] = page_type
        if tag:
            params["tag"] = tag
        payload = await self._request(
            "GET", _wiki_route("search"), params=params, wiki=wiki
        )
        return WikiSearchResult.model_validate(payload)

    async def list_pages(
        self, *, wiki: WikiName = WIKI_CONVERSATION
    ) -> tuple[WikiPageRef, ...]:
        payload = await self._get(_wiki_route("pages"), wiki)
        pages = payload.get("pages") or []
        # The API is flat and carries parent ids; the port speaks slugs, so the
        # capability never has to hold an id-to-slug map of its own.
        slug_by_id = {
            page.get("page_id"): page.get("slug")
            for page in pages
            if page.get("page_id")
        }
        refs = [
            WikiPageRef(
                page_id=page.get("page_id") or "",
                slug=page.get("slug") or "",
                title=page.get("title") or "",
                parent_slug=slug_by_id.get(page.get("parent_page_id")),
                updated_at=page.get("updated_at"),
                kind="file" if page.get("kind") == "file" else "page",
                mime=page.get("mime"),
                size=page.get("size"),
                document_id=page.get("document_id"),
                sha256=page.get("sha256"),
            )
            for page in pages
            if page.get("kind") != "rules"
        ]
        return tuple(_ordered_wiki_refs(refs))

    async def read_page(
        self,
        slug: str,
        *,
        max_chars: int = 8_000,
        offset: int = 0,
        wiki: WikiName = WIKI_CONVERSATION,
    ) -> WikiPageContent:
        # Control-plane's own GET has no window parameters — it always returns
        # the page whole. Fetched once per slug per turn and memoised under a
        # lock (class docstring): unlocked, two concurrent first reads of the
        # same slug could each fetch and cache a different snapshot.
        return await self._window(slug, max_chars=max_chars, offset=offset, wiki=wiki)

    async def read_file(
        self,
        slug: str,
        *,
        max_chars: int = 8_000,
        offset: int = 0,
        wiki: WikiName = WIKI_CONVERSATION,
    ) -> WikiPageContent:
        return await self._window(
            slug, max_chars=max_chars, offset=offset, as_file=True, wiki=wiki
        )

    async def _window(
        self,
        slug: str,
        *,
        max_chars: int,
        offset: int,
        wiki: WikiName,
        as_file: bool = False,
    ) -> WikiPageContent:
        space_id = self._space_id(wiki)
        async with self._page_cache_lock:
            cached = self._page_cache.get((wiki, slug))
            if cached is None or cached["as_file"] != as_file:
                payload = await self._get(_wiki_route("page", slug=slug), wiki)
                page = payload.get("page") or {}
                title = page.get("title") or slug
                content = payload.get("content_md") or ""
                if as_file:
                    content = await self._file_text(
                        title, payload.get("revision_id"), wiki
                    )
                cached = {
                    "as_file": as_file,
                    "page_type": (payload.get("format") or {}).get("page_type") or "",
                    "slug": page.get("slug") or slug,
                    "title": title,
                    "content": content,
                    "updated_at": page.get("updated_at"),
                    "revision_id": payload.get("revision_id"),
                }
                self._page_cache[(wiki, slug)] = cached
        text, start, next_offset, total_chars = _slice_window(
            cached["content"], offset=offset, max_chars=max_chars
        )
        return WikiPageContent(
            slug=cached["slug"],
            title=cached["title"],
            # The UI's legacy `team` route also addresses project spaces.
            href=(
                f"/team/{quote(self._binding.runtime_context.space_id or '', safe='')}"
                f"/wiki/{quote(cached['slug'], safe='')}"
                + (
                    f"?source={quote(space_id or '', safe='')}"
                    if space_id != self._binding.runtime_context.space_id
                    else ""
                )
            ),
            content_md=text,
            page_type=cached["page_type"],
            updated_at=cached["updated_at"],
            truncated=next_offset is not None,
            revision_id=cached["revision_id"],
            offset=start,
            next_offset=next_offset,
            total_chars=total_chars,
        )

    async def _file_text(
        self, title: str, revision_id: str | None, wiki: WikiName
    ) -> str:
        """A text file's whole content, or `WikiFileUnreadableError`."""

        extension = title.rsplit(".", 1)[-1].lower() if "." in title else ""
        if extension not in _WIKI_TEXT_EXTENSIONS or not revision_id:
            raise WikiFileUnreadableError(
                "Only md, csv, txt and json files can be read by an agent."
            )
        content = await self._read_bytes(
            _wiki_route("revision_content", revision_id=revision_id),
            max_bytes=WIKI_FILE_READ_MAX_BYTES,
            wiki=wiki,
        )
        try:
            return content.decode("utf-8")
        except UnicodeDecodeError:
            raise WikiFileUnreadableError("This file is not UTF-8 text.") from None

    async def read_rules(self, *, wiki: WikiName = WIKI_CONVERSATION) -> str:
        try:
            payload = await self._get(_wiki_route("rules"), wiki)
        except TeamWikiPortError as exc:
            # A team that has not written rules is the normal state. Anything
            # else — a refusal, a transport failure — must still be raised: an
            # agent silently running without the rules is the failure the
            # rules page exists to prevent.
            if exc.status_code == 404:
                return ""
            raise
        return payload.get("content_md") or ""

    # ---- the write half (WIKI-04) -----------------------------------------
    #
    # A delegated call only stores drafts bound to this conversation. The
    # person confirms one with their own token from the approval card; this
    # adapter can only read the outcome back.

    async def _propose(
        self,
        route: str,
        body: dict[str, Any],
        *,
        verb: str,
        wiki: WikiName,
        idempotency_key: str | None = None,
    ) -> WikiProposalRef:
        try:
            payload = await self._request(
                "POST",
                _wiki_route(route),
                body,
                idempotency_key=idempotency_key,
                wiki=wiki,
            )
        except TeamWikiPortError as exc:
            if exc.status_code == 409 and body.get("slug"):
                # The base is already stale server-side: the cached snapshot it
                # came from must not be replayed to a caller who re-reads this
                # slug from the start to recover.
                async with self._page_cache_lock:
                    self._page_cache.pop((wiki, body["slug"]), None)
            raise
        title = payload.get("title") or ""
        return WikiProposalRef(
            proposal_id=payload.get("proposal_id") or "",
            title=title,
            slug=payload.get("slug"),
            summary=f"{verb} \u201c{title}\u201d",
        )

    async def propose_page(
        self,
        *,
        title: str,
        content_md: str,
        parent_slug: str | None = None,
        wiki: WikiName = WIKI_CONVERSATION,
    ) -> WikiProposalRef:
        body = {"title": title, "content_md": content_md, "parent_slug": parent_slug}
        return await self._propose("propose_page", body, verb="create", wiki=wiki)

    async def prepare_page(
        self, *, content_md: str, page_type: str, wiki: WikiName = WIKI_CONVERSATION
    ) -> WikiPreparedPage:
        prepared = await self._request(
            "POST",
            _wiki_route("format"),
            {"content_md": content_md, "properties": {"page_type": page_type}},
            wiki=wiki,
        )
        return WikiPreparedPage(
            frontmatter_prefix=prepared["frontmatter_prefix"],
            body_md=prepared["body_md"],
        )

    async def propose_edit(
        self,
        *,
        slug: str,
        content_md: str,
        base_revision_id: str,
        wiki: WikiName = WIKI_CONVERSATION,
    ) -> WikiProposalRef:
        body = {
            "slug": slug,
            "content_md": content_md,
            "base_revision_id": base_revision_id,
        }
        return await self._propose("propose_edit", body, verb="rewrite", wiki=wiki)

    async def propose_file(
        self,
        *,
        document_id: str,
        title: str | None = None,
        parent_slug: str | None = None,
        slug: str | None = None,
        wiki: WikiName = WIKI_CONVERSATION,
    ) -> WikiProposalRef:
        # The Control Plane freezes the file's current content atomically.
        body: dict[str, Any] = {"document_id": document_id}
        if slug is not None:
            # A new version is anchored to the revision read this turn, else
            # to the current one.
            cached = self._page_cache.get((wiki, slug))
            base = (
                cached["revision_id"]
                if cached
                else (await self._get(_wiki_route("page", slug=slug), wiki)).get(
                    "revision_id"
                )
            )
            body |= {"slug": slug, "base_revision_id": base}
        else:
            body |= {"title": title, "parent_slug": parent_slug}
        return await self._propose(
            "propose_file",
            {key: value for key, value in body.items() if value is not None},
            verb="propose the file",
            wiki=wiki,
            idempotency_key=str(uuid4()),
        )

    async def proposal_status(self, proposal_id: str) -> WikiProposalStatus:
        # Proposal ids are unique across wikis; a turn resumed after the
        # person's decision only has the id, so look in each reachable wiki.
        route = _wiki_route("proposal", proposal_id=proposal_id)
        found: tuple[WikiName, Any] | None = None
        for wiki in self.wikis():
            try:
                found = (wiki, await self._get(route, wiki))
                break
            except TeamWikiPortError as exc:
                if exc.status_code != 404:
                    raise
        if found is None:
            # Refused, withdrawn or declined: the row is gone (D11).
            return WikiProposalStatus(proposal_id=proposal_id, status="closed")
        wiki, payload = found
        slug = payload.get("slug")
        if payload.get("status") == "published":
            # Accepted: a same-turn re-read must see it, not a cached snapshot.
            async with self._page_cache_lock:
                self._page_cache.pop((wiki, slug or ""), None)
        return WikiProposalStatus(
            proposal_id=proposal_id, status=payload.get("status"), slug=slug, wiki=wiki
        )


def _ordered_wiki_refs(refs: Sequence[WikiPageRef]) -> list[WikiPageRef]:
    """Parents before their children, siblings in the order given.

    The control-plane returns a flat list; an index that lists a child above
    the page it belongs to reads as a different wiki than the one the team
    sees in the rail.
    """

    by_parent: dict[str | None, list[WikiPageRef]] = {}
    known = {ref.slug for ref in refs}
    for ref in refs:
        parent = ref.parent_slug if ref.parent_slug in known else None
        by_parent.setdefault(parent, []).append(ref)

    ordered: list[WikiPageRef] = []
    seen: set[str] = set()

    def walk(parent: str | None) -> None:
        for ref in by_parent.get(parent, []):
            if ref.slug in seen:
                continue
            seen.add(ref.slug)
            ordered.append(ref)
            walk(ref.slug)

    walk(None)
    # A page caught in a parent cycle would never be walked into; append it
    # rather than drop it, for the same reason the frontend tree promotes it.
    ordered.extend(ref for ref in refs if ref.slug not in seen)
    return ordered


def _wrap_team_wiki_error(exc: Exception) -> TeamWikiPortError:
    """
    Map an httpx failure onto the SDK-typed `TeamWikiPortError`.

    Same redaction as `_wrap_document_port_error`: the message reaches the LLM
    and is persisted in chat history, so the internal host and route are
    stripped and the status carries the diagnosis.
    """

    if isinstance(exc, TeamWikiPortError):
        return exc
    timed_out = isinstance(exc, httpx.TimeoutException)
    status_code = None
    detail = ""
    if isinstance(exc, httpx.HTTPStatusError):
        status_code = exc.response.status_code
        if status_code == 403:
            return TeamWikiPortError(
                "Access to the requested resource was refused.", status_code=403
            )
        # Outside a refusal, the server detail makes the failure actionable,
        # e.g. "this page changed while the proposal was waiting". `str(exc)` carries only the status and the
        # URL, so the reason never reached the model without this.
        try:
            body = exc.response.json()
            detail = str(body.get("detail") or "").strip()
        except Exception:
            detail = ""
    detail = detail or _redact_urls(str(exc).strip()) or type(exc).__name__
    return TeamWikiPortError(detail, timed_out=timed_out, status_code=status_code)


class MemoryAdapter(MemoryPort):
    """
    Runtime adapter behind `RuntimeServices.memory` (#3698).

    Same private-binding doctrine as `TeamWikiAdapter`: the space, the agent
    instance, the conversation and the credentials come from this turn's
    binding and never cross into `CapabilityContext`. A delegated call carries
    its grant and `session_id` in the query; the Control Plane checks that the
    conversation belongs to the person, the space and this agent instance.
    """

    def __init__(
        self,
        *,
        binding: BoundRuntimeContext,
        control_plane_url: str | None,
        http_client: Any | None,
        credentials: OutboundCredentialProvider | None = None,
    ) -> None:
        self._control_plane_url = control_plane_url
        self._http_client = http_client
        self._credentials = credentials
        self.rebind(binding)

    def rebind(self, binding: BoundRuntimeContext) -> None:
        self._binding = binding

    @property
    def read_only(self) -> bool:
        return bool(
            self._binding.agent_space_id
            and self._binding.agent_space_id != self._binding.runtime_context.space_id
        )

    def _base(self) -> str:
        if not self._control_plane_url:
            raise MemoryPortError(
                "The memory is unavailable: this pod has no control-plane URL "
                "configured."
            )
        context = self._binding.runtime_context
        if not context.space_id or not context.agent_instance_id:
            raise MemoryPortError(
                "The memory is unavailable: this conversation has no bound agent "
                "instance."
            )
        # The memory belongs to the agent: an agent of a project's team keeps
        # the team's memory when it runs in the project.
        owner = self._binding.agent_space_id or context.space_id
        space_id = quote(owner, safe="")
        instance_id = quote(context.agent_instance_id, safe="")
        return (
            f"{self._control_plane_url.rstrip('/')}/spaces/{space_id}"
            f"/agent-instances/{instance_id}/memory"
        )

    async def _request(self, method: str, path: str = "", json: Any = None) -> Any:
        response = await self._send(method, path, json)
        return response.json() if response.content else None

    async def _send(
        self, method: str, path: str = "", json: Any = None
    ) -> httpx.Response:
        url = f"{self._base()}{path}"
        client = self._http_client
        if client is None:
            raise MemoryPortError(
                "The memory is unavailable: this pod has no control-plane client."
            )
        try:
            request_kwargs, delegated = await _session_bound_request_kwargs(
                self._binding,
                self._credentials,
                missing_session=MemoryPortError(
                    "The memory requires a bound conversation."
                ),
            )
            if json is not None:
                request_kwargs["json"] = json
            response = await client.request(method, url, **request_kwargs)
            _raise_for_control_plane_status(response, delegated)
        except MemoryPortError:
            raise
        except Exception as exc:
            if unwrap_run_stop_error(exc) is not None:
                raise
            raise _wrap_memory_error(exc) from exc
        return response

    @staticmethod
    def _note(payload: Mapping[str, Any]) -> MemoryNote:
        created_at = payload.get("created_at")
        return MemoryNote(
            note_id=str(payload["note_id"]),
            content=str(payload.get("content") or ""),
            created_at=str(created_at) if created_at is not None else None,
            created_by_name=str(payload["created_by_name"])
            if payload.get("created_by_name")
            else None,
        )

    async def list_notes(self) -> list[MemoryNote]:
        payload = await self._request("GET")
        notes = (payload or {}).get("notes") or []
        return [self._note(note) for note in notes]

    @staticmethod
    def _proposal(payload: Mapping[str, Any]) -> MemoryProposal:
        note_id = payload.get("note_id")
        content = payload.get("content")
        return MemoryProposal(
            proposal_id=str(payload["proposal_id"]),
            kind=payload["kind"],
            note_id=str(note_id) if note_id is not None else None,
            content=str(content) if content is not None else None,
        )

    async def remember(self, content: str) -> RememberedMemoryNote | MemoryProposal:
        # 201 for a new note; 200 when the same active note already exists;
        # 202 when the person cannot edit the agent: the note is proposed.
        response = await self._send("POST", json={"content": content})
        payload = response.json() if response.content else {}
        if response.status_code == 202:
            return self._proposal(payload)
        note = self._note(payload)
        return RememberedMemoryNote(
            **note.model_dump(), created=response.status_code == 201
        )

    async def forget(self, note_id: str) -> MemoryProposal | None:
        response = await self._send("DELETE", f"/{quote(note_id, safe='')}")
        if response.status_code == 202:
            return self._proposal(response.json())
        return None

    async def edit(self, note_id: str, content: str) -> MemoryNote | MemoryProposal:
        response = await self._send(
            "PATCH", f"/{quote(note_id, safe='')}", json={"content": content}
        )
        payload = response.json() if response.content else {}
        if response.status_code == 202:
            return self._proposal(payload)
        return self._note(payload)


def _wrap_memory_error(exc: Exception) -> MemoryPortError:
    """
    Map an httpx failure onto the SDK-typed `MemoryPortError`, keeping the
    server's `detail` and problem `code` and redacting internal URLs, as
    `_wrap_team_wiki_error` does. The caller lets a run stop through
    unchanged: it ends the run, never just the tool call.
    """

    timed_out = isinstance(exc, httpx.TimeoutException)
    status_code = None
    detail = ""
    code: str | None = None
    if isinstance(exc, httpx.HTTPStatusError):
        status_code = exc.response.status_code
        if status_code == 403:
            return MemoryPortError(
                "Access to the requested resource was refused.", status_code=403
            )
        try:
            body = exc.response.json()
            detail = str(body.get("detail") or "").strip()
            code = str(body.get("code") or "").strip() or None
        except Exception:
            detail = ""
    detail = detail or _redact_urls(str(exc).strip()) or type(exc).__name__
    return MemoryPortError(
        detail, timed_out=timed_out, status_code=status_code, code=code
    )
