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
AgentPodConfig — structured YAML configuration for Fred agent pods.

Why this exists:
- Every agent pod (rags-v2 and future pods) needs the same configuration
  structure as agentic-backend: security, storage, scheduler, and AI settings.
- Using pydantic-settings env-var flat fields is not viable for production:
  security keys, store backends, and scheduler settings need structured config.
- This model is composed entirely from existing fred-core types so nothing is
  reinvented.

How to use it:
- Add a `config/configuration.yaml` to your pod (same format as agentic-backend).
- Call `load_agent_pod_config()` in `main.py` and pass the result to
  `create_agent_app(config=...)`.

Example `config/configuration.yaml`:
    app:
      name: "RAGS"
      base_url: "/rags/v1"
      port: 8000
      log_level: "info"

    security:
      m2m:
        enabled: false
        client_id: "rags"
        realm_url: "http://app-keycloak:8080/realms/app"
      user:
        enabled: false
        client_id: "app"
        realm_url: "http://app-keycloak:8080/realms/app"
      authorized_origins:
        - "http://localhost:5173"

    ai:
      knowledge_flow_url: "http://localhost:8111/knowledge-flow/v1"
      timeout:
        connect: 5
        read: 30

    storage:
      postgres:
        sqlite_path: "~/.fred/rags/rags.sqlite3"

    scheduler:
      enabled: false

"""

from __future__ import annotations

import os
from enum import Enum
from typing import TYPE_CHECKING, Annotated, Any, Literal, Optional

from fred_runtime.common.mcp_oauth import MCPOAuthSettings

if TYPE_CHECKING:
    from fred_runtime.runtime_context import McpConfigurationLike

from fred_core.common import (
    KpiObservabilityConfig,
    OpenSearchStoreConfig,
    PostgresStoreConfig,
    TemporalSchedulerConfig,
    default_postgres_store_config,
)
from fred_core.logs.log_structures import LogStorageConfig
from fred_core.scheduler.backend import SchedulerBackend
from fred_core.security.structure import SecurityConfiguration
from fred_pod.common import RUNTIME_ID_PATTERN, PodAppIdentity
from fred_pod.common.structures import LogOutputFormat
from fred_sdk.contracts.web_research import WebResearchDeploymentConfig
from fred_sdk.resources.mcp import McpCatalogConfig
from pydantic import BaseModel, Field, PrivateAttr, model_validator

from ..runtime_context import RuntimeTimeouts

# ---------------------------------------------------------------------------
# App section
# ---------------------------------------------------------------------------


class PodAppConfig(PodAppIdentity):
    """
    Identity and HTTP server settings for an agent pod.

    Why this exists:
    - every pod needs the same identity and HTTP binding knobs, in the same
      place, whoever built it
    - keeping these fields in `app` preserves the familiar startup contract for
      local benches and scrape-based debugging

    How to use it:
    - declare `runtime_id`; every other field defaults sanely for local work
    - the metrics exporter is configured under `observability.kpi.prometheus`,
      not here

    Example:
    - `PodAppConfig(runtime_id="my-agents", base_url="/pod/v1", port=8000)`
    """

    # The identity every pod shares (fred-pod), restated only to keep the
    # agent-specific obligation in this pod's published schema.
    runtime_id: str = Field(
        ...,
        pattern=RUNTIME_ID_PATTERN,
        description=(
            "Slug identifying this pod across every telemetry stream: the KPI "
            "`service` dimension, the `runtime_id` KPI dimension, and the "
            "`service` field of every log record. MUST equal the id the "
            "control-plane registers this pod under in "
            "`runtime_catalog_sources[].runtime_id` — that equality is what "
            "lets a log line be joined to its own KPI. Lowercase slug only, so "
            "no display prose can reach a Prometheus label."
        ),
    )
    name: str = "Fred Agent Pod"
    base_url: str = "/api/v1"
    host: str = "127.0.0.1"
    port: int = 8000
    log_level: str = "info"
    log_format: LogOutputFormat = "text"
    limit_concurrency: int | None = Field(
        default=None,
        ge=1,
        description=(
            "Optional maximum number of concurrent HTTP or WebSocket "
            "connections accepted by Uvicorn. Leave unset to disable the "
            "limit."
        ),
    )
    max_chat_input_chars: int = Field(
        default=5_000,
        ge=1,
        description=(
            "Maximum number of Unicode code points accepted in one submitted "
            "chat message, including supported HITL resume text fields."
        ),
    )
    gcu_version: str | None = None
    openai_compat: bool = False
    """
    Enable the OpenAI-compatible /v1/chat/completions and /v1/models endpoints.

    When True, the pod exposes:
      GET  /v1/models                — lists registered agents as OpenAI models
      POST /v1/chat/completions      — streaming chat completions (SSE)

    These endpoints are compatible with any OpenAI-protocol frontend
    (Open WebUI, openai-python SDK, etc.).  Fred-specific metadata (sources,
    citations, HITL) is carried in a top-level `fred` key on each SSE chunk
    and silently ignored by standard OpenAI clients.

    OFF by default (RUNTIME-07 rev. 2, finding F-A): this surface executes by
    `agent_id` (direct template), which is forbidden under the c3 profile, and it
    must be authorized per request. When enabled it is gated by the same Keycloak
    JWT + pod-side OpenFGA check (requires the `X-Fred-Team-Id` header). The c3
    profile FAILS CLOSED at startup if this surface is enabled (see
    `apply_security_profile`). Enable only for dev / eval harnesses.
    """


# ---------------------------------------------------------------------------
# AI section
# ---------------------------------------------------------------------------


class PodAIConfig(BaseModel):
    """
    AI model and knowledge-flow settings for an agent pod.

    Why this section exists separately from AgentAppSettings:
    - pods only need the outbound Knowledge Flow base URL plus runtime HTTP
      timeout tuning shared by KF and MCP adapters
    - gateway-only concerns such as attachment/session limits should not leak
      into the pod config contract

    Example:
    - `PodAIConfig(knowledge_flow_url="http://localhost:8111/knowledge-flow/v1", timeout=RuntimeTimeouts(connect=20, read=60))`
    """

    knowledge_flow_url: str = "http://localhost:8111/knowledge-flow/v1"
    timeout: RuntimeTimeouts = Field(
        default_factory=RuntimeTimeouts,
        description=(
            "Timeout settings for pod outbound HTTP calls to Knowledge Flow and "
            "other runtime adapters."
        ),
    )


# ---------------------------------------------------------------------------
# Observability section
# ---------------------------------------------------------------------------


class TracerBackend(str, Enum):
    """
    Distributed tracing backend for the agent pod.

    - null     — no tracing, all spans are dropped
    - logging  — each span is emitted as a structured log entry (default)
    - langfuse — spans are sent to a Langfuse server;
                 credentials (LANGFUSE_PUBLIC_KEY, LANGFUSE_SECRET_KEY) must be
                 set in the .env file; host is configured in the langfuse section
    """

    null = "null"
    logging = "logging"
    langfuse = "langfuse"


class LangfuseObservabilityConfig(BaseModel):
    """
    Langfuse connection settings.

    Only non-secret settings live here.
    Credentials go in the .env file as LANGFUSE_PUBLIC_KEY and LANGFUSE_SECRET_KEY.
    """

    host: str = "http://localhost:3001"

    capture_content: bool = False
    """
    Send prompts, model answers, and tool payloads to Langfuse.

    **Off by default, and it must stay off outside a developer's own machine.**
    `docs/swift/platform/OBSERVABILITY-AND-AUDIT.md` §7 excludes content —
    prompts, tool arguments/results, documents — from every observability
    stream; content lives only in the product's own storage under the product's
    own access control. Turning this on deliberately breaks that rule for a
    local Langfuse, which is the only setting where it is legitimate: debugging
    an agent's reasoning, or checking what a model actually received.

    Enabling it in a shared or production deployment exports user conversations
    to a system that does not enforce Fred's authorization model. Do not.

    The env var `LANGFUSE_CAPTURE_CONTENT` overrides this field, so a developer
    can flip it per-run without editing configuration.yaml.
    """

    max_content_chars: int = 100_000
    """
    Total character budget per exported payload when `capture_content` is on.

    This is a budget for the payload as a whole, not a per-string cap. A ReAct
    turn's transcript grows with every tool round and every model call
    re-exports all of it, so capping each string alone would still leave the
    payload unbounded in the number of strings. Truncated payloads carry a
    `…[truncated N chars]` marker so a reader never mistakes a cut payload for
    a complete one, and the budget is spent most-recent-first so a verbose
    system prompt cannot blank out the actual question and answer.

    Override per-run with `LANGFUSE_MAX_CONTENT_CHARS`. That env var is the only
    working knob when the pod reaches Langfuse through `build_default_tracer`
    (credentials present but `tracer` not set to `langfuse`), since that path
    never reads this file.
    """


class PodObservabilityConfig(BaseModel):
    """
    Observability provider selection for a Fred agent pod.

    Non-secret settings (backend choice, endpoints) live in configuration.yaml.
    Credentials (API keys, tokens) stay in the .env file.

    Example:
        observability:
          tracer: logging       # null | logging | langfuse
          kpi:
            log:
              enabled: true
            prometheus:
              enabled: false
            opensearch:
              enabled: false
          langfuse:
            host: "http://localhost:3001"
            # LANGFUSE_PUBLIC_KEY and LANGFUSE_SECRET_KEY in .env
    """

    tracer: TracerBackend = TracerBackend.logging
    kpi: KpiObservabilityConfig = Field(default_factory=KpiObservabilityConfig)
    langfuse: LangfuseObservabilityConfig = Field(
        default_factory=LangfuseObservabilityConfig
    )


# ---------------------------------------------------------------------------
# Storage section
# ---------------------------------------------------------------------------


class LocalRuntimeFilesystemConfig(BaseModel):
    """Local-development object storage for Fred Runtime files."""

    type: Literal["local"] = "local"
    root: str = "~/.fred/pod/filesystem"


class MinioRuntimeFilesystemConfig(BaseModel):
    """MinIO or S3-compatible object storage for Fred Runtime files."""

    type: Literal["minio"] = "minio"
    endpoint: str
    access_key: str
    secret_key: str = Field(default=None)  # type: ignore[assignment]
    bucket_name: str = "fred-runtime"
    secure: bool = False

    @model_validator(mode="before")
    @classmethod
    def load_env_secret(cls, values: Any) -> Any:
        if isinstance(values, dict):
            values = {**values}
            values.setdefault("secret_key", os.getenv("MINIO_SECRET_KEY"))
            if not values["secret_key"]:
                raise ValueError("Missing MINIO_SECRET_KEY environment variable")
        return values


class GcsRuntimeFilesystemConfig(BaseModel):
    """GCS object storage using Application Default Credentials."""

    type: Literal["gcs"] = "gcs"
    bucket_name: str = "fred-runtime"
    project_id: str | None = None


class ConversationFilesystemQuotaConfig(BaseModel):
    """Independent soft limits for runtime-owned conversation namespaces."""

    scratchpad_max_bytes: int = Field(default=100 * 1024 * 1024, ge=1)
    scratchpad_max_files: int = Field(default=1_000, ge=1)
    deep_max_bytes: int = Field(default=1024 * 1024 * 1024, ge=1)
    deep_max_files: int = Field(default=10_000, ge=1)


RuntimeFilesystemConfig = Annotated[
    LocalRuntimeFilesystemConfig
    | MinioRuntimeFilesystemConfig
    | GcsRuntimeFilesystemConfig,
    Field(discriminator="type"),
]


class PodStorageConfig(BaseModel):
    """
    Persistence backend settings for an agent pod.

    All conversation state (sessions, multi-turn history, checkpoints) is
    managed exclusively by the LangGraph SQL checkpointer, which uses the
    `postgres` connection. There are no separate session or history tables.

    Fields:
    - `postgres`: SQL engine used by the LangGraph checkpointer (SQLite in
      local dev via sqlite_path, PostgreSQL in production via host/port/database)
    - `opensearch`: optional, for log forwarding in production
    - `log_store`: optional, for structured log persistence
    - `object_store`: one bucket/root for all runtime-owned files
    """

    postgres: PostgresStoreConfig = Field(default_factory=default_postgres_store_config)
    control_plane_database: Optional[str] = Field(
        default=None,
        description=(
            "Database holding the Control Plane tables (platform access, users, "
            "terms) on the same server and credentials as `postgres`. Set it when "
            "this pod keeps its runtime data in its own database; unset, "
            "`postgres` must be the shared Control Plane database."
        ),
    )
    opensearch: Optional[OpenSearchStoreConfig] = None
    log_store: Optional[LogStorageConfig] = None
    object_store: RuntimeFilesystemConfig = Field(
        default_factory=LocalRuntimeFilesystemConfig
    )
    conversation_filesystem: ConversationFilesystemQuotaConfig = Field(
        default_factory=ConversationFilesystemQuotaConfig
    )

    @model_validator(mode="before")
    @classmethod
    def reject_legacy_filesystem_config(cls, values: Any) -> Any:
        if isinstance(values, dict) and "filesystem" in values:
            raise ValueError("storage.filesystem was renamed to storage.object_store")
        return values


# ---------------------------------------------------------------------------
# Scheduler section
# ---------------------------------------------------------------------------


class PodSchedulerConfig(BaseModel):
    """
    Temporal scheduler settings for an agent pod.

    Disabled by default — only needed for Story B (deep/durable agents).
    Reuses TemporalSchedulerConfig from fred-core.
    """

    enabled: bool = False
    backend: SchedulerBackend = SchedulerBackend.TEMPORAL
    temporal: TemporalSchedulerConfig = Field(default_factory=TemporalSchedulerConfig)


class PodPreparationConfig(BaseModel):
    """Bounded concurrency for a pod's separate capability preparation worker."""

    max_concurrent_jobs: int = Field(default=4, ge=1, le=32)
    per_capability_concurrency: dict[str, int] = Field(default_factory=dict)
    enabled_capabilities: tuple[str, ...] = ()

    @model_validator(mode="after")
    def _validate_budgets(self) -> "PodPreparationConfig":
        if any(
            not capability_id or not 1 <= limit <= 32
            for capability_id, limit in self.per_capability_concurrency.items()
        ):
            raise ValueError(
                "Preparation capability concurrency must be between 1 and 32"
            )
        return self


class PodPlatformConfig(BaseModel):
    """
    Small set of Fred platform service URLs needed by the pod runtime.

    Why this exists:
    - agent pods stay execution-focused, but some execution paths still need a
      central Fred service such as control-plane for managed agent-instance
      resolution

    How to use it:
    - set `control_plane_url` when the pod should accept `agent_instance_id`
      execution requests (the pod resolves the instance's template+tuning from
      the control-plane team-scoped binding)

    Example:
    - `PodPlatformConfig(control_plane_url="http://localhost:8222/control-plane/v1")`
    """

    control_plane_url: str | None = None


class PodSkillsConfig(BaseModel):
    """Packaged skills by default; custom paths resolve beside configuration.yaml."""

    directory: str = Field(default="package", min_length=1)


class AgentPodConfig(BaseModel):
    """
    Complete structured configuration for a Fred agent pod.

    Mirrors agentic-backend's `Configuration` model, scoped to what an agent
    pod actually needs. All field types are reused from fred-core and fred-sdk
    — no new types invented here.

    How to use it:
    - write a `config/configuration.yaml` alongside `config/models_catalog.yaml`.
      The external MCP catalog can be inline or in `config/mcp_catalog_external.yaml`.
    - call `load_agent_pod_config()` at startup
    - pass the result to `create_agent_app(config=...)`

    The `security` field is a `SecurityConfiguration` from fred-core, the same
    type used in agentic-backend. When `security.user.enabled` is True,
    `create_agent_app` enforces Keycloak JWT validation on every endpoint.
    """

    _models_catalog_path: str | None = PrivateAttr(default=None)
    _mcp_configuration: McpConfigurationLike | None = PrivateAttr(default=None)
    _platform_prompt_file: Any | None = PrivateAttr(default=None)

    # Required, unlike every other section: `app.runtime_id` has no default, so
    # an omitted `app:` block would leave the pod unable to name itself.
    app: PodAppConfig
    security: SecurityConfiguration
    ai: PodAIConfig = Field(default_factory=PodAIConfig)
    observability: PodObservabilityConfig = Field(
        default_factory=PodObservabilityConfig
    )
    storage: PodStorageConfig = Field(default_factory=PodStorageConfig)
    scheduler: PodSchedulerConfig = Field(default_factory=PodSchedulerConfig)
    preparation: PodPreparationConfig = Field(default_factory=PodPreparationConfig)
    platform: PodPlatformConfig = Field(default_factory=PodPlatformConfig)
    web_research: WebResearchDeploymentConfig = Field(
        default_factory=WebResearchDeploymentConfig
    )
    skills: PodSkillsConfig | None = Field(default_factory=PodSkillsConfig)
    mcp_catalog_external: McpCatalogConfig | None = None
    mcp_oauth: MCPOAuthSettings | None = None

    def set_platform_prompt_file(self, file: Any) -> None:
        """
        Attach the parsed `config/platform_prompt.json` as internal runtime data.

        Why this exists:
        - the two head blocks of every system prompt are pod-shipped config, like
          the two catalogs, and should not appear as public fields in
          `configuration.yaml` where an operator could set them by hand and
          diverge from the file the admin UI reads.
        - typed `Any` rather than `PlatformPromptFile`: `_catalogs` imports this
          module, so naming its type here would be a cycle. Same dodge as
          `_mcp_configuration`.

        How to use it:
        - call only from internal config bootstrap helpers.

        Example:
        - `config.set_platform_prompt_file(load_platform_prompt_file(path))`
        """

        self._platform_prompt_file = file

    def get_platform_prompt_file(self) -> Any | None:
        """
        Return the parsed platform-prompt file attached during pod bootstrap.

        Why this exists:
        - the prompt composer needs both blocks, and `GET /agents/platform-prompt`
          needs to hand the same two to control-plane.

        How to use it:
        - call from internal runtime wiring only.

        Example:
        - `file = config.get_platform_prompt_file()`
        """

        return self._platform_prompt_file

    def set_models_catalog_path(self, path: str) -> None:
        """
        Attach the resolved models catalog path as internal runtime data.

        Why this exists:
        - pod startup should treat `models_catalog.yaml` as mandatory without
          exposing its path as a public config field in `configuration.yaml`

        How to use it:
        - call only from internal config bootstrap helpers after resolving the
          canonical catalog path

        Example:
        - `config.set_models_catalog_path("./config/models_catalog.yaml")`
        """

        self._models_catalog_path = path

    def get_models_catalog_path(self) -> str | None:
        """
        Return the resolved models catalog path attached during pod bootstrap.

        Why this exists:
        - runtime model-routing wiring must know the resolved catalog path while
          keeping that path out of the public Pydantic schema

        How to use it:
        - call from internal runtime wiring only

        Example:
        - `catalog_path = config.get_models_catalog_path()`
        """

        return self._models_catalog_path

    def set_mcp_configuration(self, configuration: McpConfigurationLike | None) -> None:
        """
        Attach the resolved MCP catalog to this config as internal runtime data.

        Why this exists:
        - pod startup combines capability and external MCP catalogs in one
          resolved source for transport and capability registration

        How to use it:
        - call only from internal config bootstrap helpers after loading the
          external MCP catalog

        Example:
        - `config.set_mcp_configuration(resolved_mcp_catalog)`
        """

        self._mcp_configuration = configuration

    def get_mcp_configuration(self) -> McpConfigurationLike | None:
        """
        Return the resolved MCP catalog attached during pod bootstrap.

        Why this exists:
        - `create_agent_app()` needs the combined and resolved MCP configuration

        How to use it:
        - call from internal runtime wiring only; pod code should normally just
          pass `AgentPodConfig` through unchanged

        Example:
        - `mcp_configuration = config.get_mcp_configuration()`
        """

        return self._mcp_configuration
