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
Reusable FastAPI app factory for Fred agent pods.

Why this module exists:
- every agent pod (rags-v2, future pods) needs identical execution plumbing:
  RuntimeConfig wiring, BoundRuntimeContext construction, ReActRuntime lifecycle,
  and `POST /agents/execute` / `POST /agents/execute/stream` endpoints
- duplicating that across pods causes divergence bugs and maintenance overhead

How to use it:
- call `create_agent_app(registry, config)` in your pod's `main.py`
- the returned FastAPI app already exposes:
    POST {config.app.base_url}/agents/execute                           — terminal RuntimeEvent JSON
    POST {config.app.base_url}/agents/execute/stream                    — stream RuntimeEvent JSON over SSE
    GET  {config.app.base_url}/agents                                   — list registered agent IDs
    GET  {config.app.base_url}/agents/sessions                          — list session IDs for a user (history store)
    GET  {config.app.base_url}/agents/sessions/{session_id}/messages    — conversation history (history store)
- pass `extra_routers` to mount additional domain-specific routers under `config.app.base_url`

Example:
    from fred_runtime.app import create_agent_app, load_agent_pod_config
    from myapp.agents.registry import REGISTRY

    config = load_agent_pod_config()
    app = create_agent_app(registry=REGISTRY, config=config)
"""

from __future__ import annotations

import asyncio
import json
import logging
import re
import time
from collections.abc import (
    AsyncGenerator,
    AsyncIterator,
    Awaitable,
    Callable,
    Collection,
    Mapping,
    Sequence,
)
from contextlib import asynccontextmanager, suppress
from dataclasses import dataclass, field
from datetime import datetime, timezone
from functools import partial
from typing import Any, cast
from urllib.parse import quote
from uuid import UUID, uuid4

import httpx
from fastapi import (
    APIRouter,
    Depends,
    FastAPI,
    HTTPException,
    Query,
    Request,
    status,
)
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import RedirectResponse, Response, StreamingResponse
from fred_core.common.config_loader import get_config
from fred_core.common.fastapi_handlers import (
    ACCOUNT_STATUS_UNAVAILABLE_CAUSE,
    DENIAL_CAUSE_HEADER,
)
from fred_core.common.fastapi_handlers import (
    register_exception_handlers as register_authorization_handlers,
)
from fred_core.conversation_trace import (
    TRACE_BINDING_SESSION_HEADER,
    TRACE_BINDING_WORKLOAD_HEADER,
    TraceCheckpointStatus,
    TraceOutcome,
)
from fred_core.diagnostics import install_gc_diagnostics
from fred_core.history.history_schema import (
    SESSION_BINDING_HEADER,
    ChatMessage,
    CommandDescriptor,
    ContentNotice,
    ContentPolicyContext,
    HitlRequestPart,
    HitlResponsePart,
    MessagePart,
    TextPart,
    TraceFailureCategory,
)
from fred_core.history.managed_session_erasure import (
    SESSION_ERASURE_HEADER,
    ManagedSessionWriteBusy,
)
from fred_core.history.postgres_history_store import PostgresHistoryStore
from fred_core.kpi import KPIMiddleware
from fred_core.kpi.kpi_runtime_stage_metric import runtime_stage_timer
from fred_core.kpi.kpi_writer_structures import KPIActor
from fred_core.logs.audit_log import emit_audit_log
from fred_core.logs.context import (
    bind_operation_context,
    current_context,
    operation_log_scope,
)
from fred_core.logs.http import (
    REFERENCE_HEADERS,
    RequestLoggingFastAPI,
    observe_response_start,
)
from fred_core.logs.log_setup import log_setup
from fred_core.logs.log_store_factory import build_log_store
from fred_core.logs.propagation import outbound_context_headers
from fred_core.model.sse_relay import RelayFrameOrigin, get_relay_frame_origin
from fred_core.security.backend_to_backend_auth import M2MBearerAuth
from fred_core.security.delegation import (
    AssertedUser,
    DelegationGrant,
    enforce_account_status,
    holds_caller_role,
)
from fred_core.security.fork_workload import ForkWorkload, loopback_service
from fred_core.security.models import AuthorizationError
from fred_core.security.rebac.rebac_engine import (
    ORGANIZATION_ID,
    OrganizationPermission,
    TeamPermission,
)
from fred_core.security.rebac.rebac_factory import rebac_factory
from fred_core.security.structure import KeycloakUser, is_service_agent
from fred_sdk.contracts.agent_draft import (
    AgentDraftPodRequest,
    AgentDraftResult,
)
from fred_sdk.contracts.capability import (
    AgentCapability,
    CapabilityCatalogEntry,
    CapabilityConfigCopyRequest,
    CapabilityConfigCopyResult,
    CapabilityConfigExportRequest,
    CapabilityConfigExportResult,
    CapabilityIdentity,
    CapabilityManifest,
    CapabilityReadiness,
    ChatControlsRequest,
    ChatControlsResponse,
    SaveContext,
    StoredCapabilityConfig,
    UploadedFile,
)
from fred_sdk.contracts.capability.manifest import ReasoningEffortLevel
from fred_sdk.contracts.context import (
    AgentInvocationRequest,
    AgentInvocationResult,
    BoundRuntimeContext,
    ConversationTurn,
    ModelBinding,
    PortableContext,
    PortableEnvironment,
    RuntimeContext,
    TurnAttachment,
)
from fred_sdk.contracts.eval import EvalStep, EvalTrace
from fred_sdk.contracts.execution import (
    SESSION_ID_RESERVED_CHAR,
    ExecutionGrantAction,
    RuntimeExecuteRequest,
    check_session_id,
    is_managed_fork_session_id,
)
from fred_sdk.contracts.models import (
    AgentTuning,
    DeepAgentDefinition,
    ExecutionCategory,
    GraphAgentDefinition,
    MCPServerConfiguration,
    MCPServerRef,
    ReActAgentDefinition,
    TuningValue,
)
from fred_sdk.contracts.react_contract import ReActInput, ReActMessage, ReActMessageRole
from fred_sdk.contracts.runtime import (
    AgentInvokerPort,
    AwaitingHumanRuntimeEvent,
    ChatModelFactoryPort,
    ContentPolicyExplanationRuntimeEvent,
    ConversationScratchpadInvalidPathError,
    ExecutionConfig,
    FinalRuntimeEvent,
    HistoryStorePort,
    HumanInputRequest,
    InterruptedAction,
    RuntimeErrorEvent,
    RuntimeEvent,
    RuntimeEventKind,
    RuntimeServices,
    RuntimeStopReason,
    SessionTitleRuntimeEvent,
    SteeredUserMessageRuntimeEvent,
    parse_human_input_answer,
)
from fred_sdk.contracts.skills import SkillCatalog, SkillDetail, SkillInvocation
from fred_sdk.contracts.ui_part_union import current_ui_part_union
from fred_sdk.support.authored_toolsets import (
    AuthoredToolRuntimePorts,
    build_authored_tool_handlers,
)
from pydantic import (
    BaseModel,
    Field,
    JsonValue,
    PrivateAttr,
    TypeAdapter,
    ValidationError,
    model_validator,
)
from sqlalchemy.exc import DBAPIError
from sqlalchemy.exc import TimeoutError as SQLPoolTimeout
from starlette.background import BackgroundTask
from starlette.datastructures import UploadFile as StarletteUploadFile
from starlette.requests import ClientDisconnect
from starlette.types import Message, Receive, Scope, Send

from fred_runtime.app.conversation_trace import note_stream_failure
from fred_runtime.app.execution_diagnostics import (
    classify_terminal_failure,
    report_execution_error,
)
from fred_runtime.app.web_research_activity import WebResearchActivity
from fred_runtime.capabilities import (
    AssetSlotViolationError,
    CapabilityAgentBlock,
    CapabilityRegistry,
    boot_capability_registry,
    build_capability_agent_block,
    build_capability_contexts,
    enforce_asset_slots,
    evaluate_chat_controls_batch,
    resolve_bound_library_ids,
    validate_turn_options,
)
from fred_runtime.capabilities.copy import (
    CapabilityCopyRejectedError,
    prepare_capability_copy,
    prepare_capability_export,
)
from fred_runtime.capabilities.errors import (
    CapabilityError,
    TurnOptionsInvalidError,
    UnknownCapabilityError,
)
from fred_runtime.capabilities.platform_ports import (
    AGENT_EDITOR_DENIED,
    CapabilitySaveRouting,
    RoutedCapabilityModelPort,
    parse_save_routing,
    require_team_permission,
    team_authorizer_binder,
)
from fred_runtime.capabilities.preparation_artifacts import BoundPreparationArtifacts
from fred_runtime.capabilities.preparation_delivery import mount_preparation_delivery
from fred_runtime.capabilities.vision_client import SaveVisionAvailabilityClient
from fred_runtime.common.kf_markdown_media_client import KfMarkdownMediaClient
from fred_runtime.common.outbound_credentials import (
    DelegatedCredentialProvider,
    OutboundCredentialProvider,
    PersonCredentialProvider,
    RunRecord,
    build_delegation_runtime,
    delegation_enabled,
    get_delegation_runtime,
    set_delegation_runtime,
    static_person_provider,
)
from fred_runtime.conversation_filesystem import ConversationFilesystemService
from fred_runtime.deep.conversation_port import DeepConversationFilesystemPort
from fred_runtime.deep.deep_runtime import (
    DeepAgentRuntime,
    build_conversation_filesystem,
)
from fred_runtime.execution_errors import UserFacingExecutionError
from fred_runtime.graph.graph_executor import GraphExecutor
from fred_runtime.graph.graph_runtime import GraphRuntime
from fred_runtime.model_routing import ModelProvider, RoutedChatModelFactory
from fred_runtime.model_routing.authz import usable_model_capability_ids
from fred_runtime.model_routing.contracts import ModelNotUsableError
from fred_runtime.react.react_runtime import ReActRuntime
from fred_runtime.runtime_support.authority import (
    AuthorityLostError,
    DelegationUnavailableError,
    RunStopError,
)
from fred_runtime.runtime_support.checkpoints import (
    CONTEXT_COMPACTED_STATUS,
    CheckpointWriteObservation,
    active_checkpoint_write,
    active_managed_checkpoint_session,
    checkpoint_namespace,
    graph_thread_id,
    graph_thread_prefix,
    load_checkpoint,
)
from fred_runtime.runtime_support.content_policy import (
    content_policy_error_from_exception,
)
from fred_runtime.runtime_support.context_operations import (
    ContextReplyUnavailable,
    ContextSummaryUnavailable,
    ConversationContextRequest,
    ConversationContextUsage,
    operate_conversation_context,
)
from fred_runtime.runtime_support.conversation_editing import (
    EDITING_VERSIONS_KEY,
    EditingTables,
    capture_editing_versions,
    conversation_publishers,
    editing_tables,
    erase_editing_state,
)
from fred_runtime.runtime_support.conversation_exports import (
    erase_office_copies,
    office_export_href,
    prepare_office_copies,
    scope_office_links,
)
from fred_runtime.runtime_support.conversation_fork import (
    ConversationForkUnavailable,
    RuntimeForkReceipt,
    copy_managed_runtime_fork,
    list_runtime_fork_anchors,
)
from fred_runtime.runtime_support.hitl_batch import (
    BatchedHumanAnswer,
    parse_batched_human_answers,
)
from fred_runtime.runtime_support.sql_checkpointer import (
    CheckpointHeadChanged,
    FredSqlCheckpointer,
)
from fred_runtime.runtime_support.turn_steering import turn_messages
from fred_runtime.skills.catalog import PlatformSkills

from ..common.structures import AgentSettingsLike
from ..integrations.v2_runtime.adapters import (
    AgentConfigAssetsAdapter,
    CompositeToolInvoker,
    DocumentContentAdapter,
    DocumentExtractionAdapter,
    DocumentFolderAdapter,
    DocumentMarkdownAdapter,
    DocumentSearchAdapter,
    DocumentSimilarityAdapter,
    DocumentSummarizeAdapter,
    DocumentTreeAdapter,
    FredKnowledgeSearchToolInvoker,
    FredMcpToolProvider,
    FredWorkspaceFs,
    KPIWriterMetricsAdapter,
    TeamWikiAdapter,
    _refresh_runtime_context_access_token,
    build_default_tracer,
)
from ..runtime_context import (
    RuntimeConfig,
    get_runtime_context,
    set_runtime_context,
)
from ..runtime_context import RuntimeContext as FredRuntimeContext
from ..runtime_support import (
    RunScope,
    aclose_token_refresh_client,
    register_run_child,
    terminal_stop_event,
)
from ..runtime_support.run_scope import (
    complete_cleanup,
    reset_owner_execution,
    set_owner_execution,
)
from . import creation_assistant
from .chat_input_limit import validate_runtime_request
from .config import AgentPodConfig, ConversationFilesystemQuotaConfig
from .container import build_pod_container
from .content_policy_explanation import explain_thales_data_protection
from .context import AuditEventRecord, KpiTurnRecord, PodApplicationContext
from .conversation_search import router as conversation_search_router
from .conversation_trace import ConversationTraceClient, ManagedTurnCapture
from .conversation_trace_artifacts import TraceHttpArtifactStore, trace_response_headers
from .conversation_trace_history import router as conversation_trace_history_router
from .dependencies import (
    attach_pod_container,
    get_pod_container,
    get_pod_container_from_app,
)
from .mcp_oauth_api import build_mcp_oauth_router, initialize_mcp_oauth
from .observability_factory import bootstrap_observability
from .session_title import propose_session_title
from .session_visibility import hidden_managed_sessions, owner_hidden_sessions

logger = logging.getLogger(__name__)

# Longest the turn's last event waits for a title still being generated.
SESSION_TITLE_GRACE_SECONDS = 2.0

# Under delegation an audit event keeps codes only: free text can name a person.
_BOUNDED_AUDIT_CODE = re.compile(r"[a-z_]+")


def _is_bounded_audit_code(value: object) -> bool:
    return isinstance(value, str) and _BOUNDED_AUDIT_CODE.fullmatch(value) is not None


def _emit_audit_event(
    container: PodApplicationContext,
    level: str,
    name: str,
    **fields: object,
) -> None:
    """Append one security audit event to the container ring buffer and audit logger.

    The ring buffer is this pod's own short-lived view, backing the
    `/agents/audit-events` admin endpoint — the durable record is the log line,
    written via the shared `emit_audit_log` primitive (fred_core.logs.audit_log)
    so every audit-worthy event across the runtime (this one, and tool-call
    invocations in ContextAwareTool) lands identically shaped.
    """
    if delegation_enabled():
        outcome, reason = fields.get("outcome"), fields.get("reason")
        derived = "rejected" if level in {"warning", "error"} else "accepted"
        fields = {
            "outcome": outcome if _is_bounded_audit_code(outcome) else derived,
            "reason": reason if _is_bounded_audit_code(reason) else name,
        }
    event = cast(
        AuditEventRecord,
        {
            "ts": datetime.now(timezone.utc).isoformat(),
            "audit_event": name,
            **{k: v for k, v in fields.items() if v is not None},
        },
    )
    with container._audit_events_lock:
        container.audit_events_buffer.append(event)
    emit_audit_log(name, level, **fields)


def _build_config_provider(config: AgentPodConfig) -> Callable[[], AgentPodConfig]:
    """
    Expose the pod configuration through the shared FastAPI config dependency.

    Why this function exists:
    - shared security helpers in `fred-core` resolve configuration through
      `Depends(get_config)`, even when they are mounted inside an agent pod
    - agent pods must therefore provide the same dependency override contract
      as the other Fred backends

    How to use it:
    - call once from `create_agent_app(...)`
    - assign the returned callable to `app.dependency_overrides[get_config]`

    Example:
    - `app.dependency_overrides[get_config] = _build_config_provider(config)`
    """

    def _provide_config() -> AgentPodConfig:
        return config

    return _provide_config


# ---------------------------------------------------------------------------
# Checkpoint admin response models
# ---------------------------------------------------------------------------


class _CheckpointThreadSummary(BaseModel):
    """
    One row in the checkpoint thread listing.

    session_id is the public-facing conversation identity and equals the
    LangGraph thread_id internally. Always use session_id in APIs and the CLI.

    Size semantics:
    - checkpoint_bytes_total: sum of checkpoint_blob lengths (lightweight
      pointer structures, typically <10 KB per checkpoint).
    - blob_count / blob_bytes_total: the channel state blobs shared across
      all checkpoints for this session. LangGraph deduplicates blobs by
      (channel, version), so blob_count is the number of unique channel
      snapshots, not one-per-checkpoint. This is where conversation history
      and tool outputs actually live and tends to grow with turn count.
    - pending_write_count: uncommitted writes left over from an interrupted
      turn; non-zero usually means the pod crashed mid-turn.
    """

    session_id: str
    checkpoint_count: int
    first_created_at: str | None
    latest_created_at: str | None
    checkpoint_bytes_total: int
    blob_count: int
    blob_bytes_total: int
    pending_write_count: int


class _CheckpointEntry(BaseModel):
    """
    Lightweight view of a single checkpoint row (no deserialized blobs).

    Size semantics:
    - checkpoint_bytes: size of the checkpoint_blob for this specific row.
      This is the msgpack-serialized pointer structure (channel→version map),
      not the channel values themselves. Typically 100 B – 5 KB.
    - pending_write_count: number of pending writes in the writes table
      associated with this checkpoint_id. Should be 0 for a clean state;
      non-zero suggests an interrupted turn write.
    - node_names: the graph node(s) that wrote output at this step,
      extracted from metadata_json.writes. Empty for source="input" (human
      turn received, no node ran yet).
    """

    checkpoint_id: str
    parent_checkpoint_id: str | None
    created_at: str | None
    step: int | None
    source: str | None
    node_names: list[str]
    checkpoint_bytes: int
    pending_write_count: int
    metadata: dict[str, Any]


class _CheckpointThreadDetail(BaseModel):
    """All checkpoints for one session, newest first."""

    session_id: str
    checkpoints: list[_CheckpointEntry]


class _CheckpointStorageStats(BaseModel):
    """
    Aggregate storage statistics across all three checkpointer tables.

    Interpretation guide:
    - checkpoint_bytes_approx: total size of checkpoint pointer structures.
      Low per-checkpoint cost; multiply by checkpoint_count for estimate.
    - blob_bytes_approx: total size of channel state blobs. This is the
      dominant cost — message history, tool outputs, and graph state all
      live here. Grows with total conversation turns across all sessions.
    - pending_write_count: should be 0 in steady state; non-zero indicates
      writes from interrupted turns that were never cleaned up.
    """

    thread_count: int
    checkpoint_count: int
    blob_count: int
    pending_write_count: int
    checkpoint_bytes_approx: int
    blob_bytes_approx: int


class _ConversationFilesystemPurgeResponse(BaseModel):
    """Stable acknowledgement for an idempotent runtime filesystem purge."""

    purged: bool


class _RuntimeErrorPayload(BaseModel):
    """
    Structured execution error payload returned by runtime HTTP endpoints.

    Why this exists:
    - `/agents/execute` can fail before a terminal `RuntimeEvent` is produced
    - exposing a typed fallback payload keeps the OpenAPI contract explicit and
      avoids unstructured `{"error": ...}` blobs in generated clients
    """

    error: str = Field(..., min_length=1)


# Built lazily and refreshed whenever the `UiPart` union changes: capability
# chat parts join the union at registry boot (#1977), so an adapter frozen at
# import time would reject registered capability parts on runtime events.
_execute_response_adapter_cache: tuple[Any, TypeAdapter[Any]] | None = None


def _execute_response_adapter() -> TypeAdapter[Any]:
    global _execute_response_adapter_cache

    union_token = current_ui_part_union()
    cache = _execute_response_adapter_cache
    if cache is None or cache[0] is not union_token:
        cache = (union_token, TypeAdapter(RuntimeEvent | _RuntimeErrorPayload))
        # codeql[py/unused-global-variable]
        _execute_response_adapter_cache = cache
    return cache[1]


# ---------------------------------------------------------------------------
# Chat model factory builder
# ---------------------------------------------------------------------------


def _build_chat_model_factory(config: AgentPodConfig) -> ChatModelFactoryPort:
    """
    Build a ChatModelFactoryPort for the configured model backend.

    Resolution:
    - the resolved mandatory `models_catalog.yaml` path is attached during
      `load_agent_pod_config()`
    - this function loads it and builds a `RoutedChatModelFactory` backed by
      `ModelRoutingResolver`
    - rules in the catalog are evaluated per-request against the real
      `BoundRuntimeContext` (agent_id, team_id, user_id)

    Why this returns a ChatModelFactoryPort (not a zero-arg callable):
    - `RoutedChatModelFactory.build(definition, binding)` receives the full
      runtime context per invocation, enabling per-request rule evaluation.
    """
    from ..model_routing import (
        ModelRoutingResolver,
        RoutedChatModelFactory,
        load_model_catalog,
    )

    catalog_path = config.get_models_catalog_path()
    if not catalog_path:
        raise RuntimeError(
            "AgentPodConfig is missing the resolved models catalog path. "
            "Use load_agent_pod_config() for pod startup."
        )

    catalog = load_model_catalog(catalog_path)
    catalog_verified = True
    for source in catalog.discovery_sources:
        try:
            catalog = catalog.resolve_discovery(source_id=source.source_id)
        except ValueError as exc:
            logger.warning(
                "[fred-runtime] startup model discovery failed for %s; managed turns can apply the saved URL: %s",
                source.source_id,
                exc,
            )
            catalog_verified = False
    policy = catalog.to_policy()
    logger.info(
        "[fred-runtime] model routing from catalog=%s profiles=%d agent_overrides=%d",
        catalog_path,
        len(policy.profiles),
        len(policy.agent_profile_overrides),
    )
    return RoutedChatModelFactory(
        resolver=ModelRoutingResolver(policy),
        catalog=catalog,
        catalog_verified=catalog_verified,
        context_compaction_threshold_percent=config.ai.context_compaction_threshold_percent,
    )


@dataclass(slots=True)
class _PodAgentSettings:
    """
    Minimal settings object expected by fred-runtime adapter ports.

    Why this exists:
    - the reusable pod app executes raw `ReActAgentDefinition` objects, not the
      richer settings model assembled inside agentic-backend
    - runtime adapters still need a small identity/tuning object so authored
      tools, Fred built-ins, and MCP defaults behave the same way in pods

    How to use it:
    - build one from the current agent definition for each request
    - pass it to the fred-runtime adapter constructors

    Example:
    - `settings = _build_agent_settings(definition)`
    """

    id: str
    name: str
    team_id: str | None
    tuning: AgentTuning | None
    # Active MCP server refs for this request (#1978). The MCP tuning trio was
    # retired, so the live MCP tool provider no longer reads `tuning.mcp_servers`
    # — it reads this field, which agent assembly derives from the agent's
    # selected MCP-server capabilities (falling back to the template's
    # `default_mcp_servers`). Kept off `AgentTuning` so the SDK contract stays
    # trio-free.
    # Typed as `Sequence` (not `tuple`) to match `AgentSettingsLike` exactly:
    # a `Protocol` attribute is invariant, so a narrower `tuple[...]` here
    # fails structural typing against the `Sequence[MCPServerRef]` contract.
    active_mcp_servers: Sequence[MCPServerRef] = ()


class _MediaClientAgentAdapter:
    """
    Small bridge exposing token refresh to the markdown media client.

    Why this exists:
    - authored tools may call `ctx.fetch_media(...)`
    - `KfMarkdownMediaClient` expects an agent-like object with runtime context,
      settings, and a token-refresh hook

    How to use it:
    - instantiate only from `_build_media_fetcher(...)`

    Example:
    - `adapter = _MediaClientAgentAdapter(binding=binding, settings=settings)`
    """

    def __init__(
        self,
        *,
        binding: BoundRuntimeContext,
        settings: _PodAgentSettings,
        credentials: OutboundCredentialProvider | None = None,
    ) -> None:
        self.runtime_context = binding.runtime_context
        self.agent_settings: AgentSettingsLike = settings
        # The run's provider, read by the client at call time.
        self.credential_provider = credentials

    async def refresh_user_access_token(self) -> str:
        """
        Refresh the user access token for media downloads.

        Why this exists:
        - media fetch retries need the same Keycloak refresh path as other
          runtime adapters. It delegates rather than reimplementing: this used
          to be a ~40-line copy of `_refresh_runtime_context_access_token`
          which had already drifted — the copy never wrote
          `access_token_expires_at`, so any consumer gating on expiry saw stale
          data after a media-path refresh.

        How to use it:
        - awaited by `KfMarkdownMediaClient` when the current token is expired

        Example:
        - `token = await adapter.refresh_user_access_token()`
        """

        return await _refresh_runtime_context_access_token(self.runtime_context)


def _definition_to_agent_tuning(
    definition: ReActAgentDefinition | GraphAgentDefinition,
) -> AgentTuning:
    """
    Project one ReAct definition into the public runtime tuning shape.

    Why this exists:
    - pod metadata endpoints and managed-instance execution both need the same
      "default tuning" view of a registered template without importing
      agentic-backend catalog helpers

    How to use it:
    - call for template metadata responses or when building adapter settings

    Example:
    - `tuning = _definition_to_agent_tuning(definition)`
    """

    return AgentTuning(
        role=definition.role,
        description=definition.description,
        tags=list(definition.tags),
        fields=list(definition.fields),
    )


def _build_agent_settings(
    definition: ReActAgentDefinition | GraphAgentDefinition,
    *,
    team_id: str | None = None,
) -> _PodAgentSettings:
    """
    Derive the minimal runtime settings object for one pod-hosted agent.

    Why this exists:
    - fred-runtime adapter ports operate on a small settings contract rather
      than raw definitions
    - pod execution should still honor default MCP servers and agent identity
      the same way the backend bootstrap does

    How to use it:
    - call once per request before constructing runtime adapter ports

    Example:
    - `settings = _build_agent_settings(definition)`
    """

    return _PodAgentSettings(
        id=definition.agent_id,
        name=definition.agent_id,
        team_id=team_id,
        tuning=_definition_to_agent_tuning(definition),
        # The live MCP tool provider reads active servers from here (#1978).
        # `_apply_runtime_tuning` has already narrowed `default_mcp_servers` to
        # the servers the agent's selected MCP-server capabilities activate.
        active_mcp_servers=tuple(definition.default_mcp_servers),
    )


def _build_media_fetcher(
    *,
    binding: BoundRuntimeContext,
    settings: _PodAgentSettings,
    credentials: OutboundCredentialProvider | None = None,
):
    """
    Build the media-fetcher port exposed to Python-authored tool handlers.

    Why this exists:
    - authored tools can fetch packaged markdown media through `ctx.fetch_media`
    - the SDK expects a small async callable, not a concrete fred-runtime client

    How to use it:
    - pass the current binding and agent settings while assembling authored-tool
      runtime ports

    Example:
    - `media_fetcher = _build_media_fetcher(binding=binding, settings=settings)`
    """

    adapter = _MediaClientAgentAdapter(
        binding=binding, settings=settings, credentials=credentials
    )
    client: KfMarkdownMediaClient | None = None

    async def _fetch_media(document_uid: str, file_name: str) -> bytes:
        """
        Fetch one packaged media asset lazily through Knowledge Flow.

        Why this exists:
        - media support should be available to authored tools without incurring
          client setup cost when no tool uses it

        How to use it:
        - invoked by the authored-tool runtime when a tool calls
          `ctx.fetch_media(...)`

        Example:
        - `payload = await media_fetcher("doc-123", "image.png")`
        """

        nonlocal client
        if client is None:
            client = KfMarkdownMediaClient(agent=adapter)
        return await client.fetch_media(document_uid, file_name)

    return _fetch_media


# The reason a child's terminal event carries when the platform stopped it. The
# parent must end on that same reason, so each one maps back to the error the
# engines already turn into a terminal event.
_CHILD_STOP_ERRORS: dict[str, type[RunStopError]] = {
    error.reason: error
    for error in (
        AuthorityLostError,
        DelegationUnavailableError,
        RunStopError,
    )
}


class LocalRegistryAgentInvoker(AgentInvokerPort):
    """
    In-process AgentInvokerPort for pod-local agent execution.

    Why this exists:
    - TeamAgent nodes call context.invoke_agent(...) to dispatch sub-agents
    - when all agents are co-located in the same pod there is no need for HTTP
    - this invoker runs the sub-agent through the same runtime stack, sharing
      the caller's access token and registry

    How to use it:
    - injected automatically by _build_runtime_services when a registry is present
    - no configuration required from agent authors
    """

    def __init__(
        self,
        registry: Mapping[str, ReActAgentDefinition | GraphAgentDefinition],
        access_token: str | None,
        capability_registry: CapabilityRegistry | None = None,
        *,
        platform_chat_model_binding: ModelBinding | None = None,
        pod_chat_default_profile_id: str | None = None,
        platform_chat_model_fallback: ModelBinding | None = None,
        pod_chat_fallback_profile_id: str | None = None,
        confirmed_removed_chat_profiles: dict[str, str] | None = None,
        platform_prompt: str | None = None,
        disabled_platform_skills: tuple[str, ...] = (),
        credentials: OutboundCredentialProvider | None = None,
    ) -> None:
        self._registry = registry
        self._access_token = access_token
        self._capability_registry = capability_registry
        # The parent's provider object, not a credential read off it: a child
        # asks it per call, so it observes whatever the run's own provider does.
        self._credentials = credentials
        # TRUSTED — the caller's own `BoundRuntimeContext.platform_chat_model_binding`
        # (see `_build_runtime_services`), carried privately on this invoker so a
        # nested `context.invoke_agent(...)` child inherits the same
        # control-plane-resolved binding instead of silently losing it to the
        # nested `_iterate_runtime_event_payloads` call's `None` default. Never
        # exposed on `RuntimeContext`, `PortableContext`, `AgentInvocationRequest`,
        # or any other channel a caller/child could read or forge — the only way
        # to reach it is this private attribute on the invoker itself.
        self._platform_chat_model_binding = platform_chat_model_binding
        self._pod_chat_default_profile_id = pod_chat_default_profile_id
        self._platform_chat_model_fallback = platform_chat_model_fallback
        self._pod_chat_fallback_profile_id = pod_chat_fallback_profile_id
        self._confirmed_removed_chat_profiles = confirmed_removed_chat_profiles or {}
        # TRUSTED, same private channel and same reason: without it a nested
        # `context.invoke_agent(...)` child would compose its prompt with
        # `platform_prompt=None` and silently fall back to the pod default —
        # including when an admin deliberately saved `""` to suppress the
        # block, which is precisely the state that must not be undone.
        self._platform_prompt = platform_prompt
        self._disabled_platform_skills = disabled_platform_skills

    async def invoke(self, request: AgentInvocationRequest) -> AgentInvocationResult:
        definition = self._registry.get(request.agent_id)
        if definition is None:
            return AgentInvocationResult(
                agent_id=request.agent_id,
                content=f"Agent '{request.agent_id}' is not registered in this pod.",
                is_error=True,
            )

        context_dict = request.context.model_dump(mode="json")
        context_dict.setdefault("execution_action", ExecutionGrantAction.EXECUTE.value)
        # RFC AGENT-INVOKE: apply the caller's per-call scope onto the callee's
        # retrieval context. These keys are read back when the callee's
        # RuntimeContext is built, so they narrow its document/library/search world.
        # Scope narrows only; the callee still runs under the delegated identity.
        if request.scope is not None:
            if request.scope.document_uids is not None:
                context_dict["selected_document_uids"] = list(
                    request.scope.document_uids
                )
            if request.scope.library_ids is not None:
                context_dict["selected_document_libraries_ids"] = list(
                    request.scope.library_ids
                )
            if request.scope.search_policy is not None:
                context_dict["search_policy"] = request.scope.search_policy
        execute_request = _AgentExecuteRequest.model_construct(
            agent_id=request.agent_id,
            agent_instance_id=None,
            message=request.message,
            context=context_dict,
            resume_payload=None,
            invocation_turns=request.prior_turns,
            # A child has no user to offer "continue" to.
            interrupted_action="restart",
        )

        # Each child names itself on the run it shares with its parent, so a
        # receiver attributes its calls to this agent and not to the caller.
        child_credentials = (
            self._credentials.for_agent(request.agent_id)
            if self._credentials is not None
            else None
        )
        return await self._start_child(
            definition, execute_request, request, child_credentials
        )

    async def _start_child(
        self,
        definition: ReActAgentDefinition | GraphAgentDefinition,
        execute_request: _AgentExecuteRequest,
        request: AgentInvocationRequest,
        credentials: OutboundCredentialProvider | None,
    ) -> AgentInvocationResult:
        """Run one child as a task of the parent's run rather than inline: a run
        the platform ends must be able to cancel work already in flight, and
        `cancel_children()` can only reach a task."""

        # A local child can use the same session key as its parent.
        token = active_checkpoint_write.set(None)
        try:
            child = asyncio.create_task(
                self._consume_child(definition, execute_request, request, credentials)
            )
        finally:
            active_checkpoint_write.reset(token)
        register_run_child(cast(asyncio.Task[object], child))
        try:
            return await child
        except asyncio.CancelledError:
            if not child.done() and not child.cancelling():
                child.cancel()
            raise

    async def _consume_child(
        self,
        definition: ReActAgentDefinition | GraphAgentDefinition,
        execute_request: _AgentExecuteRequest,
        request: AgentInvocationRequest,
        credentials: OutboundCredentialProvider | None,
    ) -> AgentInvocationResult:
        """Run one child turn and reduce its events to the caller's result."""

        final_result: AgentInvocationResult | None = None
        content_parts: list[str] = []
        async for payload in _iterate_runtime_event_payloads(
            definition,
            execute_request,
            access_token=self._access_token,
            team_id=request.context.team_id,
            registry=self._registry,
            capability_registry=self._capability_registry,
            credential_provider=credentials,
            # Private trusted propagation (see __init__): the child inherits
            # the parent turn's platform chat binding, never the request's
            # own `context` — that dict has no field for it at all.
            platform_chat_model_binding=self._platform_chat_model_binding,
            pod_chat_default_profile_id=self._pod_chat_default_profile_id,
            platform_chat_model_fallback=self._platform_chat_model_fallback,
            pod_chat_fallback_profile_id=self._pod_chat_fallback_profile_id,
            confirmed_removed_chat_profiles=self._confirmed_removed_chat_profiles,
            platform_prompt=self._platform_prompt,
            disabled_platform_skills=self._disabled_platform_skills,
        ):
            kind = payload.get("kind")
            if kind == "final":
                final_result = AgentInvocationResult(
                    agent_id=request.agent_id,
                    content=str(payload.get("content") or ""),
                    structured=payload.get("structured"),
                    is_error=False,
                )
                continue
            if kind == "execution_error":
                stop_error = _CHILD_STOP_ERRORS.get(str(payload.get("reason") or ""))
                if stop_error is not None:
                    # The platform stopped the child, so the parent ends on the
                    # same reason instead of handing the child's message to its
                    # model as if it were an answer.
                    raise stop_error()
                final_result = AgentInvocationResult(
                    agent_id=request.agent_id,
                    content=str(payload.get("message") or ""),
                    is_error=True,
                )
                continue

            if kind == "assistant_delta":
                content_parts.append(payload.get("delta", ""))
            elif kind == "node_error":
                return AgentInvocationResult(
                    agent_id=request.agent_id,
                    content=payload.get("error_message", "Unknown error"),
                    is_error=True,
                )
        if final_result is not None:
            return final_result

        return AgentInvocationResult(
            agent_id=request.agent_id,
            content="".join(content_parts),
            is_error=not content_parts,
        )


async def _current_person_token(context: RuntimeContext) -> str | None:
    return context.access_token


def _build_runtime_services(
    definition: ReActAgentDefinition | GraphAgentDefinition,
    binding: BoundRuntimeContext,
    *,
    tuning: AgentTuning | None = None,
    team_id: str | None = None,
    registry: Mapping[str, ReActAgentDefinition | GraphAgentDefinition] | None = None,
    access_token: str | None = None,
    capability_registry: CapabilityRegistry | None = None,
    credential_provider: OutboundCredentialProvider | None = None,
    conversation_filesystem: ConversationFilesystemService | None = None,
    bound_library_ids: Sequence[str] | None = None,
    preparation_results: Mapping[str, str] | None = None,
    platform_preparation_settings: Mapping[str, Mapping[str, Any]] | None = None,
) -> RuntimeServices:
    """
    Assemble the full `RuntimeServices` bundle for one pod request.

    Why this exists:
    - authored local tools, Fred built-ins, MCP tools, resource reads, and
      artifact publication now all share one runtime contract in `fred-sdk`
    - the reusable pod app must mirror the same binding-aware service assembly
      already used by agentic-backend, or declared tools fail at runtime

    How to use it:
    - call from `_stream(...)` after the request binding is constructed
    - create a fresh service bundle per request so binding-scoped adapters stay
      aligned with the current session/user/token context
    - pass `registry` and `access_token` to enable in-process agent-to-agent calls
      (required for TeamAgent mode="route")

    Example:
    - `services = _build_runtime_services(definition, binding, registry=registry, access_token=token)`
    """

    runtime_config = get_runtime_context().config
    skills = runtime_config.skills
    if isinstance(skills, PlatformSkills):
        skills = skills.for_execution(
            tuple(
                selection.name for selection in binding.runtime_context.selected_skills
            ),
            binding.disabled_platform_skills,
            resuming=binding.is_resuming,
        )
    if conversation_filesystem is None:
        conversation_filesystem = _build_conversation_filesystem(binding)
    conversation_port = None
    if conversation_filesystem is not None:
        backend, permissions = build_conversation_filesystem(
            conversation_filesystem,
            skills=skills if isinstance(definition, DeepAgentDefinition) else None,
        )
        conversation_port = DeepConversationFilesystemPort(backend, permissions)
    settings = _build_agent_settings(definition, team_id=team_id)
    base_tool_invoker = FredKnowledgeSearchToolInvoker(
        binding=binding,
        settings=settings,
        credentials=credential_provider,
        bound_library_ids=bound_library_ids,
    )
    # Capability-safe scoped vector search (CAPAB-01 #1906). Wraps the same
    # per-turn binding as the builtin invoker but exposes ONLY the parameterized
    # `DocumentSearchPort.search` surface; the binding/token stay private and
    # never enter `CapabilityContext`.
    document_search = DocumentSearchAdapter(
        binding=binding,
        settings=settings,
        credentials=credential_provider,
    )
    # Companion document-access ports: tree listing + on-demand summarization,
    # same private-binding doctrine as the search adapter.
    document_tree = DocumentTreeAdapter(
        binding=binding,
        settings=settings,
        credentials=credential_provider,
    )
    document_summarize = DocumentSummarizeAdapter(
        binding=binding,
        settings=settings,
        credentials=credential_provider,
    )
    # Paginated full-markdown read (DOCREAD-01): powers document_verbatim,
    # same private-binding doctrine.
    document_markdown = DocumentMarkdownAdapter(
        binding=binding,
        settings=settings,
        credentials=credential_provider,
    )
    # Server-side exhaustive extraction (DOCREAD-01 Phase 2): powers
    # document_extract's single-call path.
    document_extraction = DocumentExtractionAdapter(
        binding=binding,
        settings=settings,
        credentials=credential_provider,
    )
    # Targeted similarity / comparison search: powers document_similarity. Its
    # own adapter rather than a second method on the search one, because its
    # targeting comes from the model per call, not from the conversation.
    document_similarity = DocumentSimilarityAdapter(
        binding=binding,
        settings=settings,
        credentials=credential_provider,
    )
    document_access_config = None
    effective_tuning = tuning if tuning is not None else settings.tuning
    if capability_registry is not None and "document_access" in capability_registry:
        stored = (
            effective_tuning.capability_config.get("document_access")
            if effective_tuning
            else None
        )
        document_access_config = (
            capability_registry.capability("document_access")
            .ConfigModel.model_validate(stored.config if stored else {})
            .model_dump()
        )
    tool_provider = FredMcpToolProvider(
        binding=binding,
        settings=settings,
        credentials=credential_provider,
        document_access_config=document_access_config,
    )
    workspace_fs = FredWorkspaceFs(
        binding=binding,
        settings=settings,
        credentials=credential_provider,
    )
    handlers = (
        build_authored_tool_handlers(
            definition=definition,  # type: ignore[arg-type]
            toolset_key=getattr(definition, "toolset_key", None),
            binding=binding,
            settings=settings,
            ports=AuthoredToolRuntimePorts(
                chat_model_factory=runtime_config.chat_model_factory,
                fallback_tool_invoker=base_tool_invoker,
                media_fetcher=_build_media_fetcher(
                    binding=binding,
                    settings=settings,
                    credentials=credential_provider,
                ),
            ),
        )
        if isinstance(definition, ReActAgentDefinition)
        else {}
    )
    tool_invoker = (
        CompositeToolInvoker(
            handlers=handlers,
            fallback=base_tool_invoker,
        )
        if handlers
        else base_tool_invoker
    )
    agent_invoker = (
        LocalRegistryAgentInvoker(
            registry=registry,
            access_token=access_token,
            capability_registry=capability_registry,
            credentials=credential_provider
            or PersonCredentialProvider(
                lambda: _current_person_token(binding.runtime_context)
            ),
            # Private trusted propagation (LocalRegistryAgentInvoker
            # docstring): carries THIS turn's trusted platform chat binding
            # onto the invoker so a nested context.invoke_agent(...) child
            # inherits it, instead of the nested call silently defaulting to
            # None. `binding` is this same request's BoundRuntimeContext —
            # never the child's, and never a client-controlled value.
            platform_chat_model_binding=binding.platform_chat_model_binding,
            pod_chat_default_profile_id=binding.pod_chat_default_profile_id,
            platform_chat_model_fallback=binding.platform_chat_model_fallback,
            pod_chat_fallback_profile_id=binding.pod_chat_fallback_profile_id,
            confirmed_removed_chat_profiles=binding.confirmed_removed_chat_profiles,
            platform_prompt=binding.platform_prompt,
            disabled_platform_skills=binding.disabled_platform_skills,
        )
        if registry is not None
        else None
    )
    return RuntimeServices(
        tracer=build_default_tracer(),
        metrics=KPIWriterMetricsAdapter(runtime_config.kpi_writer),
        kpi_writer=runtime_config.kpi_writer,
        chat_model_factory=runtime_config.chat_model_factory,
        tool_invoker=tool_invoker,
        tool_provider=tool_provider,
        workspace_fs=workspace_fs,
        checkpointer=runtime_config.checkpointer,
        agent_invoker=agent_invoker,
        document_search=document_search,
        # #1903 capability ports: per-instance config assets (template fetch at
        # tool time), image-document raw fetch, and folder listing. Same
        # private-binding doctrine as document_search.
        agent_assets=AgentConfigAssetsAdapter(
            binding=binding, settings=settings, credentials=credential_provider
        ),
        document_content=DocumentContentAdapter(
            binding=binding, settings=settings, credentials=credential_provider
        ),
        document_folders=DocumentFolderAdapter(
            binding=binding, settings=settings, credentials=credential_provider
        ),
        document_tree=document_tree,
        document_summarize=document_summarize,
        document_markdown=document_markdown,
        document_extraction=document_extraction,
        document_similarity=document_similarity,
        # Read-only platform SQL (OPSCAP-01-PG): pod-lifetime adapter (like
        # checkpointer/kpi_writer, NOT per-turn) — read-only enforcement,
        # row cap and timeout clamp all live server-side in the adapter.
        platform_sql=runtime_config.platform_sql,
        web_research=(
            runtime_config.web_research_factory(binding)
            if runtime_config.web_research_factory
            else None
        ),
        # The calling team's wiki (WIKI-03). Per-turn like the document ports —
        # it binds this turn's team and token privately — over the pod-lifetime
        # control-plane client.
        team_wiki=TeamWikiAdapter(
            binding=binding,
            control_plane_url=runtime_config.control_plane_url,
            http_client=runtime_config.control_plane_http_client,
            credentials=credential_provider,
        ),
        conversation_filesystem=conversation_port,
        skills=skills,
        preparation_artifacts=(
            BoundPreparationArtifacts(
                runtime_config.filesystem,
                preparation_results or {},
                platform_preparation_settings or {},
            )
            if runtime_config.filesystem is not None
            and (preparation_results or platform_preparation_settings)
            else None
        ),
        preparation_enabled_capabilities=runtime_config.preparation_capabilities,
    )


def _build_conversation_filesystem(
    binding: BoundRuntimeContext,
) -> ConversationFilesystemService | None:
    """Build one internal filesystem scope for the whole Deep request."""
    runtime_config = get_runtime_context().config
    if runtime_config.filesystem is None:
        return None
    trusted_session_id = (
        binding.runtime_context.session_id or binding.portable_context.request_id
    )
    history = runtime_config.history_store
    write_fence = (
        partial(history.write_managed_file, trusted_session_id)
        if binding.runtime_context.agent_instance_id
        and binding.runtime_context.session_id
        and isinstance(history, PostgresHistoryStore)
        else None
    )
    return ConversationFilesystemService(
        runtime_config.filesystem,
        trusted_session_id,
        quotas=(
            runtime_config.conversation_filesystem_quotas
            if runtime_config.conversation_filesystem_quotas is not None
            else ConversationFilesystemQuotaConfig()
        ),
        kpi=runtime_config.kpi_writer,
        write_fence=write_fence,
        managed_write=runtime_config.managed_conversation_file_write,
    )


def _normalize_base_url(base_url: str) -> str:
    """
    Normalize the configured FastAPI base URL for router and docs mounting.

    Why this exists:
    - pod apps should honor `config.app.base_url` consistently
    - normalization avoids accidental double slashes from empty or trailing-slash
      values

    How to use it:
    - call once inside `create_agent_app(...)`

    Example:
    - `_normalize_base_url("/rags/v1/") == "/rags/v1"`
    """

    cleaned = base_url.strip()
    if not cleaned or cleaned == "/":
        return ""
    return f"/{cleaned.strip('/')}"


# ---------------------------------------------------------------------------
# Execution helpers
# ---------------------------------------------------------------------------


class _AgentExecuteRequest(BaseModel):
    """
    Input payload for the agent execution endpoints.

    Normal turn:
    ```json
    {"agent_id": "sentinel.react.v2", "message": "hello", "context": {"session_id": "..."}}
    ```

    HITL resume (message may be empty — graph resumes from the checkpointed interrupt):
    ```json
    {"agent_id": "sentinel.react.v2", "message": "", "context": {"session_id": "..."},
     "resume_payload": {"approved": true, "exchange_id": "..."}}
    ```
    """

    _verified_user: KeycloakUser | None = PrivateAttr(default=None)
    _checkpoint_target_options: dict[str, dict[str, Any]] = PrivateAttr(
        default_factory=dict
    )

    agent_id: str | None = Field(default=None, min_length=1)
    agent_instance_id: str | None = Field(default=None, min_length=1)
    message: str = Field(default="")
    context: dict[str, Any] | None = None
    pending_message_id: str | None = None
    interrupt_id: str | None = Field(default=None, min_length=1)
    occurrence_id: str | None = Field(default=None, min_length=1)
    resume_payload: Any | None = Field(
        default=None,
        description=(
            "HITL resume data returned by the caller after an AwaitingHumanRuntimeEvent. "
            "When set, the graph is resumed from its checkpointed interrupt state using "
            "LangGraph Command(resume=...) — the message field is ignored."
        ),
    )
    invocation_turns: tuple[ConversationTurn, ...] = Field(
        default=(),
        description="Prior conversation turns forwarded by the calling agent.",
    )
    interrupted_action: InterruptedAction | None = None
    interruption_id: str | None = Field(default=None, min_length=1)
    inline_tuning: dict[str, TuningValue] | None = Field(
        default=None,
        description="Optional inline tuning overrides. Honored only in agent_id (direct template) mode.",
    )
    turn_options: dict[str, dict[str, Any]] = Field(
        default_factory=dict,
        description=(
            "Per-capability typed chat-time values keyed by capability id "
            "(#1976). Validated pre-stream against each capability's "
            "TurnOptionsModel; the middleware receives only its own typed slice."
        ),
    )
    # Server-derived, never caller-supplied: the occurrences already pending
    # when this resume arrived, stamped by `_authorize_and_resolve` from the
    # admission gate's own checkpoint read. See `_write_turn_history`.
    previously_pending_occurrence_ids: tuple[str, ...] = ()

    @model_validator(mode="after")
    def _require_message_or_resume(self) -> "_AgentExecuteRequest":
        """
        Validate the execution target and turn shape for one request.

        Why this exists:
        - the pod now supports both direct template execution (`agent_id`) and
          managed instance execution (`agent_instance_id`), but exactly one
          target must be provided

        How to use it:
        - validation runs automatically when FastAPI parses the request body

        Example:
        - `{"agent_instance_id": "uuid", "message": "hello"}`
        """

        if bool(self.agent_id) == bool(self.agent_instance_id):
            raise ValueError("Provide exactly one of agent_id or agent_instance_id")
        if (
            self.resume_payload is None
            and self.interrupted_action != "continue"
            and not self.message.strip()
        ):
            raise ValueError("message is required when resume_payload is not set")
        if self.pending_message_id and (
            not self.agent_instance_id
            or self.resume_payload is not None
            or self.interrupted_action is not None
            or not self.message.strip()
        ):
            raise ValueError("pending_message_id requires an ordinary text turn")
        return self


def _to_internal_request(r: RuntimeExecuteRequest) -> "_AgentExecuteRequest":
    """
    Bridge a public RuntimeExecuteRequest to the internal execution model.

    Why this exists:
    - The HTTP routes now accept RuntimeExecuteRequest (the frozen public contract)
    - The internal plumbing (_iterate_runtime_event_payloads, _stream, etc.) still
      reads from _AgentExecuteRequest for backward compatibility
    - This bridge is intentionally transitional; internal helpers will migrate
      to RuntimeExecuteRequest directly in a subsequent phase

    How to use:
    - Call from the execute route handlers before passing to internal helpers
    """
    return _AgentExecuteRequest.model_construct(
        agent_id=r.agent_id,
        agent_instance_id=r.agent_instance_id,
        message=r.input,
        context=r.to_legacy_context() or None,
        pending_message_id=r.pending_message_id,
        interrupt_id=r.interrupt_id,
        occurrence_id=r.occurrence_id,
        resume_payload=r.resume_payload,
        invocation_turns=r.invocation_turns,
        interrupted_action=r.interrupted_action,
        interruption_id=r.interruption_id,
        inline_tuning=r.inline_tuning,
        turn_options=r.turn_options,
    )


class _AgentTemplateSummary(BaseModel):
    template_agent_id: str
    title: str
    description: str
    description_by_lang: dict[str, str] | None = None
    kind: ExecutionCategory
    default_tuning: AgentTuning
    available_mcp_servers: list[MCPServerConfiguration] = Field(default_factory=list)
    # Filtered by supports_capabilities below: only the template's included
    # defaults for one that opts out, so a coincidentally pod-registered
    # capability is never offered.
    available_capabilities: list[CapabilityCatalogEntry] = Field(default_factory=list)
    # Mirrors AgentDefinition.supports_capabilities verbatim (unfiltered by team
    # grants). False means available_capabilities lists capabilities included
    # with the agent: always active, configurable, never selectable.
    supports_capabilities: bool = True
    # This template's declared default capability ids (RFC §2), verbatim from
    # `definition.default_mcp_servers` — MCP-derived and native ids alike, no
    # filtering. `available_mcp_servers` above stays MCP-only (it carries full
    # `MCPServerConfiguration` details a native capability has no equivalent
    # for); this field is the one control-plane reads to resolve what a
    # `selected_capability_ids = None` instance activates (#1980).
    default_capability_ids: list[str] = Field(default_factory=list)
    # Pod-scoped deployment policy mirrored per template so control-plane can
    # publish it to the managed-chat composer without another runtime endpoint.
    max_chat_input_chars: int


class _ConversationForkScope(BaseModel):
    source_session_id: str = Field(min_length=1, max_length=255)
    owner_user_id: str = Field(min_length=1, max_length=255)
    team_id: str = Field(min_length=1, max_length=255)
    agent_instance_id: str = Field(min_length=1, max_length=255)
    template_id: str = Field(min_length=1, max_length=255)


class _ConversationForkCopyRequest(_ConversationForkScope):
    target_session_id: str = Field(min_length=1, max_length=255)
    exchange_id: str = Field(min_length=1, max_length=255)
    reconcile_only: bool = False
    attachment_ids: list[str] = Field(default_factory=list, max_length=10_000)
    attachment_created_at: dict[str, datetime] = Field(
        default_factory=dict, max_length=10_000
    )


class _ConversationForkAnchorsRequest(_ConversationForkScope):
    exchange_id: str | None = Field(default=None, min_length=1, max_length=255)


class _ReadinessRequestItem(BaseModel):
    capability_id: str
    stored: StoredCapabilityConfig


class _ReadinessRequest(BaseModel):
    """One instance's stored slices, as control-plane persisted them."""

    agent_instance_id: str
    team_id: str | None = None
    items: list[_ReadinessRequestItem] = Field(default_factory=list)


class _ReadinessResult(CapabilityReadiness):
    capability_id: str


class _ReadinessResponse(BaseModel):
    """One result per known capability; an unknown id or a slice that no
    longer parses is omitted — config health owns that verdict."""

    results: list[_ReadinessResult] = Field(default_factory=list)


class _McpCatalogEntry(BaseModel):
    id: str
    name: str
    description: str | None = None
    enabled: bool
    transport: str | None = None


class _McpCatalogResponse(BaseModel):
    servers: list[_McpCatalogEntry]


class _ModelCatalogEntry(BaseModel):
    id: str
    provider: str
    name: str
    description: str | None = None
    profile_ids: list[str] = Field(default_factory=list)
    capabilities: list[str] = Field(default_factory=list)
    chat_capability_verified: bool = False
    """Every `models_catalog.yaml` profile_id sharing this entry's model
    identity — TEAM-ROUTING-POLICY-RFC.md §7.1's id-space
    translation: a routing policy picks by profile_id (finer-grained than
    this capability id). The complete list describes the model inventory;
    chat policy uses the typed subset below. Declaration order in the source
    YAML is preserved, first-seen first."""
    chat_profile_ids: list[str] = Field(default_factory=list)
    """The chat-capable subset of `profile_ids`, derived from each profile's
    declared capability. Team routing consumes this explicit subset and never
    infers capability from a profile-id prefix."""
    thinking_profile_ids: list[str] = Field(default_factory=list)
    """The subset of `profile_ids` above declaring `supports_thinking`
    (`MODEL-REASONING-ENABLEMENT-RFC.md` §5.3, REASON-01). DERIVED here,
    never authored twice: aptitude is declared per profile (§4, where the
    behaviour actually differs), while the admin toggle is keyed per model
    because that is what the capability id space and the admin UI both are
    (§5.2 — the id space is not negotiable). This field is the projection
    between the two.

    Empty means this model has NO reasoning-capable profile, and the admin row
    shows no reasoning control at all — aptitude is not a choice, an
    administrator cannot make a model reason. Non-empty means the row carries
    the toggle. Same established join as `profile_ids` above."""
    reasoning_efforts: dict[str, list[ReasoningEffortLevel]] = Field(
        default_factory=dict
    )
    """Selectable reasoning levels per profile id of `thinking_profile_ids`,
    for profiles declaring two or more (`ModelProfile.reasoning_levels`).
    Absent: that thinking profile is on/off only. Empty: no level a platform
    helper can send (`ModelProfile.reasoning_on_effort` is None)."""
    display_name: str | None = None
    """The ops-authored `model_display_name` of this model's first profile that
    declares one — the label the composer shows instead of splitting the
    capability id apart. None means no profile named this model and the
    frontend falls back to that heuristic. First-declared wins, same
    first-seen rule as `description` above."""
    context_window_tokens: int | None = None
    max_input_tokens: int | None = None
    max_output_tokens: int | None = None
    platform_binding: ModelBinding | None = None


class _PlatformPromptFileResponse(BaseModel):
    """This pod's `config/platform_prompt.json`, as `/agents/platform-prompt`
    advertises it to control-plane.

    Only the two texts cross the wire — `version` and `_comment` are for whoever
    opens the file, not for a consumer to branch on.
    """

    platform_prompt: str
    """The block a platform admin owns. What this pod composes into every system
    prompt UNTIL an admin saves one in Postgres, after which the saved value
    reaches the pod per turn on `BoundRuntimeContext.platform_prompt` and this is
    unused. Control-plane serves it as the starting point of the admin editor.

    Empty string when the pod shipped no file — the caller cannot tell that from
    a deliberately empty `platform_prompt`, and does not need to: both mean this
    pod contributes no platform-prompt block."""
    platform_instructions: str
    """The read-only block, rendered directly under the one above on every turn.
    Nothing can edit it; the admin UI displays it so an admin can see exactly
    what agents are told alongside their own prompt."""
    creation_assistant_prompt: str
    """The built-in meta-prompt of `POST /agents/creation-assistant/draft`, shown
    as the default of the admin editor that can override it."""
    creation_assistant_prompt_revised_at: str
    """ISO date of the last edit of `creation_assistant_prompt`."""


def _platform_prompt_file_field(config: AgentPodConfig, field: str) -> str | None:
    """Read one field off the parsed `platform_prompt.json`, or `None`.

    A pod may legitimately ship no file (`apply_external_catalog_overrides`
    warns and continues), so this collapses "no file" and "field absent" into
    the `None` both `RuntimeConfig` fields already use for "not configured".
    """

    parsed = config.get_platform_prompt_file()
    if parsed is None:
        return None
    value = getattr(parsed, field, None)
    return value if isinstance(value, str) else None


class _ModelDiscoveryAdvertisement(BaseModel):
    source_id: str
    yaml_url: str
    effective_url: str
    discovered_model_ids: list[str] = Field(default_factory=list)


class _ModelCatalogResponse(BaseModel):
    models: list[_ModelCatalogEntry]
    preparation_token: str | None = None
    active_revision: int = 0
    discovery_source_id: str | None = None
    discovery_yaml_url: str | None = None
    discovery_effective_url: str | None = None
    discovered_model_ids: list[str] = Field(default_factory=list)
    discovery_sources: list[_ModelDiscoveryAdvertisement] = Field(default_factory=list)
    default_chat_profile_id: str | None = None
    """This pod's effective manual chat default — the LOWEST precedence
    level (`LLM_ROUTING_FRED.md` §Deterministic precedence), and the one that
    actually serves the turn whenever nobody chose anything.

    Advertised for control-plane (#2387), which resolves the same precedence at
    its own `effective-chat-model` read to tell the composer which model the
    next turn will use (not at prepare-execution — that path must stay free of
    pod-catalog fetches).
    Before this field existed control-plane could not see the two pod-owned
    levels at all, so the composer named the single reasoning-enabled model
    instead — a value unrelated to routing, and wrong the moment any override
    applied.

    `None` when no explicit default or sole manual chat profile exists: a legal
    pod that cannot serve a chat turn unless a higher level names a profile."""
    agent_chat_profile_overrides: dict[str, str] = Field(default_factory=dict)
    """This pod's ops-authored `agent_profile_overrides`, restricted to entries
    targeting a CHAT profile — the deployment's local escape hatch, and the
    HIGHEST precedence level below the platform binding. A team can never beat
    it, which is exactly why control-plane has to know about it: a team override
    that loses to a static one must not be displayed as if it had won.

    Restricted to chat here rather than by the consumer, mirroring the runtime's
    long-standing rule that a static override naming a profile of a different
    capability is skipped, not fatal (`ModelRoutingResolver.agent_overrides_for`).
    That keeps `resolve_effective_chat_profile`'s precondition — both override
    maps are already chat-only — satisfied at the source for both callers."""


def _project_model_catalog_entries(catalog: Any) -> list[_ModelCatalogEntry]:
    """One `_ModelCatalogEntry` per distinct model identity
    (`ModelProfile.capability_id`) in a loaded `ModelCatalog` (OBSERV-02 v3,
    `AGENT-CAPABILITY-RFC.md` §8.7).

    Pulled out of `get_models_catalog` as a pure function so it is directly
    unit-testable without a running app (`agent_app.py` has no existing
    FastAPI TestClient harness — building one just for this route would be
    disproportionate; this function is where the actual logic worth testing
    lives). `catalog` is typed `Any` here to avoid a module-level
    `..model_routing` import (see the route's own lazy import for why);
    callers pass a real `ModelCatalog`.
    """
    from ..model_routing import ModelCapability

    seen: dict[str, _ModelCatalogEntry] = {}
    chat_bindings: dict[str, ModelBinding | None] = {}
    ambiguous_chat_bindings: set[str] = set()
    resolved_models = {
        profile.profile_id: profile.model
        for profile in catalog.model_copy(
            update={"agent_profile_overrides": {}, "default_profile_by_capability": {}}
        )
        .to_policy()
        .profiles
    }
    for profile in catalog.profiles:
        provider = profile.model.provider
        name = profile.model.name
        # ModelProfile.validate_model (contracts.py) already guarantees both
        # are non-empty strings for every profile that exists — asserted
        # (not a skip/continue) so this narrows the type instead of hiding
        # an invariant violation the validator itself is supposed to prevent.
        assert provider and name, (
            f"ModelProfile {profile.profile_id!r} passed validation without provider/name"
        )
        # Grouped by the entry id itself, not the wire name (which a gateway's
        # models share): keying on anything else could emit two entries whose
        # ids collide once normalized.
        key = profile.capability_id
        binding: ModelBinding | None = None
        if profile.capability == ModelCapability.CHAT:
            resolved = resolved_models[profile.profile_id]
            settings = dict(resolved.settings or {})
            settings.pop("timeout", None)
            settings.pop("http_client_limits", None)
            if provider == "openai" and "openai_api_base" in settings:
                settings["base_url"] = settings.pop("openai_api_base")
            try:
                binding = ModelBinding.model_validate(
                    {"provider": provider, "name": name, "settings": settings}
                )
            except ValueError:
                # Catalog settings outside the platform contract stay pod-local.
                pass
        existing = seen.get(key)
        if existing is None:
            existing = _ModelCatalogEntry(
                id=key,
                provider=provider,
                name=name,
                description=profile.description,
                display_name=profile.model_display_name,
                context_window_tokens=profile.context_window_tokens,
                max_input_tokens=profile.max_input_tokens,
                max_output_tokens=profile.max_output_tokens,
                profile_ids=[profile.profile_id],
                platform_binding=binding,
            )
            seen[key] = existing
        else:
            existing.profile_ids.append(profile.profile_id)
            # First declaring profile wins; a later one only fills a gap.
            if existing.display_name is None:
                existing.display_name = profile.model_display_name
            if existing.context_window_tokens is None:
                existing.context_window_tokens = profile.context_window_tokens
            if existing.max_input_tokens is None:
                existing.max_input_tokens = profile.max_input_tokens
            if existing.max_output_tokens is None:
                existing.max_output_tokens = profile.max_output_tokens
        if profile.capability.value not in existing.capabilities:
            existing.capabilities.append(profile.capability.value)
        if profile.profile_id in catalog.verified_chat_profile_ids:
            existing.chat_capability_verified = True
        if profile.capability == ModelCapability.CHAT:
            existing.chat_profile_ids.append(profile.profile_id)
            previous = chat_bindings.setdefault(key, binding)
            if binding != previous:
                ambiguous_chat_bindings.add(key)
            existing.platform_binding = (
                None if key in ambiguous_chat_bindings else previous
            )
        # REASON-01 §5.3: aptitude is per profile, the toggle is per model —
        # this one condition is the whole projection between them.
        if profile.supports_thinking:
            existing.thinking_profile_ids.append(profile.profile_id)
            if profile.reasoning_levels:
                existing.reasoning_efforts[profile.profile_id] = list(
                    profile.reasoning_levels
                )
            elif profile.reasoning_on_effort is None:
                # Nothing a platform helper could send: reported as no levels.
                existing.reasoning_efforts[profile.profile_id] = []
    return list(seen.values())


def _project_model_catalog_response(
    catalog: Any, *, yaml_catalog: Any | None = None, source_id: str | None = None
) -> _ModelCatalogResponse:
    """Project a loaded `ModelCatalog` into the full `/agents/models-catalog`
    payload: the per-model-identity inventory plus the two pod-owned
    precedence levels control-plane needs.

    Pure, for the same reason `_project_model_catalog_entries` is — this is the
    logic worth unit-testing, and `agent_app.py` has no FastAPI TestClient
    harness. `catalog` is typed `Any` to keep `..model_routing` out of this
    module's import graph; callers pass a real `ModelCatalog`.
    """

    from ..model_routing import ModelCapability

    capability_by_profile_id = {
        profile.profile_id: profile.capability for profile in catalog.profiles
    }
    yaml_sources = {
        source.source_id: source
        for source in (yaml_catalog or catalog).discovery_sources
    }
    advertisements = []
    for source in catalog.discovery_sources:
        owned_ids = {
            profile_id
            for profile_id, owner in catalog.discovered_profile_sources.items()
            if owner == source.source_id
        }
        advertisements.append(
            _ModelDiscoveryAdvertisement(
                source_id=source.source_id,
                yaml_url=f"{yaml_sources[source.source_id].base_url}/models",
                effective_url=f"{source.base_url}/models",
                discovered_model_ids=[
                    profile.capability_id
                    for profile in catalog.profiles
                    if profile.profile_id in owned_ids
                ],
            )
        )
    selected = next(
        (item for item in advertisements if item.source_id == source_id),
        advertisements[0] if source_id is None and advertisements else None,
    )
    return _ModelCatalogResponse(
        models=_project_model_catalog_entries(catalog),
        discovery_sources=advertisements,
        discovery_source_id=selected.source_id if selected else None,
        discovery_yaml_url=selected.yaml_url if selected else None,
        discovery_effective_url=selected.effective_url if selected else None,
        discovered_model_ids=selected.discovered_model_ids if selected else [],
        default_chat_profile_id=catalog.effective_default_profile_by_capability.get(
            ModelCapability.CHAT
        ),
        agent_chat_profile_overrides={
            agent_id: profile_id
            for agent_id, profile_id in catalog.agent_profile_overrides.items()
            # Skips both a non-chat target and one naming a profile this catalog
            # does not contain — neither can ever route a chat turn, so
            # advertising them would make control-plane predict a model the pod
            # would not actually use.
            if capability_by_profile_id.get(profile_id) == ModelCapability.CHAT
        },
    )


def _catalog_for_advertisement(path: str, snapshot: Any | None) -> Any:
    # Remote discovery must advertise the same inventory the router loaded.
    from ..model_routing import load_model_catalog

    return snapshot if snapshot is not None else load_model_catalog(path)


class _ModelCatalogRefreshRequest(BaseModel):
    models_url: str | None = None
    source_id: str | None = None
    prepare: bool = False
    preparation_token: str | None = None
    rollback_token: str | None = None
    revision: int | None = None


def _model_catalog_refresh_permission(
    body: _ModelCatalogRefreshRequest, approved_url: str | None
) -> OrganizationPermission:
    if body.models_url is not None and body.models_url != approved_url:
        return OrganizationPermission.CAN_MANAGE_PLATFORM
    return OrganizationPermission.CAN_MANAGE_CAPABILITIES


class _ResolvedAgentInstance(BaseModel):
    agent_instance_id: str
    template_agent_id: str
    display_name: str = ""
    owner_scope: str
    owner_user_id: str | None = None
    owner_team_id: str | None = None
    enabled: bool = True
    tuning: AgentTuning
    inherited_capability_ids: list[str] = Field(default_factory=list)
    preparation_results: dict[str, str] = Field(default_factory=dict)
    platform_preparation_settings: dict[str, dict[str, Any]] = Field(
        default_factory=dict
    )
    preparation_blocked: bool = False
    # Per-team enablement settings resolved control-plane-side at session prep
    # (CAPAB-01 / #1980, RFC §8.2), keyed by capability id and already
    # restricted to the instance's selected capabilities.
    team_capability_settings: dict[str, dict[str, Any]] = Field(default_factory=dict)
    # Which models currently have reasoning switched on, resolved fresh by
    # control-plane on this same call — see
    # `_ResolvedExecutionTarget.reasoning_enabled_model_ids` for why this
    # replaced reading the same field off the caller-supplied context.
    reasoning_enabled_model_ids: list[str] = Field(default_factory=list)
    # Models the team disabled, resolved on this same call. Defaults empty so
    # an older control plane that does not send it stays compatible.
    team_disabled_model_ids: list[str] = Field(default_factory=list)
    disabled_platform_skills: list[str] = Field(default_factory=list)
    # Platform-operator `chat` model binding, resolved fresh by control-plane
    # on this same call — see
    # `_ResolvedExecutionTarget.platform_chat_model_binding` for why this is
    # never read off the caller-supplied context either.
    platform_chat_model_binding: ModelBinding | None = None
    pod_chat_default_profile_id: str | None = None
    platform_chat_model_fallback: ModelBinding | None = None
    pod_chat_fallback_profile_id: str | None = None
    model_discovery_urls: dict[str, str] = Field(default_factory=dict)
    model_discovery_revisions: dict[str, int] = Field(default_factory=dict)
    confirmed_removed_chat_profiles: dict[str, str] = Field(default_factory=dict)
    # Platform-wide platform prompt, resolved fresh by control-plane on this same
    # call — same trust boundary again: it becomes the FIRST block of the
    # composed system prompt, ahead of every agent template. `None` means no admin
    # ever saved one and the pod's shipped `config/platform_prompt.json` applies.
    platform_prompt: str | None = None
    # Admin-chosen profile for generated conversation titles; None = no choice.
    title_model_profile_id: str | None = None
    trace_eligible: bool | None = None


@dataclass(slots=True)
class _ResolvedExecutionTarget:
    definition: ReActAgentDefinition | GraphAgentDefinition
    effective_agent_id: str
    team_id: str | None = None
    agent_instance_name: str | None = None
    # The managed instance's persisted tuning (#1974): carries the capability
    # selection (selected_capability_ids + capability_config) that the
    # execution path assembles into the frame's capability block. None for
    # direct template execution — no capabilities there.
    tuning: AgentTuning | None = None
    preparation_results: dict[str, str] = field(default_factory=dict)
    platform_preparation_settings: dict[str, dict[str, Any]] = field(
        default_factory=dict
    )
    # Per-team enablement settings (CAPAB-01 / #1980, RFC §8.2), keyed by
    # capability id. Reaches each capability as `CapabilityContext.team_settings`
    # — never an LLM tool signature. Empty for direct template execution.
    team_settings: dict[str, dict[str, Any]] = field(default_factory=dict)
    # Which models currently have reasoning switched on. Resolved by
    # control-plane on the SAME per-turn call that fetches `tuning` above, not
    # read from the caller-supplied `context`: that copy is a session-open
    # snapshot the frontend replays on every turn unchanged, so a stale or
    # tampered copy could keep reasoning on past the moment an admin switched
    # it off platform-wide. The routing-profile fields nearby stay
    # client-forwarded because they're a frugality/comfort lever, not an admin
    # control — this one is, so it's worth a fresh check. Empty for direct
    # template execution, same as `tuning`.
    reasoning_enabled_model_ids: tuple[str, ...] = field(default_factory=tuple)
    # Models the team disabled, resolved on the same per-turn call and for the
    # same reason: the pod must not trust a client-forwarded copy.
    team_disabled_model_ids: tuple[str, ...] = field(default_factory=tuple)
    disabled_platform_skills: tuple[str, ...] = field(default_factory=tuple)
    # Platform-operator `chat` model binding (V1 platform-binding hardening).
    # Resolved by control-plane on the SAME per-turn call as
    # `reasoning_enabled_model_ids` above, for the same reason — never read
    # from the caller-supplied `context`, so a forged/stale request-body
    # value can never influence chat model selection. `None` for direct
    # (non-managed) template execution: V1 platform binding applies to
    # managed agent-instance execution only, and direct execution stays
    # pod-local routing.
    platform_chat_model_binding: ModelBinding | None = None
    pod_chat_default_profile_id: str | None = None
    platform_chat_model_fallback: ModelBinding | None = None
    pod_chat_fallback_profile_id: str | None = None
    confirmed_removed_chat_profiles: dict[str, str] = field(default_factory=dict)
    # Platform-wide platform prompt, resolved on the SAME per-turn call as the
    # two fields above and for the same reason. `None` for direct (non-managed)
    # template execution, where the pod default applies instead.
    platform_prompt: str | None = None
    title_model_profile_id: str | None = None
    trace_eligible: bool | None = None
    # What every outbound call of this run asks for its credentials. Built at
    # admission from the verified token, so nothing later in the turn can
    # influence who the run acts for.
    credential_provider: OutboundCredentialProvider | None = None


def _active_mcp_server_refs(
    definition: ReActAgentDefinition | GraphAgentDefinition,
    selected_capability_ids: list[str] | None,
) -> tuple[MCPServerRef, ...]:
    """
    Resolve the MCP server refs one agent activates from its capability
    selection (#1978, RFC §3.8).

    An MCP server is a capability whose id IS the catalog server id (#1988), so
    its activation is an entry in `selected_capability_ids`:
    - `None` (template default) → all the template's `default_mcp_servers`
      (backward compatibility with the retired `selected_mcp_server_ids = None`
      semantics, which meant "all declared servers active");
    - a list → each id is resolved against the template defaults first
      (preserving `require_tools`/`locked`), then the pod's whole MCP catalog
      (so a newly-selected non-template server still loads). Ids matching
      neither are package capabilities (or unknown servers) — not MCP refs.
    """

    if selected_capability_ids is None:
        return tuple(
            ref.model_copy(deep=True) for ref in definition.default_mcp_servers
        )
    default_refs = {ref.id: ref for ref in definition.default_mcp_servers}
    mcp_config = get_runtime_context().config.mcp_configuration
    refs: list[MCPServerRef] = []
    for cap_id in selected_capability_ids:
        existing = default_refs.get(cap_id)
        if existing is not None:
            refs.append(existing.model_copy(deep=True))
        elif mcp_config is not None and mcp_config.get_server(cap_id) is not None:
            refs.append(MCPServerRef(id=cap_id))
    return tuple(refs)


def _apply_runtime_tuning(
    definition: ReActAgentDefinition | GraphAgentDefinition,
    tuning: AgentTuning,
) -> ReActAgentDefinition | GraphAgentDefinition:
    """
    Overlay persisted business tuning onto one registered agent template.

    Why this exists:
    - control-plane stores the full effective tuning for a managed agent
      instance, and the pod must execute that tuning without depending on the
      old agentic-backend definition factory

    MCP handling (#1978): the active MCP server set is derived from the agent's
    selected MCP-server capabilities and narrows `default_mcp_servers` for the
    live tool provider. The catalog `agent_instructions` are NO LONGER appended
    here — they are delivered by each `McpCapability`'s prompt-fragment
    middleware (see `_build_capability_block`).

    How to use it:
    - call after resolving an `agent_instance_id` from control-plane

    Example:
    - `definition = _apply_runtime_tuning(template_definition, resolution.tuning)`
    """

    update: dict[str, object] = {
        "role": tuning.role,
        "description": tuning.description,
        "tags": tuple(tuning.tags),
        "fields": tuple(field.model_copy(deep=True) for field in tuning.fields),
        "default_mcp_servers": _active_mcp_server_refs(
            definition, tuning.selected_capability_ids
        ),
        # Forward all values for all agent types so every execution surface can
        # read admin-set tuning (graph steps via context.tuning_values, ReAct
        # prompting via definition.tuning_values).
        "tuning_values": dict(tuning.values),
    }
    if isinstance(definition, ReActAgentDefinition):
        # Also overlay system_prompt_template directly for ReAct runtime compatibility.
        base_system_prompt = str(getattr(definition, "system_prompt_template", ""))
        system_prompt = tuning.values.get("prompts.system")
        if (
            isinstance(system_prompt, str)
            and system_prompt.strip()
            and system_prompt != base_system_prompt
        ):
            update["system_prompt_template"] = system_prompt
    return definition.model_copy(update=update)


def _supports_default_activation(
    manifest: CapabilityManifest, config: RuntimeConfig
) -> bool:
    services = {
        "platform_sql": config.platform_sql,
        "web_research": config.web_research_factory,
    }
    return manifest.supports_default_activation and all(
        services[name] is not None for name in manifest.default_activation_services
    )


def _template_capability_entries(
    definition: ReActAgentDefinition | GraphAgentDefinition,
    entries: Sequence[CapabilityCatalogEntry],
) -> list[CapabilityCatalogEntry]:
    """
    The pod's capability entries one template advertises.

    A ReAct-only capability (CAPAB-02 `execution_models`) is never listed on a
    Graph template: `_build_capability_block` would refuse it at run time. A
    definition with `supports_capabilities=False` lists only its included
    defaults, which the form shows and configures but never lets anyone pick.
    """

    included_ids = {ref.id for ref in definition.default_mcp_servers}
    return [
        entry
        for entry in entries
        if (
            not isinstance(definition, GraphAgentDefinition)
            or "graph" in entry.execution_models
        )
        and (definition.supports_capabilities or entry.id in included_ids)
    ]


def _available_mcp_servers_for_definition(
    definition: ReActAgentDefinition | GraphAgentDefinition,
) -> list[MCPServerConfiguration]:
    """
    Resolve the concrete MCP catalog entries referenced by one agent template.

    Why this exists:
    - the frontend create/edit flow needs user-facing MCP names and
      descriptions, not just logical server ids, when showing the tunable tool
      surface of a registered template

    How to use it:
    - call while building `/agents/templates` responses

    Example:
    - `servers = _available_mcp_servers_for_definition(definition)`
    """

    mcp_configuration = get_runtime_context().config.mcp_configuration
    if mcp_configuration is None:
        return []
    resolved: list[MCPServerConfiguration] = []
    for server_ref in definition.default_mcp_servers:
        server = mcp_configuration.get_server(server_ref.id)
        if server is not None:
            resolved.append(server)
    return resolved


async def _resolve_agent_instance(
    *,
    request: _AgentExecuteRequest,
    registry: Mapping[str, ReActAgentDefinition | GraphAgentDefinition],
    access_token: str | None,
    control_plane_url: str | None,
    http_client: httpx.AsyncClient,
    team_id: str | None = None,
    request_id: str | None = None,
    credentials: OutboundCredentialProvider | None = None,
    owner_session_id: str | None = None,
    trace_session_id: str | None = None,
    trace_client: ConversationTraceClient | None = None,
    capability_registry: CapabilityRegistry | None = None,
) -> _ResolvedExecutionTarget:
    """
    Resolve a direct or managed execution target into a concrete definition.

    Why this exists:
    - `/agents/execute*` now supports both raw template execution and managed
      agent instances stored in control-plane, while the lower runtime path
      still wants one concrete `ReActAgentDefinition`

    How to use it:
    - call from execute routes before invoking the runtime

    Example:
    - `target = await _resolve_agent_instance(...)`
    """

    if request.agent_id is not None:
        if is_managed_fork_session_id(
            owner_session_id or (request.context or {}).get("session_id")
        ):
            raise HTTPException(status_code=409, detail="fork_requires_managed_agent")
        definition = registry.get(request.agent_id)
        # Direct agent_id execution takes no grant, so it is the enforcement point
        # for agent visibility: a non-public agent (AgentDefinition.public=False) is
        # internal — it may only be executed through a managed instance (whose
        # enrollment is admin-gated), never directly by id. Treat it as unknown so
        # its existence is not even confirmed. See AGENT-VISIBILITY-RFC §3.1.
        if definition is None or not getattr(definition, "public", True):
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Unknown agent_id: {request.agent_id!r}.",
            )
        if request.inline_tuning:
            definition = _apply_runtime_tuning(
                definition,
                AgentTuning(
                    role=definition.role,
                    description=definition.description,
                    tags=list(definition.tags),
                    fields=list(definition.fields),
                    values=request.inline_tuning,
                ),
            )
        # Direct execution has no persisted capability selection; carry a
        # template-default tuning so the execution path still assembles the
        # template's MCP servers as capabilities and delivers their
        # `agent_instructions` prompt fragments (#1978 — otherwise the
        # non-negotiable grounding contract would be lost on this path).
        from fred_runtime.skills.policy import resolve_direct_skill_policy

        disabled_platform_skills = await resolve_direct_skill_policy(
            control_plane_url=control_plane_url,
            http_client=http_client,
            access_token=access_token,
            credentials=credentials,
            request_id=request_id,
        )
        return _ResolvedExecutionTarget(
            definition=definition,
            effective_agent_id=definition.agent_id,
            team_id=team_id,
            tuning=_definition_to_agent_tuning(definition),
            disabled_platform_skills=disabled_platform_skills,
        )

    if control_plane_url is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=(
                "Managed agent instances require platform.control_plane_url in the pod configuration."
            ),
        )

    # Team-scoped resolution (RUNTIME-07 rev. 2). The pod resolves the instance's
    # template + tuning from the control-plane binding scoped to the caller's team
    # (ReBAC-gated, store.get_for_team) — the replacement for the signed grant.
    # The end user has already been authorized at this pod (Keycloak + OpenFGA).
    if team_id is None:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=(
                "Managed agent instance execution requires a team context "
                "(runtime_context.team_id)."
            ),
        )
    url = (
        f"{control_plane_url.rstrip('/')}/teams/{team_id}/agent-instances/"
        f"{request.agent_instance_id}/runtime"
    )
    provider = credentials or static_person_provider(access_token)
    call_credentials = await provider.credentials()
    headers: dict[str, str] = {"X-Fred-Skill-Policy": "1"}
    if call_credentials.authorization:
        headers["Authorization"] = call_credentials.authorization
    if request_id:
        # Correlates this pod-side call with the control-plane request it
        # triggers — both sides stamp the same id as `trace.trace_id` on their
        # `runtime.stage_latency_ms{runtime_stage=runtime_binding*}` event
        # (TURN-01 evidence gap: no way to join a turn to its binding call
        # besides timestamps).
        headers["X-Request-Id"] = request_id
    if call_credentials.delegated:
        headers.update(outbound_context_headers())
    if owner_session_id and len(owner_session_id) <= 255:
        headers[SESSION_BINDING_HEADER] = quote(owner_session_id, safe="")
        headers["Cache-Control"] = "no-cache, no-store"
    if trace_session_id and len(trace_session_id) <= 255:
        headers[TRACE_BINDING_SESSION_HEADER] = quote(trace_session_id, safe="")
        headers["Cache-Control"] = "no-cache, no-store"
        if (
            call_credentials.authorization
            and not call_credentials.delegated
            and trace_client is not None
        ):
            workload = await trace_client.binding_authorization()
            if workload is not None:
                headers[TRACE_BINDING_WORKLOAD_HEADER] = workload
    request_kwargs: dict[str, Any] = {"headers": headers or None}
    if call_credentials.delegated or TRACE_BINDING_WORKLOAD_HEADER in headers:
        request_kwargs["follow_redirects"] = False
    if call_credentials.parameters:
        request_kwargs["params"] = dict(call_credentials.parameters)
    if isinstance(provider, DelegatedCredentialProvider):
        request_kwargs["auth"] = M2MBearerAuth(provider)
    response = await http_client.get(url, **request_kwargs)
    if (
        response.status_code == status.HTTP_503_SERVICE_UNAVAILABLE
        and response.headers.get(DENIAL_CAUSE_HEADER)
        == ACCOUNT_STATUS_UNAVAILABLE_CAUSE
    ):
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Account status could not be checked. Try again shortly.",
            headers={DENIAL_CAUSE_HEADER: ACCOUNT_STATUS_UNAVAILABLE_CAUSE},
        )
    if response.status_code == status.HTTP_404_NOT_FOUND:
        raise HTTPException(
            status_code=404, detail=response.text or "Unknown agent instance."
        )
    if response.status_code == status.HTTP_403_FORBIDDEN:
        raise HTTPException(status_code=403, detail=response.text or "Forbidden.")
    if response.status_code == status.HTTP_409_CONFLICT:
        raise HTTPException(
            status_code=409, detail="Managed agent instance is unavailable."
        )
    if response.status_code >= 400:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=(
                f"Failed to resolve agent instance '{request.agent_instance_id}' through control-plane: "
                f"{response.text or response.reason_phrase}"
            ),
        )

    resolution = _ResolvedAgentInstance.model_validate(response.json())
    if resolution.preparation_blocked:
        raise HTTPException(
            status_code=409, detail="Managed agent instance preparation is pending."
        )
    if resolution.model_discovery_urls:
        runtime_config = get_runtime_context().config
        factory = runtime_config.chat_model_factory
        if (
            isinstance(factory, RoutedChatModelFactory)
            and factory.catalog is not None
            and runtime_config.models_catalog_path
        ):
            for source in factory.catalog.discovery_sources:
                effective_url = resolution.model_discovery_urls.get(source.source_id)
                if effective_url is not None:
                    try:
                        await factory.refresh_catalog(
                            runtime_config.models_catalog_path,
                            models_url=effective_url,
                            source_id=source.source_id,
                            revision=resolution.model_discovery_revisions.get(
                                source.source_id, 0
                            ),
                        )
                    except ValueError as exc:
                        logger.warning(
                            "Model discovery URL could not be applied; keeping the active catalog: %s",
                            exc,
                        )
    definition = registry.get(resolution.template_agent_id)
    if definition is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=(
                f"Resolved template_agent_id '{resolution.template_agent_id}' is not registered in this pod."
            ),
        )
    tuning = resolution.tuning
    if (
        definition.supports_capabilities
        and capability_registry is not None
        and resolution.inherited_capability_ids
    ):
        execution_model = (
            "graph" if isinstance(definition, GraphAgentDefinition) else "react"
        )
        runtime_config = get_runtime_context().config
        inherited = [
            cap_id
            for cap_id in resolution.inherited_capability_ids
            if cap_id in capability_registry
            and _supports_default_activation(
                capability_registry.capability(cap_id).manifest, runtime_config
            )
            and execution_model
            in capability_registry.capability(cap_id).manifest.execution_models
        ]
        if inherited:
            selected = _effective_capability_ids(
                tuning, definition, capability_registry
            )
            tuning = tuning.model_copy(
                update={
                    "selected_capability_ids": list(
                        dict.fromkeys([*selected, *inherited])
                    ),
                }
            )
    return _ResolvedExecutionTarget(
        definition=_apply_runtime_tuning(definition, tuning),
        effective_agent_id=resolution.agent_instance_id,
        team_id=resolution.owner_team_id,
        agent_instance_name=resolution.display_name or None,
        tuning=tuning,
        preparation_results=resolution.preparation_results,
        platform_preparation_settings=resolution.platform_preparation_settings,
        team_settings=resolution.team_capability_settings,
        reasoning_enabled_model_ids=tuple(resolution.reasoning_enabled_model_ids),
        team_disabled_model_ids=tuple(resolution.team_disabled_model_ids),
        disabled_platform_skills=tuple(resolution.disabled_platform_skills),
        platform_chat_model_binding=resolution.platform_chat_model_binding,
        pod_chat_default_profile_id=resolution.pod_chat_default_profile_id,
        platform_chat_model_fallback=resolution.platform_chat_model_fallback,
        pod_chat_fallback_profile_id=resolution.pod_chat_fallback_profile_id,
        confirmed_removed_chat_profiles=resolution.confirmed_removed_chat_profiles,
        platform_prompt=resolution.platform_prompt,
        title_model_profile_id=resolution.title_model_profile_id,
        trace_eligible=resolution.trace_eligible,
    )


def _make_user_dependency(
    get_current_user_fn: Callable[
        ..., KeycloakUser | AssertedUser | Awaitable[KeycloakUser | AssertedUser]
    ],
    security_enabled: bool,
) -> Callable[..., KeycloakUser | None]:
    """
    Build a FastAPI dependency that returns the authenticated user or None.

    Why this factory exists:
    - FastAPI requires a single stable callable for Depends().
    - Conditional function redefinition triggers basedpyright reportRedeclaration.
    - This factory produces one of two stable callables without redefinition.

    Returns a dependency that:
    - injects KeycloakUser when security_enabled=True
    - refuses an asserted person: a run is admitted from the person's own
      verified credential and from nothing else, so a workload speaking for
      someone is turned away at the door rather than deeper in
    - returns None when security_enabled=False (local dev mode)
    """
    if security_enabled:

        def _dep_with_auth(
            user: KeycloakUser | AssertedUser = Depends(get_current_user_fn),
        ) -> KeycloakUser | None:
            if isinstance(user, AssertedUser):
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="requires_own_credential",
                )
            return user

        return _dep_with_auth
    else:

        def _dep_noop() -> KeycloakUser | None:
            return None

        return _dep_noop


def _declare_grant_parameters(
    person: str | None = Query(default=None, min_length=1),
    run: str | None = Query(default=None, min_length=1),
    agent: str | None = Query(default=None, min_length=1),
) -> None:
    """Expose transport fields; the authenticated dependency interprets them."""


def _make_execution_dependency(
    get_current_user_fn: Callable[..., Any], security_enabled: bool
) -> Callable[..., KeycloakUser | AssertedUser | None]:
    if security_enabled:

        def _subject(
            user: KeycloakUser | AssertedUser = Depends(get_current_user_fn),
        ) -> KeycloakUser | AssertedUser:
            return user

        return _subject

    def _no_subject() -> None:
        return None

    return _no_subject


async def _authorize_execution_or_raise(
    request: RuntimeExecuteRequest,
    authenticated_user: KeycloakUser | AssertedUser | None,
    container: PodApplicationContext,
) -> None:
    """
    Pod-side OpenFGA authorization for one execution request (RUNTIME-07 rev. 2).

    The pod is the execution authority. Identity is proven by the Keycloak JWT
    (`authenticated_user`); authorization is decided HERE, per request, by an
    OpenFGA check on the team the caller is acting in. This is the model already
    homologated on `main` (agentic-backend), re-instantiated per pod — it replaces
    the control-plane-signed grant, which is being removed.

    Behaviour:
    - security disabled (no authenticated user) → skip (dev/local).
    - ReBAC engine absent or disabled (Noop) → skip (identity-only dev posture);
      the C3 profile guarantees an enabled engine in classified deployments.
    - a personal space (`personal-<uid>`) is a real ReBAC team object (AUTHZ-08):
      the owner's `team_editor` tuple self-heals on first touch inside
      `RebacEngine.check_user_team_permission_or_raise`, and `add_relation`'s
      write-guard refuses any tuple naming a personal team except that one, so
      the `CAN_USE_TEAM_AGENTS` check below already authorizes the owner
      (`team_editor` implies `team_member`) and denies everyone else (another
      user's space, or the bare `"personal"` alias, for which no tuple is
      ever provisioned) — no special-casing needed here.
    - otherwise require the caller to hold `CAN_USE_TEAM_AGENTS` on the
      requested team — `team_member`-only, unlike `CAN_READ` (which also
      admits the `public` marketplace-discovery relation, TEAM-09/TEAM-10).
      Execution is real content access, not discovery, so a public-team
      visitor must not pass here even though they can see the team profile.
      This used to check `CAN_READ` (the same relation the control-plane
      required before it would mint a grant) — that predates TEAM-09's
      `public` relation and was never revisited; `product/api.py`'s
      `post_prepare_execution` made the identical correction for the same
      reason (returns prompt content, not just config). The team is
      caller-supplied but safe: OpenFGA only authorizes teams the user
      actually holds a relation to. Authorization and denial are both audited;
      any OpenFGA denial fails closed (403).

    Covers execute, execute/stream, evaluate AND resume — every path funnels
    through this call, so no half-authenticated session is possible.

    Direct template execution (`agent_id`) is **forbidden under the c3 profile**
    (RUNTIME-07 F-D); in dev/non-c3 it stays identity-only. Managed execution
    (`agent_instance_id`) requires a team and an OpenFGA grant whenever ReBAC is
    active; a missing team then fails closed.
    """
    if authenticated_user is None:
        # Security disabled (dev mode) — no identity to authorize.
        return
    profile = getattr(get_runtime_context().config, "security_profile", None)
    delegation = get_delegation_runtime()
    delegated = delegation is not None and delegation.enabled
    if delegated:
        _refuse_a_workload_without_a_person(authenticated_user)

    # Direct template execution (agent_id): no team scope, no managed instance.
    if request.agent_id is not None:
        if profile == "c3":
            _emit_audit_event(
                container,
                "warning",
                "direct_execution_forbidden",
                user_id=authenticated_user.uid,
                agent_id=request.agent_id,
            )
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=(
                    "direct agent_id execution is not permitted under the c3 "
                    "security profile; use a managed agent instance"
                ),
            )
        # A service identity runs as itself, identity-only, as with delegation off.
        team_id = request.effective_team_id()
        if delegated and team_id and not is_service_agent(authenticated_user):
            rebac = get_runtime_context().config.rebac_engine
            if rebac is not None:
                await rebac.check_user_team_permission_or_raise(
                    authenticated_user, TeamPermission.CAN_USE_TEAM_AGENTS, team_id
                )
        return

    # Managed execution (agent_instance_id).
    rebac = get_runtime_context().config.rebac_engine
    if rebac is None or not rebac.enabled:
        # ReBAC not active (Noop / unconfigured) — identity-only dev posture. The
        # c3 profile guarantees an enabled engine in production (fail-closed).
        return
    team_id = request.effective_team_id()
    if team_id is None:
        _emit_audit_event(
            container,
            "warning",
            "managed_execution_without_team",
            user_id=authenticated_user.uid,
            agent_instance_id=request.agent_instance_id,
        )
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=(
                "managed agent instance execution requires a team context "
                "(runtime_context.team_id)"
            ),
        )
    # A delegation client holds the service role too; whatever the switches, it
    # is authorized by the ReBAC check below like anyone else.
    if is_service_agent(authenticated_user) and not holds_caller_role(
        authenticated_user
    ):
        # Solution A (RFC EVAL-AUTH): a service identity (the evaluation worker) is
        # recognized for execution, scoped to the request team_id, without any stored
        # OpenFGA relation. Legitimacy is anchored upstream at campaign creation. The
        # team_id is guaranteed non-None above, so this stays team-scoped (never global).
        _emit_audit_event(
            container,
            "info",
            "service_agent_authorized",
            user_id=authenticated_user.uid,
            team_id=team_id,
            agent_instance_id=request.agent_instance_id,
        )
        return
    # Personal spaces (AUTHZ-08, supersedes AUTHZ-05 item 8b) are now real
    # ReBAC team objects: `RebacEngine.check_user_team_permission_or_raise`
    # self-heals the owner's own `team_editor` tuple on first touch and
    # `add_relation`'s write-guard refuses any other shape naming a personal
    # team, so the bare `check_user_team_permission_or_raise` call below
    # already authorizes the owner and denies everyone else — no special-
    # casing needed here (the bare "personal" alias also denies normally,
    # since no tuple is ever provisioned for that literal string).
    try:
        await rebac.check_user_team_permission_or_raise(
            authenticated_user, TeamPermission.CAN_USE_TEAM_AGENTS, team_id
        )
    except AuthorizationError:
        _emit_audit_event(
            container,
            "warning",
            "rebac_denied",
            outcome="rejected",
            reason="permission_refused",
        )
        raise
    _emit_audit_event(
        container,
        "info",
        "rebac_authorized",
        user_id=authenticated_user.uid,
        team_id=team_id,
        agent_instance_id=request.agent_instance_id,
    )


async def _enforce_session_ownership(
    session_id: str | None,
    authenticated_user: KeycloakUser | AssertedUser | None,
    container: PodApplicationContext,
    *,
    agent_instance_id: str | None,
) -> None:
    """Reject access to another user's existing session before admitting a run.

    Both native and OpenAI-compatible routes use this private-per-owner gate.
    """
    if authenticated_user is None:
        return  # security disabled (dev) — no identity to enforce
    if not session_id:
        return
    history_store = get_runtime_context().config.history_store
    if history_store is None:
        return
    if not await history_store.session_exists(session_id):
        return  # new session — the caller becomes its owner
    if await history_store.session_belongs_to_user(session_id, authenticated_user.uid):
        return  # caller owns this session
    _emit_audit_event(
        container,
        "warning",
        "session_owner_mismatch",
        user_id=authenticated_user.uid,
        session_id=session_id,
        agent_instance_id=agent_instance_id,
    )
    raise HTTPException(
        status_code=status.HTTP_403_FORBIDDEN,
        detail=f"session {session_id!r} does not belong to the authenticated user",
    )


async def _reject_removed_session(
    session_id: str | None,
    authenticated_user: KeycloakUser | AssertedUser | None,
    container: PodApplicationContext,
    authorization: str | None,
) -> None:
    if session_id and await owner_hidden_sessions(
        container,
        authenticated_user.uid if authenticated_user is not None else None,
        authorization,
        [session_id],
        subject=authenticated_user
        if isinstance(authenticated_user, AssertedUser)
        else None,
    ):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "conversation_removed")


async def _caller_can_manage_platform(caller: KeycloakUser | None) -> bool:
    """True when the caller holds org-level ``can_manage_platform`` (CTRLP-12 C1).

    The delete endpoints use this as an **admin branch**: a platform service
    principal — e.g. the control-plane lifecycle worker erasing a conversation at
    window expiry — may delete a session it does not personally own. Only the
    per-user *ownership* check is waived; *authentication* stays enforced upstream
    by ``_authenticated_user``.

    Fails closed: returns False when there is no caller or when ReBAC is disabled
    (dev/no-security), so ownership behaviour is unchanged there and the bypass
    activates only when ReBAC is actually enforcing and the org permission is
    granted. Reuses the AUTHZ-01 ``can_manage_platform`` permission — no second
    bypass is forked.
    """
    if caller is None:
        return False
    rebac = get_runtime_context().config.rebac_engine
    if rebac is None or not rebac.enabled:
        return False
    return await rebac.has_user_permission(
        caller, OrganizationPermission.CAN_MANAGE_PLATFORM, ORGANIZATION_ID
    )


def _refuse_reserved_session_id(session_id: str) -> None:
    """422 for a session id that could name another session's graph thread."""
    try:
        check_session_id(session_id)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(exc)
        ) from exc


def _refuse_a_workload_without_a_person(
    authenticated_user: KeycloakUser | AssertedUser | None,
) -> None:
    """Under delegation, a delegation caller that names no person must not run as itself.

    A service identity without the caller role is not a delegation caller: it
    runs as itself, with its own bearer, exactly as with delegation off.
    """
    if authenticated_user is not None and holds_caller_role(authenticated_user):
        raise HTTPException(status_code=403, detail="delegated_person_required")


def _admit_run_credentials(
    container: PodApplicationContext,
    authenticated_user: KeycloakUser | AssertedUser | None,
    *,
    agent_id: str | None,
    agent_instance_id: str | None,
    team_id: str | None,
) -> OutboundCredentialProvider | None:
    """Decide, once per run, what its outbound calls will present.

    act_for_people off, nothing: every client keeps reading the person's token live
    off the context it is bound to, refresh and all. On, the run record is written
    here from the verified token — the only place the person is named for the
    rest of the run. Shared by every surface that admits a run.
    """
    delegation = get_delegation_runtime()
    if delegation is None or not delegation.enabled:
        return None
    # Every admitting surface, the OpenAI-compatible one included, refuses it here.
    _refuse_a_workload_without_a_person(authenticated_user)
    if authenticated_user is not None and is_service_agent(authenticated_user):
        return None  # its own bearer carries the run; no person to record

    try:
        delegation.ensure_usable()
    except DelegationUnavailableError as exc:
        _emit_audit_event(
            container,
            "warning",
            "delegation_unavailable",
            outcome="rejected",
            reason="delegation_unavailable",
        )
        # Fail closed: no fallback to the person's bearer, no call made. The
        # run-stop sentence says nothing an operator can fix, so the refusal
        # reports the configuration fault the error carries instead.
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=getattr(exc, "detail", None) or str(exc),
        ) from exc

    if authenticated_user is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Delegation requires an authenticated caller.",
        )

    if isinstance(authenticated_user, AssertedUser) and authenticated_user.agent_id != (
        agent_instance_id or agent_id
    ):
        raise HTTPException(status_code=403, detail="delegation_target_mismatch")
    run_id = (
        authenticated_user.run_id
        if isinstance(authenticated_user, AssertedUser)
        else str(uuid4())
    )
    agent = agent_instance_id or agent_id or "unknown_agent"
    try:
        # A receiver rejects a grant its rule refuses, so such a run would act
        # for nobody; refuse it before a record exists.
        DelegationGrant(person=authenticated_user.uid, run=run_id, agent=agent)
    except ValidationError:
        _emit_audit_event(
            container,
            "warning",
            "delegation_unavailable",
            outcome="rejected",
            reason="invalid_parameters",
        )
        raise HTTPException(status_code=403, detail="delegation_unavailable") from None
    record = delegation.records.admit(
        RunRecord(run_id=run_id, person_id=authenticated_user.uid, agent_id=agent)
    )
    _emit_audit_event(
        container,
        "info",
        "delegated_run_admitted",
        outcome="accepted",
        reason="delegated_run_admitted",
    )
    return delegation.provider_for(run_id=record.run_id, agent_id=record.agent_id)


def _discard_run_record(credentials: OutboundCredentialProvider | None) -> None:
    """Release the record of a run that is over, or that never started.

    A person is named for exactly as long as a run needs them: the record goes
    when the run does, whether it ended or was refused on its way out of
    admission.
    """
    delegation = get_delegation_runtime()
    run_id = getattr(credentials, "run_id", None)
    if delegation is not None and isinstance(run_id, str):
        delegation.records.discard(run_id)


def _mark_run_terminal(credentials: OutboundCredentialProvider | None) -> None:
    """Refuse a run that is ending any further credential, before it unwinds."""
    delegation = get_delegation_runtime()
    run_id = getattr(credentials, "run_id", None)
    if delegation is not None and isinstance(run_id, str):
        delegation.records.mark_terminal(run_id)


def _stream_finisher(
    stream: AsyncGenerator[str | bytes, None],
    credentials: OutboundCredentialProvider | None,
    cleanup_unstarted: Callable[[], Awaitable[None]] | None = None,
) -> BackgroundTask:
    """End a streamed run when its response ends, however the response ended.

    It runs after the response's own task group, so it covers a stream abandoned
    at a `yield` in `send` and one that never started. Each step is idempotent, and
    the record is marked and released synchronously, even on a cancelled close.
    """

    async def finish() -> None:
        _mark_run_terminal(credentials)
        try:
            # Closing the stream closes the run: its children are cancelled
            # first, then its own cleanup runs.
            try:
                await complete_cleanup(stream.aclose())
            finally:
                if cleanup_unstarted is not None:
                    await complete_cleanup(cleanup_unstarted())
        finally:
            _discard_run_record(credentials)

    return BackgroundTask(finish)


_CHAT_TRACE_SEGMENT_HEADER = "X-Fred-Chat-Trace-Segment"
_CHAT_TERMINAL_EVENTS = frozenset(
    {
        RuntimeEventKind.FINAL,
        RuntimeEventKind.EXECUTION_ERROR,
        RuntimeEventKind.AWAITING_HUMAN,
        RuntimeEventKind.EXECUTION_INTERRUPTED,
    }
)


@dataclass(slots=True)
class _ManagedChatStream:
    terminal_pending: bool = False
    terminal_sent: bool = False
    disconnected: bool = False
    cancelled: bool = False
    trace_segment_id: UUID | None = None


class _RunStreamingResponse(StreamingResponse):
    def __init__(
        self,
        stream: AsyncGenerator[str | bytes, None],
        *,
        media_type: str | None = None,
        background: BackgroundTask | None = None,
        chat: _ManagedChatStream | None = None,
    ) -> None:
        super().__init__(stream, media_type=media_type, background=background)
        self._chat = chat

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        finish, self.background = self.background, None
        chat = self._chat
        try:
            try:
                if chat is None:
                    await super().__call__(scope, receive, send)
                else:
                    await self._serve_chat(receive, send, chat)
            finally:
                # Starlette skips its background task when the response raises.
                if finish is not None:
                    await complete_cleanup(finish())
        except asyncio.CancelledError:
            if chat is not None:
                chat.cancelled = True
            raise
        finally:
            if chat is not None and not chat.terminal_sent:
                if chat.disconnected or chat.cancelled:
                    logger.info(
                        "event=chat_stream_interrupted",
                        extra={
                            "reason": "downstream_disconnect"
                            if chat.disconnected
                            else "cancelled"
                        },
                    )

    async def _serve_chat(
        self, receive: Receive, send: Send, chat: _ManagedChatStream
    ) -> None:
        body_completed = False

        async def observe_send(message: Message) -> None:
            nonlocal body_completed
            try:
                await send(message)
            except OSError as exc:
                chat.disconnected = True
                raise ClientDisconnect() from exc
            if message["type"] == "http.response.body":
                if chat.terminal_pending and not chat.disconnected:
                    chat.terminal_sent = True
                body_completed = not message.get("more_body", False)

        async def observe_disconnect() -> None:
            await self.listen_for_disconnect(receive)
            # ASGI can return http.disconnect after a clean response EOF.
            if not body_completed:
                chat.disconnected = True

        # Observe the disconnect while a provider read is still in flight,
        # including with ASGI 2.4 servers that also report it on send.
        producer = asyncio.create_task(self.stream_response(observe_send))
        listener = asyncio.create_task(observe_disconnect())
        tasks = (producer, listener)
        try:
            done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
            if producer in done:
                await producer
            else:
                await listener
        finally:
            # A single cancel lets LangGraph finish closing its model request.
            for task in tasks:
                if not task.done() and not task.cancelling():
                    task.cancel()
            await complete_cleanup(asyncio.gather(*tasks, return_exceptions=True))


def _admission_credentials(
    request: RuntimeExecuteRequest,
    authenticated_user: KeycloakUser | AssertedUser | None,
    container: PodApplicationContext,
) -> OutboundCredentialProvider | None:
    """Admit one execute/stream/evaluate run.

    Under delegation the person's credential is dropped from the request context
    the moment the record exists: it is spent, and never forwarded again.
    """
    credentials = _admit_run_credentials(
        container,
        authenticated_user,
        agent_id=request.agent_id,
        agent_instance_id=request.agent_instance_id,
        team_id=request.effective_team_id(),
    )
    if credentials is not None and credentials.delegated:
        base_ctx = request.runtime_context or RuntimeContext()
        request.runtime_context = base_ctx.model_copy(
            update={
                "access_token": None,
                "refresh_token": None,  # nosec B105
                "access_token_expires_at": None,  # nosec B105
            }
        )
    return credentials


async def _authorize_and_resolve(
    request: RuntimeExecuteRequest,
    *,
    authenticated_user: KeycloakUser | AssertedUser | None,
    container: PodApplicationContext,
    registry: Mapping[str, ReActAgentDefinition | GraphAgentDefinition],
    access_token: str | None,
    trace_binding: bool = False,
    capability_registry: CapabilityRegistry | None = None,
) -> tuple["_AgentExecuteRequest", _ResolvedExecutionTarget]:
    """
    Shared pre-execution gate for execute / execute-stream / evaluate (and HITL
    resume, which is a field on those endpoints) — RUNTIME-07 rev. 2.

    The pod is the execution authority: there is NO control-plane-signed grant.
    1. validate checkpoint/session access,
    2. authorize the caller against OpenFGA on their team (identity = Keycloak JWT),
    3. resolve the managed instance template + tuning from the control-plane,
       team-scoped and ReBAC-gated (config only — never a secret or capability),
    4. cross-check the resolved owner team against the caller's claimed team.

    Returns the internal request plus the resolved execution target.
    """
    # F-B: identity is the validated Keycloak JWT, never the request body. Stamp
    # user_id from the token and neutralize any body-supplied credentials — the pod
    # uses the header bearer for downstream (knowledge-flow) calls and trusts no
    # caller-provided user_id / access_token / refresh_token.
    if authenticated_user is not None:
        base_ctx = request.runtime_context or RuntimeContext()
        user_name, user_email = _person_identity(authenticated_user)
        request.runtime_context = base_ctx.model_copy(
            # F-B: neutralize body-supplied tokens (not secrets — set to None).
            update={
                "user_id": authenticated_user.uid,
                "user_name": user_name,
                "user_email": user_email,
                "access_token": access_token,
                "refresh_token": None,  # nosec B105
                "access_token_expires_at": None,  # nosec B105
            }
        )
    elif request.runtime_context is not None:
        # No verified token: nothing may name the caller to the agent.
        request.runtime_context = request.runtime_context.model_copy(
            update={"user_name": None, "user_email": None}
        )
    previously_pending_occurrence_ids = await _validate_session_checkpoint_access(
        request
    )
    await _enforce_session_ownership(
        request.effective_session_id(),
        authenticated_user,
        container,
        agent_instance_id=request.agent_instance_id,
    )
    if request.agent_id is not None:
        await _reject_removed_session(
            request.effective_session_id(),
            authenticated_user,
            container,
            f"Bearer {access_token}" if access_token else None,
        )
    async with runtime_stage_timer(container.get_kpi_writer(), "pod_authz"):
        await _authorize_execution_or_raise(request, authenticated_user, container)
    if await _validate_agent_question_answer(request):
        base_ctx = request.runtime_context or RuntimeContext()
        request.runtime_context = base_ctx.model_copy(update={"ask_user": True})
    # After authorization, before the context is copied into the internal
    # request: the record is written only for a run this pod accepted, and the
    # copy below must not carry a token this run may no longer use.
    try:
        credentials = _admission_credentials(request, authenticated_user, container)
    except ValueError:
        raise HTTPException(status_code=409, detail="run_already_admitted") from None
    try:
        internal_req = _to_internal_request(request)
        internal_req._verified_user = _verified_keycloak_user(authenticated_user)
        internal_req.previously_pending_occurrence_ids = (
            previously_pending_occurrence_ids
        )
        # Stamp the trusted service-agent verdict (never the caller-supplied
        # context) so per-tool-call re-authorization can mirror the bypass
        # `_authorize_execution_or_raise` already granted above (RFC EVAL-AUTH,
        # Solution A) instead of re-running a ReBAC check this identity was
        # never meant to satisfy. Overwritten unconditionally, both ways, so a
        # caller can't spoof it via a body-supplied `context.is_service_agent`.
        ctx = dict(internal_req.context or {})
        if (
            authenticated_user is not None
            and is_service_agent(authenticated_user)
            and not holds_caller_role(authenticated_user)
        ):
            ctx["is_service_agent"] = "true"
        else:
            ctx.pop("is_service_agent", None)
        internal_req.context = ctx
        binding_request_id = str(current_context().get("request_id") or uuid4())
        async with runtime_stage_timer(
            container.get_kpi_writer(), "runtime_binding", trace_id=binding_request_id
        ):
            target = await _resolve_agent_instance(
                request=internal_req,
                registry=registry,
                access_token=access_token,
                control_plane_url=get_runtime_context().config.control_plane_url,
                http_client=container.get_control_plane_http_client(),
                team_id=request.effective_team_id(),
                request_id=binding_request_id,
                credentials=credentials or static_person_provider(access_token),
                owner_session_id=request.effective_session_id(),
                trace_session_id=request.effective_session_id()
                if trace_binding
                else None,
                trace_client=container.conversation_trace_client
                if trace_binding and container.configuration.security.m2m.enabled
                else None,
                capability_registry=capability_registry,
            )
        _validate_resolved_team(request, target.team_id, container)
        selections = (
            request.runtime_context.selected_skills if request.runtime_context else ()
        )
        if selections and request.resume_payload is None:
            skills = get_runtime_context().config.skills
            if isinstance(target.definition, GraphAgentDefinition) or skills is None:
                raise HTTPException(
                    status_code=422, detail="Platform skills unavailable for this agent"
                )
            try:
                if isinstance(skills, PlatformSkills):
                    skills.for_execution(
                        tuple(selection.name for selection in selections),
                        target.disabled_platform_skills,
                    )
                else:
                    for selection in selections:
                        skills.read(selection.name)
            except ValueError as exc:
                raise HTTPException(status_code=422, detail=str(exc)) from None
    except BaseException as exc:
        # Nothing past admission got as far as starting the run, so the record
        # it wrote has no owner left to release it.
        _discard_run_record(credentials)
        if isinstance(exc, RunStopError):
            raise HTTPException(
                status_code=403 if isinstance(exc, AuthorityLostError) else 503,
                detail=exc.reason,
            ) from None
        raise
    target.credential_provider = credentials
    return internal_req, target


async def _operate_managed_context(
    body: ConversationContextRequest,
    request: RuntimeExecuteRequest,
    target: _ResolvedExecutionTarget,
    container: PodApplicationContext,
    *,
    commit_before: float | None,
) -> ConversationContextUsage:
    """Resolve the authorized model and operate on its own checkpoint."""
    category = target.definition.execution_category
    graph_compaction = (
        isinstance(target.definition, GraphAgentDefinition)
        and target.definition.context_compaction_enabled
    )
    if (
        category not in (ExecutionCategory.REACT, ExecutionCategory.DEEP)
        and not graph_compaction
    ):
        raise HTTPException(404, "react_context_unavailable")
    config = get_runtime_context().config
    checkpointer = config.checkpointer
    factory = config.chat_model_factory
    if not isinstance(checkpointer, FredSqlCheckpointer) or not isinstance(
        factory, RoutedChatModelFactory
    ):
        raise HTTPException(404, "react_context_unavailable")

    user_id = request.effective_user_id() or "unknown"
    session_id = request.effective_session_id()
    history = config.history_store
    if session_id:
        if not isinstance(history, PostgresHistoryStore):
            raise HTTPException(404, "react_context_unavailable")
        instance_id = await history.session_agent_instance_id(
            session_id, user_id=user_id
        )
        if instance_id is None:
            session_id = None
        elif instance_id != body.agent_instance_id:
            raise HTTPException(409, "session_agent_mismatch")
    team_id = target.team_id or request.effective_team_id()
    ids = (
        await usable_model_capability_ids(config.rebac_engine, team_id)
        if team_id
        else None
    )
    binding = BoundRuntimeContext(
        runtime_context=(request.runtime_context or RuntimeContext()).model_copy(
            update={
                "agent_instance_id": body.agent_instance_id,
                "session_id": session_id,
            }
        ),
        portable_context=PortableContext(
            request_id=str(current_context().get("request_id") or uuid4()),
            correlation_id=str(current_context().get("correlation_id") or uuid4()),
            actor=user_id,
            tenant="default",
            environment=PortableEnvironment.DEV,
            session_id=session_id,
            user_id=user_id,
            team_id=team_id,
            agent_id=target.definition.agent_id,
        ),
        usable_model_ids=tuple(ids) if ids is not None else None,
        platform_chat_model_binding=target.platform_chat_model_binding,
        pod_chat_default_profile_id=target.pod_chat_default_profile_id,
        platform_chat_model_fallback=target.platform_chat_model_fallback,
        pod_chat_fallback_profile_id=target.pod_chat_fallback_profile_id,
        confirmed_removed_chat_profiles=target.confirmed_removed_chat_profiles,
        team_disabled_model_ids=target.team_disabled_model_ids,
        recommended_chat_profile_id=target.tuning.recommended_chat_profile_id
        if target.tuning
        else None,
    )
    try:
        model, _ = factory.build_for_chat(definition=target.definition, binding=binding)
        deep_backend = None
        if category == ExecutionCategory.DEEP:
            filesystem = _build_conversation_filesystem(binding)
            if filesystem is None:
                raise HTTPException(404, "react_context_unavailable")
            deep_backend, _ = build_conversation_filesystem(filesystem)
        return await operate_conversation_context(
            checkpointer,
            model,
            binding,
            compact=body.compact,
            deep_backend=deep_backend,
            graph_agent_instance_id=body.agent_instance_id
            if graph_compaction
            else None,
            commit_before=commit_before,
            kpi=container.get_kpi_writer(),
            tracer=build_default_tracer() if body.compact else None,
            mark_compacted=partial(
                history.mark_context_compacted_after_reply,
                session_id=session_id,
                user_id=user_id,
                agent_instance_id=body.agent_instance_id,
            )
            if body.compact and session_id and isinstance(history, PostgresHistoryStore)
            else None,
        )
    except (CheckpointHeadChanged, ManagedSessionWriteBusy) as exc:
        raise HTTPException(409, "context_busy") from exc
    except ContextReplyUnavailable as exc:
        raise HTTPException(409, "context_reply_unavailable") from exc
    except ContextSummaryUnavailable as exc:
        raise HTTPException(502, "context_summary_unavailable") from exc
    except ModelNotUsableError as exc:
        raise HTTPException(403, "context_model_unavailable") from exc


def _validate_resolved_team(
    request: RuntimeExecuteRequest,
    resolved_team_id: str | None,
    container: PodApplicationContext,
) -> None:
    """
    Cross-check the resolved instance owner team against the caller's claim.

    Team-scoped resolution already restricts the lookup to the caller's team, so a
    mismatch should be impossible; this is defense-in-depth and an audit anchor.
    Skipped for direct template execution (no team scope).
    """
    if resolved_team_id is None:
        return
    claimed = request.effective_team_id()
    if claimed is not None and claimed != resolved_team_id:
        _emit_audit_event(
            container,
            "warning",
            "team_binding_mismatch",
            claimed_team_id=claimed,
            resolved_team_id=resolved_team_id,
            agent_instance_id=request.agent_instance_id,
        )
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=(
                f"resolved owner team {resolved_team_id!r} does not match "
                f"requested team {claimed!r}"
            ),
        )


# LangGraph's fixed pending-write channel for an open `interrupt()`: the only
# local signal that a checkpoint is actually paused on human input rather
# than simply done. Hardcoded
# rather than imported from `langgraph.constants.INTERRUPT`: that constant
# itself is deprecated as of LangGraph 1.0 ("removed in V2.0") in favor of
# the compiled graph's own `aget_state(...).tasks[].interrupts`, which is not
# usable here — this function runs before the target agent's graph is
# resolved/compiled. `test_react_v2_interrupt_channel_constant_matches_langgraph`
# pins this literal against LangGraph's own constant so a version bump that
# changes it fails a test instead of silently reopening this gap.
_REACT_V2_INTERRUPT_CHANNEL = "__interrupt__"


def _pending_interrupt_occurrences(
    pending_writes: Sequence[tuple[str, str, Any]],
) -> frozenset[tuple[str, str | None]]:
    """
    Extract every pending ReAct V2 `(interrupt_id, occurrence_id)` pair.

    Collects ALL matching ids rather than the first one found: FRED's own
    `FredHitlMiddleware` never raises more than one interrupt per task
    (`test_hitl_resume_two_sequential_prompts_get_different_interrupt_ids`),
    but this function does not assume that — it proves the caller's
    resume identity matches the exact occurrence, not merely a pending write
    chosen arbitrarily. Legacy payloads without an occurrence id keep `None`.

    Why `pending_writes` is read directly instead of going through
    LangGraph's supported `compiled_graph.aget_state(...).tasks[*].interrupts`:
    that API only exists on a COMPILED graph instance, and internally it
    still starts from `checkpointer.aget_tuple(config).pending_writes` (the
    exact same field this function reads) before overlaying graph-topology
    bookkeeping (`pregel/main.py::_aprepare_state_snapshot`, which needs
    `self.nodes`/`self.channels`/`self.trigger_to_nodes` — recomputing
    `prepare_next_tasks(...)` for the whole graph) to resolve subgraphs and
    "which task runs next". This function runs BEFORE the target agent's
    definition is even resolved (`_authorize_and_resolve` calls it ahead of
    authorization and runtime construction — see `_validate_session_checkpoint_access`'s
    docstring for why that ordering matters), so no compiled graph exists
    yet to call `aget_state` on; building one this early would mean doing
    the full, expensive agent/capability/model-routing resolution BEFORE the
    request is even authorized — a disproportionate architectural inversion
    for what is otherwise a cheap, read-only pre-check. `pending_writes` is
    itself `CheckpointTuple.pending_writes`, a public field of LangGraph's
    own checkpointer contract (`langgraph.checkpoint.base`), not a private
    representation — this function only forgoes the topology-aware "which
    task is next" resolution `aget_state` layers on top of it, which FRED
    does not need: a checkpoint carrying a pending `"__interrupt__"` write
    is unambiguously "paused on this interrupt" regardless of graph
    topology, and the ReAct V2 loop never has more than one gated task
    live at a time.

    Shape handled:
    - the real production write: `Interrupt` dataclass instance(s), wrapped
      in a 1-tuple (`GraphInterrupt.args[0]`, `pregel/_runner.py::commit`)
    - a bare dict (`{"value": ..., "id": ...}`), as used by test doubles
      that don't round-trip through LangGraph's own serde
    """

    occurrences: set[tuple[str, str | None]] = set()
    for _task_id, channel, value in pending_writes:
        if channel != _REACT_V2_INTERRUPT_CHANNEL:
            continue
        for candidate in value if isinstance(value, (list, tuple)) else (value,):
            interrupt_id = getattr(candidate, "id", None)
            if interrupt_id is None and isinstance(candidate, dict):
                interrupt_id = candidate.get("id")
            if isinstance(interrupt_id, str) and interrupt_id:
                payload = getattr(candidate, "value", None)
                if payload is None and isinstance(candidate, dict):
                    payload = candidate.get("value")
                occurrence_id = getattr(payload, "occurrence_id", None)
                if occurrence_id is None and isinstance(payload, dict):
                    occurrence_id = payload.get("occurrence_id")
                occurrences.add(
                    (
                        interrupt_id,
                        occurrence_id
                        if isinstance(occurrence_id, str) and occurrence_id
                        else None,
                    )
                )
    return frozenset(occurrences)


async def _annotate_hitl_availability(messages: list[ChatMessage]) -> list[ChatMessage]:
    """Reconcile trailing unanswered cards without changing persisted history."""
    if not messages:
        return messages
    trailing = [m for m in messages if m.exchange_id == messages[-1].exchange_id]
    answered = {
        p.occurrence_id
        for m in trailing
        for p in m.parts
        if isinstance(p, HitlResponsePart) and p.occurrence_id
    }
    legacy_answers = sum(
        isinstance(p, HitlResponsePart) and not p.occurrence_id
        for m in trailing
        for p in m.parts
    )
    requests: dict[int, HitlRequestPart] = {}
    targets: dict[str | None, list[tuple[int, HitlRequestPart]]] = {}
    for m in trailing:
        for p in m.parts:
            if not isinstance(p, HitlRequestPart) or p.occurrence_id in answered:
                continue
            if not p.occurrence_id and legacy_answers:
                legacy_answers -= 1
                continue
            part = p.model_copy(update={"resume_status": "unknown"})
            requests[m.rank] = part
            if p.interrupt_id and p.occurrence_id:
                targets.setdefault(m.metadata.agent_id, []).append((m.rank, part))
    checkpointer = get_runtime_context().config.checkpointer

    async def resolve(
        agent_id: str | None, parts: list[tuple[int, HitlRequestPart]]
    ) -> None:
        if not isinstance(checkpointer, FredSqlCheckpointer):
            return
        identities = frozenset(
            (p.interrupt_id, p.occurrence_id)
            for _, p in parts
            if p.interrupt_id and p.occurrence_id
        )
        session_id = messages[-1].session_id
        locations = (
            _resume_checkpoint_locations(session_id, agent_id=agent_id)
            if agent_id
            else ((session_id, ""),)
        )
        try:
            loaded = None
            # Candidate order must match resume admission: graph first, root fallback.
            for thread_id, namespace in locations:
                loaded = await checkpointer.aget_hitl_resume_state(
                    thread_id=thread_id, checkpoint_ns=namespace, occurrences=identities
                )
                if loaded is not None:
                    break
            if loaded is None and not agent_id:
                return
            writes, blocked = loaded if loaded is not None else ([], frozenset())
            pending = _pending_interrupt_occurrences(writes)
            if writes and not pending:
                return
            for _, part in parts:
                identity = (part.interrupt_id, part.occurrence_id)
                part.resume_status = (
                    "pending"
                    if identity in pending and identity not in blocked
                    else "unavailable"
                )
        except Exception:
            logger.warning("HITL history availability lookup failed", exc_info=True)

    await asyncio.gather(*(resolve(agent, parts) for agent, parts in targets.items()))
    return [
        m.model_copy(
            update={
                "parts": [
                    requests[m.rank] if isinstance(p, HitlRequestPart) else p
                    for p in m.parts
                ]
            }
        )
        if m.rank in requests
        else m
        for m in messages
    ]


async def _validate_agent_question_answer(request: RuntimeExecuteRequest) -> bool:
    """Validate pending platform questions before the single-use resume claim."""
    try:
        batch = parse_batched_human_answers(request.resume_payload)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(exc)
        ) from exc
    if batch is not None:
        session_id = request.effective_session_id()
        checkpointer = get_runtime_context().config.checkpointer
        if not session_id or checkpointer is None:
            return False
        for thread_id, checkpoint_ns in _resume_checkpoint_locations(
            session_id,
            agent_id=request.agent_id,
            agent_instance_id=request.agent_instance_id,
        ):
            loaded = await load_checkpoint(
                checkpointer, thread_id=thread_id, checkpoint_ns=checkpoint_ns
            )
            if loaded is None:
                continue
            _, pending_writes = loaded
            prompts: dict[tuple[str, str], HumanInputRequest] = {}
            for _task_id, channel, value in pending_writes:
                if channel != _REACT_V2_INTERRUPT_CHANNEL:
                    continue
                candidates = value if isinstance(value, (list, tuple)) else (value,)
                for candidate in candidates:
                    interrupt_id = getattr(candidate, "id", None)
                    payload = getattr(candidate, "value", None)
                    if isinstance(candidate, dict):
                        interrupt_id = candidate.get("id")
                        payload = candidate.get("value")
                    if (
                        not isinstance(payload, dict)
                        or payload.get("stage") != "agent_question"
                    ):
                        continue
                    occurrence_id = payload.get("occurrence_id")
                    if isinstance(interrupt_id, str) and isinstance(occurrence_id, str):
                        try:
                            prompts[(interrupt_id, occurrence_id)] = (
                                HumanInputRequest.model_validate(payload)
                            )
                        except ValidationError as exc:
                            raise HTTPException(
                                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                                detail=str(exc),
                            ) from exc
            if set(prompts) != {
                (item.interrupt_id, item.occurrence_id) for item in batch
            }:
                continue
            for item in batch:
                try:
                    parse_human_input_answer(
                        item.answer, prompts[(item.interrupt_id, item.occurrence_id)]
                    )
                except (ValueError, ValidationError) as exc:
                    raise HTTPException(
                        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                        detail=str(exc),
                    ) from exc
            return True
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="batch answers do not match pending agent questions",
        )
    if request.resume_payload is None or not request.interrupt_id:
        return False
    session_id = request.effective_session_id()
    checkpointer = get_runtime_context().config.checkpointer
    if not session_id or checkpointer is None:
        return False
    for thread_id, checkpoint_ns in _resume_checkpoint_locations(
        session_id,
        agent_id=request.agent_id,
        agent_instance_id=request.agent_instance_id,
    ):
        loaded = await load_checkpoint(
            checkpointer, thread_id=thread_id, checkpoint_ns=checkpoint_ns
        )
        if loaded is None:
            continue
        _, pending_writes = loaded
        for _task_id, channel, value in pending_writes:
            if channel != _REACT_V2_INTERRUPT_CHANNEL:
                continue
            candidates = value if isinstance(value, (list, tuple)) else (value,)
            for candidate in candidates:
                interrupt_id = getattr(candidate, "id", None)
                payload = getattr(candidate, "value", None)
                if isinstance(candidate, dict):
                    interrupt_id = candidate.get("id")
                    payload = candidate.get("value")
                if interrupt_id != request.interrupt_id or not isinstance(
                    payload, dict
                ):
                    continue
                if payload.get("occurrence_id") != request.occurrence_id:
                    continue
                if payload.get("stage") != "agent_question":
                    continue
                try:
                    prompt = HumanInputRequest.model_validate(payload)
                    parse_human_input_answer(request.resume_payload, prompt)
                except (ValueError, ValidationError) as exc:
                    raise HTTPException(
                        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                        detail=str(exc),
                    ) from exc
                return True
    if (
        isinstance(request.resume_payload, dict)
        and request.resume_payload.get("skipped") is True
    ):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="skip is only available for agent questions",
        )
    return False


def _resume_checkpoint_locations(
    session_id: str, *, agent_id: str | None, agent_instance_id: str | None = None
) -> tuple[tuple[str, str], ...]:
    """
    `(thread_id, checkpoint_ns)` pairs a resume may target, best first.

    LangGraph stores every root run at `checkpoint_ns` `""`
    (`test_langgraph_resets_root_checkpoint_namespace`). A graph agent pauses
    on its own thread (`graph_thread_id`), which only exists for graph agents;
    a ReAct agent pauses on the session thread. This gate runs before the
    target agent is resolved, so it tries the graph thread first.
    """

    agent_ns = checkpoint_namespace(
        agent_instance_id=agent_instance_id,
        agent_id=agent_id or agent_instance_id or "",
    )
    return ((graph_thread_id(session_id, agent_ns), ""), (session_id, ""))


async def _validate_session_checkpoint_access(
    request: RuntimeExecuteRequest,
) -> tuple[str, ...]:
    """
    Validate session/checkpoint consistency for resume-capable runtime requests.

    Why this exists:
    - the runtime must reject stale or non-waiting checkpoint resumes before
      execution starts, instead of surfacing them as late runtime errors
    - this is the smallest backend-completeness guard we can enforce locally
      without inventing new control-plane session authority models

    Read-only, deliberately (#2216): this function proves the request
    TARGETS a real, currently-pending occurrence — it never mutates
    anything, and in particular never acquires the atomic single-use claim
    (`FredSqlCheckpointer.aclaim_hitl_resume`). It runs from
    `_authorize_and_resolve`, BEFORE session-ownership, OpenFGA
    authorization, control-plane target resolution, and capability/runtime
    construction — an unauthorized or malformed request must never leave a
    claim behind. The claim is acquired much later, in
    `_iterate_runtime_event_payloads`, immediately before the graph is
    actually invoked (see that function's docstring for the full lifecycle).

    How to use it:
    - call from `/agents/execute` and `/agents/execute/stream` after grant
      validation and before target resolution
    - this helper is intentionally conservative: it only validates local
      session/checkpoint consistency that the runtime can prove itself

    Returns the occurrence ids already pending on the resumed checkpoint —
    the pauses an earlier run has therefore already surfaced and persisted.
    `_write_turn_history` skips their re-emission so one question keeps one
    history row. Every non-resume path returns an empty tuple.

    Example:
    - `await _validate_session_checkpoint_access(request)`

    Resume identity is LangGraph's own `Interrupt.id` (#2216), for ReAct
    and Graph agents alike: `request.interrupt_id` must exactly match one of
    the ids pending on the thread's latest checkpoint
    (`_pending_interrupt_occurrences`), so a stale response for an earlier
    interrupt is never accepted for a later one. The id is also threaded into
    LangGraph's targeted `Command(resume={id: ...})` form as defense in depth.
    """

    if request.resume_payload is None:
        return ()

    session_id = request.effective_session_id()
    if not session_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="session_id is required when resume_payload is set.",
        )

    checkpointer = get_runtime_context().config.checkpointer
    if checkpointer is None:
        return ()

    loaded = None
    for thread_id, checkpoint_ns in _resume_checkpoint_locations(
        session_id,
        agent_id=request.agent_id,
        agent_instance_id=request.agent_instance_id,
    ):
        loaded = await load_checkpoint(
            checkpointer, thread_id=thread_id, checkpoint_ns=checkpoint_ns
        )
        if loaded is not None:
            break

    if loaded is None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="No pending checkpoint was found for this session.",
        )

    _, pending_writes = loaded
    # #2216 P1: a checkpoint merely "paused on some interrupt" is not enough —
    # `request.interrupt_id` must exactly match one of the ids pending on it.
    pending_occurrences = _pending_interrupt_occurrences(pending_writes)
    if not pending_occurrences:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="checkpoint is not waiting for resume.",
        )
    try:
        batch = parse_batched_human_answers(request.resume_payload)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(exc)
        ) from exc
    if batch is not None:
        if request.interrupt_id is not None or request.occurrence_id is not None:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="batch resumes use item identities only",
            )
        if {
            (item.interrupt_id, item.occurrence_id) for item in batch
        } != pending_occurrences:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="batch answers must match every pending HITL occurrence",
            )
        return tuple(item.occurrence_id for item in batch)
    matching_occurrence_ids = {
        occurrence_id
        for interrupt_id, occurrence_id in pending_occurrences
        if interrupt_id == request.interrupt_id
    }
    if not matching_occurrence_ids:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="interrupt_id does not match the pending HITL request for this session.",
        )
    if request.occurrence_id not in matching_occurrence_ids:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="occurrence_id does not match the pending HITL request for this session.",
        )

    return tuple(
        occurrence_id
        for _, occurrence_id in pending_occurrences
        if occurrence_id is not None
    )


@dataclass
class _OpenThought:
    """
    One reasoning block being accumulated while mapping a turn to history rows.

    Why the rank is reserved at THOUGHT_START rather than at THOUGHT_END:
    - a model-native block opens on the first reasoning token and closes only at
      the first answer delta (RFC AGENT-THINKING-API §7.3), so it brackets every
      tool call of the turn
    - the live UI assigns the row's rank at `thought_start` (`useChatSse.ts`);
      ranking it at close instead would file the reasoning *after* the tools it
      actually preceded, so a reloaded trace would not match what the user saw
    """

    rank: int
    phase: str
    title: str | None
    source: str | None
    text: list[str] = field(default_factory=list)


def _turn_command(ctx: dict[str, Any]) -> CommandDescriptor | None:
    """Read the prompt command off the turn context, tolerating junk.

    The value arrives as a plain dict after `RuntimeContext.model_dump()`. It
    decides rendering only, so a malformed one degrades to an ordinary text
    turn rather than failing the turn.
    """

    raw = ctx.get("command")
    if not isinstance(raw, dict):
        return None
    try:
        return CommandDescriptor.model_validate(raw)
    except ValidationError:
        logger.warning("[history] ignoring malformed turn command descriptor")
        return None


def _ran_no_turn(payloads: list[dict[str, Any]]) -> bool:
    """An interrupted execution was only reported; the user's message returns
    to the composer, so the turn leaves no history row and no KPI."""
    return any(
        payload.get("kind") == RuntimeEventKind.EXECUTION_INTERRUPTED.value
        for payload in payloads
    )


def _fork_composer_settings(context: dict[str, Any]) -> dict[str, JsonValue]:
    return {
        key: context[key]
        for key in (
            "ask_user",
            "chat_profile_id",
            "reasoning",
            "search_policy",
            "search_rag_scope",
            "selected_document_libraries_ids",
            "selected_document_uids",
        )
        if key in context
    }


def _opening_history_count(
    request_message: str | None, resume_payload: Any | None
) -> int:
    if resume_payload is None:
        return int(bool(request_message))
    batch = parse_batched_human_answers(resume_payload)
    answers = [item.answer for item in batch] if batch is not None else [resume_payload]
    count = 0
    for answer in answers:
        if isinstance(answer, dict):
            choice_id = answer.get("choice_id")
            text = answer.get("text")
            fallback = answer.get("answer")
            count += int(
                answer.get("skipped") is True
                or isinstance(choice_id, str)
                and bool(choice_id)
                or isinstance(text, str)
                and bool(text)
                or not choice_id
                and isinstance(fallback, str)
                and bool(fallback)
            )
        elif isinstance(answer, str):
            count += int(bool(answer))
        else:
            count += 1
    return count


@dataclass(frozen=True)
class _HistoryPositions:
    row: int | None = None
    pause_metadata: int | None = None
    hitl_request: int | None = None

    def require_row(self) -> int:
        if self.row is None:
            raise RuntimeError("History event has no reserved rank")
        return self.row


class _HistoryRanker:
    """Reserve the same ranks for SSE delivery and persisted trace rows."""

    def __init__(
        self,
        next_rank: int,
        *,
        opening_rank: int,
        pending_message_id: str | None,
        previously_pending_occurrence_ids: tuple[str, ...],
    ) -> None:
        self.next_rank = next_rank
        self.opening_rank = opening_rank
        self.pending_message_id = pending_message_id
        self.previously_pending_occurrence_ids = previously_pending_occurrence_ids
        self.skill_load_ids: set[str] = set()

    def _take(self) -> int:
        rank = self.next_rank
        self.next_rank += 1
        return rank

    def reserve(self, payload: dict[str, Any]) -> _HistoryPositions:
        kind = payload.get("kind")
        if kind == RuntimeEventKind.STEERED_USER_MESSAGE.value:
            if payload.get("message_id") == self.pending_message_id:
                return _HistoryPositions(row=self.opening_rank)
            return _HistoryPositions(row=self._take())
        if kind == "status":
            if payload.get("status") == CONTEXT_COMPACTED_STATUS:
                return _HistoryPositions(row=self._take())
            load = payload.get("skill_load")
            if isinstance(load, dict):
                load_id = load.get("load_id")
                if isinstance(load_id, str) and load_id not in self.skill_load_ids:
                    self.skill_load_ids.add(load_id)
                    return _HistoryPositions(row=self._take())
        if kind in ("tool_call", "tool_result", "node_error") or (
            kind == "execution_error" and payload.get("support_error_ref")
        ):
            return _HistoryPositions(row=self._take())
        if (
            kind == "thought_start"
            and payload.get("phase") != "tool_use"
            and payload.get("thought_id")
        ):
            return _HistoryPositions(row=self._take())
        if kind == "awaiting_human":
            pause_metadata = None
            if (
                isinstance(payload.get("token_usage"), dict)
                or any(isinstance(item, dict) for item in payload.get("sources") or [])
                or any(
                    isinstance(item, dict) and isinstance(item.get("type"), str)
                    for item in payload.get("ui_parts") or []
                )
                or payload.get("model_name") is not None
                or payload.get("context_tokens") is not None
            ):
                pause_metadata = self._take()
            request = payload.get("request") or {}
            occurrence_id = request.get("occurrence_id")
            hitl_request = (
                self._take()
                if not occurrence_id
                or occurrence_id not in self.previously_pending_occurrence_ids
                else None
            )
            return _HistoryPositions(
                pause_metadata=pause_metadata, hitl_request=hitl_request
            )
        return _HistoryPositions()


async def _initial_history_ranker(
    history_store: HistoryStorePort | None,
    session_id: str | None,
    request: _AgentExecuteRequest,
    opening_rank_override: int | None = None,
) -> tuple[int | None, _HistoryRanker | None]:
    if not session_id or history_store is None:
        return None, None
    base_rank = (
        opening_rank_override
        if opening_rank_override is not None
        else await history_store.next_rank(session_id)
    )
    return base_rank, _HistoryRanker(
        base_rank + _opening_history_count(request.message, request.resume_payload),
        opening_rank=base_rank,
        pending_message_id=request.pending_message_id,
        previously_pending_occurrence_ids=request.previously_pending_occurrence_ids,
    )


async def _claim_initial_opening(
    history_store: HistoryStorePort | None,
    request: _AgentExecuteRequest,
    session_id: str | None,
    user_id: str,
    team_id: str | None,
    exchange_id: str,
) -> bool:
    if (
        not isinstance(history_store, PostgresHistoryStore)
        or not session_id
        or not request.agent_instance_id
    ):
        return False
    from fred_core.history.history_schema import make_user_text

    message = None
    if (
        request.message
        and request.resume_payload is None
        and request.interrupted_action is None
        and request.pending_message_id is None
    ):
        message = make_user_text(session_id, exchange_id, 0, request.message)
    try:
        return await history_store.claim_initial_user_message(
            session_id=session_id,
            user_id=user_id,
            team_id=team_id,
            agent_instance_id=request.agent_instance_id,
            message=message,
        )
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc


async def _require_pending_opening_message(
    request: _AgentExecuteRequest, session_id: str | None, user_id: str
) -> None:
    if request.resume_payload is not None:
        return
    if not session_id:
        if not request.pending_message_id:
            return
        raise HTTPException(
            status_code=409, detail="Pending user message has no session"
        )
    if not request.agent_instance_id:
        try:
            history = turn_messages.require_history()
        except RuntimeError:
            return
    else:
        history = turn_messages.require_history()
    pending_messages = await history.pending_steered_messages(session_id, user_id)
    if not pending_messages and not request.pending_message_id:
        return
    if not request.agent_instance_id:
        raise HTTPException(status_code=409, detail="A managed update is pending")
    instance_pending = await history.pending_steered_messages(
        session_id, user_id, request.agent_instance_id
    )
    pending = pending_messages[0] if pending_messages else None
    if (
        pending is None
        or not instance_pending
        or instance_pending[0].rank != pending.rank
    ):
        raise HTTPException(
            status_code=409, detail="A different agent owns the pending update"
        )
    if request.interrupted_action is not None:
        return
    extras = (pending.metadata.model_extra or {}).get("extras") if pending else None
    pending_id = extras.get("steered_message_id") if isinstance(extras, dict) else None
    if (
        pending is None
        or pending_id != request.pending_message_id
        or not pending.parts
        or not isinstance(pending.parts[0], TextPart)
        or pending.parts[0].text != request.message
    ):
        raise HTTPException(
            status_code=409,
            detail="The oldest pending user message must start the next turn",
        )


def _saved_target_options(
    publishers: Mapping[str, AgentCapability],
    turn_options: Mapping[str, Mapping[str, Any]] | None,
) -> dict[str, dict[str, Any]]:
    return {
        capability.manifest.id: dict(options)
        for capability in publishers.values()
        if (options := (turn_options or {}).get(capability.manifest.id))
    }


def _hide_pause_drafts(payload: dict[str, Any], kinds: Collection[str]) -> None:
    if kinds and payload.get("kind") == "awaiting_human" and payload.get("ui_parts"):
        payload["ui_parts"] = [
            part
            for part in payload["ui_parts"]
            if not isinstance(part, dict) or part.get("type") not in kinds
        ]


async def _rank_runtime_event(
    payload: dict[str, Any],
    ranker: _HistoryRanker | None,
    *,
    session_id: str | None,
    user_id: str,
    exchange_id: str,
    publisher_kinds: Collection[str] = (),
    target_options: Mapping[str, Mapping[str, Any]] | None = None,
) -> dict[str, Any]:
    _hide_pause_drafts(payload, publisher_kinds)
    if ranker is None:
        return payload
    positions = ranker.reserve(payload)
    if positions.row is not None:
        payload["rank"] = positions.row
    elif payload.get("kind") == "final":
        payload["rank"] = ranker.next_rank
    if payload.get("kind") == "final":
        payload["exchange_id"] = exchange_id
    if positions.hitl_request is not None:
        payload["rank"] = positions.hitl_request
    if positions.pause_metadata is not None:
        payload["pause_metadata_rank"] = positions.pause_metadata
    if payload.get("kind") == RuntimeEventKind.STEERED_USER_MESSAGE.value:
        if not session_id:
            raise RuntimeError("Steered message has no session")
        scope = RunScope.current()
        receipt_key = f"steered-user:{payload['message_id']}"
        try:
            delivered = await turn_messages.require_history().deliver_steered_message(
                session_id=session_id,
                user_id=user_id,
                message_id=payload["message_id"],
                rank=positions.require_row(),
                exchange_id=exchange_id,
                expected_content=payload["content"],
                target_options=target_options
                if payload["message_id"] == ranker.pending_message_id
                else None,
            )
            if delivered is None:
                raise RuntimeError("Steered message disappeared before delivery")
            payload["rank"] = delivered.rank
            if scope is not None and scope.has_event_receipt(receipt_key):
                scope.complete_event_receipt(receipt_key, payload)
        except Exception as exc:
            if scope is not None:
                scope.fail_event_receipt(receipt_key, exc)
            raise
    return payload


class _RelayedRuntimePayload(dict[str, Any]):
    """Carry frame timing without exposing it in the serialized event."""

    __slots__ = ("origin",)

    def __init__(self, payload: dict[str, Any], origin: RelayFrameOrigin) -> None:
        super().__init__(payload)
        self.origin: RelayFrameOrigin | None = origin


class _TurnEventExpander:
    def __init__(
        self,
        definition: ReActAgentDefinition | GraphAgentDefinition,
        request: _AgentExecuteRequest,
    ) -> None:
        self._graph_pending_id = (
            request.pending_message_id
            if isinstance(definition, GraphAgentDefinition)
            else None
        )
        self._opening_content = request.message or ""

    def expand(self, payload: dict[str, Any]) -> list[dict[str, Any]]:
        if self._graph_pending_id and payload.get("kind") in {
            "final",
            "awaiting_human",
        }:
            message_id = self._graph_pending_id
            self._graph_pending_id = None
            return [
                SteeredUserMessageRuntimeEvent(
                    message_id=message_id,
                    content=self._opening_content,
                ).model_dump(mode="json"),
                payload,
            ]
        return [payload]


async def _write_turn_history(
    *,
    session_id: str,
    user_id: str,
    request_message: str | None,
    turn_command: CommandDescriptor | None = None,
    skill_invocation: SkillInvocation | dict[str, Any] | None = None,
    skill_invocations: list[SkillInvocation | dict[str, Any]] | None = None,
    attachments: list[TurnAttachment | dict[str, Any]] | None = None,
    payloads: list[dict[str, Any]],
    history_store: HistoryStorePort,
    team_id: str | None = None,
    agent_instance_id: str | None = None,
    exchange_id: str | None = None,
    resume_payload: Any | None = None,
    occurrence_id: str | None = None,
    previously_pending_occurrence_ids: tuple[str, ...] = (),
    base_rank: int | None = None,
    pending_message_id: str | None = None,
    prewritten_initial: bool = False,
    observe_saved_rank: bool = False,
    fork_checkpoint_id: str | None = None,
    fork_context: dict[str, Any] | None = None,
    fork_editing_tables: EditingTables | None = None,
    allow_publication: bool = True,
    turn_options: Mapping[str, Mapping[str, Any]] | None = None,
    continue_exchange: bool = False,
    compaction_committed: bool = False,
) -> int | None:
    """
    Persist one agent turn to the history store.

    Why this helper exists:
    - both ``/agents/execute`` and ``/agents/execute/stream`` produce the same
      sequence of runtime-event payloads; this function maps those payloads to
      ``ChatMessage`` rows and writes them in one batch

    Why this is a separate async function and not inline:
    - streaming and non-streaming execution share the same event mapping
    - streaming awaits the write before closing so the next turn sees its ranks

    How to use it:
    - call after the executor generator is exhausted
    - ``payloads`` is the list of ``dict`` produced by ``_iterate_runtime_event_payloads``
    - ``resume_payload`` is set for HITL resume turns; the user's choice is stored
      as a ``Channel.hitl_response`` row instead of a plain user text row
    - ``previously_pending_occurrence_ids`` comes from the admission gate
      (`_validate_session_checkpoint_access`): a resumed run re-raises every
      sibling pause still waiting, and re-emitting one is not a new question
    - silently no-ops when ``session_id`` or ``history_store`` is absent

    Event-to-message mapping:
    - ``tool_call``      → ``Role.assistant / Channel.tool_call``
    - ``tool_result``    → ``Role.tool    / Channel.tool_result``
    - ``thought_*``      → ``Role.assistant / Channel.thought`` (one row per block)
    - ``awaiting_human`` → ``Role.system  / Channel.hitl_request`` (full choices)
    - ``node_error``     → ``Role.system  / Channel.error``
    - ``final``          → ``Role.assistant / Channel.final`` (answer + sources)
    - user request       → ``Role.user   / Channel.final`` (prepended)
    - HITL resume        → ``Role.user   / Channel.hitl_response`` (choice made)
    """
    from fred_core.history.history_schema import (
        Channel,
        ChatMessage,
        ChatMetadata,
        ChatTokenUsage,
        Role,
        TextPart,
        make_assistant_final,
        make_hitl_request,
        make_hitl_response,
        make_tool_call,
        make_tool_result,
        make_user_text,
    )
    from fred_core.store.vector_search import VectorSearchHit

    if _ran_no_turn(payloads):
        if prewritten_initial and isinstance(history_store, PostgresHistoryStore):
            await history_store.release_initial_user_message(
                session_id, user_id, exchange_id or ""
            )
        return
    if base_rank is None:
        try:
            base_rank = await history_store.next_rank(session_id)
        except Exception:
            if delegation_enabled():
                logger.error(
                    "event=turn_history outcome=failed reason=rank_query_failed"
                )
            else:
                logger.exception(
                    "[fred-runtime][history] Failed to query next_rank session_id=%s",
                    session_id,
                )
            return

    exchange_id = exchange_id or str(uuid4())
    eligible_publishers = conversation_publishers(fork_editing_tables)
    target_options = _saved_target_options(eligible_publishers, turn_options)
    messages: list[ChatMessage] = []
    delivered_rank: int | None = None
    rank = base_rank

    # 1. Opening rows: user text or one HITL response per resumed occurrence.
    if resume_payload is not None:
        batch = parse_batched_human_answers(resume_payload)
        answer_rows = (
            tuple((item.answer, item.occurrence_id) for item in batch)
            if batch is not None
            else ((resume_payload, occurrence_id),)
        )
        for answer_payload, answer_occurrence_id in answer_rows:
            choice_id: str | None = None
            text: str | None = None
            skipped = False
            if isinstance(answer_payload, dict):
                skipped = answer_payload.get("skipped") is True
                raw_choice_id = answer_payload.get("choice_id")
                if isinstance(raw_choice_id, str) and raw_choice_id:
                    choice_id = raw_choice_id
                raw_text = answer_payload.get("text")
                if isinstance(raw_text, str) and raw_text:
                    text = raw_text
                elif choice_id is None:
                    raw_answer = answer_payload.get("answer")
                    if isinstance(raw_answer, str) and raw_answer:
                        text = raw_answer
            elif isinstance(answer_payload, str):
                choice_id = answer_payload
            else:
                choice_id = str(answer_payload)
            if choice_id or text or skipped:
                messages.append(
                    make_hitl_response(
                        session_id,
                        exchange_id,
                        rank,
                        choice_id=choice_id,
                        text=text,
                        skipped=skipped,
                        occurrence_id=answer_occurrence_id,
                    )
                )
                rank += 1
    elif request_message:
        if pending_message_id is None:
            user_message = make_user_text(
                session_id, exchange_id, rank, request_message, command=turn_command
            )
            extras: dict[str, Any] = {}
            if target_options:
                extras["conversation_target_options"] = target_options
            if skill_invocations:
                extras["skill_invocations"] = [
                    SkillInvocation.model_validate(item).model_dump(mode="json")
                    for item in skill_invocations
                ]
            elif skill_invocation is not None:
                extras["skill_invocation"] = SkillInvocation.model_validate(
                    skill_invocation
                ).model_dump(mode="json")
            if attachments is not None:
                extras["attachments"] = [
                    TurnAttachment.model_validate(item).model_dump(mode="json")
                    for item in attachments
                ]
            if extras:
                user_message.metadata = user_message.metadata.model_copy(
                    update={"extras": extras}
                )
            messages.append(user_message)
        rank += 1

    # Reasoning blocks still accumulating, keyed by thought_id. A block reserves
    # its rank when it opens but only becomes a row once its text is complete.
    open_thoughts: dict[str, _OpenThought] = {}

    def _thought_row(
        block: _OpenThought,
        *,
        thought_id: str,
        conclusion: str | None = None,
        duration_ms: int | None = None,
    ) -> ChatMessage:
        """
        Build one ``Channel.thought`` row from an accumulated reasoning block.

        The envelope must match what the live stream emits client-side
        (`useChatSse.ts`) — same role, same channel, same ``metadata.extras``
        keys — because the chat UI feeds streamed and reloaded messages through
        a single rendering path (`traceUtils.thoughtExtras`).

        ``streaming_delta`` is deliberately absent: a persisted block is
        complete, and carrying that flag would render it as still running.
        """
        return ChatMessage(
            session_id=session_id,
            exchange_id=exchange_id,
            rank=block.rank,
            timestamp=datetime.now(timezone.utc),
            role=Role.assistant,
            channel=Channel.thought,
            parts=[TextPart(text="".join(block.text))],
            # `extras` is not a declared field: `ChatMetadata` sets
            # `extra="allow"` precisely so callers can attach structured payloads
            # without every consumer of the model growing a dependency on them.
            # `model_validate` is how that is reached type-safely — a keyword
            # argument would not type-check against the declared fields.
            metadata=ChatMetadata.model_validate(
                {
                    "extras": {
                        "thought_id": thought_id,
                        "phase": block.phase,
                        "title": block.title,
                        "source": block.source,
                        "conclusion": conclusion,
                        "duration_ms": duration_ms,
                    }
                }
            ),
        )

    # 2. Map runtime events to messages
    final_content = ""
    final_sources: list[VectorSearchHit] = []
    final_ui_parts: list[dict[str, Any]] = []
    final_token_usage: ChatTokenUsage | None = None
    final_model: str | None = None
    final_finish_reason: str | None = None
    final_context_tokens: int | None = None

    ranker = _HistoryRanker(
        rank,
        opening_rank=base_rank,
        pending_message_id=pending_message_id,
        previously_pending_occurrence_ids=previously_pending_occurrence_ids,
    )
    # A stopped stream can close after the checkpoint commits and before its status is sent.
    if compaction_committed and not any(
        payload.get("kind") == "status"
        and payload.get("status") == CONTEXT_COMPACTED_STATUS
        for payload in payloads
    ):
        payloads = [*payloads, {"kind": "status", "status": CONTEXT_COMPACTED_STATUS}]
    final_payload: dict[str, Any] | None = None
    for payload in payloads:
        kind = payload.get("kind")
        if kind in ("awaiting_human", "execution_error"):
            fork_checkpoint_id = None
        _hide_pause_drafts(payload, eligible_publishers)
        positions = ranker.reserve(payload)

        if kind in {
            RuntimeEventKind.STEERED_USER_MESSAGE.value,
        }:
            rank_value = payload.get("rank")
            if observe_saved_rank and isinstance(rank_value, int):
                delivered_rank = max(delivered_rank or 0, rank_value)
            continue
        elif kind == "status" and positions.row is not None:
            status_parts: list[MessagePart] = []
            if payload.get("status") == CONTEXT_COMPACTED_STATUS:
                status_metadata = ChatMetadata(context_compaction="automatic")
            else:
                from fred_sdk.contracts.skills import SkillLoadAttribution

                attribution = SkillLoadAttribution.model_validate(payload["skill_load"])
                status_parts.append(TextPart(text=attribution.name))
                status_metadata = ChatMetadata.model_validate(
                    {"extras": {"skill_load": attribution.model_dump(mode="json")}}
                )
            messages.append(
                ChatMessage(
                    session_id=session_id,
                    exchange_id=exchange_id,
                    rank=positions.row,
                    timestamp=datetime.now(timezone.utc),
                    role=Role.system,
                    channel=Channel.system_note,
                    parts=status_parts,
                    metadata=status_metadata,
                )
            )
        elif kind == "tool_call":
            messages.append(
                make_tool_call(
                    session_id,
                    exchange_id,
                    positions.require_row(),
                    call_id=payload["call_id"],
                    name=payload["tool_name"],
                    args=payload.get("arguments", {}),
                )
            )

        elif kind == "tool_result":
            messages.append(
                make_tool_result(
                    session_id,
                    exchange_id,
                    positions.require_row(),
                    call_id=payload["call_id"],
                    content=payload.get("content", ""),
                    ok=not payload.get("is_error", False),
                    latency_ms=payload.get("latency_ms"),
                )
            )

        elif kind == "thought_start":
            # `tool_use` blocks are synthetic bookkeeping the runtime opens around
            # every tool call (RFC Amendment A, Layer 1). The chat UI has hidden
            # them since Amendment B — the tool call/result combo row already
            # carries what ran, how it went and how long it took. Persisting them
            # would file up to `max_tool_calls_per_turn` content-free rows a turn.
            if payload.get("phase") == "tool_use":
                continue
            thought_id = str(payload.get("thought_id") or "")
            if not thought_id:
                continue
            open_thoughts[thought_id] = _OpenThought(
                rank=positions.require_row(),
                phase=str(payload.get("phase") or "planning"),
                title=payload.get("title"),
                source=payload.get("source"),
            )

        elif kind == "thought_delta":
            block = open_thoughts.get(str(payload.get("thought_id") or ""))
            if block is not None:
                block.text.append(str(payload.get("delta") or ""))

        elif kind == "thought_end":
            thought_id = str(payload.get("thought_id") or "")
            block = open_thoughts.pop(thought_id, None)
            # A block with neither text nor conclusion carries nothing to show;
            # persisting it would render an empty reasoning card on reload. Its
            # reserved rank is simply left unused — ranks must increase, not be
            # contiguous.
            conclusion = payload.get("conclusion")
            if block is not None and ("".join(block.text) or conclusion):
                messages.append(
                    _thought_row(
                        block,
                        thought_id=thought_id,
                        conclusion=conclusion,
                        duration_ms=payload.get("duration_ms"),
                    )
                )

        elif kind == "awaiting_human":
            # Store the full HITL gate definition — question, all choices, and
            # the resume identity (interrupt_id/pending_calls) —
            # so audit logs and UI replay have the complete structured record
            # AND a reload while the gate is still open can reconstruct a
            # working (not just readable) prompt.
            req = payload.get("request", {})
            raw_usage = payload.get("token_usage")
            pause_sources = [
                VectorSearchHit.model_validate(source)
                for source in (payload.get("sources") or [])
                if isinstance(source, dict)
            ]
            pause_ui_parts = [
                part
                for part in (payload.get("ui_parts") or [])
                if isinstance(part, dict) and isinstance(part.get("type"), str)
            ]
            if (
                isinstance(raw_usage, dict)
                or pause_sources
                or pause_ui_parts
                or payload.get("model_name") is not None
                or payload.get("context_tokens") is not None
            ):
                assert positions.pause_metadata is not None
                messages.append(
                    ChatMessage(
                        session_id=session_id,
                        exchange_id=exchange_id,
                        rank=positions.pause_metadata,
                        timestamp=datetime.now(timezone.utc),
                        role=Role.system,
                        channel=Channel.system_note,
                        parts=[],
                        metadata=ChatMetadata.model_validate(
                            {
                                "model": payload.get("model_name"),
                                "token_usage": raw_usage
                                if isinstance(raw_usage, dict)
                                else None,
                                "context_tokens": payload.get("context_tokens"),
                                "sources": pause_sources,
                                "ui_parts": pause_ui_parts,
                                "extras": {"pause_metadata": True},
                            }
                        ),
                    )
                )
            # A resumed run re-raises the siblings still waiting, so the same
            # pause is emitted again. One question keeps one row: the run that
            # first surfaced it already wrote it.
            if positions.hitl_request is None:
                continue
            question = req.get("question") or req.get("title") or "HITL pause"
            raw_choices = req.get("choices") or []
            raw_pending_calls = req.get("pending_calls") or []
            hitl_message = make_hitl_request(
                session_id,
                exchange_id,
                positions.hitl_request,
                question=question,
                choices=[
                    {
                        "id": c.get("id", ""),
                        "label": c.get("label", c.get("id", "")),
                    }
                    for c in raw_choices
                    if isinstance(c, dict)
                ],
                stage=req.get("stage"),
                title=req.get("title"),
                free_text=bool(req.get("free_text")),
                interrupt_id=req.get("interrupt_id"),
                occurrence_id=req.get("occurrence_id"),
                pending_calls=[
                    {
                        "tool_call_id": c.get("tool_call_id", ""),
                        "tool_name": c.get("tool_name", ""),
                        "args_preview": c.get("args_preview", ""),
                    }
                    for c in raw_pending_calls
                    if isinstance(c, dict)
                ],
            )
            messages.append(hitl_message)

        elif kind == "node_error" or (
            kind == "execution_error" and payload.get("support_error_ref")
        ):
            error_rank = positions.require_row()
            raw_notice = (
                payload.get("content_notice") if kind == "execution_error" else None
            )
            notice = (
                ContentNotice.model_validate(raw_notice)
                if raw_notice is not None
                else None
            )
            raw_context = payload.get("content_context") if notice is not None else None
            messages.append(
                ChatMessage(
                    session_id=session_id,
                    exchange_id=exchange_id,
                    rank=error_rank,
                    timestamp=datetime.now(timezone.utc),
                    role=Role.system,
                    channel=Channel.error,
                    parts=[
                        TextPart(
                            text=payload["message"]
                            if kind == "execution_error"
                            else payload.get("error_message", "node error")
                        )
                    ],
                    metadata=ChatMetadata(
                        support_error_ref=payload.get("support_error_ref")
                        if kind == "execution_error"
                        else None,
                        trace_failure_category=payload.get("trace_failure_category")
                        if kind == "execution_error"
                        else None,
                        content_notice=notice,
                        content_context=ContentPolicyContext.model_validate(raw_context)
                        if raw_context is not None
                        else None,
                        content_policy_reason=payload.get("content_policy_reason")
                        if notice is not None
                        else None,
                    ),
                )
            )

        elif kind == "final":
            final_payload = payload
            final_content = payload.get("content", "")
            raw_sources = payload.get("sources") or []
            final_sources = [
                VectorSearchHit.model_validate(s)
                for s in raw_sources
                if isinstance(s, dict)
            ]
            # The turn's chat parts, aggregated across every tool by the runtime.
            # `type` is the discriminator the renderer dispatches on; without it
            # the entry is dead weight in every history row.
            final_ui_parts = [
                p
                for p in (payload.get("ui_parts") or [])
                if isinstance(p, dict) and isinstance(p.get("type"), str)
            ]
            tu = payload.get("token_usage")
            if tu:
                final_token_usage = ChatTokenUsage(
                    input_tokens=tu.get("input_tokens", 0),
                    output_tokens=tu.get("output_tokens", 0),
                    total_tokens=tu.get("total_tokens", 0),
                    cache_read_tokens=tu.get("cache_read_tokens", 0),
                    cache_creation_tokens=tu.get("cache_creation_tokens", 0),
                )
            final_model = payload.get("model_name")
            final_finish_reason = payload.get("finish_reason")
            raw_context_tokens = payload.get("context_tokens")
            if isinstance(raw_context_tokens, (int, float)):
                final_context_tokens = int(raw_context_tokens)

    # 2b. Blocks the stream never closed (truncated turn, crashed node). The live
    # UI closes them itself on `final` so the accordion does not pulse forever
    # (`useChatSse.ts`); history keeps the same parity — reasoning the user was
    # shown must not disappear on reload just because the block was left open.
    for thought_id, block in open_thoughts.items():
        if "".join(block.text):
            messages.append(_thought_row(block, thought_id=thought_id))

    pending = {
        kind: parts
        for kind in eligible_publishers
        if (parts := [part for part in final_ui_parts if part["type"] == kind])
        or (
            final_payload is not None
            and allow_publication
            and (resume_payload is not None or continue_exchange)
        )
    }

    # A resumed graph can finish with only a card from an earlier segment.
    if (
        final_content
        or final_model
        or final_ui_parts
        or final_token_usage is not None
        or final_context_tokens is not None
        or pending
    ):
        messages.append(
            make_assistant_final(
                session_id,
                exchange_id,
                ranker.next_rank,
                text=final_content,
                model=final_model,
                usage=final_token_usage,
                sources=final_sources if final_sources else None,
                ui_parts=final_ui_parts,
                finish_reason=final_finish_reason,
                context_tokens=final_context_tokens,
            )
        )

    if not messages:
        return delivered_rank

    terminal_rank = None
    if agent_instance_id is not None and isinstance(
        history_store, PostgresHistoryStore
    ):
        failure = next(
            (
                message
                for message in messages
                if message.metadata.support_error_ref is not None
            ),
            None,
        )
        if failure is not None:
            try:
                terminal_rank = await history_store.record_trace_incident(
                    session_id=session_id,
                    user_id=user_id,
                    agent_instance_id=agent_instance_id,
                    first_rank=base_rank,
                    started_at=min(message.timestamp for message in messages),
                    failure=failure,
                )
            except Exception as exc:
                # A failed proof write leaves the existing saved-error path available.
                logger.warning(
                    "event=trace_incident_write_failed error_type=%s",
                    type(exc).__name__,
                )

    try:
        if agent_instance_id is not None and isinstance(
            history_store, PostgresHistoryStore
        ):

            async def publish_parts(session) -> None:
                identity = CapabilityIdentity(
                    user_id=user_id,
                    session_id=session_id,
                    team_id=team_id,
                    agent_instance_id=agent_instance_id,
                    exchange_id=exchange_id,
                )
                conn = await session.connection()
                visible = [
                    part for part in final_ui_parts if part["type"] not in pending
                ]
                for kind, parts in pending.items():
                    visible.extend(
                        await eligible_publishers[kind].publish_conversation_parts(
                            conn, identity, parts
                        )
                    )
                messages[-1].metadata.ui_parts = visible

            if pending and not allow_publication:
                messages[-1].metadata.ui_parts = [
                    part for part in final_ui_parts if part["type"] not in pending
                ]

            async def capture_editing(session) -> dict[str, JsonValue]:
                refs = await capture_editing_versions(
                    session,
                    session_id,
                    user_id,
                    agent_instance_id,
                    fork_editing_tables or {},
                )
                return {EDITING_VERSIONS_KEY: list(refs)} if refs else {}

            if not await history_store.save_managed_turn(
                session_id=session_id,
                messages=messages,
                user_id=user_id,
                team_id=team_id,
                agent_instance_id=agent_instance_id,
                fork_checkpoint_id=fork_checkpoint_id,
                fork_settings=_fork_composer_settings(fork_context)
                if fork_checkpoint_id is not None and fork_context is not None
                else None,
                capture_fork_settings=capture_editing if fork_editing_tables else None,
                publish_parts=publish_parts if pending and allow_publication else None,
            ):
                if pending and final_payload is not None:
                    _publication_error(final_payload)
                return None
        else:
            await history_store.save(
                session_id=session_id,
                messages=messages,
                user_id=user_id,
                team_id=team_id,
                agent_instance_id=agent_instance_id,
            )
    except Exception:
        if pending and final_payload is not None and allow_publication:
            _publication_error(final_payload)
            if (
                isinstance(history_store, PostgresHistoryStore)
                and agent_instance_id is not None
            ):
                failed = messages[-1]
                messages[-1] = make_assistant_final(
                    session_id,
                    exchange_id,
                    failed.rank,
                    text=final_payload["message"],
                    finish_reason="error",
                )
                for message in messages:
                    failure_extras = (message.metadata.model_extra or {}).get("extras")
                    if failure_extras:
                        failure_extras.pop("published_parts", None)
                try:
                    await history_store.save_managed_turn(
                        session_id=session_id,
                        messages=messages,
                        user_id=user_id,
                        team_id=team_id,
                        agent_instance_id=agent_instance_id,
                        require_same_exchange=True,
                    )
                except Exception:
                    logger.exception("Could not save diagram publication failure")
        if delegation_enabled():
            logger.error("event=turn_history outcome=failed reason=write_failed")
        else:
            logger.exception(
                "[fred-runtime][history] Failed to write turn history session_id=%s",
                session_id,
            )
        if (
            observe_saved_rank
            and terminal_rank is not None
            and all(message.rank <= terminal_rank for message in messages)
            and (delivered_rank is None or delivered_rank <= terminal_rank)
        ):
            return terminal_rank
        return None
    if pending and final_payload is not None:
        final_payload["ui_parts"] = messages[-1].metadata.ui_parts
    # This batch belongs to this segment even if another pod resumes the exchange.
    if observe_saved_rank:
        return max(max(message.rank for message in messages), delivered_rank or 0)
    return None


def _publication_error(payload: dict[str, Any]) -> None:
    rank = payload.get("rank")
    payload.clear()
    payload.update(
        RuntimeErrorEvent(
            message="Could not publish the diagram. Please try again."
        ).model_dump(mode="json"),
        rank=rank,
    )


def _sse(payload: str) -> str:
    return f"data: {payload}\n\n"


@dataclass(frozen=True)
class _TurnOutcome:
    model_name: str | None
    finish_reason: str
    token_usage: dict[str, Any] | None
    input_tokens: int | None
    output_tokens: int | None
    cache_read_tokens: int | None
    tool_count: int
    failure_reason: str | None
    total_ms: int
    final_content: str | None

    @property
    def is_error(self) -> bool:
        return self.failure_reason is not None


def _parse_turn_outcome(
    payloads: list[dict[str, Any]],
    turn_start: float,
) -> _TurnOutcome:
    total_ms = int((time.monotonic() - turn_start) * 1000)
    tool_count = sum(1 for p in payloads if p.get("kind") == "tool_call")
    final = next((p for p in reversed(payloads) if p.get("kind") == "final"), None)
    error = next(
        (p for p in reversed(payloads) if p.get("kind") == "execution_error"), None
    )
    usage_event = final or next(
        (
            p
            for p in payloads
            if p.get("kind") == "awaiting_human" and p.get("token_usage")
        ),
        None,
    )
    token_usage: dict[str, Any] | None = (
        usage_event.get("token_usage") if usage_event else None
    )
    return _TurnOutcome(
        model_name=usage_event.get("model_name") if usage_event else None,
        finish_reason="error"
        if error is not None
        else ((final.get("finish_reason") or "") if final else ""),
        token_usage=token_usage,
        input_tokens=token_usage.get("input_tokens") if token_usage else None,
        output_tokens=token_usage.get("output_tokens") if token_usage else None,
        cache_read_tokens=token_usage.get("cache_read_tokens") if token_usage else None,
        tool_count=tool_count,
        failure_reason=(
            error.get("trace_failure_category")
            or TraceFailureCategory.INTERNAL_OR_UNKNOWN.value
        )
        if error is not None
        else None,
        total_ms=total_ms,
        final_content=(final.get("content") or None) if final else None,
    )


def _build_eval_trace(
    payloads: list[dict[str, Any]],
    input_text: str,
    agent_id: str,
    session_id: str,
    turn_start: float,
    agent_tags: tuple[str, ...] = (),
) -> EvalTrace:
    outcome = _parse_turn_outcome(payloads, turn_start)
    steps: list[EvalStep] = []
    retrieval_context: list[str] = []
    tools_called: list[str] = []
    error: str | None = None

    for p in payloads:
        kind = p.get("kind")
        if kind == "tool_call":
            steps.append(
                EvalStep(
                    kind="tool_call",
                    tool_name=p.get("tool_name"),
                    call_id=p.get("call_id"),
                    arguments=p.get("arguments") or {},
                )
            )
            if p.get("tool_name"):
                tools_called.append(p["tool_name"])
        elif kind == "tool_result":
            content = p.get("content", "")
            is_err = p.get("is_error", False)
            steps.append(
                EvalStep(
                    kind="tool_result",
                    tool_name=p.get("tool_name"),
                    call_id=p.get("call_id"),
                    content=content,
                    is_error=is_err,
                )
            )
            if not is_err:
                sources = p.get("sources") or []
                if sources:
                    retrieval_context.extend(
                        s["content"] for s in sources if s.get("content")
                    )
                elif content:
                    retrieval_context.append(content)
        elif kind == "final":
            steps.append(EvalStep(kind="final", content=p.get("content")))
        elif kind == "node_error":
            steps.append(
                EvalStep(
                    kind="node_error",
                    node_id=p.get("node_id"),
                    error_message=p.get("error_message"),
                )
            )
        elif kind == "awaiting_human":
            steps.append(EvalStep(kind="awaiting_human"))
        elif kind == "execution_error":
            error = p.get("message")

    return EvalTrace(
        session_id=session_id,
        agent_id=agent_id,
        agent_tags=agent_tags,
        input=input_text,
        output=outcome.final_content,
        error=error,
        latency_ms=outcome.total_ms,
        model_name=outcome.model_name,
        token_usage=outcome.token_usage,
        finish_reason=outcome.finish_reason or None,
        steps=tuple(steps),
        retrieval_context=tuple(retrieval_context),
        tools_called=tuple(tools_called),
    )


def _emit_turn_completed(
    container: PodApplicationContext,
    *,
    session_id: str | None,
    exchange_id: str,
    user_id: str,
    team_id: str | None,
    agent_instance_id: str | None,
    agent_instance_name: str | None,
    template_agent_id: str | None,
    payloads: list[dict[str, Any]],
    turn_start: float,
) -> None:
    """
    Emit turn KPIs after the SSE stream closes.

    Two metrics are emitted:

    agent.turn_completed (Histogram, ms):
      Carries `session_id` so OpenSearch analytics can group turns per
      conversation (issue #2426, the conversation-depth preset). It stays
      Prometheus-safe because `PROMETHEUS_ALLOWED_LABELS`
      (`fred_core/kpi/prometheus_kpi_store.py`) does not list it, so it is
      stripped before label resolution — the OpenSearch store keeps the full
      dims. Same pattern as `identity_kpi_dims`
      (`fred_runtime/react/middleware/shared.py`).
      finish_reason="error" when the turn ended with execution_error instead
      of a normal final event.
      Quantities (token counters, tool count) become Prometheus counters via
      the KPI store's quantities path.

    agent.turn_error_total (Counter):
      Incremented only on execution_error turns.  Lets Prometheus alert on
      the error rate without filtering histograms by label value.
    """
    if _ran_no_turn(payloads):
        return
    try:
        kpi = get_runtime_context().get_kpi_writer()
        outcome = _parse_turn_outcome(payloads, turn_start)
        runtime_id = get_runtime_context().config.service_name

        # Dims for both turn metrics. `session_id` is carried on purpose (issue
        # #2426): the OpenSearch KPI store keeps the full dims, which is what
        # the conversation-depth preset groups by. It never reaches Prometheus
        # as a label — `PROMETHEUS_ALLOWED_LABELS`
        # (`fred_core/kpi/prometheus_kpi_store.py`) is an allowlist and does not
        # contain it, so it is stripped before label resolution. That allowlist,
        # not this dict, is what protects against the cardinality bomb; the same
        # reasoning is spelled out in `identity_kpi_dims`
        # (`fred_runtime/react/middleware/shared.py`).
        # exchange_id and user_id stay out: nothing queries them here, and
        # per-turn tracing already has them in history rows and SSE logs.
        turn_dims: dict[str, str | None] = {
            "session_id": session_id,
            "team_id": team_id,
            "template_agent_id": template_agent_id,
            "agent_instance_id": agent_instance_id,
            "agent_instance_name": agent_instance_name,
            "runtime_id": runtime_id,
            "model_name": outcome.model_name,
            "finish_reason": outcome.finish_reason,
        }

        kpi.emit(
            name="agent.turn_completed",
            type="timer",
            value=outcome.total_ms,
            unit="ms",
            dims=turn_dims,
            quantities={
                "tool_count": outcome.tool_count,
                "input_tokens": outcome.input_tokens,
                "output_tokens": outcome.output_tokens,
                "cache_read_tokens": outcome.cache_read_tokens,
            },
            actor=KPIActor(type="human", user_id=user_id),
        )

        if outcome.failure_reason is not None:
            kpi.emit(
                name="agent.turn_error_total",
                type="counter",
                value=1,
                dims={
                    **turn_dims,
                    "failure_reason": outcome.failure_reason,
                },
                actor=KPIActor(type="human", user_id=user_id),
            )

        # Append to container ring buffer (high-cardinality fields safe here).
        record = cast(
            KpiTurnRecord,
            {
                "ts": datetime.now(timezone.utc).isoformat(),
                "exchange_id": exchange_id,
                "user_id": user_id,
                "total_ms": outcome.total_ms,
                "is_error": outcome.is_error,
                # `session_id` (a required KpiTurnRecord key) and the agent /
                # model identity keys all come from this spread.
                **turn_dims,
                "tool_count": outcome.tool_count,
                "input_tokens": outcome.input_tokens,
                "output_tokens": outcome.output_tokens,
            },
        )
        with container._kpi_turns_lock:
            container.kpi_turns_buffer.append(record)
    except Exception:
        if delegation_enabled():
            logger.error("event=turn_kpi outcome=failed reason=emit_failed")
        else:
            logger.exception("[fred-runtime][kpi] Failed to emit agent.turn_completed")


async def _resolve_exchange_id(
    *,
    resume_payload: Any | None,
    session_id: str | None,
    history_store: HistoryStorePort | None,
    continuing: bool = False,
    graph_request: _AgentExecuteRequest | None = None,
) -> str:
    """
    Resolve the exchange_id for one turn.

    Why this exists:
    - a HITL resume is a continuation of the interrupted turn's exchange, not
      a new one, but it arrives as a brand new HTTP request with no memory of
      the exchange_id the paused turn used — minting a fresh one here (the
      previous behavior) put the pre-pause tool_call and the post-resume
      tool_result under two different exchange_ids, which the chat UI groups
      by (`toThreadMessages.ts`), so the two could never be correlated and
      the trace step never left "in progress"
    - a normal turn (no resume) always gets a fresh exchange_id

    How to use it:
    - call once per turn, before `_iterate_runtime_event_payloads` and
      `_write_turn_history`, exactly like the existing `str(uuid4())` call it
      replaces
    """

    if (
        (resume_payload is not None or continuing)
        and session_id
        and graph_request is not None
        and graph_request.agent_instance_id
    ):
        checkpointer = get_runtime_context().config.checkpointer
        if isinstance(checkpointer, FredSqlCheckpointer):
            binding = await checkpointer.aget_turn_binding(
                graph_thread_id(session_id, graph_request.agent_instance_id)
            )
            previous = binding.get("exchange_id")
            if isinstance(previous, str) and previous:
                graph_request._checkpoint_target_options = (
                    binding.get("target_options") or {}
                )
                return previous
    if (
        (resume_payload is not None or continuing)
        and session_id
        and history_store is not None
    ):
        previous = await history_store.latest_exchange_id(session_id)
        if previous:
            return previous
    return str(uuid4())


async def _admit_managed_turn_capture(
    container: PodApplicationContext,
    *,
    session_id: str | None,
    user_id: str,
    exchange_id: str,
    instance_id: str | None,
    history_rank: int,
    history_store: HistoryStorePort | None,
    resuming: bool,
    eligible: bool | None = None,
    segment_id: UUID | None = None,
) -> ManagedTurnCapture | None:
    if not session_id or not instance_id:
        return None
    trace_client = container.conversation_trace_client
    if trace_client is None:
        return None
    if eligible is False and not resuming:
        trace_client.note_ineligible()
        return None
    if resuming and isinstance(history_store, PostgresHistoryStore):
        try:
            original_rank = await history_store.trace_exchange_start(
                session_id, user_id, exchange_id
            )
        except Exception:
            trace_client.note_resume_boundary_unavailable()
            logger.debug("event=conversation_trace.resume_boundary_unavailable")
            return None
        if original_rank is not None:
            history_rank = original_rank
    return await trace_client.admit(
        session_id=session_id,
        user_id=user_id,
        exchange_id=exchange_id,
        agent_instance_id=instance_id,
        history_rank=history_rank,
        resuming=resuming,
        segment_id=segment_id,
    )


def _observe_managed_checkpoint(
    definition: ReActAgentDefinition | GraphAgentDefinition,
    session_id: str | None,
    instance_id: str | None,
    capture: ManagedTurnCapture | None,
    exchange_id: str,
    target_options: dict[str, dict[str, Any]],
) -> CheckpointWriteObservation | None:
    if not session_id or not instance_id:
        return None
    checkpointer = get_runtime_context().config.checkpointer
    if not isinstance(checkpointer, FredSqlCheckpointer):
        if capture is not None and checkpointer is None:
            capture.checkpoint_status = TraceCheckpointStatus.UNCONFIGURED
        return None
    thread_id = (
        graph_thread_id(session_id, instance_id)
        if isinstance(definition, GraphAgentDefinition)
        else session_id
    )
    observation = CheckpointWriteObservation(
        thread_id,
        exchange_id=exchange_id
        if isinstance(definition, GraphAgentDefinition)
        else None,
        target_options=target_options,
    )
    if capture is not None:
        capture.checkpoint_write = observation
        capture.checkpoint_status = TraceCheckpointStatus.NOT_OBSERVED
    return observation


async def _stream(
    definition: ReActAgentDefinition | GraphAgentDefinition,
    request: _AgentExecuteRequest,
    access_token: str | None = None,
    *,
    team_id: str | None = None,
    agent_instance_name: str | None = None,
    registry: Mapping[str, ReActAgentDefinition | GraphAgentDefinition] | None = None,
    security_enabled: bool = False,
    container: PodApplicationContext,
    tuning: AgentTuning | None = None,
    capability_registry: CapabilityRegistry | None = None,
    team_settings: Mapping[str, Mapping[str, Any]] | None = None,
    preparation_results: Mapping[str, str] | None = None,
    platform_preparation_settings: Mapping[str, Mapping[str, Any]] | None = None,
    reasoning_enabled_model_ids: tuple[str, ...] | None = None,
    team_disabled_model_ids: tuple[str, ...] = (),
    disabled_platform_skills: tuple[str, ...] = (),
    platform_chat_model_binding: ModelBinding | None = None,
    pod_chat_default_profile_id: str | None = None,
    platform_chat_model_fallback: ModelBinding | None = None,
    pod_chat_fallback_profile_id: str | None = None,
    confirmed_removed_chat_profiles: dict[str, str] | None = None,
    platform_prompt: str | None = None,
    title_model_profile_id: str | None = None,
    credential_provider: OutboundCredentialProvider | None = None,
    trace_eligible: bool | None = None,
    include_content_context: bool = False,
    include_content_explanation: bool = False,
    exchange_id: str | None = None,
    prewritten_initial: bool = False,
    on_start: Callable[[], None] | None = None,
    chat_stream: _ManagedChatStream | None = None,
    response_start: asyncio.Future[tuple[float, list[tuple[bytes, bytes]]]]
    | None = None,
) -> AsyncGenerator[str | bytes, None]:
    """
    Execute one agent turn and yield SSE-framed RuntimeEvent JSON.

    Why this helper exists:
    - keeps the streaming FastAPI endpoint thin
    - shares the same runtime-event production path as `/agents/execute`

    History write:
    - events are collected while yielding
    - history is committed before the stream closes so a follow-up turn sees its ranks

    Team resolution:
    - team_id is resolved once here so KPI, history, and the agent runtime all
      see the same identity; in no-security standalone mode it defaults to
      "personal" when the caller omits it.
    """
    ctx = request.context or {}
    session_id: str | None = ctx.get("session_id")
    user_id: str = ctx.get("user_id") or "unknown"
    exchange_id = exchange_id or await _resolve_exchange_id(
        resume_payload=request.resume_payload,
        session_id=session_id,
        history_store=get_runtime_context().config.history_store,
        continuing=request.interrupted_action == "continue",
        graph_request=request if isinstance(definition, GraphAgentDefinition) else None,
    )
    history_store = get_runtime_context().config.history_store
    base_rank, ranker = await _initial_history_ranker(
        history_store, session_id, request, 0 if prewritten_initial else None
    )
    turn_start = time.monotonic()
    capture = await _admit_managed_turn_capture(
        container,
        session_id=session_id,
        user_id=user_id,
        exchange_id=exchange_id,
        instance_id=request.agent_instance_id,
        history_rank=base_rank or 0,
        history_store=history_store,
        resuming=request.resume_payload is not None,
        eligible=trace_eligible,
        segment_id=chat_stream.trace_segment_id if chat_stream is not None else None,
    )

    # Resolve team identity once so all downstream calls (runtime, KPI, history)
    # carry the same value.  Standalone no-security default: "personal".
    resolved_team_id: str | None = team_id or ctx.get("team_id")
    if not security_enabled and not resolved_team_id:
        resolved_team_id = "personal"

    collected: list[dict[str, Any]] = []
    expander = _TurnEventExpander(definition, request)
    payloads = _iterate_runtime_event_payloads(
        definition,
        request,
        access_token=access_token,
        team_id=resolved_team_id,
        registry=registry,
        exchange_id=exchange_id,
        tuning=tuning,
        capability_registry=capability_registry,
        team_settings=team_settings,
        preparation_results=preparation_results,
        platform_preparation_settings=platform_preparation_settings,
        reasoning_enabled_model_ids=reasoning_enabled_model_ids,
        team_disabled_model_ids=team_disabled_model_ids,
        disabled_platform_skills=disabled_platform_skills,
        platform_chat_model_binding=platform_chat_model_binding,
        pod_chat_default_profile_id=pod_chat_default_profile_id,
        platform_chat_model_fallback=platform_chat_model_fallback,
        pod_chat_fallback_profile_id=pod_chat_fallback_profile_id,
        confirmed_removed_chat_profiles=confirmed_removed_chat_profiles,
        platform_prompt=platform_prompt,
        title_model_profile_id=title_model_profile_id,
        credential_provider=credential_provider,
        owns_run_record=True,
        steering_enabled=bool(request.agent_instance_id),
    )
    active_editing = (
        editing_tables(
            capability_registry,
            _effective_capability_ids(tuning, definition, capability_registry),
        )
        if capability_registry is not None
        else {}
    )
    publishers = conversation_publishers(active_editing)
    target_options = _saved_target_options(publishers, request.turn_options)
    checkpoint = _observe_managed_checkpoint(
        definition,
        session_id,
        request.agent_instance_id,
        capture,
        exchange_id,
        target_options,
    )
    events: AsyncIterator[dict[str, Any]] = (
        capture.iterate(payloads) if capture is not None else payloads
    )
    if checkpoint is not None:
        events = checkpoint.iterate(events)
    observed_through_rank = None
    execution_started = False
    explanation_target: tuple[str, int | None] | None = None
    execution_completed = False
    deferred_events: list[dict[str, Any]] = []
    try:
        try:
            if capture is not None and capture.http is not None:
                at, headers = turn_start, None
                if response_start is not None:
                    try:
                        async with asyncio.timeout(0.25):
                            at, raw_headers = await asyncio.shield(response_start)
                        headers = trace_response_headers(raw_headers)
                    except TimeoutError:
                        logger.debug(
                            "Timed out waiting for response_start; proceeding without response headers."
                        )
                capture.http.start_stream(at, capture.stream_offset_ms, headers)
            if on_start is not None:
                on_start()
            execution_started = True
            async for runtime_payload in events:
                for payload in expander.expand(runtime_payload):
                    origin = None
                    if isinstance(payload, _RelayedRuntimePayload):
                        origin, payload.origin = payload.origin, None
                    payload = await _rank_runtime_event(
                        payload,
                        ranker,
                        session_id=session_id,
                        user_id=user_id,
                        exchange_id=exchange_id,
                        publisher_kinds=publishers,
                        target_options=target_options,
                    )
                    collected.append(payload)
                    kind = payload.get("kind")
                    if chat_stream is not None:
                        chat_stream.terminal_pending = kind in _CHAT_TERMINAL_EVENTS
                    if kind == "awaiting_human" and publishers:
                        deferred_events.append(payload)
                        continue
                    if (
                        kind == "final"
                        and publishers
                        and (
                            request.resume_payload is not None
                            or request.interrupted_action == "continue"
                            or any(
                                isinstance(part, dict)
                                and part.get("type") in publishers
                                for part in (payload.get("ui_parts") or ())
                            )
                        )
                    ):
                        deferred_events.append(payload)
                        continue
                    if capture is not None:
                        capture.note_event(payload)
                    wire_payload = payload
                    if (
                        not include_content_context
                        and payload.get("kind") == "execution_error"
                    ):
                        wire_payload = {
                            key: value
                            for key, value in payload.items()
                            if key
                            not in {
                                "content_notice",
                                "content_context",
                                "content_policy_reason",
                            }
                        }
                    elif (
                        not include_content_explanation
                        and "content_policy_reason" in payload
                    ):
                        wire_payload = {
                            key: value
                            for key, value in payload.items()
                            if key != "content_policy_reason"
                        }
                    frame = _sse(json.dumps(wire_payload, ensure_ascii=False))
                    if capture is None or capture.http is None:
                        yield frame
                    else:
                        outgoing = frame.encode("utf-8")
                        yield outgoing
                        # StreamingResponse resumes this generator after handing the frame to ASGI.
                        capture.http.emit(
                            outgoing, kind if isinstance(kind, str) else "", origin
                        )
                    error_ref = payload.get("support_error_ref")
                    if (
                        include_content_context
                        and include_content_explanation
                        and payload.get("content_policy_reason")
                        == "thales_data_protection"
                        and isinstance(error_ref, str)
                    ):
                        explanation_target = (error_ref, payload.get("rank"))
            execution_completed = True
        finally:
            await complete_cleanup(payloads.aclose())
            if execution_started and session_id and history_store is not None:
                observed_through_rank = await complete_cleanup(
                    _write_turn_history(
                        session_id=session_id,
                        user_id=user_id,
                        request_message=request.message,
                        turn_command=_turn_command(ctx),
                        skill_invocation=ctx.get("skill"),
                        skill_invocations=ctx.get("skills"),
                        attachments=ctx.get("attachments"),
                        payloads=collected,
                        history_store=history_store,
                        team_id=resolved_team_id,
                        agent_instance_id=request.agent_instance_id,
                        exchange_id=exchange_id,
                        resume_payload=request.resume_payload,
                        occurrence_id=request.occurrence_id,
                        previously_pending_occurrence_ids=request.previously_pending_occurrence_ids,
                        base_rank=base_rank,
                        pending_message_id=request.pending_message_id,
                        prewritten_initial=prewritten_initial,
                        observe_saved_rank=capture is not None,
                        fork_checkpoint_id=checkpoint.completed_checkpoint_id
                        if execution_completed and checkpoint is not None
                        else None,
                        fork_context=ctx,
                        fork_editing_tables=active_editing,
                        allow_publication=execution_completed
                        and (checkpoint is None or not checkpoint.failed),
                        turn_options=request.turn_options,
                        continue_exchange=request.interrupted_action == "continue",
                        compaction_committed=bool(
                            checkpoint and checkpoint.context_compacted
                        ),
                    )
                )

        for deferred_event in deferred_events:
            if capture is not None:
                capture.note_event(deferred_event)
            frame = _sse(json.dumps(deferred_event, ensure_ascii=False))
            if capture is None or capture.http is None:
                yield frame
            else:
                outgoing = frame.encode("utf-8")
                yield outgoing
                capture.http.emit(outgoing, str(deferred_event["kind"]))

        _emit_turn_completed(
            container,
            session_id=session_id,
            exchange_id=exchange_id,
            user_id=user_id,
            team_id=resolved_team_id,
            agent_instance_id=request.agent_instance_id,
            agent_instance_name=agent_instance_name,
            template_agent_id=definition.agent_id,
            payloads=collected,
            turn_start=turn_start,
        )

        if explanation_target is not None:
            error_ref, rank = explanation_target
            explanation = await explain_thales_data_protection(
                binding=platform_chat_model_binding,
                default_profile_id=pod_chat_default_profile_id,
                kpi=container.get_kpi_writer(),
            )
            if explanation is None:
                return
            if session_id and isinstance(history_store, PostgresHistoryStore):
                if rank is None:
                    return
                try:
                    async with asyncio.timeout(1):
                        saved = await history_store.attach_content_policy_explanation(
                            session_id=session_id,
                            user_id=user_id,
                            exchange_id=exchange_id,
                            rank=rank,
                            error_ref=error_ref,
                            explanation=explanation,
                        )
                except Exception as exc:
                    logger.warning(
                        "event=content_policy_explanation_store_failed error=%s",
                        type(exc).__name__,
                    )
                    return
                if not saved:
                    return
            update = ContentPolicyExplanationRuntimeEvent(
                support_error_ref=error_ref, explanation=explanation
            )
            frame = _sse(update.model_dump_json())
            if capture is None or capture.http is None:
                yield frame
            else:
                outgoing = frame.encode("utf-8")
                yield outgoing
                capture.http.emit(outgoing, update.kind.value)
    finally:
        if capture is not None and session_id is not None:
            if not execution_started:
                capture.discarded = True
            elif (
                chat_stream is not None
                and chat_stream.disconnected
                and not chat_stream.terminal_sent
                and not capture.discarded
                and capture.outcome == TraceOutcome.UNKNOWN
            ):
                capture.failure_category = TraceFailureCategory.STREAM_INTERRUPTED
            capture.finish(
                history_store,
                session_id=session_id,
                user_id=user_id,
                exchange_id=exchange_id,
                observed_through_rank=observed_through_rank,
                started=turn_start,
            )


def _build_capability_save_services(
    *,
    capability_id: str,
    user_id: str,
    team_id: str | None,
    access_token: str | None,
    agent_instance_id: str | None = None,
    routing: CapabilitySaveRouting | None = None,
    preparation_vision: SaveVisionAvailabilityClient | None = None,
) -> RuntimeServices:
    """
    Minimal `RuntimeServices` for one capability save-time validation (#1974).

    Why this exists:
    - `validate_config` may store uploaded asset binaries through the KF-backed
      workspace port and keep only the storage keys in the stored config
      (RFC §3.4, §3.8) — so the save path needs `workspace_fs` plus the
      per-instance `agent_assets` store (#1903), bound to the saving user's
      identity/team, but none of the execution-only services
    - `document_folders` lets an asset-parsing capability resolve author folder
      strings against the agent's space at save time (#1903 image support)
    - `capability_model` gives save-time and background work the model the
      saved agent routes to by default, from the team `routing` snapshot
    """

    request_id = str(current_context().get("request_id") or uuid4())
    actor = f"capability:{capability_id}"
    binding = BoundRuntimeContext(
        runtime_context=RuntimeContext(
            user_id=user_id,
            team_id=team_id,
            access_token=access_token,
            agent_instance_id=agent_instance_id,
            chat_default_profile_id=(
                routing.chat_default_profile_id if routing else None
            ),
        ),
        recommended_chat_profile_id=(
            routing.recommended_chat_profile_id if routing else None
        ),
        portable_context=PortableContext(
            request_id=request_id,
            correlation_id=str(current_context().get("correlation_id") or uuid4()),
            actor=user_id,
            tenant="default",
            environment=PortableEnvironment.DEV,
            agent_id=actor,
            agent_name=actor,
            user_id=user_id,
            team_id=team_id,
        ),
    )
    settings = _PodAgentSettings(id=actor, name=actor, team_id=team_id, tuning=None)
    runtime_config = get_runtime_context().config
    web_factory = runtime_config.web_research_factory
    # The model port may outlive the request in a background job: no token.
    model_binding = binding.model_copy(
        update={
            "runtime_context": binding.runtime_context.model_copy(
                update={"access_token": None}  # nosec B105
            )
        }
    )
    return RuntimeServices(
        workspace_fs=FredWorkspaceFs(binding=binding, settings=settings),
        agent_assets=AgentConfigAssetsAdapter(binding=binding, settings=settings),
        document_folders=DocumentFolderAdapter(binding=binding, settings=settings),
        web_research=(web_factory(binding) if web_factory else None),
        capability_model=RoutedCapabilityModelPort(
            binding=model_binding,
            # Team overrides are keyed by template agent id, as on its turns.
            routing_agent_id=(routing.template_agent_id if routing else None) or actor,
            factory=runtime_config.chat_model_factory,
            rebac=runtime_config.rebac_engine,
        ),
        preparation_vision=preparation_vision,
    )


def _capability_registry_of(http_request: Request) -> CapabilityRegistry | None:
    """
    The pod's boot-validated capability registry (#1973), set on `app.state`
    during lifespan startup. None only in stripped-down test apps that never
    ran the lifespan.
    """

    return getattr(http_request.app.state, "capability_registry", None)


def _active_editing_tables(
    request: Request, target: _ResolvedExecutionTarget
) -> EditingTables:
    registry = _capability_registry_of(request)
    return editing_tables(
        registry, _effective_capability_ids(target.tuning, target.definition, registry)
    )


def _effective_capability_ids(
    tuning: AgentTuning | None,
    definition: ReActAgentDefinition | GraphAgentDefinition,
    capability_registry: CapabilityRegistry | None,
) -> list[str]:
    """
    Resolve the capability ids one agent turn actually activates (#1974, #1978).

    Shared by `_build_capability_block` (execution) and the pre-stream
    turn-options gate (#1976): `None` selection → the template's
    `default_mcp_servers` ids; a selected id that is a known-but-DISABLED
    catalog MCP server is dropped (the live tool provider skips it anyway —
    #1988 keeps that tolerance), while an id the pod knows nothing about stays
    and fails loudly downstream. Resolved identically for ReAct and Graph
    agents. When the registry is absent the raw selection is returned
    unfiltered — the caller decides whether that is an error.
    """

    selected = tuning.selected_capability_ids if tuning is not None else None
    if not definition.supports_capabilities:
        # A definition that declares it does not support capability selection
        # (see AgentDefinition.supports_capabilities) never activates one —
        # including a stale explicit selection saved before this field
        # existed. Treat it exactly like "no selection made" so it falls
        # through to the `default_mcp_servers` path below, the separate,
        # still-active mechanism for an agent's own hardcoded MCP needs.
        selected = None
    if selected is None:
        selected = [ref.id for ref in definition.default_mcp_servers]
    if capability_registry is None:
        return list(selected)
    mcp_config = get_runtime_context().config.mcp_configuration
    # `get_server()` filters on `enabled`, so it cannot tell a known-but-disabled
    # catalog entry apart from one absent entirely — both would otherwise be kept
    # and fail loudly downstream. Check raw catalog membership instead so only a
    # genuinely unknown id survives to error; a disabled one is dropped here.
    known_catalog_ids = (
        {server.id for server in mcp_config.servers}
        if mcp_config is not None
        else set()
    )
    return [
        cap_id
        for cap_id in selected
        if cap_id in capability_registry
        or mcp_config is None
        or cap_id not in known_catalog_ids
    ]


def _instance_bound_library_ids(
    capability_registry: CapabilityRegistry | None,
    tuning: AgentTuning | None,
    definition: ReActAgentDefinition | GraphAgentDefinition,
) -> list[str] | None:
    """
    The libraries this instance's active capabilities bind it to, from its
    stored config. Enforced on `knowledge_search` whatever context the client
    sent, so a run without the chat UI cannot widen the binding.
    """

    if capability_registry is None:
        return None
    return resolve_bound_library_ids(
        capability_registry,
        capability_ids=_effective_capability_ids(
            tuning, definition, capability_registry
        ),
        capability_config=tuning.capability_config if tuning is not None else {},
    )


def _enforce_turn_options(
    request: RuntimeExecuteRequest,
    target: _ResolvedExecutionTarget,
    capability_registry: CapabilityRegistry | None,
) -> None:
    """
    Pre-stream gate for a request's `turn_options` (#1976, RFC §3.5).

    Runs after `_authorize_and_resolve` and before any SSE bytes flush, so an
    unknown capability id or an invalid slice becomes a clean HTTP 422 (the
    same style as capability `validate-config`) instead of a mid-stream error
    event. A capability's middleware later receives only its own typed slice.
    """

    if not request.turn_options:
        return
    if capability_registry is None:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=(
                "turn_options were supplied but this pod has no capability "
                "registry to validate them against."
            ),
        )
    effective = _effective_capability_ids(
        target.tuning, target.definition, capability_registry
    )
    try:
        validate_turn_options(
            capability_registry,
            selected_capability_ids=effective,
            turn_options=request.turn_options,
        )
    except TurnOptionsInvalidError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=str(exc),
        ) from exc


def _verified_keycloak_user(
    user: KeycloakUser | AssertedUser | None,
) -> KeycloakUser | None:
    return user if isinstance(user, KeycloakUser) else None


def _person_identity(
    user: KeycloakUser | AssertedUser,
) -> tuple[str | None, str | None]:
    """
    Return the (name, email) the agent may address the caller by.

    Only a person's verified token names them: a service account or a person
    asserted by a workload yields (None, None), so the agent never greets a
    client id or an unverified name.
    """

    if not isinstance(user, KeycloakUser) or user.service_account:
        return None, None
    full_name = " ".join(
        part.strip()
        for part in (user.first_name, user.last_name)
        if part and part.strip()
    )
    name = full_name or user.username.strip() or None
    email = user.email.strip() if user.email and user.email.strip() else None
    return name, email


def _build_capability_block(
    capability_registry: CapabilityRegistry | None,
    tuning: AgentTuning | None,
    *,
    definition: ReActAgentDefinition | GraphAgentDefinition,
    services: RuntimeServices,
    user_id: str | None,
    verified_user: KeycloakUser | None = None,
    session_id: str | None,
    team_id: str | None,
    agent_instance_id: str | None,
    exchange_id: str | None = None,
    turn_options: Mapping[str, Mapping[str, Any]] | None = None,
    team_settings: Mapping[str, Mapping[str, Any]] | None = None,
) -> CapabilityAgentBlock | None:
    """
    Assemble one agent's selected capabilities into the frame block (#1974).

    Why this exists:
    - the managed instance's tuning carries the capability selection
      (RFC §3.8); execution is where the selection becomes typed contexts and
      middleware — slice validation and the lazy `upgrade_config` hook run
      here (RFC §3.9)
    - failures are LOUD: a broken capability raises a named `CapabilityError`
      (surfaced as a runtime error event naming the capability) instead of
      silently degrading the agent — RFC §3.9's suspension safety net

    Returns None when the agent selects no capabilities.

    MCP handling (#1978, #1988): an MCP-server capability contributes its
    catalog title + `agent_instructions` as one `McpPromptGroup` in
    `block.mcp_prompt_groups` (#2455 — before 2026-08-27 this was a
    per-model-call prompt-fragment middleware, `_McpInstructionsMiddleware`,
    removed once delivery moved to the static ReAct prompt). The effective
    selection mirrors `_active_mcp_server_refs`: a `None` capability selection
    (template default) activates the template's `default_mcp_servers` as
    capabilities so their instructions are delivered — otherwise a default
    ReAct agent would silently lose its non-negotiable grounding contract.
    This block is built identically for both agent kinds (CAPAB-02), but a
    Graph agent consumes `block.tools` and `block.hitl` — MCP tools reach it (a separate,
    already execution-model-agnostic path, `FredMcpToolProvider`),
    `block.mcp_prompt_groups` does NOT (Graph never builds a ReAct tool-prompt
    suffix). A Graph agent that needs an MCP server's grounding instructions
    must currently author them into its own system prompt — this is an
    explicit, known gap, not yet closed (CAPAB-02).
    """

    selected = tuning.selected_capability_ids if tuning is not None else None
    if not definition.supports_capabilities:
        # Mirrors the same guard in `_effective_capability_ids`: a definition
        # that opts out of capability selection ignores any saved selection
        # outright, including a stale one from before this field existed
        # (e.g. an agent instance with capabilities saved while its template
        # still let the picker offer them). Never raise for it below — just
        # treat it as unselected.
        selected = None
    capability_config = tuning.capability_config if tuning is not None else {}
    if capability_registry is None:
        # A None selection with no registry is inert; a real selection is a bug.
        raw = selected
        if raw is None:
            raw = [ref.id for ref in definition.default_mcp_servers]
        if not raw:
            return None
        raise CapabilityError(
            f"Agent selects capabilities {raw} but no capability registry "
            "is available on this execution path."
        )
    # Tolerate selections naming a known-but-disabled catalog MCP server: the
    # live tool provider already skips them, so the instruction fragment is
    # simply absent. Anything else unknown still raises loudly through
    # `build_capability_contexts`.
    effective = _effective_capability_ids(tuning, definition, capability_registry)
    if not effective:
        return None
    if isinstance(definition, GraphAgentDefinition):
        # CAPAB-02: a capability can declare itself ReAct-only
        # (`CapabilityManifest.execution_models`) when its runtime need is a
        # `middleware()` hook `tools()` cannot express (e.g. PPT filler's
        # dynamic per-turn tool schema). Selecting one on a Graph agent must
        # fail loudly here — never silently contribute zero tools (RFC §3.9
        # "never silently degrade").
        react_only = [
            cap_id
            for cap_id in effective
            if cap_id in capability_registry
            and "graph"
            not in capability_registry.capability(cap_id).manifest.execution_models
        ]
        if react_only:
            raise CapabilityError(
                f"Agent selects capabilities {react_only} which are ReAct-only "
                "(CapabilityManifest.execution_models) and cannot run on a "
                "Graph agent."
            )
    contexts = build_capability_contexts(
        capability_registry,
        selected_capability_ids=effective,
        capability_config=capability_config,
        identity=CapabilityIdentity(
            user_id=user_id or "anonymous",
            session_id=session_id,
            team_id=team_id,
            agent_instance_id=agent_instance_id,
            exchange_id=exchange_id,
        ),
        services=services,
        author=verified_user,
        turn_options=turn_options,
        team_settings=team_settings,
    )
    return build_capability_agent_block(capability_registry, contexts)


class HitlResumeAlreadyClaimedError(UserFacingExecutionError):
    """Another attempt already holds this HITL occurrence's resume claim.

    User-facing on purpose: the answer is to stop retrying rather than to read
    a bare reference. The sentence is fixed — it names nothing beyond the
    request itself — and is the same for either arm of the race.
    """

    def __init__(self, internal_message: str) -> None:
        super().__init__(
            "This HITL request is already being resumed.", internal_message
        )


@dataclass(slots=True)
class _HitlResumeClaim:
    """
    Live handle on one acquired-and-started HITL resume claim (#2216).

    Returned by `_claim_hitl_resume_before_invocation` once the caller has
    proven it owns the claim and is about to invoke the graph. `consume()`
    marks the occurrence terminally resolved after a successful turn —
    best-effort, purely for observability/audit: the 'started' state alone
    already permanently blocks any future duplicate resume of this
    occurrence regardless of whether `consume()` ever runs (see
    `FredSqlCheckpointer.aclaim_hitl_resume`'s docstring for why).
    """

    _checkpointer: FredSqlCheckpointer
    _thread_id: str
    _checkpoint_ns: str
    _interrupt_id: str
    _occurrence_id: str | None
    _claim_token: str

    async def consume(self) -> None:
        await self._checkpointer.aconsume_hitl_resume(
            thread_id=self._thread_id,
            checkpoint_ns=self._checkpoint_ns,
            interrupt_id=self._interrupt_id,
            occurrence_id=self._occurrence_id,
            claim_token=self._claim_token,
        )


@dataclass(slots=True)
class _BatchHitlResumeClaim:
    _checkpointer: FredSqlCheckpointer
    _thread_id: str
    _checkpoint_ns: str
    _occurrences: tuple[tuple[str, str], ...]
    _claim_token: str

    async def consume(self) -> None:
        for interrupt_id, occurrence_id in self._occurrences:
            await self._checkpointer.aconsume_hitl_resume(
                thread_id=self._thread_id,
                checkpoint_ns=self._checkpoint_ns,
                interrupt_id=interrupt_id,
                occurrence_id=occurrence_id,
                claim_token=self._claim_token,
            )


async def _claim_hitl_resumes_before_invocation(
    *,
    session_id: str | None,
    checkpoint_ns: str,
    answers: tuple[BatchedHumanAnswer, ...],
) -> _BatchHitlResumeClaim | None:
    """Acquire and start the complete sibling set without partial claims."""
    if not session_id:
        raise RuntimeError("Cannot claim HITL answers without a session_id.")
    checkpointer = get_runtime_context().config.checkpointer
    if not isinstance(checkpointer, FredSqlCheckpointer):
        logger.warning(
            "[fred-runtime][HITL] checkpointer does not support batch resume claims"
        )
        return None
    occurrences = tuple((item.interrupt_id, item.occurrence_id) for item in answers)
    token = await checkpointer.aclaim_hitl_resumes(
        thread_id=session_id, checkpoint_ns=checkpoint_ns, occurrences=occurrences
    )
    if token is None:
        raise HitlResumeAlreadyClaimedError(
            "Another attempt holds a sibling resume claim."
        )
    try:
        started = await checkpointer.astart_hitl_resumes(
            thread_id=session_id,
            checkpoint_ns=checkpoint_ns,
            occurrences=occurrences,
            claim_token=token,
        )
    except Exception:
        for interrupt_id, occurrence_id in occurrences:
            await checkpointer.arelease_hitl_resume(
                thread_id=session_id,
                checkpoint_ns=checkpoint_ns,
                interrupt_id=interrupt_id,
                occurrence_id=occurrence_id,
                claim_token=token,
            )
        raise
    if not started:
        for interrupt_id, occurrence_id in occurrences:
            await checkpointer.arelease_hitl_resume(
                thread_id=session_id,
                checkpoint_ns=checkpoint_ns,
                interrupt_id=interrupt_id,
                occurrence_id=occurrence_id,
                claim_token=token,
            )
        raise HitlResumeAlreadyClaimedError(
            "Lost a sibling resume claim before invocation."
        )
    return _BatchHitlResumeClaim(
        checkpointer, session_id, checkpoint_ns, occurrences, token
    )


async def _claim_hitl_resume_before_invocation(
    *,
    session_id: str | None,
    checkpoint_ns: str,
    interrupt_id: str,
    occurrence_id: str | None = None,
) -> _HitlResumeClaim | None:
    """
    Acquire and confirm the durable single-use HITL resume claim,
    immediately before invoking the graph (#2216).

    Why this late (see `_validate_session_checkpoint_access`'s docstring
    for the read-only guarantee this preserves): the early gate proves
    `interrupt_id` targets a real pending occurrence but must never mutate
    anything, so an unauthorized, misrouted, or setup-failing request never
    leaves a claim behind. By the time this function runs, session
    ownership, OpenFGA authorization, control-plane target resolution, and
    capability/runtime construction have all already succeeded.

    Two-step lifecycle, both fenced by an opaque `claim_token` so a stale
    owner's later calls can never affect a newer claim:
    1. `aclaim_hitl_resume` — mint a fresh token and move the occurrence to
       'claimed'. Returns `None` if a LIVE claim already exists for this
       occurrence (a concurrent duplicate resume).
    2. `astart_hitl_resume` — atomically confirm THIS token still owns the
       row and move it to 'started', via `WHERE claim_token = :token`. This
       is the "prove the caller still owns the claim before invoking the
       graph" check: if another request superseded a stale claim in the
       window between steps 1 and 2, this returns `False` and the caller
       aborts BEFORE ever calling `executor.stream(...)`.

    Once 'started', the claim is held for the life of this invocation with
    NO further time-based expiry — a genuinely long-running turn is never
    superseded merely because wall-clock time passed. See
    `FredSqlCheckpointer.aclaim_hitl_resume`'s docstring for the complete
    set of guaranteed — and explicitly NOT guaranteed — properties.

    Raises `HitlResumeAlreadyClaimedError` when another attempt owns the
    occurrence — either arm of the race, so which side a caller loses never
    changes what it reads. If we still legitimately
    hold 'claimed' status when `astart_hitl_resume` fails or raises, the
    row is released (fenced, so a no-op if ownership was already lost) so
    an immediate retry does not have to wait out the TTL. There is no
    clean HTTP 409 at this point: for the streaming endpoint the response
    has already started, and reaching this call at all means authorization,
    target resolution, and runtime construction already succeeded — a
    direct consequence of acquiring the claim as late as possible, not an
    oversight. The caller (`_iterate_runtime_event_payloads`'s own outer
    `except Exception`) turns this into a `RuntimeErrorEvent`.
    """

    if not session_id:
        raise RuntimeError(
            "Cannot claim a HITL resume occurrence without a session_id."
        )
    checkpointer = get_runtime_context().config.checkpointer
    if not isinstance(checkpointer, FredSqlCheckpointer):
        logger.warning(
            "[fred-runtime][HITL] checkpointer %r does not support atomic "
            "resume claims; concurrent duplicate resumes are not guarded "
            "for session_id=%s",
            type(checkpointer).__name__,
            session_id,
        )
        return None
    claim_token = await checkpointer.aclaim_hitl_resume(
        thread_id=session_id,
        checkpoint_ns=checkpoint_ns,
        interrupt_id=interrupt_id,
        occurrence_id=occurrence_id,
    )
    if claim_token is None:
        raise HitlResumeAlreadyClaimedError(
            "Another attempt holds the resume claim for this occurrence."
        )
    try:
        started = await checkpointer.astart_hitl_resume(
            thread_id=session_id,
            checkpoint_ns=checkpoint_ns,
            interrupt_id=interrupt_id,
            occurrence_id=occurrence_id,
            claim_token=claim_token,
        )
    except Exception:
        # Still the legitimate 'claimed' owner (fenced by our own token) —
        # an unexpected failure confirming that ownership must not strand
        # the row for the full TTL when we can safely free it right now.
        # A no-op if we in fact already lost ownership (our token no
        # longer matches). Either way, re-raise: this attempt still fails.
        await checkpointer.arelease_hitl_resume(
            thread_id=session_id,
            checkpoint_ns=checkpoint_ns,
            interrupt_id=interrupt_id,
            occurrence_id=occurrence_id,
            claim_token=claim_token,
        )
        raise
    if not started:
        # Lost the race: another attempt superseded our stale 'claimed' row
        # before we could confirm ownership. Release is a safe no-op here
        # (our token no longer matches the row) — called anyway so the
        # (rare, non-ownership-loss) case of a transient failure on our own
        # still-legitimate claim doesn't wait out the TTL either.
        await checkpointer.arelease_hitl_resume(
            thread_id=session_id,
            checkpoint_ns=checkpoint_ns,
            interrupt_id=interrupt_id,
            occurrence_id=occurrence_id,
            claim_token=claim_token,
        )
        raise HitlResumeAlreadyClaimedError(
            "Lost ownership of the HITL resume claim before invocation "
            "(superseded by a later attempt after this one went stale)."
        )
    return _HitlResumeClaim(
        _checkpointer=checkpointer,
        _thread_id=session_id,
        _checkpoint_ns=checkpoint_ns,
        _interrupt_id=interrupt_id,
        _occurrence_id=occurrence_id,
        _claim_token=claim_token,
    )


async def _iterate_runtime_event_payloads(
    definition: ReActAgentDefinition | GraphAgentDefinition,
    request: _AgentExecuteRequest,
    access_token: str | None = None,
    *,
    team_id: str | None = None,
    registry: Mapping[str, ReActAgentDefinition | GraphAgentDefinition] | None = None,
    exchange_id: str | None = None,
    tuning: AgentTuning | None = None,
    capability_registry: CapabilityRegistry | None = None,
    team_settings: Mapping[str, Mapping[str, Any]] | None = None,
    preparation_results: Mapping[str, str] | None = None,
    platform_preparation_settings: Mapping[str, Mapping[str, Any]] | None = None,
    reasoning_enabled_model_ids: tuple[str, ...] | None = None,
    team_disabled_model_ids: tuple[str, ...] = (),
    disabled_platform_skills: tuple[str, ...] = (),
    platform_chat_model_binding: ModelBinding | None = None,
    pod_chat_default_profile_id: str | None = None,
    platform_chat_model_fallback: ModelBinding | None = None,
    pod_chat_fallback_profile_id: str | None = None,
    confirmed_removed_chat_profiles: dict[str, str] | None = None,
    platform_prompt: str | None = None,
    title_model_profile_id: str | None = None,
    credential_provider: OutboundCredentialProvider | None = None,
    owns_run_record: bool = False,
    steering_enabled: bool = False,
) -> AsyncGenerator[dict[str, Any], None]:
    """Own the run's scope and release the run record once.

    owns_run_record: true for the call admission created the record for. That
    call alone ends the run on the way out: it refuses the run further
    credentials before its children are cancelled, then releases the record.
    """
    iterator = _iterate_runtime_event_payloads_inner(
        definition,
        request,
        access_token,
        team_id=team_id,
        registry=registry,
        exchange_id=exchange_id,
        tuning=tuning,
        capability_registry=capability_registry,
        team_settings=team_settings,
        preparation_results=preparation_results,
        platform_preparation_settings=platform_preparation_settings,
        reasoning_enabled_model_ids=reasoning_enabled_model_ids,
        team_disabled_model_ids=team_disabled_model_ids,
        disabled_platform_skills=disabled_platform_skills,
        platform_chat_model_binding=platform_chat_model_binding,
        pod_chat_default_profile_id=pod_chat_default_profile_id,
        platform_chat_model_fallback=platform_chat_model_fallback,
        pod_chat_fallback_profile_id=pod_chat_fallback_profile_id,
        confirmed_removed_chat_profiles=confirmed_removed_chat_profiles,
        platform_prompt=platform_prompt,
        credential_provider=credential_provider,
        owns_run_record=owns_run_record,
        steering_enabled=steering_enabled,
    )
    started = time.perf_counter()
    outcome = "succeeded"
    # Runs beside the turn and is streamed as soon as it is ready; only a
    # title still pending when `final` arrives gets a short grace period.
    title_task = (
        asyncio.create_task(
            propose_session_title(
                request.message,
                profile_id=title_model_profile_id,
                binding=platform_chat_model_binding,
            )
        )
        if (request.context or {}).get("auto_title") is True
        and request.resume_payload is None
        else None
    )
    with (
        operation_log_scope(
            completion=owns_run_record,
            clear=(
                "tool_name",
                "document_uid",
                "task_id",
                "run_id",
                "agent_instance_id",
                "template_agent_id",
                "exchange_id",
            ),
        ),
        RunScope.open() as scope,
    ):
        if owns_run_record:
            scope.set_delegated_credentials(
                credential_provider is not None and credential_provider.delegated
            )
            scope.set_owner_authority_end(
                lambda: _mark_run_terminal(credential_provider)
            )
        try:
            async for payload in iterator:
                if payload.get("kind") == "execution_error":
                    outcome = "failed"
                    if (
                        owns_run_record
                        and payload.get("trace_failure_category") is None
                    ):
                        payload["trace_failure_category"] = (
                            TraceFailureCategory.INTERNAL_OR_UNKNOWN.value
                        )
                    if (
                        owns_run_record
                        and not payload.get("support_error_ref")
                        and payload.get("reason") != RuntimeStopReason.CANCELLED
                    ):
                        error_ref = uuid4().hex
                        logger.warning(
                            "event=execution_error outcome=failed error_ref=%s",
                            error_ref,
                            extra={"error_ref": error_ref},
                        )
                        payload["support_error_ref"] = error_ref
                elif payload.get("kind") == "awaiting_human" and outcome != "failed":
                    outcome = "awaiting_human"
                if title_task is not None and (
                    title_task.done() or payload.get("kind") == "final"
                ):
                    await asyncio.wait(
                        {title_task}, timeout=SESSION_TITLE_GRACE_SECONDS
                    )
                    title = title_task.result() if title_task.done() else None
                    title_task.cancel()
                    title_task = None
                    if title:
                        yield SessionTitleRuntimeEvent(title=title).model_dump(
                            mode="json"
                        )
                yield payload
        except asyncio.CancelledError:
            outcome = "cancelled"
            if owns_run_record:
                _mark_run_terminal(credential_provider)
            scope.cancel_children()
            raise
        except GeneratorExit:
            outcome = "disconnected"
            # Closed at a `yield`: the response is gone, so the run ends as on a
            # cancel. A child's stream closing never ends the run it shares.
            if owns_run_record:
                _mark_run_terminal(credential_provider)
                scope.cancel_children()
            raise
        except Exception:
            outcome = "failed"
            raise
        finally:
            if title_task is not None:
                title_task.cancel()
            try:
                if owns_run_record:
                    _mark_run_terminal(credential_provider)
                try:
                    await complete_cleanup(iterator.aclose())
                finally:
                    if owns_run_record:
                        try:
                            await complete_cleanup(scope.cancel_and_wait())
                        finally:
                            _discard_run_record(credential_provider)
            finally:
                logger.info(
                    "Agent execution completed",
                    extra={
                        "outcome": outcome,
                        "duration_ms": (time.perf_counter() - started) * 1000,
                    },
                )


async def _iterate_runtime_event_payloads_inner(
    definition: ReActAgentDefinition | GraphAgentDefinition,
    request: _AgentExecuteRequest,
    access_token: str | None = None,
    *,
    team_id: str | None = None,
    registry: Mapping[str, ReActAgentDefinition | GraphAgentDefinition] | None = None,
    exchange_id: str | None = None,
    tuning: AgentTuning | None = None,
    capability_registry: CapabilityRegistry | None = None,
    team_settings: Mapping[str, Mapping[str, Any]] | None = None,
    preparation_results: Mapping[str, str] | None = None,
    platform_preparation_settings: Mapping[str, Mapping[str, Any]] | None = None,
    reasoning_enabled_model_ids: tuple[str, ...] | None = None,
    team_disabled_model_ids: tuple[str, ...] = (),
    disabled_platform_skills: tuple[str, ...] = (),
    platform_chat_model_binding: ModelBinding | None = None,
    pod_chat_default_profile_id: str | None = None,
    platform_chat_model_fallback: ModelBinding | None = None,
    pod_chat_fallback_profile_id: str | None = None,
    confirmed_removed_chat_profiles: dict[str, str] | None = None,
    platform_prompt: str | None = None,
    credential_provider: OutboundCredentialProvider | None = None,
    owns_run_record: bool = False,
    steering_enabled: bool = False,
) -> AsyncGenerator[dict[str, Any], None]:
    """
    Execute one agent turn and yield runtime-event payloads as JSON-ready dicts.

    Why this helper exists:
    - both `/agents/execute` and `/agents/execute/stream` share the same runtime
      wiring and event production path
    - keeping the generator payload-oriented lets the HTTP layer choose whether
      it renders SSE or returns a terminal JSON response

    team_id:
    - callers are responsible for resolving the effective team before calling this
      function; see _stream() for the standalone "personal" default logic
    - None is accepted for agent-to-agent (AgentInvoker) invocations where no
      team scope is required

    access_token:
    - the user's JWT forwarded via the Authorization header
    - stored in RuntimeContext so KF tool adapters can use it for outbound calls
    - None in local dev when security is disabled
    - never stored under delegation: the run's provider is what outbound calls
      ask, and the person's credential was spent at admission

    credential_provider:
    - the run's provider, from admission for a turn and derived per agent for a
      child; handed to every adapter this turn builds
    """

    request_id = str(current_context().get("request_id") or uuid4())
    ctx = request.context or {}
    correlation_id = str(current_context().get("correlation_id") or uuid4())
    resolved_team_id = team_id or ctx.get("team_id")
    delegated_turn = credential_provider is not None and credential_provider.delegated
    if delegated_turn:
        # The person's credential was spent at admission. Nothing in this turn
        # may hold one, so the context carries no token for anything to find.
        access_token = None
        ctx = {
            key: value
            for key, value in ctx.items()
            if key not in ("access_token", "refresh_token", "access_token_expires_at")
        }
    bind_operation_context(
        **{
            key: value
            for key, value in {
                "request_id": request_id,
                "correlation_id": correlation_id,
                "user_id": None
                if ctx.get("is_service_agent") == "true"
                else ctx.get("user_id"),
                "session_id": ctx.get("session_id"),
                "team_id": resolved_team_id,
                "exchange_id": exchange_id,
                "pending_message_id": request.pending_message_id,
                "agent_instance_id": request.agent_instance_id,
                "template_agent_id": definition.agent_id,
                "run_id": getattr(credential_provider, "run_id", None),
            }.items()
            if value is not None
        }
    )
    # kind="model" enforcement (OBSERV-02 v3, AGENT-CAPABILITY-RFC.md §8.7):
    # computed ONCE per turn, here — never inside model-routing resolution,
    # which runs multiple times per turn and must never itself make a ReBAC
    # call. No team context (agent-to-agent invocation) → no restriction,
    # the same posture _authorize_execution_or_raise already applies to a
    # teamless request.
    usable_model_ids: tuple[str, ...] | None = None
    if resolved_team_id is not None:
        rebac = get_runtime_context().config.rebac_engine
        ids = await usable_model_capability_ids(rebac, resolved_team_id)
        usable_model_ids = tuple(ids) if ids is not None else None
    execution_action = ctx.get("execution_action") or (
        ExecutionGrantAction.RESUME.value
        if request.resume_payload is not None
        else ExecutionGrantAction.EXECUTE.value
    )
    resolved_interrupt_id = request.interrupt_id or ctx.get("interrupt_id")
    resolved_occurrence_id = request.occurrence_id or ctx.get("occurrence_id")

    portable_context = PortableContext(
        request_id=request_id,
        correlation_id=correlation_id,
        actor=ctx.get("user_id") or ctx.get("actor") or "anonymous",
        tenant=ctx.get("tenant", "default"),
        environment=PortableEnvironment.DEV,
        trace_id=ctx.get("trace_id"),
        agent_id=definition.agent_id,
        agent_name=definition.agent_id,
        session_id=ctx.get("session_id"),
        user_id=ctx.get("user_id"),
        team_id=resolved_team_id,
        baggage={
            key: value
            for key, value in {
                "agent_instance_id": request.agent_instance_id,
                "template_agent_id": definition.agent_id,
                "interrupt_id": resolved_interrupt_id,
                "occurrence_id": resolved_occurrence_id,
                "execution_action": execution_action,
                "exchange_id": exchange_id,
                "pending_message_id": request.pending_message_id,
                "steering_enabled": "true" if steering_enabled else None,
                "is_service_agent": ctx.get("is_service_agent"),
            }.items()
            if isinstance(value, str) and value
        },
    )

    runtime_context = RuntimeContext(
        session_id=ctx.get("session_id"),
        exchange_id=exchange_id,
        # interrupt_id (#2216) is NOT a RuntimeContext field — no consumer
        # ever read it there; PortableContext.baggage above already carries
        # it for trace/log correlation, the same purpose this would have
        # served.
        user_id=ctx.get("user_id"),
        user_name=ctx.get("user_name"),
        user_email=ctx.get("user_email"),
        team_id=resolved_team_id,
        language=ctx.get("language"),
        access_token=access_token,
        refresh_token=ctx.get("refresh_token"),
        access_token_expires_at=ctx.get("access_token_expires_at"),
        trace_id=ctx.get("trace_id"),
        correlation_id=correlation_id,
        agent_instance_id=request.agent_instance_id,
        template_agent_id=definition.agent_id,
        execution_action=execution_action,
        skill=ctx.get("skill"),
        skills=ctx.get("skills"),
        # Chat options forwarded from the frontend RuntimeContext.
        # These were present in ctx but were silently dropped, causing
        # ContextAwareTool and all KF search helpers to always use defaults.
        selected_document_libraries_ids=ctx.get("selected_document_libraries_ids"),
        selected_document_uids=ctx.get("selected_document_uids"),
        selected_chat_context_ids=ctx.get("selected_chat_context_ids"),
        search_policy=ctx.get("search_policy"),
        search_rag_scope=ctx.get("search_rag_scope"),
        include_session_scope=ctx.get("include_session_scope"),
        include_corpus_scope=ctx.get("include_corpus_scope"),
        deep_search=ctx.get("deep_search"),
        # The marketplace/library prompt selected for the conversation. The
        # control-plane resolves the session's attached prompts into this scalar
        # at prepare-execution and the frontend forwards it — but it was also
        # silently dropped here, so no agent ever received a selected prompt.
        context_prompt_text=ctx.get("context_prompt_text"),
        # Rebuilt by the frontend from the attachments that currently exist.
        # When the final file is deleted this is absent, so the per-turn runtime
        # notice disappears without leaving a checkpointed system message behind.
        attachments_markdown=ctx.get("attachments_markdown"),
        attachments=ctx.get("attachments"),
        # Team default: client-forwarded from prepare-execution, bounded by the
        # per-turn `can_use` gate. The user's per-conversation choice rides the
        # same channel and is validated in `RoutedChatModelFactory.select`; it
        # applies to managed instances only, so direct template runs drop it.
        chat_default_profile_id=ctx.get("chat_default_profile_id"),
        chat_profile_id=(
            ctx.get("chat_profile_id")
            if request.agent_instance_id is not None
            else None
        ),
        # TRUSTED: the platform list from this turn's runtime-binding call, never
        # `ctx`. No managed instance (agent-to-agent invocation) means no ceiling.
        reasoning_enabled_model_ids=(
            list(reasoning_enabled_model_ids or ()) if tuning is not None else []
        ),
        ask_user=ctx.get("ask_user"),
        # Only an explicit True reasons; None (non-composer callers) does not.
        reasoning=ctx.get("reasoning"),
    )

    binding = BoundRuntimeContext(
        runtime_context=runtime_context,
        portable_context=portable_context,
        usable_model_ids=usable_model_ids,
        # TRUSTED — resolved by control-plane on this turn's own
        # runtime-binding call (see the `platform_chat_model_binding`
        # parameter's caller), never read from caller-supplied `ctx`. A
        # request-body field can never set this: unlike
        # chat_default_profile_id above, there is no ctx.get(...) for it at all.
        platform_chat_model_binding=platform_chat_model_binding,
        pod_chat_default_profile_id=pod_chat_default_profile_id,
        platform_chat_model_fallback=platform_chat_model_fallback,
        pod_chat_fallback_profile_id=pod_chat_fallback_profile_id,
        confirmed_removed_chat_profiles=confirmed_removed_chat_profiles or {},
        # TRUSTED, same channel: no ctx.get(...) exists for either field.
        team_disabled_model_ids=tuple(team_disabled_model_ids),
        disabled_platform_skills=disabled_platform_skills,
        is_resuming=request.resume_payload is not None,
        recommended_chat_profile_id=(
            tuning.recommended_chat_profile_id if tuning is not None else None
        ),
        # TRUSTED, same channel and same reasoning as the binding above: no
        # `ctx.get(...)` exists for it, so a request body can never prepend
        # text ahead of every agent on this deployment.
        platform_prompt=platform_prompt,
    )

    conversation_filesystem = _build_conversation_filesystem(binding)
    services = _build_runtime_services(
        definition,
        binding,
        tuning=tuning,
        team_id=resolved_team_id,
        registry=registry,
        access_token=access_token,
        capability_registry=capability_registry,
        credential_provider=credential_provider,
        conversation_filesystem=conversation_filesystem,
        bound_library_ids=_instance_bound_library_ids(
            capability_registry, tuning, definition
        ),
        preparation_results=preparation_results,
        platform_preparation_settings=platform_preparation_settings,
    )
    # session_id drives LangGraph checkpointing: the agent resumes its graph
    # state on every turn. Falls back to request_id for one-shot calls so
    # LangGraph's checkpointer invariant (thread_id required internally) is met.
    execution_config = ExecutionConfig(
        session_id=ctx.get("session_id") or request_id,
        pending_message_id=request.pending_message_id,
        interrupt_id=request.interrupt_id,
        resume_payload=request.resume_payload,
        invocation_turns=getattr(request, "invocation_turns", ()),
        interrupted_action=request.interrupted_action,
        interruption_id=request.interruption_id,
    )

    runtime: ReActRuntime | DeepAgentRuntime | GraphRuntime | None = None
    error_phase = "capability_setup"
    owner_token = set_owner_execution(owns_run_record)
    checkpoint_session_token = active_managed_checkpoint_session.set(
        execution_config.session_id
        if request.agent_instance_id and runtime_context.session_id
        else active_managed_checkpoint_session.get()
    )
    try:
        # Selected capabilities → typed contexts → the frame's capability
        # block (#1974). Raises a named CapabilityError on unknown ids or
        # invalid stored config — surfaced below as a runtime error event
        # (RFC §3.9: loud, never a silent degrade).
        effective_turn_options = dict(request.turn_options or {})
        if (
            request.resume_payload is not None
            or request.interrupted_action == "continue"
        ):
            publishers = (
                conversation_publishers(
                    editing_tables(
                        capability_registry,
                        _effective_capability_ids(
                            tuning, definition, capability_registry
                        ),
                    )
                )
                if capability_registry is not None
                else {}
            )
            history = get_runtime_context().config.history_store
            if (
                publishers
                and isinstance(history, PostgresHistoryStore)
                and (sid := ctx.get("session_id"))
                and exchange_id is not None
            ):
                saved = await history.conversation_target_options(
                    sid, ctx.get("user_id") or "anonymous", exchange_id
                )
                if not saved:
                    saved = request._checkpoint_target_options
                for publisher in publishers.values():
                    capability_id = publisher.manifest.id
                    effective_turn_options.pop(capability_id, None)
                    if capability_id in saved:
                        effective_turn_options[capability_id] = saved[capability_id]
            observation = active_checkpoint_write.get()
            if observation is not None and observation.exchange_id == exchange_id:
                observation.target_options = _saved_target_options(
                    publishers, effective_turn_options
                )
        capability_block = _build_capability_block(
            capability_registry,
            tuning,
            definition=definition,
            services=services,
            user_id=ctx.get("user_id"),
            verified_user=request._verified_user,
            session_id=ctx.get("session_id"),
            team_id=resolved_team_id,
            agent_instance_id=request.agent_instance_id,
            exchange_id=exchange_id,
            turn_options=effective_turn_options,
            team_settings=team_settings,
        )
        # Cheap correctness trace for "agent has no tools" reports: names each
        # link (registry present? selection? block built? how many middleware?)
        # so a missing capability tool is diagnosable from logs alone, without
        # re-deriving this chain by hand every time (see git history for the
        # investigation that established these fields).
        if delegated_turn:
            logger.debug(
                "event=capability_activation outcome=completed reason=assembled"
            )
        else:
            logger.debug(
                "[V2][CAPABILITY] agent=%s registry_is_none=%s selected=%s "
                "block_is_none=%s middleware_count=%s",
                definition.agent_id,
                capability_registry is None,
                tuning.selected_capability_ids if tuning is not None else None,
                capability_block is None,
                len(capability_block.middleware)
                if capability_block is not None
                else None,
            )
        error_phase = "runtime_setup"
        if isinstance(definition, GraphAgentDefinition):
            runtime = GraphRuntime(
                definition=definition,
                services=services,
                capability_block=capability_block,
            )
            runtime.bind(binding)
            await runtime.activate()
            executor = await runtime.get_executor()
            # Graph agents receive their typed input schema; the agent's
            # build_turn_state() maps it to graph state before the first node runs.
            # The standard contract is a single "message" field in the input schema.
            # On a HITL resume the runtime ignores input entirely (state is loaded
            # from the checkpoint), so bypass validation with model_construct.
            input_cls = definition.input_model()
            continuing = request.interrupted_action == "continue"
            if request.resume_payload is not None or continuing:
                graph_input = input_cls.model_construct(message="")
            else:
                graph_input = input_cls.model_validate(
                    {"message": request.message or ""}
                )
            # A graph pause is a native interrupt too: its resume takes the
            # same single-use claim as ReAct, on the agent's own thread.
            graph_claim: _HitlResumeClaim | _BatchHitlResumeClaim | None = None
            graph_batch = parse_batched_human_answers(request.resume_payload)
            if isinstance(executor, GraphExecutor) and graph_batch is not None:
                graph_claim = await _claim_hitl_resumes_before_invocation(
                    session_id=executor.thread_id(execution_config),
                    checkpoint_ns="",
                    answers=graph_batch,
                )
            elif (
                isinstance(executor, GraphExecutor)
                and request.resume_payload is not None
                and request.interrupt_id
            ):
                graph_claim = await _claim_hitl_resume_before_invocation(
                    session_id=executor.thread_id(execution_config),
                    checkpoint_ns="",
                    interrupt_id=request.interrupt_id,
                    occurrence_id=request.occurrence_id,
                )
            async for event in executor.stream(graph_input, execution_config):
                payload = event.model_dump(mode="json")
                if not isinstance(payload, dict):
                    raise RuntimeError(
                        "RuntimeEvent payload must serialize to a JSON object."
                    )
                yield payload
            if graph_claim is not None:
                await graph_claim.consume()
        else:
            if request.interrupted_action == "continue":
                raise RuntimeError("Only Graph agents can continue an interrupted run.")
            # DeepAgentDefinition is-a ReActAgentDefinition (same typed
            # input/output, same event contract), so it shares this branch's
            # ReActInput plumbing below — only the runtime class differs.
            if isinstance(definition, DeepAgentDefinition):
                runtime = DeepAgentRuntime(
                    definition=definition,
                    services=services,
                    capability_block=capability_block,
                    conversation_filesystem=conversation_filesystem,
                )
            else:
                runtime = ReActRuntime(
                    definition=definition,
                    services=services,
                    capability_block=capability_block,
                )
            runtime.bind(binding)
            await runtime.activate()
            executor = await runtime.get_executor()
            # On HITL resume, messages are ignored by the codec — the graph
            # resumes from its checkpointed interrupt via Command(resume=...).
            # ReActInput.validate_messages requires at least one (user)
            # message, a contract normal turns must satisfy but a resume
            # never can (there is no new user turn) — bypass it with
            # model_construct, exactly like the Graph agent branch above.
            # On a normal turn, the user message is the only input.
            if request.resume_payload is not None:
                react_input = ReActInput.model_construct(messages=())
            else:
                react_input = ReActInput(
                    messages=(
                        ReActMessage(
                            role=ReActMessageRole.USER, content=request.message
                        ),
                    ),
                )

            # #2216: the durable single-use claim is acquired HERE — as late
            # as possible, immediately before the graph is actually invoked
            # — never earlier. `_validate_session_checkpoint_access` (the
            # early gate) only proved `request.interrupt_id` targets a real
            # pending occurrence; it never mutates anything, so an
            # unauthorized request, a failed control-plane resolution, or a
            # capability/runtime construction error above never leaves a
            # claim behind. See `_claim_hitl_resume_before_invocation`'s
            # docstring for the full claimed → started lifecycle and the
            # guarantees it does and does not provide.
            hitl_claim: _HitlResumeClaim | _BatchHitlResumeClaim | None = None
            react_batch = parse_batched_human_answers(request.resume_payload)
            if react_batch is not None:
                hitl_claim = await _claim_hitl_resumes_before_invocation(
                    session_id=ctx.get("session_id"),
                    checkpoint_ns="",
                    answers=react_batch,
                )
            elif request.resume_payload is not None and request.interrupt_id:
                hitl_claim = await _claim_hitl_resume_before_invocation(
                    session_id=ctx.get("session_id"),
                    # Unnamespaced: this branch is ReAct/Deep only (never Graph),
                    # and LangGraph stores every root-graph checkpoint at ns ""
                    # regardless of runtime configuration.
                    checkpoint_ns="",
                    interrupt_id=request.interrupt_id,
                    occurrence_id=request.occurrence_id,
                )

            error_phase = "execution"
            event_stream = cast(
                AsyncGenerator[RuntimeEvent, None],
                executor.stream(react_input, execution_config),
            )
            try:
                async for event in event_stream:
                    if owns_run_record and isinstance(
                        event,
                        (
                            FinalRuntimeEvent,
                            AwaitingHumanRuntimeEvent,
                            RuntimeErrorEvent,
                        ),
                    ):
                        _mark_run_terminal(credential_provider)
                    payload = event.model_dump(mode="json")
                    if not isinstance(payload, dict):
                        raise RuntimeError(
                            "RuntimeEvent payload must serialize to a JSON object."
                        )
                    origin = get_relay_frame_origin(event)
                    yield _RelayedRuntimePayload(payload, origin) if origin else payload
            finally:
                if owns_run_record:
                    _mark_run_terminal(credential_provider)
                if owns_run_record:
                    scope = RunScope.current()
                    if scope is not None:
                        scope.end_owner_authority()
                await complete_cleanup(event_stream.aclose())

            if hitl_claim is not None:
                await hitl_claim.consume()
    except RunStopError as stop:
        if owns_run_record:
            _mark_run_terminal(credential_provider)
        # The platform ended this run. The reason is machine-readable and the
        # message is the bounded sentence the raising site owns.
        logger.warning(
            "[fred-runtime] event=run_stopped outcome=stopped reason=%s",
            stop.reason,
        )
        yield terminal_stop_event(stop).model_dump(mode="json")
    except Exception as exc:
        if owns_run_record:
            _mark_run_terminal(credential_provider)
        note_stream_failure(exc)
        error_ref = uuid4().hex
        policy_error = content_policy_error_from_exception(exc)
        message = report_execution_error(logger, exc, error_phase, reference=error_ref)
        yield RuntimeErrorEvent(
            message=message,
            support_error_ref=error_ref,
            trace_failure_category=classify_terminal_failure(exc, error_phase),
            content_notice=policy_error.notice if policy_error is not None else None,
            content_context=policy_error.context if policy_error is not None else None,
            content_policy_reason=policy_error.reason
            if policy_error is not None
            else None,
        ).model_dump(mode="json")
    finally:
        if owns_run_record:
            _mark_run_terminal(credential_provider)
            scope = RunScope.current()
            if scope is not None:
                scope.cancel_children()
        try:
            reset_owner_execution(owner_token)
            active_managed_checkpoint_session.reset(checkpoint_session_token)
        except ValueError:
            set_owner_execution(False)
            active_managed_checkpoint_session.set(None)
        if runtime is not None:
            await complete_cleanup(runtime.dispose())


def _terminal_execute_payload(
    payloads: list[dict[str, Any]],
) -> RuntimeEvent | _RuntimeErrorPayload:
    """
    Select and validate the terminal payload returned by `/agents/execute`.

    Why this helper exists:
    - non-streaming callers want one deterministic response object
    - different runtimes may emit several intermediate events before the
      terminal outcome, so the endpoint should consistently return the final
      event when present and otherwise fall back to the last emitted payload
    - the HTTP contract should stay strongly typed even when execution fails
      before producing a terminal runtime event

    How to use it:
    - pass the collected event payloads from `_iterate_runtime_event_payloads`

    Example:
    - `payload = _terminal_execute_payload(payloads)`
    """

    if not payloads:
        return _RuntimeErrorPayload(error="Agent execution produced no runtime events.")
    adapter = _execute_response_adapter()
    for payload in reversed(payloads):
        if payload.get("kind") == "final":
            return adapter.validate_python(payload)
    return adapter.validate_python(payloads[-1])


# ---------------------------------------------------------------------------
# Router builder
# ---------------------------------------------------------------------------


async def _require_ready_capability_session(request: Request) -> None:
    session_id = request.path_params.get("session_id")
    if not isinstance(session_id, str) or not is_managed_fork_session_id(session_id):
        return
    if session_id in await hidden_managed_sessions(
        get_pod_container(request), request.headers.get("Authorization"), [session_id]
    ):
        raise HTTPException(404, "Conversation is unavailable")


def _mount_capability_routers(
    api_router: APIRouter,
    capability_registry: CapabilityRegistry | None,
    *,
    security_enabled: bool,
) -> None:
    """
    Auto-mount every installed capability's `manifest.router` (#1979, RFC §9.1).

    Each router mounts under `/capabilities/{id}` (relative to the pod's
    `base_url`, which `api_router` already carries as its prefix), guarded by
    the SAME bearer dependency the agent routes use — capability routes are
    part of the pod's authenticated surface, reached by the browser directly
    (no proxy). Capabilities without a router contribute nothing.
    """

    if capability_registry is None:
        return
    from fred_core.security.oidc import get_current_user

    auth_deps = [Depends(get_current_user)] if security_enabled else []
    # Binds the caller's team authorizer read by `capability_team_authorizer`.
    auth_deps.append(Depends(team_authorizer_binder(security_enabled=security_enabled)))
    for cap_id, router in capability_registry.routers():
        dependencies = auth_deps
        if capability_registry.capability(cap_id).require_ready_fork_routes:
            dependencies = [*auth_deps, Depends(_require_ready_capability_session)]
        api_router.include_router(
            router,
            prefix=f"/capabilities/{cap_id}",
            dependencies=dependencies,
        )
        logger.info(
            "[CAPABILITY] mounted router for '%s' at /capabilities/%s",
            cap_id,
            cap_id,
        )


def _capability_route_base_url(base_url: str, capability_id: str) -> str:
    """
    Ingress-relative base URL of one capability's auto-mounted router (#1979,
    RFC §9.1): `{pod_base_url}/capabilities/{id}`. The browser calls this
    directly — control-plane hands it out via the catalog (template-bound) and
    `ExecutionPreparation` (instance-bound); there is no proxy.
    """

    return f"{base_url}/capabilities/{capability_id}"


def _build_agent_router(
    registry: Mapping[str, ReActAgentDefinition | GraphAgentDefinition],
    security_enabled: bool,
    max_chat_input_chars: int,
    base_url: str = "",
    *,
    fork_workload: ForkWorkload = ForkWorkload(),
) -> APIRouter:
    """
    Build the FastAPI router for agent execution.

    Why this is a function rather than a module-level router:
    - the registry is provided at app-creation time, not import time
    - each call produces an isolated router instance bound to that registry
    - security_enabled controls whether get_current_user is applied as a dependency
    - base_url is the pod's normalized mount prefix, needed only to advertise
      each capability's `route_base_url` in the template catalog (#1979)
    """
    from fred_core.security.oidc import (
        get_current_user,
        require_own_credential_or_service,
    )

    router = APIRouter(prefix="/agents", tags=["Agents"])

    # Used by non-execute routes that only need authentication (no user injection).
    _auth_deps = [Depends(get_current_user)] if security_enabled else []

    # Inject the authenticated user when security is enabled so that execute
    # handlers can perform the bearer-token / grant user_id correlation check.
    # Returns None in local-dev mode so dev pods start without Keycloak.
    _authenticated_user = _make_user_dependency(get_current_user, security_enabled)
    _erase_credential = _make_user_dependency(
        require_own_credential_or_service, security_enabled
    )
    _execution_subject = _make_execution_dependency(get_current_user, security_enabled)

    # In single-user mode CP owns the admin workspace while unauthenticated
    # turns (including queued turns) are stored under the anonymous history ID.
    workspace_owner = "admin" if fork_workload.loopback_only else None

    def _history_owner(owner: str) -> str:
        if workspace_owner is None:
            return owner
        if owner != workspace_owner:
            raise HTTPException(403, "fork_owner_unavailable")
        return "unknown"

    async def _authorize_erasure(
        session_id: str,
        request: Request,
        container: PodApplicationContext = Depends(get_pod_container),
        caller: KeycloakUser | None = Depends(_erase_credential),
    ) -> tuple[KeycloakUser | None, bool]:
        is_fork = is_managed_fork_session_id(session_id)
        workload = is_fork and await fork_workload.accepts(request, caller)
        if is_fork and fork_workload.loopback_only and not workload:
            raise HTTPException(403, "fork_service_required")
        if workload:
            base_url = container.configuration.platform.control_plane_url
            if not base_url:
                raise HTTPException(503, "fork_erasure_unavailable")
            if fork_workload.loopback_only and not loopback_service(base_url):
                raise HTTPException(403, "fork_service_required")
            try:
                response = await container.get_control_plane_http_client().get(
                    f"{base_url.rstrip('/')}/internal/sessions/{session_id}/fork-erasure",
                    params={"runtime_id": container.configuration.app.runtime_id},
                    headers={"Authorization": request.headers.get("Authorization", "")},
                    follow_redirects=False,
                    timeout=3.0,
                )
            except httpx.HTTPError as exc:
                raise HTTPException(503, "fork_erasure_unavailable") from exc
            if response.status_code != 204:
                raise HTTPException(
                    503 if response.status_code >= 500 else 403,
                    "fork_erasure_unavailable",
                )
            return caller, True
        platform = await _caller_can_manage_platform(caller)
        if caller is not None and is_service_agent(caller) and not platform:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN, detail="Access denied."
            )
        return caller, platform

    async def _require_team(
        caller: KeycloakUser | None,
        team_id: str | None,
        permission: TeamPermission = TeamPermission.CAN_UPDATE_AGENTS,
        denied: str = AGENT_EDITOR_DENIED,
    ) -> None:
        # Capability routes build team-scoped services (the team's models):
        # the caller must hold the permission on the team they name.
        if not team_id:
            if security_enabled:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    detail="Field 'team_id' is required.",
                )
            return
        await require_team_permission(
            user=caller,
            enforce=security_enabled,
            rebac=get_runtime_context().config.rebac_engine,
            team_id=team_id,
            permission=permission,
            denied=denied,
        )

    def _enforce_chat_input_limit(request: RuntimeExecuteRequest) -> None:
        violation = validate_runtime_request(request, max_chat_input_chars)
        if violation is not None:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=violation.native_detail(),
            )

    @router.get("")
    async def list_agents() -> list[str]:
        """Return the agent IDs registered in this pod."""
        return list(registry.keys())

    @router.get("/kpi-turns", dependencies=_auth_deps)
    async def get_kpi_turns(
        limit: int = 50,
        container: PodApplicationContext = Depends(get_pod_container),
        caller: KeycloakUser | None = Depends(_authenticated_user),
    ) -> list[KpiTurnRecord]:
        """
        Return recent agent.turn_completed KPI events, newest first.

        GET <base_url>/agents/kpi-turns?limit=50

        Each entry includes: ts, session_id, exchange_id, user_id, total_ms,
        is_error, team_id, template_agent_id, runtime_id, model_name,
        finish_reason, tool_count, input_tokens, output_tokens.

        Why this endpoint exists:
        - developers need to validate KPI emission from the CLI without
          Grafana or Prometheus; this exposes the pod-local ring buffer
        - max 200 entries retained in memory (oldest evicted automatically)

        AUTHZ-05 review finding: item 8a's org-level CAN_READ_METRICS removal
        does not apply here — unlike the tier-2 capability it replaced
        (near-universal, protected nothing specific), this buffer holds
        cross-user/cross-team data (session_id, exchange_id, user_id, team_id,
        token counts) for every caller that has hit this pod, not just the
        caller's own. Gated the same way as the sibling `get_audit_events`
        below, on `CAN_MANAGE_PLATFORM`, not deleted outright.
        """
        rebac = get_runtime_context().config.rebac_engine
        if caller is not None and rebac is not None and rebac.enabled:
            await rebac.check_user_permission_or_raise(
                caller, OrganizationPermission.CAN_MANAGE_PLATFORM, ORGANIZATION_ID
            )
        with container._kpi_turns_lock:
            events = list(container.kpi_turns_buffer)
        events.reverse()
        return events[: max(1, limit)]

    @router.get("/audit-events", dependencies=_auth_deps)
    async def get_audit_events(
        limit: int = 50,
        container: PodApplicationContext = Depends(get_pod_container),
        caller: KeycloakUser | None = Depends(_authenticated_user),
    ) -> list[AuditEventRecord]:
        """
        Return recent security audit events, newest first.

        GET <base_url>/agents/audit-events?limit=50

        Audit events include: grant_validated, grant_validation_failed,
        grant_user_mismatch, grant_user_correlated.

        Why this endpoint exists:
        - security audit events go to the fred.security.audit logger AND to
          this ring buffer so the CLI can query them directly
        - max 200 entries retained in memory
        """
        rebac = get_runtime_context().config.rebac_engine
        if caller is not None and rebac is not None and rebac.enabled:
            await rebac.check_user_permission_or_raise(
                caller, OrganizationPermission.CAN_MANAGE_PLATFORM, ORGANIZATION_ID
            )
        with container._audit_events_lock:
            events = list(container.audit_events_buffer)
        events.reverse()
        return events[: max(1, limit)]

    async def _web_activity_permission(
        caller: KeycloakUser | None, permission: OrganizationPermission
    ) -> None:
        if not security_enabled:
            return
        rebac = get_runtime_context().config.rebac_engine
        if caller is None or rebac is None or not rebac.enabled:
            raise HTTPException(status_code=403, detail="web_activity_access_denied")
        await rebac.check_user_permission_or_raise(caller, permission, ORGANIZATION_ID)

    @router.get("/web-research/activity", response_model=list[WebResearchActivity])
    async def list_web_research_activity(
        user_id: str | None = Query(default=None, min_length=1, max_length=128),
        limit: int = Query(default=50, ge=1, le=200),
        caller: KeycloakUser | None = Depends(_authenticated_user),
        container: PodApplicationContext = Depends(get_pod_container),
    ) -> list[WebResearchActivity]:
        await _web_activity_permission(
            caller, OrganizationPermission.CAN_MANAGE_PLATFORM
        )
        _emit_audit_event(
            container,
            "info",
            "web_research.activity.read",
            outcome="accepted",
            reason="authorized",
            user_id=caller.uid if caller else None,
        )
        store = container.web_research_activity
        return await store.list(user_id=user_id, limit=limit) if store else []

    @router.delete("/web-research/activity/users/{user_id}")
    async def erase_web_research_activity(
        user_id: str,
        caller: KeycloakUser | None = Depends(_authenticated_user),
        container: PodApplicationContext = Depends(get_pod_container),
    ) -> dict[str, int]:
        await _web_activity_permission(
            caller, OrganizationPermission.CAN_ADMINISTER_USERS
        )
        if len(user_id) > 128 or user_id == "*" or "#" in user_id:
            raise HTTPException(status_code=422, detail="invalid_user_id")
        store = container.web_research_activity
        count = await store.erase_user(user_id) if store else 0
        _emit_audit_event(
            container,
            "info",
            "web_research.activity.erased",
            outcome="succeeded",
            reason="user_erasure",
            user_id=caller.uid if caller else None,
        )
        return {"deleted": count}

    @router.get("/templates")
    async def list_agent_templates(
        http_request: Request,
        include_non_public: bool = False,
    ) -> list[_AgentTemplateSummary]:
        """
        Return the executable agent templates registered in this pod.

        Why this endpoint exists:
        - control-plane business admin flows need a read-only catalog of
          executable templates without exposing runtime CRUD or class-path
          authoring

        How to use it:
        - call from control-plane to aggregate template metadata across pods
        - pass `include_non_public=true` to also list internal agents
          (`AgentDefinition.public=False`) for tooling such as the self-test
          harness; the default catalog hides them (see AGENT-VISIBILITY-RFC)

        Example:
        - `GET /fred/agents/v2/agents/templates`
        """

        capability_registry = _capability_registry_of(http_request)
        all_capability_entries: list[CapabilityCatalogEntry] = []
        if capability_registry is not None:
            runtime_config = get_runtime_context().config
            for cap_id in capability_registry.ids():
                manifest = capability_registry.capability(cap_id).manifest
                entry = CapabilityCatalogEntry.from_manifest(
                    manifest,
                    route_base_url=_capability_route_base_url(base_url, cap_id),
                )
                entry.supports_default_activation = _supports_default_activation(
                    manifest, runtime_config
                )
                all_capability_entries.append(entry)
        return [
            _AgentTemplateSummary(
                template_agent_id=definition.agent_id,
                title=definition.role,
                description=definition.description,
                description_by_lang=getattr(definition, "description_by_lang", None),
                kind=definition.execution_category,
                default_tuning=_definition_to_agent_tuning(definition),
                available_mcp_servers=_available_mcp_servers_for_definition(definition),
                available_capabilities=_template_capability_entries(
                    definition, all_capability_entries
                ),
                supports_capabilities=definition.supports_capabilities,
                default_capability_ids=[
                    ref.id for ref in definition.default_mcp_servers
                ],
                max_chat_input_chars=max_chat_input_chars,
            )
            for definition in registry.values()
            if include_non_public or getattr(definition, "public", True)
        ]

    @router.get(
        "/platform-skills",
        response_model=SkillCatalog,
        operation_id="get_runtime_platform_skills",
    )
    async def get_platform_skills(
        caller: KeycloakUser | None = Depends(_authenticated_user),
    ) -> SkillCatalog:
        """Operator inventory of packaged metadata, including disabled entries."""
        config = get_runtime_context().config
        rebac = config.rebac_engine
        if security_enabled:
            if caller is None or rebac is None or not rebac.enabled:
                raise HTTPException(
                    status_code=403, detail="platform_skills_access_denied"
                )
            await rebac.check_user_permission_or_raise(
                caller, OrganizationPermission.CAN_MANAGE_CAPABILITIES, ORGANIZATION_ID
            )
        skills = config.skills
        if skills is None:
            return SkillCatalog(policy_supported=True)
        catalog = skills.catalog
        return catalog.model_copy(
            update={
                "skills": tuple(s for s in catalog.skills if s.builtin),
                "policy_supported": True,
            }
        )

    @router.get(
        "/skills",
        response_model=SkillCatalog,
        operation_id="get_runtime_instance_skills",
    )
    async def get_skills(
        http_request: Request,
        agent_instance_id: str,
        team_id: str,
        metadata_version: int = Query(default=0, ge=0, le=1),
        container: PodApplicationContext = Depends(get_pod_container),
        caller: KeycloakUser | None = Depends(_authenticated_user),
    ) -> Response:
        """List metadata after the same team-use and target checks as execution."""
        from fred_runtime.skills.api import get_instance_skills
        from fred_runtime.skills.policy import legacy_skill_metadata_response

        catalog = await get_instance_skills(
            agent_instance_id,
            team_id,
            caller,
            http_request.headers.get("Authorization"),
            container,
            registry,
        )
        return legacy_skill_metadata_response(
            catalog, metadata_version=metadata_version
        )

    @router.get(
        "/skills/{skill_name}",
        response_model=SkillDetail,
        operation_id="get_runtime_instance_skill_detail",
    )
    async def get_skill_detail(
        http_request: Request,
        skill_name: str,
        agent_instance_id: str,
        team_id: str,
        metadata_version: int = Query(default=0, ge=0, le=1),
        container: PodApplicationContext = Depends(get_pod_container),
        caller: KeycloakUser | None = Depends(_authenticated_user),
    ) -> Response:
        from fred_runtime.skills.api import get_instance_skill_detail
        from fred_runtime.skills.policy import legacy_skill_metadata_response

        detail = await get_instance_skill_detail(
            skill_name,
            agent_instance_id,
            team_id,
            caller,
            http_request.headers.get("Authorization"),
            container,
            registry,
        )
        return legacy_skill_metadata_response(detail, metadata_version=metadata_version)

    @router.get("/mcp-catalog")
    async def get_mcp_catalog() -> _McpCatalogResponse:
        """
        Return the full MCP server catalog declared in mcp_catalog.yaml.

        Why this endpoint exists:
        - control-plane drift detection needs to compare stored instance
          selections against the live pod catalog at listing time
        - returns ALL servers (enabled and disabled) so the caller can
          distinguish "configured but disabled" from "absent from catalog"

        How to use it:
        - call from control-plane agent-instance listing to populate
          catalog_warnings when stored mcp_server_ids are no longer present

        Example:
        - `GET /fred/agents/v2/agents/mcp-catalog`
        """
        mcp_configuration = get_runtime_context().config.mcp_configuration
        if mcp_configuration is None:
            return _McpCatalogResponse(servers=[])
        return _McpCatalogResponse(
            servers=[
                _McpCatalogEntry(
                    id=srv.id,
                    name=srv.name,
                    description=srv.description,
                    enabled=srv.enabled,
                    transport=srv.transport,
                )
                for srv in mcp_configuration.servers
            ]
        )

    @router.get("/models-catalog")
    async def get_models_catalog() -> _ModelCatalogResponse:
        """
        Return this pod's routable models, one entry per distinct model
        identity (OBSERV-02 v3, `AGENT-CAPABILITY-RFC.md` §8.7).

        Why this endpoint exists:
        - control-plane's capability catalog aggregation
          (`aggregate_capability_catalog`) has no other way to learn what
          models this pod can route to — `models_catalog.yaml` is loaded
          only here, for routing, with no prior control-plane consumer.
        - one entry per model identity, not per catalog profile: model
          enablement is independent from the typed usage (`chat` today,
          potentially `embedding` once a production consumer exists).

        A discovered inventory is held from startup so this route never
        advertises a model the router has not loaded. Static-only catalogs
        retain their existing local-file read on each admin request.

        How to use it:
        - call from control-plane's `_model_capabilities_for_source`

        Example:
        - `GET /fred/agents/v2/agents/models-catalog`
        """
        catalog_path = get_runtime_context().config.models_catalog_path
        if not catalog_path:
            return _ModelCatalogResponse(models=[])
        factory = get_runtime_context().config.chat_model_factory
        catalog = _catalog_for_advertisement(
            catalog_path,
            (
                factory.catalog
                if isinstance(factory, RoutedChatModelFactory)
                and factory.catalog is not None
                and factory.catalog.discovery_sources
                else None
            ),
        )
        from ..model_routing import load_model_catalog

        result = _project_model_catalog_response(
            catalog, yaml_catalog=load_model_catalog(catalog_path)
        )
        if isinstance(factory, RoutedChatModelFactory):
            result.active_revision = factory.active_revision_for(
                result.discovery_source_id
            )
        return result

    @router.post("/models-catalog/refresh", response_model=_ModelCatalogResponse)
    async def refresh_models_catalog(
        body: _ModelCatalogRefreshRequest,
        caller: KeycloakUser | None = Depends(_authenticated_user),
    ) -> _ModelCatalogResponse:
        config = get_runtime_context().config
        rebac = config.rebac_engine
        factory = config.chat_model_factory
        catalog = (
            factory.catalog if isinstance(factory, RoutedChatModelFactory) else None
        )
        try:
            source = (
                catalog.discovery_source(body.source_id)
                if catalog is not None
                else None
            )
        except ValueError:
            source = None
        approved_url = f"{source.base_url}/models" if source is not None else None
        allow_url_change = not security_enabled
        if security_enabled:
            if caller is None or rebac is None or not rebac.enabled:
                raise HTTPException(
                    status_code=403, detail="model_discovery_access_denied"
                )
            await rebac.check_user_permission_or_raise(
                caller,
                _model_catalog_refresh_permission(body, approved_url),
                ORGANIZATION_ID,
            )
            if body.models_url is not None and body.models_url != approved_url:
                allow_url_change = True
            if body.preparation_token is not None or body.rollback_token is not None:
                allow_url_change = await rebac.has_user_permission(
                    caller, OrganizationPermission.CAN_MANAGE_PLATFORM, ORGANIZATION_ID
                )
        if not config.models_catalog_path or not isinstance(
            factory, RoutedChatModelFactory
        ):
            raise HTTPException(status_code=409, detail="model_discovery_unavailable")
        if factory.catalog is None or not factory.catalog.discovery_sources:
            raise HTTPException(status_code=409, detail="model_discovery_unconfigured")
        try:
            if body.rollback_token is not None:
                catalog = await factory.rollback_prepared_catalog(
                    body.rollback_token, allow_url_change=allow_url_change
                )
                token = None
            elif body.preparation_token is not None:
                catalog = await factory.activate_prepared_catalog(
                    body.preparation_token,
                    revision=body.revision,
                    allow_url_change=allow_url_change,
                )
                token = None
            elif body.models_url is not None and body.prepare:
                token, catalog = await factory.prepare_catalog(
                    config.models_catalog_path,
                    models_url=body.models_url,
                    source_id=body.source_id,
                )
            elif body.models_url is not None:
                catalog = await factory.refresh_catalog(
                    config.models_catalog_path,
                    models_url=body.models_url,
                    source_id=body.source_id,
                    force=True,
                    allow_url_change=allow_url_change,
                )
                token = None
            else:
                raise HTTPException(
                    status_code=422,
                    detail="models_url or preparation_token is required",
                )
        except ValueError as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from None
        from ..model_routing import load_model_catalog

        result = _project_model_catalog_response(
            catalog,
            yaml_catalog=load_model_catalog(config.models_catalog_path),
            source_id=body.source_id,
        )
        result.preparation_token = token
        result.active_revision = factory.active_revision_for(result.discovery_source_id)
        return result

    @router.get("/models-catalog/detail", response_model=dict[str, Any])
    async def get_discovered_model_detail(
        source_id: str,
        model_id: str,
        caller: KeycloakUser | None = Depends(_authenticated_user),
    ) -> dict[str, Any]:
        config = get_runtime_context().config
        rebac = config.rebac_engine
        if security_enabled:
            if caller is None or rebac is None or not rebac.enabled:
                raise HTTPException(
                    status_code=403, detail="model_discovery_access_denied"
                )
            await rebac.check_user_permission_or_raise(
                caller, OrganizationPermission.CAN_MANAGE_CAPABILITIES, ORGANIZATION_ID
            )
        factory = config.chat_model_factory
        if not isinstance(factory, RoutedChatModelFactory) or factory.catalog is None:
            raise HTTPException(status_code=409, detail="model_discovery_unavailable")
        try:
            return await factory.catalog.fetch_discovered_model_detail(
                source_id=source_id, model_id=model_id
            )
        except ValueError as exc:
            raise HTTPException(
                status_code=404 if str(exc) == "Unknown discovered model" else 502,
                detail=str(exc),
            ) from None

    @router.get("/platform-prompt")
    async def get_platform_prompt_file() -> _PlatformPromptFileResponse:
        """
        Return the two head blocks this pod ships in `config/platform_prompt.json`,
        plus the creation assistant's built-in meta-prompt.

        Why this endpoint exists:
        - the admin UI shows both: the platform prompt an admin edits (this file
          holds the value in force until one is saved to Postgres) and the
          read-only platform instructions. Control-plane serves that page, runs
          in a different container, and so cannot read this pod's filesystem —
          exactly the situation `/agents/models-catalog` already solves for
          `models_catalog.yaml`.
        - without it the admin page would show an empty editor on a fresh
          deployment while agents were already running on this file, which is
          the one thing the page exists to make visible.

        Serves the file parsed once at boot rather than re-reading it, unlike
        `/models-catalog`: the prompt composer uses these same in-memory values
        on every turn, so re-reading here could report a file that agents are
        not actually using until the pod restarts.

        Returns empty strings when the pod shipped no file — the caller
        distinguishes that from an unreachable pod by the HTTP status.

        How to use it:
        - call from control-plane's `_fetch_platform_prompt_file`

        Example:
        - `GET /fred/agents/v2/agents/platform-prompt`
        """
        runtime_config = get_runtime_context().config
        return _PlatformPromptFileResponse(
            platform_prompt=runtime_config.default_platform_prompt or "",
            platform_instructions=runtime_config.platform_instructions or "",
            creation_assistant_prompt=creation_assistant.CREATION_ASSISTANT_SYSTEM_PROMPT,
            creation_assistant_prompt_revised_at=creation_assistant.CREATION_ASSISTANT_REVISED_AT,
        )

    @router.post("/creation-assistant/draft")
    async def draft_agent(
        body: AgentDraftPodRequest,
        http_request: Request,
        caller: KeycloakUser | None = Depends(_authenticated_user),
    ) -> AgentDraftResult:
        """
        Draft an agent system prompt and capability selection from a user's
        plain-language description (`creation_assistant.py`).
        """
        return await creation_assistant.handle_draft_request(
            body,
            caller=caller,
            authorization=http_request.headers.get("Authorization"),
        )

    @router.post("/capabilities/{capability_id}/validate-config")
    async def validate_capability_config(
        capability_id: str,
        http_request: Request,
        caller: KeycloakUser | None = Depends(_authenticated_user),
    ) -> StoredCapabilityConfig:
        """
        Validate one capability's agent-creation config at save time
        (#1974, RFC §3.7–§3.8).

        POST <base_url>/agents/capabilities/{capability_id}/validate-config
        Body: multipart/form-data —
        - `config`: JSON object string, the user's ConfigModel values
        - `team_id`, `agent_instance_id`: optional identity fields
        - any other field: file upload(s) for the `AssetSlot` whose key is the
          field name

        Why this endpoint exists:
        - capability code lives in the pod (RFC §7); agent save in
          control-plane round-trips each selected capability's config here,
          persisting the returned envelope verbatim in `tuning_json`
        - the PLATFORM enforces asset-slot cardinality/extension with generic,
          uniformly-worded 422s BEFORE capability code runs (RFC §3.4); the
          capability's `validate_config` owns content validation, stores asset
          binaries through the KF-backed workspace port, and keeps only the
          storage keys in the stored config — blobs never enter tuning_json
        """

        capability_registry = _capability_registry_of(http_request)
        if capability_registry is None or capability_id not in capability_registry:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Capability '{capability_id}' is not installed on this pod.",
            )
        capability = capability_registry.capability(capability_id)

        form = await http_request.form()
        form_team = form.get("team_id")
        await _require_team(caller, form_team if isinstance(form_team, str) else None)
        raw_config = form.get("config") or "{}"
        if not isinstance(raw_config, str):
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="Field 'config' must be a JSON object string.",
            )
        try:
            config_payload = json.loads(raw_config)
        except json.JSONDecodeError as exc:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=f"Field 'config' is not valid JSON: {exc}",
            ) from exc
        if not isinstance(config_payload, dict):
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="Field 'config' must be a JSON object.",
            )

        scalar_fields = {"config", "team_id", "agent_instance_id"}
        uploads: dict[str, list[UploadedFile]] = {}
        for key in set(form.keys()) - scalar_fields:
            for value in form.getlist(key):
                if not isinstance(value, StarletteUploadFile):
                    raise HTTPException(
                        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                        detail=f"Form field '{key}' must be a file upload.",
                    )
                uploads.setdefault(key, []).append(
                    UploadedFile(
                        filename=value.filename or key,
                        content=await value.read(),
                    )
                )

        # Typed user input first, then the platform's uniform slot gate —
        # capability code runs only after both pass (RFC §3.4).
        try:
            config = capability.ConfigModel.model_validate(config_payload)
        except ValidationError as exc:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=(
                    f"Invalid configuration for capability '{capability_id}': {exc}"
                ),
            ) from exc
        try:
            enforce_asset_slots(capability.manifest, uploads)
        except AssetSlotViolationError as exc:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=str(exc),
            ) from exc

        form_team_id = form.get("team_id")
        form_instance_id = form.get("agent_instance_id")
        team_id = form_team_id if isinstance(form_team_id, str) else None
        auth = http_request.headers.get("Authorization", "")
        access_token = auth.removeprefix("Bearer ").strip() or None
        container = get_pod_container_from_app(http_request.app)
        preparation_enabled = (
            capability_id in container.configuration.preparation.enabled_capabilities
        )
        save_ctx = SaveContext(
            identity=CapabilityIdentity(
                user_id=(caller.uid if caller is not None else None) or "anonymous",
                team_id=team_id or None,
                agent_instance_id=(
                    form_instance_id if isinstance(form_instance_id, str) else None
                )
                or None,
            ),
            services=_build_capability_save_services(
                capability_id=capability_id,
                user_id=(caller.uid if caller is not None else None) or "anonymous",
                team_id=team_id or None,
                access_token=access_token,
                agent_instance_id=(
                    form_instance_id if isinstance(form_instance_id, str) else None
                )
                or None,
                routing=parse_save_routing(http_request.query_params),
                preparation_vision=(
                    SaveVisionAvailabilityClient(
                        container.get_control_plane_http_client(),
                        container.configuration.ai.knowledge_flow_url,
                        access_token,
                    )
                    if preparation_enabled
                    else None
                ),
            ),
            preparation_enabled=preparation_enabled,
        )
        try:
            stored = await capability.validate_config(config, uploads, save_ctx)
        except HTTPException:
            raise
        except (ValidationError, ValueError, CapabilityError) as exc:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=(
                    f"Capability '{capability_id}' rejected the configuration: {exc}"
                ),
            ) from exc
        return StoredCapabilityConfig(
            schema_version=capability.manifest.version,
            config=stored.model_dump(mode="json"),
        )

    def _installed_capability(http_request: Request, capability_id: str):
        capability_registry = _capability_registry_of(http_request)
        if capability_registry is None or capability_id not in capability_registry:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Capability '{capability_id}' is not installed on this pod.",
            )
        return capability_registry.capability(capability_id)

    def _copy_save_ctx(
        http_request: Request,
        caller: KeycloakUser | None,
        capability_id: str,
        team_id: str,
        agent_instance_id: str,
        routing: CapabilitySaveRouting | None = None,
    ) -> SaveContext:
        user_id = (caller.uid if caller is not None else None) or "anonymous"
        auth = http_request.headers.get("Authorization", "")
        access_token = auth.removeprefix("Bearer ").strip() or None
        container = get_pod_container_from_app(http_request.app)
        preparation_enabled = (
            capability_id in container.configuration.preparation.enabled_capabilities
        )
        return SaveContext(
            identity=CapabilityIdentity(
                user_id=user_id,
                team_id=team_id,
                agent_instance_id=agent_instance_id,
            ),
            services=_build_capability_save_services(
                capability_id=capability_id,
                user_id=user_id,
                team_id=team_id,
                access_token=access_token,
                agent_instance_id=agent_instance_id,
                routing=routing,
                preparation_vision=(
                    SaveVisionAvailabilityClient(
                        container.get_control_plane_http_client(),
                        container.configuration.ai.knowledge_flow_url,
                        access_token,
                    )
                    if preparation_enabled
                    else None
                ),
            ),
            preparation_enabled=preparation_enabled,
        )

    @router.post("/capabilities/{capability_id}/copy-config")
    async def copy_capability_config(
        capability_id: str,
        body: CapabilityConfigCopyRequest,
        http_request: Request,
        caller: KeycloakUser | None = Depends(_authenticated_user),
    ) -> CapabilityConfigCopyResult:
        """
        Prepare one capability's stored config for a copied agent instance.

        POST <base_url>/agents/capabilities/{capability_id}/copy-config
        Body: CapabilityConfigCopyRequest — the source envelope, the source and
        target team and agent instance, and optionally the configuration files
        inline (`asset_files`, from `export-config`) instead of the source's.

        Why this endpoint exists:
        - only the pod knows a capability's hidden and nested settings, so the
          pod resets its scope-private settings when the scope changes and
          re-submits its configuration files to the capability's own save in
          the target, with the caller's token on both sides
        - 404 when the capability is not installed here, 422 when it rejects
          the config for the target; the control plane then copies the agent
          without it. `notices` says what an editor must redo in the target.
        """

        capability = _installed_capability(http_request, capability_id)
        # Control-plane requires agent editing in both teams for a copy. A
        # snapshot import sends its files inline and never reads the source.
        if body.asset_files is None:
            await _require_team(caller, body.source_team_id)
        await _require_team(caller, body.target_team_id)
        try:
            return await prepare_capability_copy(
                capability,
                body,
                source_ctx=_copy_save_ctx(
                    http_request,
                    caller,
                    capability_id,
                    body.source_team_id,
                    body.source_agent_instance_id,
                ),
                target_ctx=_copy_save_ctx(
                    http_request,
                    caller,
                    capability_id,
                    body.target_team_id,
                    body.target_agent_instance_id,
                    # The destination team's routing, as validate-config reads it.
                    parse_save_routing(http_request.query_params),
                ),
            )
        except CapabilityCopyRejectedError as exc:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=str(exc),
            ) from exc

    @router.post("/capabilities/{capability_id}/export-config")
    async def export_capability_config(
        capability_id: str,
        body: CapabilityConfigExportRequest,
        http_request: Request,
        caller: KeycloakUser | None = Depends(_authenticated_user),
    ) -> CapabilityConfigExportResult:
        """
        Export one capability's stored config as it would leave its team.

        POST <base_url>/agents/capabilities/{capability_id}/export-config
        Body: CapabilityConfigExportRequest — the envelope, its team and agent
        instance. Response: the upgraded envelope with scope-private settings
        reset and every `AssetKey` file base64-encoded, so a later `copy-config`
        with `asset_files` never reads that team. 404 when the capability is not
        installed here, 422 when the config or one of its files cannot be read.
        """

        capability = _installed_capability(http_request, capability_id)
        try:
            return await prepare_capability_export(
                capability,
                body,
                source_ctx=_copy_save_ctx(
                    http_request,
                    caller,
                    capability_id,
                    body.team_id,
                    body.agent_instance_id,
                ),
            )
        except CapabilityCopyRejectedError as exc:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=str(exc),
            ) from exc

    @router.post("/capabilities/chat-controls")
    async def evaluate_chat_controls(
        body: ChatControlsRequest,
        http_request: Request,
        caller: KeycloakUser | None = Depends(_authenticated_user),
    ) -> ChatControlsResponse:
        """
        Evaluate a batch of capabilities' chat-time controls at session prep
        (#1976, RFC §3.3, §3.7).

        POST <base_url>/agents/capabilities/chat-controls
        Body: ChatControlsRequest — the cache-MISSED capabilities and their
        verbatim stored slices.
        Response: ChatControlsResponse — one result per requested capability
        (its installed version, the ordered controls, or a per-entry error).

        Why this endpoint exists:
        - capability code lives in the pod (RFC §7); chat controls are a
          COMPUTED projection of a capability's stored config, so control-plane
          asks the instance's pod to evaluate `chat_controls(config)` at prep
          and caches the result cache-aside — nothing derived is persisted
          (RFC §3.7). A pod deploy bumps `manifest.version`, so stale
          control-plane entries miss and recompute; no recompute-all migration.
        - it reuses the same bearer the pod validates for `/agents/*`; no proxy.
        """

        del caller  # identity not needed: chat_controls takes config only (§3.3)
        capability_registry = _capability_registry_of(http_request)
        if capability_registry is None:
            return ChatControlsResponse(results=[])
        return evaluate_chat_controls_batch(capability_registry, body)

    @router.post("/capabilities/readiness")
    async def evaluate_capability_readiness(
        body: _ReadinessRequest,
        http_request: Request,
        caller: KeycloakUser | None = Depends(_authenticated_user),
    ) -> _ReadinessResponse:
        """
        Ask each capability whether one instance's saved slice can serve turns
        yet. Control-plane maps pending/failed to the `capability_pending`
        suspension after a save, in its sweep and on an editor's re-check.
        """

        # Any member who lists the team's agents may re-check them.
        await _require_team(
            caller,
            body.team_id,
            TeamPermission.CAN_USE_TEAM_AGENTS,
            "You cannot use the agents of this team.",
        )
        capability_registry = _capability_registry_of(http_request)
        if capability_registry is None:
            return _ReadinessResponse()
        identity = CapabilityIdentity(
            user_id=(caller.uid if caller is not None else None) or "anonymous",
            team_id=body.team_id,
            agent_instance_id=body.agent_instance_id,
        )
        results: list[_ReadinessResult] = []
        preparation_enabled = frozenset(
            get_runtime_context().config.preparation_capabilities
        )
        for item in body.items:
            if item.capability_id not in capability_registry:
                continue
            capability = capability_registry.capability(item.capability_id)
            if (
                item.capability_id in preparation_enabled
                and capability.manifest.preparation is not None
            ):
                results.append(
                    _ReadinessResult(capability_id=item.capability_id, state="ready")
                )
                continue
            try:
                stored = (
                    capability.StoredConfigModel.model_validate(item.stored.config)
                    if item.stored.schema_version == capability.manifest.version
                    else capability.upgrade_config(
                        item.stored.config, item.stored.schema_version
                    )
                )
            except Exception:
                # A slice that no longer parses is config health's verdict.
                logger.warning(
                    "[capability-readiness] unreadable slice for '%s' on instance %s",
                    item.capability_id,
                    body.agent_instance_id,
                    exc_info=True,
                )
                continue
            try:
                verdict = await capability.readiness(stored, identity)
            except Exception:
                # Omitted would read as ready: a hook that failed keeps it pending.
                logger.warning(
                    "[capability-readiness] readiness hook of '%s' failed on "
                    "instance %s",
                    item.capability_id,
                    body.agent_instance_id,
                    exc_info=True,
                )
                verdict = CapabilityReadiness(state="pending")
            results.append(
                _ReadinessResult(
                    capability_id=item.capability_id,
                    state=verdict.state,
                    detail=verdict.detail,
                )
            )
        return _ReadinessResponse(results=results)

    @router.get("/sessions")
    async def list_sessions(
        http_request: Request,
        caller: KeycloakUser | None = Depends(_authenticated_user),
        user_id: str | None = None,
        container: PodApplicationContext = Depends(get_pod_container),
    ) -> list[str]:
        """
        Return the session IDs for the authenticated user, most recent first.

        GET <configured base_url>/agents/sessions
        Authorization: Bearer <user JWT>

        Security: user identity is always extracted from the JWT token.
        The user_id query parameter is accepted only in dev mode (security
        disabled) for CLI convenience; it is ignored when security is enabled.
        """
        history_store = get_runtime_context().config.history_store
        if history_store is None:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="No history store configured — session listing is unavailable.",
            )
        effective_uid = caller.uid if caller is not None else user_id
        if effective_uid is None:
            return []
        if isinstance(history_store, PostgresHistoryStore):
            return await history_store.list_sessions(
                user_id=effective_uid,
                hidden_sessions=partial(
                    hidden_managed_sessions,
                    container,
                    http_request.headers.get("Authorization"),
                ),
            )
        return await history_store.list_sessions(user_id=effective_uid)

    @router.get(
        "/sessions/{session_id}/messages",
        response_model=list[ChatMessage],
    )
    async def get_session_messages(
        session_id: str,
        http_request: Request,
        caller: KeycloakUser | None = Depends(_authenticated_user),
        container: PodApplicationContext = Depends(get_pod_container),
    ) -> list[ChatMessage]:
        """
        Return the conversation history for a session as a flat message list.

        GET <configured base_url>/agents/sessions/{session_id}/messages
        Authorization: Bearer <user JWT>

        Security: only rows belonging to the authenticated user are returned.
        Returns [] when the session does not exist or belongs to another user —
        callers cannot distinguish the two cases by design.

        Returns 503 when no history store is configured (stateless pod mode).
        """
        history_store = get_runtime_context().config.history_store
        if history_store is None:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="No history store configured — session history is unavailable.",
            )
        caller_uid = caller.uid if caller is not None else None
        if workspace_owner and is_managed_fork_session_id(session_id):
            caller_uid = _history_owner(workspace_owner)
        if isinstance(history_store, PostgresHistoryStore):
            messages = await history_store.get(
                session_id=session_id,
                user_id=caller_uid,
                hidden_sessions=partial(
                    hidden_managed_sessions,
                    container,
                    http_request.headers.get("Authorization"),
                ),
            )
        else:
            messages = await history_store.get(
                session_id=session_id, user_id=caller_uid
            )
        if (
            caller_uid
            and messages
            and is_managed_fork_session_id(session_id)
            and isinstance(history_store, PostgresHistoryStore)
        ):
            prefix = http_request.url.path.rsplit("/", 1)[0]
            registry = _capability_registry_of(http_request)
            anchor_rank = await history_store.inherited_final_rank(
                session_id, caller_uid
            )
            inherited = [
                message
                for message in messages
                if anchor_rank is not None and message.rank <= anchor_rank
            ]
            if inherited:
                scope = await history_store.conversation_workspace_scope(
                    session_id, caller_uid
                )
                copies = (
                    await history_store.office_export_paths(session_id, caller_uid)
                    or {}
                )
                scope_office_links(
                    inherited,
                    prefix,
                    workspace_owner or caller_uid,
                    scope,
                    copies,
                )
            if registry is not None and inherited:
                anchored = dict(
                    await history_store.editing_version_anchors(session_id, caller_uid)
                )
                versions = await history_store.editing_versions(session_id, caller_uid)
                delivered: set[str] = set()
                for message in inherited:
                    for version in anchored.get(message.rank, {}).get(
                        EDITING_VERSIONS_KEY, []
                    ):
                        cap_id = versions.get(version, "")
                        if version in delivered or cap_id not in registry:
                            continue
                        export = registry.capability(cap_id).conversation_export
                        if export:
                            delivered.add(version)
                            message.metadata.ui_parts.append(
                                {
                                    "type": "link",
                                    "kind": "download",
                                    "title": export[0],
                                    "file_name": export[0],
                                    "mime": export[1],
                                    "href": f"{prefix}/edition/{version}",
                                }
                            )
        return await _annotate_hitl_availability(messages)

    @router.get(
        "/sessions/{session_id}/office/{rank}/{index}/{field}", include_in_schema=False
    )
    async def get_conversation_office_export(
        session_id: str,
        rank: int,
        index: int,
        field: str,
        http_request: Request,
        caller: KeycloakUser = Depends(require_own_credential_or_service),
        container: PodApplicationContext = Depends(get_pod_container),
    ) -> RedirectResponse:
        history = get_runtime_context().config.history_store
        if not isinstance(history, PostgresHistoryStore) or index < 0:
            raise HTTPException(404)
        history_owner = _history_owner(caller.uid)
        rows = await history.get(
            session_id,
            history_owner,
            rank=rank,
            hidden_sessions=partial(
                hidden_managed_sessions,
                container,
                http_request.headers.get("Authorization"),
            ),
        )
        parts = (rows[0].metadata.ui_parts or []) if rows else []
        scope = (
            await history.conversation_workspace_scope(session_id, history_owner)
            if index < len(parts)
            else None
        )
        href = (
            office_export_href(parts[index], field, caller.uid, scope)
            if scope is not None
            else None
        )
        if href is None:
            raise HTTPException(404)
        copies = await history.office_export_paths(session_id, history_owner) or {}
        if href not in copies:
            raise HTTPException(404)
        return RedirectResponse(copies[href])

    @router.get("/sessions/{session_id}/edition/{version}", include_in_schema=False)
    async def download_conversation_editing_version(
        session_id: str,
        version: str,
        http_request: Request,
        caller: KeycloakUser = Depends(require_own_credential_or_service),
        container: PodApplicationContext = Depends(get_pod_container),
    ) -> Response:
        history = get_runtime_context().config.history_store
        registry = _capability_registry_of(http_request)
        if (
            not isinstance(history, PostgresHistoryStore)
            or registry is None
            or session_id
            in await hidden_managed_sessions(
                container, http_request.headers.get("Authorization"), [session_id]
            )
        ):
            raise HTTPException(404)
        owner = (
            _history_owner(caller.uid)
            if is_managed_fork_session_id(session_id)
            else caller.uid
        )
        snapshot = await history.editing_version(session_id, owner, version)
        if snapshot is None or snapshot.capability_id not in registry:
            raise HTTPException(404)
        capability = registry.capability(snapshot.capability_id)
        export = capability.conversation_export
        if export is None:
            raise HTTPException(404)
        data = await capability.render_conversation_version(session_id, snapshot.state)
        if data is None:
            raise HTTPException(404)
        return Response(
            data,
            media_type=export[1],
            headers={"Content-Disposition": f'attachment; filename="{export[0]}"'},
        )

    @router.delete(
        "/sessions/{session_id}",
        status_code=status.HTTP_200_OK,
    )
    async def delete_session_history(
        session_id: str,
        http_request: Request,
        erasure: tuple[KeycloakUser | None, bool] = Depends(_authorize_erasure),
        container: PodApplicationContext = Depends(get_pod_container),
    ) -> dict[str, int]:
        """
        Permanently delete history rows for a session.

        DELETE <base_url>/agents/sessions/{session_id}

        Security: only rows belonging to the authenticated user are deleted.
        Returns {"deleted": 0} when the session does not exist or belongs to
        another user — callers cannot distinguish the two cases by design.

        Checkpoint state is NOT touched; delete separately via
        DELETE /agents/checkpoints/{session_id} if required.

        Returns 503 when no history store is configured.
        """
        history_store = get_runtime_context().config.history_store
        if history_store is None:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="No history store configured — session history is unavailable.",
            )
        caller, platform = erasure
        caller_uid = caller.uid if caller is not None else None
        if platform:
            # Platform admin (e.g. CTRLP-12 lifecycle erase-at-expiry): delete every
            # row for the session, not just the caller's — ownership is waived,
            # authentication stays enforced upstream.
            caller_uid = None
        elif await owner_hidden_sessions(
            container,
            caller_uid,
            http_request.headers.get("Authorization"),
            [session_id],
        ):
            return {"deleted": 0}
        registry = _capability_registry_of(http_request)
        if isinstance(history_store, PostgresHistoryStore) and registry:
            count = await history_store.delete_session(
                session_id=session_id,
                user_id=caller_uid,
                cleanup_editing_state=lambda session: erase_editing_state(
                    session, session_id, registry
                ),
            )
        else:
            count = await history_store.delete_session(
                session_id=session_id, user_id=caller_uid
            )
        return {"deleted": count}

    @router.delete(
        "/sessions/{session_id}/filesystem",
        response_model=_ConversationFilesystemPurgeResponse,
    )
    async def delete_session_filesystem(
        session_id: str,
        http_request: Request,
        erasure: tuple[KeycloakUser | None, bool] = Depends(_authorize_erasure),
        container: PodApplicationContext = Depends(get_pod_container),
    ) -> _ConversationFilesystemPurgeResponse:
        """Idempotently erase the runtime-owned files for one conversation.

        DELETE <base_url>/agents/sessions/{session_id}/filesystem

        This is an internal lifecycle endpoint, not a general file API.  It
        removes the code-owned conversation files and private trace artifacts.
        Ownership follows checkpoint deletion: an owner may erase their own
        conversation and a platform runtime administrator may erase any
        conversation; both depend on history as the ownership oracle.
        """
        caller, platform = erasure
        caller_uid = caller.uid if caller is not None else None
        history_store = _get_history_store_for_owned_access(caller)
        if not platform and (
            (
                caller_uid is not None
                and history_store is not None
                and not await history_store.session_belongs_to_user(
                    session_id, caller_uid
                )
            )
            or await owner_hidden_sessions(
                container,
                caller_uid,
                http_request.headers.get("Authorization"),
                [session_id],
            )
        ):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Access denied.",
            )

        runtime_config = get_runtime_context().config
        if runtime_config.filesystem is None:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="No conversation filesystem configured — storage is unavailable.",
            )
        try:
            filesystem = ConversationFilesystemService(
                runtime_config.filesystem,
                session_id,
                quotas=(
                    runtime_config.conversation_filesystem_quotas
                    if runtime_config.conversation_filesystem_quotas is not None
                    else ConversationFilesystemQuotaConfig()
                ),
                kpi=runtime_config.kpi_writer,
            )
            await filesystem.purge_namespace("scratchpad")
            await filesystem.purge_namespace(".deep")
            if is_managed_fork_session_id(session_id):
                await erase_office_copies(
                    session_id,
                    http_request.headers.get("Authorization", ""),
                    workload=fork_workload,
                )
            trace_client = container.conversation_trace_client
            trace_store = trace_client.artifacts if trace_client is not None else None
            await (
                trace_store or TraceHttpArtifactStore(runtime_config.filesystem)
            ).erase(session_id)
        except ConversationScratchpadInvalidPathError as exc:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="Invalid session identifier.",
            ) from exc
        except Exception as exc:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Conversation filesystem storage is unavailable.",
            ) from exc
        return _ConversationFilesystemPurgeResponse(purged=True)

    # ------------------------------------------------------------------
    # Checkpoint admin endpoints
    # ------------------------------------------------------------------

    def _get_checkpointer():
        cp = get_runtime_context().config.checkpointer
        if cp is None:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="No checkpointer configured — storage is unavailable.",
            )
        return cp

    async def _authorize_conversation_fork(
        request: Request,
        caller: KeycloakUser = Depends(require_own_credential_or_service),
    ) -> None:
        if not await fork_workload.accepts(request, caller):
            raise HTTPException(status_code=403, detail="fork_service_required")

    def _fork_definition(
        request: _ConversationForkScope,
    ) -> ReActAgentDefinition | GraphAgentDefinition:
        _refuse_reserved_session_id(request.source_session_id)
        definition = registry.get(request.template_id)
        if definition is None:
            raise HTTPException(status_code=409, detail="fork_agent_unavailable")
        return definition

    def _fork_checkpointer() -> FredSqlCheckpointer:
        checkpointer = _get_checkpointer()
        if not isinstance(checkpointer, FredSqlCheckpointer):
            raise HTTPException(status_code=503, detail="fork_storage_unavailable")
        return checkpointer

    @router.post(
        "/internal/conversation-fork-anchors",
        include_in_schema=False,
        dependencies=[Depends(_authorize_conversation_fork)],
    )
    async def get_conversation_fork_anchors(
        request: _ConversationForkAnchorsRequest,
    ) -> list[str]:
        definition = _fork_definition(request)
        try:
            return await list_runtime_fork_anchors(
                _fork_checkpointer(),
                source=request.source_session_id,
                user_id=_history_owner(request.owner_user_id),
                team_id=request.team_id,
                agent_instance_id=request.agent_instance_id,
                graph=isinstance(definition, GraphAgentDefinition),
                exchange_id=request.exchange_id,
            )
        except (ManagedSessionWriteBusy, SQLPoolTimeout, TimeoutError) as exc:
            raise HTTPException(
                status_code=503, detail="fork_anchors_unavailable"
            ) from exc

    @router.post(
        "/internal/conversation-forks",
        include_in_schema=False,
        dependencies=[Depends(_authorize_conversation_fork)],
    )
    async def copy_conversation_fork(
        request: _ConversationForkCopyRequest,
        http_request: Request,
    ) -> RuntimeForkReceipt:
        """Prepare a target reserved for this owner by the Control Plane."""
        definition = _fork_definition(request)
        if not is_managed_fork_session_id(request.target_session_id):
            raise HTTPException(422, "invalid_fork_target")
        try:
            receipt = await copy_managed_runtime_fork(
                _fork_checkpointer(),
                source=request.source_session_id,
                target=request.target_session_id,
                exchange_id=request.exchange_id,
                user_id=_history_owner(request.owner_user_id),
                team_id=request.team_id,
                agent_instance_id=request.agent_instance_id,
                graph=isinstance(definition, GraphAgentDefinition),
                reconcile_only=request.reconcile_only,
                attachment_ids=request.attachment_ids,
                attachment_created_at=request.attachment_created_at,
                capability_registry=_capability_registry_of(http_request),
            )
            history = getattr(get_runtime_context().config, "history_store", None)
            if isinstance(history, PostgresHistoryStore):
                failure = await prepare_office_copies(
                    history,
                    request.source_session_id,
                    request.target_session_id,
                    request.owner_user_id,
                    request.team_id,
                    request.agent_instance_id,
                    receipt.final_rank,
                    http_request.headers.get("Authorization", ""),
                    workload=fork_workload,
                    history_owner=_history_owner(request.owner_user_id),
                )
                if failure:
                    raise ConversationForkUnavailable(failure)
            return receipt
        except httpx.HTTPError as exc:
            raise HTTPException(503, "office_copy_retryable") from exc
        except ConversationForkUnavailable as exc:
            error = str(exc)
            raise HTTPException(
                status_code=503 if error == "target_busy" else 409, detail=error
            ) from exc
        except (ManagedSessionWriteBusy, SQLPoolTimeout, TimeoutError) as exc:
            raise HTTPException(status_code=503, detail="fork_copy_retryable") from exc
        except DBAPIError as exc:
            if exc.connection_invalidated or getattr(exc.orig, "sqlstate", None) in {
                "40001",
                "40P01",
                "55P03",
                "57014",
            }:
                raise HTTPException(
                    status_code=503, detail="fork_copy_retryable"
                ) from exc
            raise

    def _get_history_store_for_owned_access(
        caller: KeycloakUser | None,
    ) -> HistoryStorePort | None:
        """Return the history store used as ownership oracle, failing closed.

        Why this helper exists:
        - checkpoint tables do not carry user_id, so ownership checks depend on
          the history store
        - when security is enabled, proceeding without that oracle would leak
          checkpoint visibility across users

        How to use it:
        - call from checkpoint endpoints before listing or mutating per-session
          checkpoint data
        """
        if caller is None:
            return None
        history_store = get_runtime_context().config.history_store
        if history_store is None:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail=(
                    "No history store configured — ownership checks are unavailable."
                ),
            )
        return history_store

    @router.get("/checkpoints")
    async def list_checkpoint_threads(
        http_request: Request,
        caller: KeycloakUser | None = Depends(_authenticated_user),
        limit: int = 100,
        container: PodApplicationContext = Depends(get_pod_container),
    ) -> list[_CheckpointThreadSummary]:
        """
        List all checkpoint threads stored in this pod, newest first.

        GET <base_url>/agents/checkpoints?limit=<n>

        Returns one summary row per session_id with:
        - checkpoint count and timestamps (first / latest)
        - total size of checkpoint pointer structures (checkpoint_bytes_total)
        - total channel-state blob count and bytes for the thread (blob_*)
        - pending uncommitted write count

        Blob bytes are aggregated at thread level because LangGraph deduplicates
        blobs by (channel, version) — the same blob version may be referenced
        by multiple checkpoints in the same thread.

        Returns 503 when the pod has no persistent storage configured.
        """
        from sqlalchemy import desc, func, select

        cp = _get_checkpointer()
        await cp._ensure_tables()
        ct = cp.checkpoints_table
        bt = cp.blobs_table
        wt = cp.writes_table

        async with cp.store.begin() as conn:
            # Subquery: blob aggregates per thread (deduped by channel/version)
            blob_sub = (
                select(
                    bt.c.thread_id,
                    func.count(bt.c.version).label("blob_cnt"),
                    func.sum(func.length(bt.c.value_blob)).label("blob_bytes"),
                )
                .group_by(bt.c.thread_id)
                .subquery("blob_agg")
            )
            # Subquery: pending write count per thread
            write_sub = (
                select(
                    wt.c.thread_id,
                    func.count(wt.c.idx).label("write_cnt"),
                )
                .group_by(wt.c.thread_id)
                .subquery("write_agg")
            )
            stmt = (
                select(
                    ct.c.thread_id,
                    func.count(ct.c.checkpoint_id).label("cnt"),
                    func.min(ct.c.created_at).label("first"),
                    func.max(ct.c.created_at).label("latest"),
                    func.sum(func.length(ct.c.checkpoint_blob)).label("cp_bytes"),
                    blob_sub.c.blob_cnt,
                    blob_sub.c.blob_bytes,
                    write_sub.c.write_cnt,
                )
                .outerjoin(blob_sub, blob_sub.c.thread_id == ct.c.thread_id)
                .outerjoin(write_sub, write_sub.c.thread_id == ct.c.thread_id)
                .group_by(
                    ct.c.thread_id,
                    blob_sub.c.blob_cnt,
                    blob_sub.c.blob_bytes,
                    write_sub.c.write_cnt,
                )
                .order_by(desc(func.max(ct.c.created_at)))
                .limit(limit)
            )
            rows = (await conn.execute(stmt)).fetchall()

        # Scope to the caller's own sessions using the history store as the
        # ownership oracle (checkpoint tables carry no user_id column).
        caller_uid = caller.uid if caller is not None else None
        history_store = _get_history_store_for_owned_access(caller)
        if caller_uid is not None and history_store is not None:
            owned = set(await history_store.list_sessions(user_id=caller_uid))
            rows = [r for r in rows if str(r.thread_id) in owned]
        thread_sessions = {
            str(row.thread_id): str(row.thread_id).partition(SESSION_ID_RESERVED_CHAR)[
                0
            ]
            for row in rows
        }
        hidden = await owner_hidden_sessions(
            container,
            caller_uid,
            http_request.headers.get("Authorization"),
            list(dict.fromkeys(thread_sessions.values())),
        )
        rows = [r for r in rows if thread_sessions[str(r.thread_id)] not in hidden]

        return [
            _CheckpointThreadSummary(
                session_id=str(row.thread_id),
                checkpoint_count=int(row.cnt),
                first_created_at=str(row.first) if row.first else None,
                latest_created_at=str(row.latest) if row.latest else None,
                checkpoint_bytes_total=int(row.cp_bytes or 0),
                blob_count=int(row.blob_cnt or 0),
                blob_bytes_total=int(row.blob_bytes or 0),
                pending_write_count=int(row.write_cnt or 0),
            )
            for row in rows
        ]

    @router.get("/checkpoints/_stats", dependencies=_auth_deps)
    async def get_checkpoint_storage_stats() -> _CheckpointStorageStats:
        """
        Return aggregate storage statistics across all three checkpointer tables.

        GET <base_url>/agents/checkpoints/_stats

        Reports thread count, checkpoint count, blob count, pending write count,
        and approximate byte sizes for the checkpoint and blob tables.
        Useful to assess storage growth before planning a purge strategy.

        Returns 503 when the pod has no persistent storage configured.
        """
        from sqlalchemy import func, select

        cp = _get_checkpointer()
        await cp._ensure_tables()
        ct, bt, wt = cp.checkpoints_table, cp.blobs_table, cp.writes_table

        async with cp.store.begin() as conn:
            thread_count = (
                await conn.execute(select(func.count(func.distinct(ct.c.thread_id))))
            ).scalar() or 0

            cp_count = (
                await conn.execute(select(func.count(ct.c.checkpoint_id)))
            ).scalar() or 0

            cp_bytes = (
                await conn.execute(select(func.sum(func.length(ct.c.checkpoint_blob))))
            ).scalar() or 0

            blob_count = (
                await conn.execute(select(func.count(bt.c.version)))
            ).scalar() or 0

            blob_bytes = (
                await conn.execute(select(func.sum(func.length(bt.c.value_blob))))
            ).scalar() or 0

            write_count = (
                await conn.execute(select(func.count(wt.c.idx)))
            ).scalar() or 0

        return _CheckpointStorageStats(
            thread_count=int(thread_count),
            checkpoint_count=int(cp_count),
            blob_count=int(blob_count),
            pending_write_count=int(write_count),
            checkpoint_bytes_approx=int(cp_bytes),
            blob_bytes_approx=int(blob_bytes),
        )

    @router.get("/checkpoints/{session_id}")
    async def get_checkpoint_thread(
        session_id: str,
        http_request: Request,
        caller: KeycloakUser | None = Depends(_authenticated_user),
        container: PodApplicationContext = Depends(get_pod_container),
    ) -> _CheckpointThreadDetail:
        """
        Return all checkpoints for one session, newest first.

        GET <base_url>/agents/checkpoints/{session_id}

        Each entry includes:
        - checkpoint_id, parent_checkpoint_id, created_at
        - step and source from metadata (LangGraph turn progression)
        - node_names: which graph node(s) produced output at this step
          (empty for source="input", i.e. human-turn ingestion checkpoints)
        - checkpoint_bytes: size of the checkpoint pointer structure blob
        - pending_write_count: uncommitted writes for this checkpoint_id
        - raw metadata dict for full inspection

        Blobs (channel state) are NOT deserialized — use checkpoint_bytes to
        understand the pointer structure cost.  Session-level blob totals are
        in the /checkpoints listing.

        Returns 503 when no checkpointer is configured.
        Returns an empty checkpoints list when the session has no rows.
        Returns 403 when the session does not belong to the authenticated user.
        """
        _refuse_reserved_session_id(session_id)
        caller_uid = caller.uid if caller is not None else None
        history_store = _get_history_store_for_owned_access(caller)
        if (
            caller_uid is not None
            and history_store is not None
            and not await history_store.session_belongs_to_user(session_id, caller_uid)
        ) or await owner_hidden_sessions(
            container,
            caller_uid,
            http_request.headers.get("Authorization"),
            [session_id],
        ):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Access denied.",
            )

        from sqlalchemy import desc, func, select

        cp = _get_checkpointer()
        await cp._ensure_tables()
        ct = cp.checkpoints_table
        wt = cp.writes_table
        # Also the session's LangGraph-native graph threads (graph_thread_id).
        derived_prefix = graph_thread_prefix(session_id)

        async with cp.store.begin() as conn:
            # Subquery: pending write count per checkpoint_id in this session
            write_sub = (
                select(
                    wt.c.checkpoint_id,
                    func.count(wt.c.idx).label("write_cnt"),
                )
                .where(cp.session_threads(wt.c.thread_id, session_id, derived_prefix))
                .group_by(wt.c.checkpoint_id)
                .subquery("write_agg")
            )
            rows = (
                await conn.execute(
                    select(
                        ct.c.checkpoint_id,
                        ct.c.parent_checkpoint_id,
                        ct.c.created_at,
                        ct.c.metadata_json,
                        func.length(ct.c.checkpoint_blob).label("cp_bytes"),
                        write_sub.c.write_cnt,
                    )
                    .outerjoin(
                        write_sub,
                        write_sub.c.checkpoint_id == ct.c.checkpoint_id,
                    )
                    .where(
                        cp.session_threads(ct.c.thread_id, session_id, derived_prefix)
                    )
                    .order_by(desc(ct.c.created_at), desc(ct.c.checkpoint_id))
                )
            ).fetchall()

        def _node_names(meta: dict[str, Any]) -> list[str]:
            writes = meta.get("writes") or {}
            if isinstance(writes, dict):
                return [k for k in writes if k != "__error__"]
            return []

        return _CheckpointThreadDetail(
            session_id=session_id,
            checkpoints=[
                _CheckpointEntry(
                    checkpoint_id=str(row.checkpoint_id),
                    parent_checkpoint_id=(
                        str(row.parent_checkpoint_id)
                        if row.parent_checkpoint_id
                        else None
                    ),
                    created_at=str(row.created_at) if row.created_at else None,
                    step=meta.get("step"),
                    source=meta.get("source"),
                    node_names=_node_names(meta),
                    checkpoint_bytes=int(row.cp_bytes or 0),
                    pending_write_count=int(row.write_cnt or 0),
                    metadata=dict(meta),
                )
                for row in rows
                for meta in [dict(row.metadata_json or {})]
            ],
        )

    @router.delete(
        "/checkpoints/{session_id}",
        status_code=status.HTTP_200_OK,
    )
    async def delete_checkpoint_thread(
        session_id: str,
        http_request: Request,
        erasure: tuple[KeycloakUser | None, bool] = Depends(_authorize_erasure),
        container: PodApplicationContext = Depends(get_pod_container),
    ) -> dict[str, int]:
        """
        Purge all checkpoint data for one session.

        DELETE <base_url>/agents/checkpoints/{session_id}

        Security: the session must belong to the authenticated user.
        Returns 403 when ownership cannot be confirmed via the history store.

        Deletes all rows in the checkpoints, blobs, and writes tables.
        History store rows are NOT deleted — use DELETE /sessions/{session_id}
        to remove those separately.

        Returns {"deleted": n} (n = checkpoint rows removed) on success,
        403 when not owned, 503 when no checkpointer.
        """
        caller, platform = erasure
        _refuse_reserved_session_id(session_id)
        caller_uid = caller.uid if caller is not None else None
        history_store = _get_history_store_for_owned_access(caller)
        cp = _get_checkpointer()
        runtime_history = get_runtime_context().config.history_store
        fenced_history = (
            runtime_history
            if http_request.headers.get(SESSION_ERASURE_HEADER) == "true"
            and isinstance(runtime_history, PostgresHistoryStore)
            else None
        )
        if fenced_history is not None and not platform and security_enabled:
            accepted = await hidden_managed_sessions(
                container,
                http_request.headers.get("Authorization"),
                [session_id],
                erasing_only=True,
            )
            if session_id not in accepted:
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN, detail="Access denied."
                )
        if not platform and await owner_hidden_sessions(
            container,
            caller_uid,
            http_request.headers.get("Authorization"),
            [session_id],
        ):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN, detail="Access denied."
            )
        # Also the session's LangGraph-native graph threads (graph_thread_id).
        derived_prefix = graph_thread_prefix(session_id)
        if not platform and caller_uid is not None and history_store is not None:
            owns_history = await history_store.session_belongs_to_user(
                session_id, caller_uid
            )
            if (
                fenced_history is not None
                and await fenced_history.session_has_other_owner(session_id, caller_uid)
            ):
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN, detail="Access denied."
                )
            if fenced_history is not None or not owns_history:
                owners = (
                    await cp.session_thread_owners(
                        session_id, derived_prefix=derived_prefix
                    )
                    if isinstance(cp, FredSqlCheckpointer)
                    else None
                )
                if not owns_history and owners is None:
                    raise HTTPException(
                        status_code=status.HTTP_403_FORBIDDEN, detail="Access denied."
                    )
                if owners and any(
                    owner != caller_uid and (owner is not None or not owns_history)
                    for owner in owners.values()
                ):
                    raise HTTPException(
                        status_code=status.HTTP_403_FORBIDDEN, detail="Access denied."
                    )
                if owners == {} and not owns_history and fenced_history is None:
                    return {"deleted": 0}
        if fenced_history is not None:
            await fenced_history.fence_managed_session_erasure(session_id)
        if isinstance(cp, FredSqlCheckpointer):
            deleted = await cp.adelete_session_threads(
                session_id, derived_prefix=derived_prefix
            )
        else:
            deleted = await cp.adelete_thread(session_id)
        return {"deleted": deleted}

    @router.post(
        "/context",
        operation_id="conversation_context",
        dependencies=[Depends(_declare_grant_parameters)],
    )
    async def conversation_context(
        body: ConversationContextRequest,
        http_request: Request,
        authenticated_user: KeycloakUser | AssertedUser | None = Depends(
            _execution_subject
        ),
        container: PodApplicationContext = Depends(get_pod_container),
    ) -> ConversationContextUsage:
        """Inspect or compact a supported managed session without starting a chat turn."""
        commit_before = time.monotonic() + 30 if body.compact else None
        if body.compact and not body.session_id:
            raise HTTPException(422, "context_session_required")
        try:
            request = body.execution_target()
        except ValueError as exc:
            raise HTTPException(422, "invalid_context_request") from exc
        access_token = (
            http_request.headers.get("Authorization", "")
            .removeprefix("Bearer ")
            .strip()
            or None
        )
        _, target = await _authorize_and_resolve(
            request,
            authenticated_user=authenticated_user,
            container=container,
            registry=registry,
            access_token=access_token,
            capability_registry=_capability_registry_of(http_request),
        )
        try:
            return await _operate_managed_context(
                body, request, target, container, commit_before=commit_before
            )
        finally:
            _discard_run_record(target.credential_provider)

    @router.post(
        "/execute",
        operation_id="execute_agent",
        dependencies=[Depends(_declare_grant_parameters)],
        response_model=RuntimeEvent | _RuntimeErrorPayload,
        response_model_exclude={
            "content_notice",
            "content_context",
            "content_policy_reason",
        },
    )
    async def execute(
        request: RuntimeExecuteRequest,
        http_request: Request,
        authenticated_user: KeycloakUser | AssertedUser | None = Depends(
            _execution_subject
        ),
        container: PodApplicationContext = Depends(get_pod_container),
    ) -> RuntimeEvent | _RuntimeErrorPayload:
        """
        Execute one agent turn and return the terminal RuntimeEvent as JSON.

        POST <configured base_url>/agents/execute
        Authorization: Bearer <user JWT>
        Body: RuntimeExecuteRequest (agent_instance_id + runtime_context.team_id for managed exec)
        Response: application/json containing the terminal runtime payload

        Security (RUNTIME-07 rev. 2 — the pod is the execution authority):
        - Identity is the caller's Keycloak JWT (validated against Keycloak JWKS).
        - Authorization is a pod-side OpenFGA check on runtime_context.team_id,
          enforced per request. There is NO control-plane-signed grant.
        - Managed instances resolve their template+tuning from the control-plane
          team-scoped binding (config only).

        Architectural note:
        - This endpoint does not implement pod discovery or routing.
          Those concerns belong to Kubernetes Service, Ingress, and Argo CD.
        """
        _enforce_chat_input_limit(request)
        auth = http_request.headers.get("Authorization", "")
        access_token = auth.removeprefix("Bearer ").strip() or None

        turn_start = time.monotonic()
        internal_req, target = await _authorize_and_resolve(
            request,
            authenticated_user=authenticated_user,
            container=container,
            registry=registry,
            access_token=access_token,
            trace_binding=True,
            capability_registry=_capability_registry_of(http_request),
        )
        try:
            exchange_id = await _resolve_exchange_id(
                resume_payload=internal_req.resume_payload,
                session_id=request.effective_session_id(),
                history_store=get_runtime_context().config.history_store,
                continuing=internal_req.interrupted_action == "continue",
                graph_request=internal_req
                if isinstance(target.definition, GraphAgentDefinition)
                else None,
            )
            _enforce_turn_options(
                request, target, _capability_registry_of(http_request)
            )
            await _require_pending_opening_message(
                internal_req,
                request.effective_session_id(),
                request.effective_user_id() or "unknown",
            )
            prewritten_initial = await _claim_initial_opening(
                get_runtime_context().config.history_store,
                internal_req,
                request.effective_session_id(),
                request.effective_user_id() or "unknown",
                target.team_id,
                exchange_id,
            )
        except Exception:
            _discard_run_record(target.credential_provider)
            raise
        session_id = request.effective_session_id()
        user_id_str = request.effective_user_id() or "unknown"
        history_store = get_runtime_context().config.history_store
        base_rank, ranker = await _initial_history_ranker(
            history_store, session_id, internal_req, 0 if prewritten_initial else None
        )
        payloads: list[dict[str, Any]] = []
        expander = _TurnEventExpander(target.definition, internal_req)
        active_editing = _active_editing_tables(http_request, target)
        publishers = conversation_publishers(active_editing)
        target_options = _saved_target_options(publishers, internal_req.turn_options)
        capture = await _admit_managed_turn_capture(
            container,
            session_id=session_id,
            user_id=user_id_str,
            exchange_id=exchange_id,
            instance_id=internal_req.agent_instance_id,
            history_rank=base_rank or 0,
            history_store=history_store,
            resuming=internal_req.resume_payload is not None,
            eligible=target.trace_eligible,
        )
        if capture is not None and capture.http is not None:
            capture.http.start_execution(time.monotonic(), capture.stream_offset_ms)
        runtime_events = _iterate_runtime_event_payloads(
            target.definition,
            internal_req,
            access_token=None
            if target.credential_provider and target.credential_provider.delegated
            else access_token,
            team_id=target.team_id,
            registry=registry,
            exchange_id=exchange_id,
            tuning=target.tuning,
            capability_registry=_capability_registry_of(http_request),
            team_settings=target.team_settings,
            preparation_results=target.preparation_results,
            platform_preparation_settings=target.platform_preparation_settings,
            reasoning_enabled_model_ids=target.reasoning_enabled_model_ids,
            team_disabled_model_ids=target.team_disabled_model_ids,
            disabled_platform_skills=target.disabled_platform_skills,
            platform_chat_model_binding=target.platform_chat_model_binding,
            pod_chat_default_profile_id=target.pod_chat_default_profile_id,
            platform_chat_model_fallback=target.platform_chat_model_fallback,
            pod_chat_fallback_profile_id=target.pod_chat_fallback_profile_id,
            confirmed_removed_chat_profiles=target.confirmed_removed_chat_profiles,
            platform_prompt=target.platform_prompt,
            credential_provider=target.credential_provider,
            owns_run_record=True,
            steering_enabled=bool(internal_req.agent_instance_id),
        )
        checkpoint = _observe_managed_checkpoint(
            target.definition,
            session_id,
            internal_req.agent_instance_id,
            capture,
            exchange_id,
            target_options,
        )
        events: AsyncIterator[dict[str, Any]] = (
            capture.iterate(runtime_events) if capture is not None else runtime_events
        )
        if checkpoint is not None:
            events = checkpoint.iterate(events)
        observed_through_rank = None
        deferred_trace_events: list[dict[str, Any]] = []
        try:
            async for runtime_payload in events:
                for payload in expander.expand(runtime_payload):
                    payload = await _rank_runtime_event(
                        payload,
                        ranker,
                        session_id=session_id,
                        user_id=user_id_str,
                        exchange_id=exchange_id,
                        publisher_kinds=publishers,
                        target_options=target_options,
                    )
                    payloads.append(payload)
                    if capture is not None:
                        if publishers and payload.get("kind") == "final":
                            deferred_trace_events.append(payload)
                        else:
                            capture.note_event(payload)
            # Write history after generator is fully consumed.
            # Can await here — no SSE response to block.
            if session_id:
                if history_store is not None:
                    observed_through_rank = await _write_turn_history(
                        session_id=session_id,
                        user_id=user_id_str,
                        request_message=request.input,
                        turn_command=_turn_command(internal_req.context or {}),
                        skill_invocation=(internal_req.context or {}).get("skill"),
                        skill_invocations=(internal_req.context or {}).get("skills"),
                        attachments=(internal_req.context or {}).get("attachments"),
                        payloads=payloads,
                        history_store=history_store,
                        team_id=target.team_id,
                        agent_instance_id=request.agent_instance_id,
                        exchange_id=exchange_id,
                        resume_payload=request.resume_payload,
                        occurrence_id=request.occurrence_id,
                        previously_pending_occurrence_ids=internal_req.previously_pending_occurrence_ids,
                        base_rank=base_rank,
                        pending_message_id=request.pending_message_id,
                        prewritten_initial=prewritten_initial,
                        observe_saved_rank=capture is not None,
                        fork_checkpoint_id=checkpoint.completed_checkpoint_id
                        if checkpoint is not None
                        else None,
                        fork_context=internal_req.context,
                        fork_editing_tables=active_editing,
                        turn_options=internal_req.turn_options,
                        allow_publication=checkpoint is None or not checkpoint.failed,
                        continue_exchange=internal_req.interrupted_action == "continue",
                    )
            if capture is not None:
                for payload in deferred_trace_events:
                    capture.note_event(payload)
            _emit_turn_completed(
                container,
                session_id=session_id,
                exchange_id=exchange_id,
                user_id=user_id_str,
                team_id=target.team_id,
                agent_instance_id=request.agent_instance_id,
                agent_instance_name=target.agent_instance_name,
                template_agent_id=target.definition.agent_id,
                payloads=payloads,
                turn_start=turn_start,
            )
        finally:
            if capture is not None and session_id is not None:
                try:
                    await complete_cleanup(runtime_events.aclose())
                finally:
                    capture.finish(
                        history_store,
                        session_id=session_id,
                        user_id=user_id_str,
                        exchange_id=exchange_id,
                        observed_through_rank=observed_through_rank,
                        started=turn_start,
                    )
        return _terminal_execute_payload(payloads)

    @router.post(
        "/evaluate",
        operation_id="evaluate_agent",
        dependencies=[Depends(_declare_grant_parameters)],
        response_model=EvalTrace,
    )
    async def evaluate(
        request: RuntimeExecuteRequest,
        http_request: Request,
        authenticated_user: KeycloakUser | AssertedUser | None = Depends(
            _execution_subject
        ),
        container: PodApplicationContext = Depends(get_pod_container),
    ) -> EvalTrace:
        """
        Execute one agent turn and return a complete EvalTrace as JSON.

        POST <configured base_url>/agents/evaluate
        Authorization: Bearer <user JWT>
        Body: RuntimeExecuteRequest
        Response: EvalTrace — synchronous, no SSE, no Langfuse dependency

        Intended for evaluation harnesses (DeepEval, Promptfoo) that need
        input, output, retrieval_context, tools_called, and steps in one response.
        """
        _enforce_chat_input_limit(request)
        auth = http_request.headers.get("Authorization", "")
        access_token = auth.removeprefix("Bearer ").strip() or None

        turn_start = time.monotonic()
        internal_req, target = await _authorize_and_resolve(
            request,
            authenticated_user=authenticated_user,
            container=container,
            registry=registry,
            access_token=access_token,
            capability_registry=_capability_registry_of(http_request),
        )
        try:
            exchange_id = await _resolve_exchange_id(
                resume_payload=internal_req.resume_payload,
                session_id=request.effective_session_id(),
                history_store=get_runtime_context().config.history_store,
                continuing=internal_req.interrupted_action == "continue",
                graph_request=internal_req
                if isinstance(target.definition, GraphAgentDefinition)
                else None,
            )
            _enforce_turn_options(
                request, target, _capability_registry_of(http_request)
            )
            await _require_pending_opening_message(
                internal_req,
                request.effective_session_id(),
                request.effective_user_id() or "unknown",
            )
            prewritten_initial = await _claim_initial_opening(
                get_runtime_context().config.history_store,
                internal_req,
                request.effective_session_id(),
                request.effective_user_id() or "unknown",
                target.team_id,
                exchange_id,
            )
        except Exception:
            _discard_run_record(target.credential_provider)
            raise
        session_id = request.effective_session_id()
        user_id_str = request.effective_user_id() or "unknown"
        history_store = get_runtime_context().config.history_store
        base_rank, ranker = await _initial_history_ranker(
            history_store, session_id, internal_req, 0 if prewritten_initial else None
        )
        payloads: list[dict[str, Any]] = []
        expander = _TurnEventExpander(target.definition, internal_req)
        active_editing = _active_editing_tables(http_request, target)
        publishers = conversation_publishers(active_editing)
        target_options = _saved_target_options(publishers, internal_req.turn_options)
        checkpoint = _observe_managed_checkpoint(
            target.definition,
            session_id,
            internal_req.agent_instance_id,
            None,
            exchange_id,
            target_options,
        )
        events: AsyncIterator[dict[str, Any]] = _iterate_runtime_event_payloads(
            target.definition,
            internal_req,
            access_token=None
            if target.credential_provider and target.credential_provider.delegated
            else access_token,
            team_id=target.team_id,
            registry=registry,
            exchange_id=exchange_id,
            tuning=target.tuning,
            capability_registry=_capability_registry_of(http_request),
            team_settings=target.team_settings,
            preparation_results=target.preparation_results,
            platform_preparation_settings=target.platform_preparation_settings,
            reasoning_enabled_model_ids=target.reasoning_enabled_model_ids,
            team_disabled_model_ids=target.team_disabled_model_ids,
            disabled_platform_skills=target.disabled_platform_skills,
            platform_chat_model_binding=target.platform_chat_model_binding,
            pod_chat_default_profile_id=target.pod_chat_default_profile_id,
            platform_chat_model_fallback=target.platform_chat_model_fallback,
            pod_chat_fallback_profile_id=target.pod_chat_fallback_profile_id,
            confirmed_removed_chat_profiles=target.confirmed_removed_chat_profiles,
            platform_prompt=target.platform_prompt,
            credential_provider=target.credential_provider,
            owns_run_record=True,
            steering_enabled=bool(internal_req.agent_instance_id),
        )
        if checkpoint is not None:
            events = checkpoint.iterate(events)
        async for runtime_payload in events:
            for payload in expander.expand(runtime_payload):
                payloads.append(
                    await _rank_runtime_event(
                        payload,
                        ranker,
                        session_id=session_id,
                        user_id=user_id_str,
                        exchange_id=exchange_id,
                        publisher_kinds=publishers,
                        target_options=target_options,
                    )
                )
        eval_session_id = session_id or str(uuid4())
        if session_id:
            if history_store is not None:
                await _write_turn_history(
                    session_id=session_id,
                    user_id=user_id_str,
                    request_message=request.input,
                    turn_command=_turn_command(internal_req.context or {}),
                    skill_invocation=(internal_req.context or {}).get("skill"),
                    skill_invocations=(internal_req.context or {}).get("skills"),
                    attachments=(internal_req.context or {}).get("attachments"),
                    payloads=payloads,
                    history_store=history_store,
                    team_id=target.team_id,
                    agent_instance_id=request.agent_instance_id,
                    exchange_id=exchange_id,
                    resume_payload=request.resume_payload,
                    occurrence_id=request.occurrence_id,
                    previously_pending_occurrence_ids=internal_req.previously_pending_occurrence_ids,
                    base_rank=base_rank,
                    pending_message_id=request.pending_message_id,
                    prewritten_initial=prewritten_initial,
                    fork_checkpoint_id=checkpoint.completed_checkpoint_id
                    if checkpoint is not None
                    else None,
                    fork_context=internal_req.context,
                    fork_editing_tables=active_editing,
                    turn_options=internal_req.turn_options,
                    allow_publication=checkpoint is None or not checkpoint.failed,
                    continue_exchange=internal_req.interrupted_action == "continue",
                )
        _emit_turn_completed(
            container,
            session_id=session_id,
            exchange_id=exchange_id,
            user_id=user_id_str,
            team_id=target.team_id,
            agent_instance_id=request.agent_instance_id,
            agent_instance_name=target.agent_instance_name,
            template_agent_id=target.definition.agent_id,
            payloads=payloads,
            turn_start=turn_start,
        )
        return _build_eval_trace(
            payloads=payloads,
            input_text=request.input or "",
            agent_id=target.definition.agent_id,
            agent_tags=target.definition.tags,
            session_id=eval_session_id,
            turn_start=turn_start,
        )

    @router.post("/sessions/{session_id}/steer", status_code=status.HTTP_202_ACCEPTED)
    async def steer_active_turn(
        session_id: str,
        request: RuntimeExecuteRequest,
        http_request: Request,
        message_id: str = Query(..., min_length=1, max_length=128),
        authenticated_user: KeycloakUser | AssertedUser | None = Depends(
            _execution_subject
        ),
        container: PodApplicationContext = Depends(get_pod_container),
    ) -> ChatMessage:
        _refuse_reserved_session_id(session_id)
        if (
            request.session_id != session_id
            or not request.agent_instance_id
            or not request.input.strip()
        ):
            raise HTTPException(status_code=422, detail="invalid_steering_request")
        _enforce_chat_input_limit(request)
        await _enforce_session_ownership(
            session_id,
            authenticated_user,
            container,
            agent_instance_id=request.agent_instance_id,
        )
        await _authorize_execution_or_raise(request, authenticated_user, container)
        await _reject_removed_session(
            session_id,
            authenticated_user,
            container,
            http_request.headers.get("Authorization"),
        )
        user_id = (
            authenticated_user.uid if authenticated_user is not None else "unknown"
        )
        history = turn_messages.require_history()
        if (
            await history.session_agent_instance_id(session_id)
            != request.agent_instance_id
        ):
            raise HTTPException(status_code=409, detail="session_agent_mismatch")
        try:
            return await history.submit_steered_message(
                session_id=session_id,
                user_id=user_id,
                team_id=request.effective_team_id() or "personal",
                agent_instance_id=request.agent_instance_id,
                message_id=message_id,
                content=request.input.strip(),
            )
        except ValueError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc

    @router.post(
        "/execute/stream",
        operation_id="execute_agent_stream",
        dependencies=[Depends(_declare_grant_parameters)],
    )
    async def execute_stream(
        request: RuntimeExecuteRequest,
        http_request: Request,
        authenticated_user: KeycloakUser | AssertedUser | None = Depends(
            _execution_subject
        ),
        container: PodApplicationContext = Depends(get_pod_container),
    ) -> StreamingResponse:
        """
        Stream RuntimeEvent JSON over SSE for a single agent invocation.

        POST <configured base_url>/agents/execute/stream
        Authorization: Bearer <user JWT>
        Body: RuntimeExecuteRequest (agent_instance_id + runtime_context.team_id for managed exec)
        Response: text/event-stream, each `data:` line is a RuntimeEvent JSON

        Stream termination:
        - `final`, `execution_error`, `awaiting_human`, and `execution_interrupted`
          settle the turn. An opted-in policy explanation can follow an execution error.
          The connection closes without a sentinel frame.
        - If the execution pipeline raises an unhandled exception, it emits a
          `RuntimeErrorEvent` (kind="execution_error") before closing the stream.
        - Pass `?content_context=1` to include the policy notice and its optional provenance.
        - Add `&content_explanation=1` to receive an optional explanation after a policy notice.
        - A closed connection ends the run: when the response ends, however it
          ended, its children are cancelled and a delegated run's record is gone.

        TurnPersistedEvent:
        - `TurnPersistedEvent` (kind="turn_persisted") is defined in the contract but
          is NOT emitted over this stream. History is committed before the stream
          closes. Do not rely on this event as an end-of-turn signal here.

        Security:
        - There is no ExecutionGrant. Identity is the caller's Keycloak JWT; for
          managed execution (agent_instance_id) the runtime authorizes each request
          itself with a per-request ReBAC (OpenFGA) check on runtime_context.team_id.
          The control plane issues no signed grant or capability token.
        - RBAC via Keycloak and REBAC via OpenFGA protect this endpoint.

        Architectural note:
        - This endpoint does not implement pod discovery or routing.
          Those concerns belong to Kubernetes Service, Ingress, and Argo CD.
        """
        _enforce_chat_input_limit(request)
        auth = http_request.headers.get("Authorization", "")
        access_token = auth.removeprefix("Bearer ").strip() or None

        internal_req, target = await _authorize_and_resolve(
            request,
            authenticated_user=authenticated_user,
            container=container,
            registry=registry,
            access_token=access_token,
            trace_binding=True,
            capability_registry=_capability_registry_of(http_request),
        )
        try:
            _enforce_turn_options(
                request, target, _capability_registry_of(http_request)
            )
            await _require_pending_opening_message(
                internal_req,
                request.effective_session_id(),
                request.effective_user_id() or "unknown",
            )
            exchange_id = None
            prewritten_initial = False
            if internal_req.agent_instance_id:
                exchange_id = await _resolve_exchange_id(
                    resume_payload=internal_req.resume_payload,
                    session_id=request.effective_session_id(),
                    history_store=get_runtime_context().config.history_store,
                    continuing=internal_req.interrupted_action == "continue",
                    graph_request=internal_req
                    if isinstance(target.definition, GraphAgentDefinition)
                    else None,
                )
                prewritten_initial = await _claim_initial_opening(
                    get_runtime_context().config.history_store,
                    internal_req,
                    request.effective_session_id(),
                    request.effective_user_id() or "unknown",
                    target.team_id,
                    exchange_id,
                )
        except Exception:
            _discard_run_record(target.credential_provider)
            raise
        provider = target.credential_provider
        stream_started = False
        chat_stream = None
        if internal_req.agent_instance_id:
            chat_stream = _ManagedChatStream()
            bind_operation_context(
                session_id=request.effective_session_id(),
                exchange_id=exchange_id,
                agent_instance_id=internal_req.agent_instance_id,
                team_id=target.team_id,
            )
        response_start: (
            asyncio.Future[tuple[float, list[tuple[bytes, bytes]]]] | None
        ) = None
        if (
            chat_stream is not None
            and exchange_id is not None
            and request.effective_session_id()
            and container.conversation_trace_client is not None
            and (
                target.trace_eligible is not False
                or internal_req.resume_payload is not None
            )
        ):
            if segment_header := http_request.headers.get(_CHAT_TRACE_SEGMENT_HEADER):
                with suppress(ValueError):
                    chat_stream.trace_segment_id = UUID(segment_header)
            response_start = asyncio.get_running_loop().create_future()

            def note_headers(at: float, headers: list[tuple[bytes, bytes]]) -> None:
                if response_start is not None and not response_start.done():
                    response_start.set_result((at, headers))

            observe_response_start(http_request.scope, note_headers)

        def mark_stream_started() -> None:
            nonlocal stream_started
            stream_started = True

        async def cleanup_unstarted() -> None:
            if not stream_started and prewritten_initial:
                history = get_runtime_context().config.history_store
                if isinstance(history, PostgresHistoryStore):
                    await history.release_initial_user_message(
                        request.effective_session_id() or "",
                        request.effective_user_id() or "unknown",
                        exchange_id or "",
                    )

        stream = _stream(
            target.definition,
            internal_req,
            access_token=None if provider and provider.delegated else access_token,
            team_id=target.team_id,
            agent_instance_name=target.agent_instance_name,
            registry=registry,
            security_enabled=security_enabled,
            container=container,
            tuning=target.tuning,
            capability_registry=_capability_registry_of(http_request),
            team_settings=target.team_settings,
            preparation_results=target.preparation_results,
            platform_preparation_settings=target.platform_preparation_settings,
            reasoning_enabled_model_ids=target.reasoning_enabled_model_ids,
            team_disabled_model_ids=target.team_disabled_model_ids,
            disabled_platform_skills=target.disabled_platform_skills,
            platform_chat_model_binding=target.platform_chat_model_binding,
            pod_chat_default_profile_id=target.pod_chat_default_profile_id,
            platform_chat_model_fallback=target.platform_chat_model_fallback,
            pod_chat_fallback_profile_id=target.pod_chat_fallback_profile_id,
            confirmed_removed_chat_profiles=target.confirmed_removed_chat_profiles,
            platform_prompt=target.platform_prompt,
            title_model_profile_id=target.title_model_profile_id,
            credential_provider=provider,
            trace_eligible=target.trace_eligible,
            include_content_context=http_request.query_params.get("content_context")
            == "1",
            include_content_explanation=http_request.query_params.get(
                "content_explanation"
            )
            == "1",
            exchange_id=exchange_id,
            prewritten_initial=prewritten_initial,
            on_start=mark_stream_started,
            chat_stream=chat_stream,
            response_start=response_start,
        )
        response = _RunStreamingResponse(
            stream,
            media_type="text/event-stream",
            background=_stream_finisher(stream, provider, cleanup_unstarted),
            chat=chat_stream,
        )
        return response

    return router


# ---------------------------------------------------------------------------
# Public factory
# ---------------------------------------------------------------------------


def create_agent_app(
    registry: Mapping[str, ReActAgentDefinition | GraphAgentDefinition],
    config: AgentPodConfig,
    extra_routers: list[APIRouter] | None = None,
    model_provider: ModelProvider | None = None,
) -> FastAPI:
    """
    Create a ready-to-serve FastAPI app for a Fred agent pod.

    Why this exists:
    - every agent pod needs the same execution endpoints, RuntimeConfig wiring,
      lifespan hook, and security middleware — this factory provides all of it
      so pods contain zero infrastructure code

    How to use it:
    - call from your pod's `main.py` after loading your config
    - security is taken from `config.security` — no separate parameter needed

    Example:
    ```python
    from fred_runtime.app import create_agent_app, load_agent_pod_config
    from myapp.agents.registry import REGISTRY

    config = load_agent_pod_config()
    app = create_agent_app(registry=REGISTRY, config=config)
    ```

    Parameters:
    - registry: maps agent_id → ReActAgentDefinition; built at startup, read-only
    - config: AgentPodConfig loaded from `config/configuration.yaml`
    - extra_routers: additional APIRouter instances mounted under `config.app.base_url`
    - model_provider: builds catalog models; defaults to fred-core. A pod passes
      its own to serve extra providers (e.g. an in-process test model)

    Security (from config.security):
    - when `config.security.user.enabled` is True:
        - initializes Keycloak JWT validation (initialize_user_security)
        - adds Depends(get_current_user) to POST /agents/execute and
          POST /agents/execute/stream
    - `config.security.authorized_origins` controls CORS (when non-empty)
    - routes, docs, and OpenAPI are mounted under `config.app.base_url`
    """

    security = config.security
    base_url = _normalize_base_url(config.app.base_url)
    user_security = security.user if security is not None else None
    security_enabled: bool = (
        user_security.enabled if user_security is not None else False
    )
    authorized_origins: list[str] = (
        [str(o).rstrip("/") for o in security.authorized_origins]
        if security is not None and security.authorized_origins
        else []
    )

    # Delegation is decided here, at construction: an impossible combination
    # must stop the pod before it serves one request. `build_delegation_runtime`
    # raises on act_for_people without user authentication, and on accepting
    # delegated calls without acting for people.
    delegation = build_delegation_runtime(
        security, user_authentication_enabled=security_enabled
    )
    set_delegation_runtime(delegation)

    # Capability discovery + boot validation (#1973, RFC §4) — at app
    # CONSTRUCTION, not lifespan (#1977): registered chat parts must join the
    # `UiPart` union at model-build time, before routes capture their
    # response-model schemas, so `app.openapi()` (and the offline
    # `generate_openapi.py` export, which never runs the lifespan) includes
    # capability parts with zero hand edits. Any invalid registration raises
    # a named CapabilityRegistrationError and still aborts pod startup —
    # `create_agent_app` runs during startup, just earlier and louder.
    _boot_mcp_config = config.get_mcp_configuration()
    capability_registry = boot_capability_registry(
        mcp_servers=_boot_mcp_config.servers if _boot_mcp_config is not None else None
    )
    # A template's `default_mcp_servers` names capability ids uniformly (RFC
    # §2) — MCP-derived and native alike. Resolve every one now, at boot,
    # instead of letting an unresolvable id disappear silently the first time
    # a request lists templates. A server *disabled* in the MCP catalog is a
    # separate, already-documented tolerated state (warning-only, never
    # boot-fatal — the live tool provider just skips it at assembly, RFC
    # §3.8); only an id the pod has genuinely never heard of — neither an
    # installed capability nor a catalog entry at all, enabled or not — fails
    # boot. `_LoadedMcpConfiguration.get_server` filters to enabled servers
    # only (a different, narrower contract), so the raw server list is
    # checked here instead.
    _known_mcp_ids = (
        {server.id for server in _boot_mcp_config.servers}
        if _boot_mcp_config is not None
        else set()
    )
    for _definition in registry.values():
        for _server_ref in _definition.default_mcp_servers:
            if (
                _server_ref.id in capability_registry
                or _server_ref.id in _known_mcp_ids
            ):
                continue
            raise UnknownCapabilityError(
                f"Agent template '{_definition.agent_id}' declares "
                f"default_mcp_servers id '{_server_ref.id}', which is neither "
                "an installed capability nor a known MCP catalog entry on "
                "this pod.",
                capability_id=_server_ref.id,
            )

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        # Boot order (must be preserved — each step depends on the previous):
        # 1. log_setup         — formatter/handlers ready for all subsequent logs
        # 2. install_gc_diagnostics — independent of everything below; installed
        #    early so SIGUSR1/SIGUSR2 (fred_core.diagnostics) are live for the
        #    pod's whole lifetime, protecting every agent pod (ours and third
        #    parties' alike) against the reference-cycle class of leak found in
        #    ISSUE-010 without any per-pod code
        # 3. initialize_kpi_writer — needed by bootstrap_observability
        # 4. initialize_control_plane_client — sync, no network until first call
        # 5. bootstrap_observability — global tracer + metrics provider
        # 6. attach_pod_container — container in app.state before any request
        # 7. initialize_filesystem — one object-store client for the pod lifetime
        # 8. initialize_sql    — async, may take time
        # 9. initialize_platform_sql — dedicated read-only SQL adapter, after
        #    initialize_sql proved the Postgres config (OPSCAP-01-PG)
        # 10. start_metrics_exporter — prometheus thread, after KPI writer exists
        # 11. start_kpi_tasks  — asyncio tasks, after SQL engine is known
        # 12. set_runtime_context — wires all built parts into the global config
        log_setup(
            service_name=config.app.runtime_id,
            log_level=config.app.log_level,
            log_format=config.app.log_format,
            service_role="api",
            store=build_log_store(
                log_store_config=config.storage.log_store,
                opensearch_config=config.storage.opensearch,
            ),
        )
        gc_diagnostics = install_gc_diagnostics()
        container = build_pod_container(config)
        mcp_oauth = None
        try:
            container.initialize_kpi_writer()
            container.initialize_control_plane_client()
            bootstrap_observability(
                config.observability, kpi_writer=container.get_kpi_writer()
            )
            attach_pod_container(app, container)
            if security_enabled and user_security is not None:
                from fred_core.security.oidc import initialize_user_security

                initialize_user_security(user_security)
            if security is not None:
                # Enforce the hardened profile (C3) at startup — fails closed.
                from fred_core.security.oidc import apply_security_profile

                apply_security_profile(security)
            # Pod-side authorization engine (RUNTIME-07 rev. 2). The pod authorizes
            # every execution against OpenFGA; a disabled/Noop engine (dev) means
            # identity-only. Safe in all modes — the factory returns a Noop with a
            # KeycloackDisabled admin client when user/m2m auth is off.
            rebac_engine = (
                rebac_factory(security, kpi_writer=container.get_kpi_writer())
                if security is not None
                else None
            )
            if rebac_engine is not None:
                await enforce_account_status(rebac_engine)
            chat_factory = _build_chat_model_factory(config)
            if model_provider is not None and isinstance(
                chat_factory, RoutedChatModelFactory
            ):
                chat_factory = chat_factory.with_provider(model_provider)
            await container.initialize_filesystem()
            await container.initialize_sql()
            mcp_oauth = await initialize_mcp_oauth(
                config.mcp_oauth,
                _boot_mcp_config,
                container.get_sql_engine(),
                security_enabled=security_enabled,
                uid_claim=user_security.claims.uid if user_security else "sub",
                generic_oidc=user_security is not None
                and user_security.provider == "oidc",
            )
            turn_messages.configure(
                cast(PostgresHistoryStore | None, container.get_history_store())
            )
            if (
                security is not None
                and rebac_engine is not None
                and rebac_engine.enabled
            ):
                from fred_core.security.platform_access.access_control import (
                    initialize_platform_access,
                )

                platform_engine = container.get_sql_engine()
                if platform_engine is None or rebac_engine is None:
                    raise ValueError(
                        "Platform access requires shared PostgreSQL and ReBAC"
                    )
                await initialize_platform_access(
                    security, platform_engine, rebac_engine
                )
            await container.initialize_web_research()
            container.initialize_platform_sql()
            container.start_metrics_exporter()
            await container.start_kpi_tasks()
            checkpointer = container.get_checkpointer()
            history_store = container.get_history_store()
            if (checkpointer is None) != (history_store is None):
                raise RuntimeError(
                    "Invalid runtime storage state: checkpointer and history store must be configured together."
                )
            from fred_runtime.skills.catalog import PlatformSkills

            skills = (
                await asyncio.to_thread(
                    PlatformSkills.from_directory, config.skills.directory
                )
                if config.skills is not None
                else None
            )
            set_runtime_context(
                FredRuntimeContext(
                    RuntimeConfig(
                        knowledge_flow_url=config.ai.knowledge_flow_url,
                        service_name=config.app.runtime_id,
                        timeouts=config.ai.timeout,
                        chat_model_factory=chat_factory,
                        checkpointer=checkpointer,
                        history_store=history_store,
                        filesystem=container.get_filesystem(),
                        managed_conversation_file_write=container.get_managed_file_writer(),
                        preparation_capabilities=config.preparation.enabled_capabilities,
                        skills=skills,
                        conversation_filesystem_quotas=(
                            config.storage.conversation_filesystem
                        ),
                        mcp_configuration=config.get_mcp_configuration(),
                        mcp_oauth=mcp_oauth,
                        models_catalog_path=config.get_models_catalog_path(),
                        model_catalog_snapshot=(
                            chat_factory.catalog
                            if isinstance(chat_factory, RoutedChatModelFactory)
                            and chat_factory.catalog is not None
                            and chat_factory.catalog.discovery_sources
                            else None
                        ),
                        default_platform_prompt=_platform_prompt_file_field(
                            config, "platform_prompt"
                        ),
                        platform_instructions=_platform_prompt_file_field(
                            config, "platform_instructions"
                        ),
                        control_plane_url=config.platform.control_plane_url,
                        control_plane_http_client=container.get_control_plane_http_client(),
                        rebac_engine=rebac_engine,
                        security_profile=(
                            security.profile if security is not None else None
                        ),
                        kpi_writer=container.get_kpi_writer(),
                        platform_sql=container.get_platform_sql(),
                        web_research_factory=(
                            container.web_research.bind
                            if container.web_research
                            else None
                        ),
                    )
                )
            )
            if delegation.enabled:
                logger.info("event=runtime_startup outcome=completed reason=ready")
            else:
                logger.info(
                    "[fred-runtime] agent pod started — base_url=%s kf=%s security=%s "
                    "checkpointer=%s history=%s metrics=%s agents=%s",
                    base_url or "/",
                    config.ai.knowledge_flow_url,
                    "enabled" if security_enabled else "disabled",
                    "sql" if container.get_checkpointer() is not None else "none",
                    "sql" if container.get_history_store() is not None else "none",
                    "prometheus"
                    if config.observability.kpi.prometheus.enabled
                    else "logging",
                    list(registry.keys()),
                )
            yield
        finally:
            turn_messages.configure(None)
            # Shutdown must RUN and must COMPLETE.
            # - `finally`: a plain sequence after `yield` is skipped entirely
            #   when an exception propagates out of the app through the
            #   generator, which is exactly the case where releasing sockets
            #   and stopping tasks matters most.
            # - per-step guard: these steps release independent resources, so a
            #   raising `container.shutdown()` must not strand the Keycloak
            #   refresh pool behind it. The pod is going away either way;
            #   losing a connection pool because an unrelated subsystem failed
            #   is strictly worse than logging both failures.
            # `except Exception` deliberately lets `CancelledError` through —
            # a shutdown being cancelled is not a step failing.
            cleanup_steps = [
                ("gc diagnostics", gc_diagnostics.stop),
                ("pod container", container.shutdown),
                # Release the Keycloak refresh pool deterministically rather
                # than leaving it to GC, as the control-plane client above is.
                ("keycloak refresh pool", aclose_token_refresh_client),
            ]
            if mcp_oauth is not None:
                cleanup_steps.append(
                    ("MCP OAuth pool", mcp_oauth.protocol.client.aclose)
                )
            for label, close in cleanup_steps:
                try:
                    await close()
                except Exception:
                    if delegation.enabled:
                        logger.error(
                            "event=runtime_shutdown outcome=failed reason=cleanup_failed"
                        )
                    else:
                        logger.exception(
                            "[fred-runtime] shutdown step failed: %s", label
                        )

    app = RequestLoggingFastAPI(
        title=config.app.name,
        version="0.1.0",
        docs_url=f"{base_url}/docs" if base_url else "/docs",
        redoc_url=f"{base_url}/redoc" if base_url else "/redoc",
        openapi_url=f"{base_url}/openapi.json" if base_url else "/openapi.json",
        lifespan=lifespan,
    )
    register_authorization_handlers(app)
    app.dependency_overrides[get_config] = _build_config_provider(config)
    app.state.capability_registry = capability_registry

    # CORS — only added when security is provided so local-dev pods stay simple.
    if authorized_origins:
        app.add_request_middleware(
            CORSMiddleware,
            allow_origins=authorized_origins,
            allow_methods=["GET", "POST"],
            allow_headers=["Content-Type", "Authorization", _CHAT_TRACE_SEGMENT_HEADER],
            expose_headers=REFERENCE_HEADERS,
        )
        logger.debug("[fred-runtime] CORS allow_origins=%s", authorized_origins)

    # KPI middleware — writer is lazily resolved from app.state because the
    # container (and its KPI writer) is only initialised during lifespan startup.
    app.add_request_middleware(
        KPIMiddleware,
        kpi=lambda: get_pod_container_from_app(app).get_kpi_writer(),
    )

    api_router = APIRouter(prefix=base_url)
    api_router.include_router(
        _build_agent_router(
            registry,
            security_enabled=security_enabled,
            max_chat_input_chars=config.app.max_chat_input_chars,
            base_url=base_url,
            fork_workload=ForkWorkload.from_config(
                config.security,
                config.storage.postgres.sqlite_path
                if loopback_service(config.ai.knowledge_flow_url)
                else None,
            ),
        )
    )
    api_router.include_router(conversation_trace_history_router)
    api_router.include_router(conversation_search_router)
    api_router.include_router(build_mcp_oauth_router(registry))
    mount_preparation_delivery(api_router, config, capability_registry)

    # Capability routers (#1979, RFC §9.1): each capability that ships a
    # `manifest.router` is auto-mounted under `/capabilities/{id}` with the
    # same bearer the pod validates for `/agents/*` — no control-plane proxy.
    _mount_capability_routers(
        api_router, capability_registry, security_enabled=security_enabled
    )

    for extra in extra_routers or []:
        api_router.include_router(extra)

    app.include_router(api_router)

    if config.app.openai_compat:
        # F-A: the OpenAI-compat surface executes by agent_id (direct template),
        # which is forbidden under c3. Fail closed rather than expose it there.
        if security is not None and security.profile == "c3":
            raise RuntimeError(
                "security.profile='c3' forbids the OpenAI-compat surface: "
                "/v1/chat/completions executes by agent_id (direct template), "
                "which is not permitted under c3. Set app.openai_compat=false."
            )
        from .openai_compat_router import create_openai_compat_router

        openai_router = create_openai_compat_router(
            registry,
            security_enabled=security_enabled,
            max_chat_input_chars=config.app.max_chat_input_chars,
        )
        app.include_router(openai_router, prefix="/v1")
        logger.info("[fred-runtime] OpenAI-compat endpoints enabled at /v1")

    return app
