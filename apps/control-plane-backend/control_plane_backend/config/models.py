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

from __future__ import annotations

import os
from pathlib import Path
from typing import Annotated, Any, Literal, Optional, Union

from fred_core import (
    LogStorageConfig,
    SecurityConfiguration,
)
from fred_core.common import (
    KpiObservabilityConfig,
    OpenSearchStoreConfig,
    PostgresStoreConfig,
    TemporalSchedulerConfig,
)
from fred_core.scheduler import SchedulerBackend
from fred_pod.common.naming import PREFIX_PATTERN, prefix_covers
from fred_pod.common.structures import LogOutputFormat
from fred_sdk.contracts.models import TuningValue
from pydantic import BaseModel, Field, field_validator, model_validator

from control_plane_backend.applications.catalog import ApplicationSourceConfig


class AppConfig(BaseModel):
    name: str = "Control Plane Backend"
    base_url: str = "/control-plane/v1"
    address: str = "127.0.0.1"
    port: int = 8222
    log_level: str = "info"
    log_format: LogOutputFormat = "text"
    gcu_version: str | None = None
    team_admin_charter_version: str | None = Field(
        default=None,
        description=(
            "Version of the team administrator charter a team_admin must accept "
            "before their admin-only team permissions apply. None disables the "
            "charter. Changing it asks every team admin to accept again."
        ),
    )
    bootstrap_token_env_var: str | None = Field(
        default=None,
        description=(
            "Name of the environment variable holding the one-time root "
            "platform-admin bootstrap secret (AUTHZ-07) — same pattern as "
            "SecurityConfiguration.m2m.secret_env_var. The value comes from a "
            "Kubernetes Secret populated by the deployment's own secrets "
            "pipeline (git-ignored file at C1, SOPS/sealed-secrets or a cloud "
            "secret manager at C2, an external Vault at C3 — RFC-0001 §6's "
            "existing 'secrets source' knob, not a new one). Fred never "
            "generates or logs this value. Checked before bootstrap_token_file."
        ),
    )
    bootstrap_token_file: str | None = Field(
        default=None,
        description=(
            "Path to the one-time root platform-admin bootstrap secret, for "
            "local dev only (AUTHZ-07). Must be provided explicitly (e.g. "
            "`make bootstrap-token`) — Fred never generates or logs this value "
            "itself, in any environment. Ignored if bootstrap_token_env_var is "
            "set. None disables the POST /bootstrap/platform-admin endpoint."
        ),
    )
    default_team_max_resources_storage_size: int | None = Field(
        default=None,
        description="Default maximum resources storage size in bytes for a team",
    )
    personal_max_resources_storage_size: int | None = Field(
        default=None,
        description="Maximum resources storage size in bytes for a personal space",
    )


class ObservabilityConfig(BaseModel):
    kpi: KpiObservabilityConfig = Field(default_factory=KpiObservabilityConfig)


class FrontendFeatureFlags(BaseModel):
    """Typed feature flags exposed to the frontend bootstrap."""

    enableApplications: bool = Field(
        default=False,
        description=(
            "Enable Fred's integrated Apps surface deployment-wide. When false, "
            "application discovery, application catalog administration, and "
            "the frontend Apps experience stay disabled."
        ),
    )
    enableInformationSystems: bool = Field(
        default=False,
        description="Reserved for the standalone rags-services admin UI; unused now that its temporary in-repo copy is gone.",
    )


class UploadWarning(BaseModel):
    """Deployer-configured banner shown on upload surfaces (MIGR-01.01).

    Ported from the main-branch `Properties.uploadWarning` (agentic-backend):
    lets a deployment display a localized notice (e.g. legal/classification
    reminder) wherever users upload files — document upload drawer and chat
    attachments. Omit the whole block to show nothing.
    """

    severity: Literal["info", "warning", "error", "success"] = Field(
        default="info",
        description="Visual severity variant of the banner.",
    )
    messages: dict[str, str] = Field(
        default_factory=dict,
        description='Locale → message map (e.g. {"en": "...", "fr": "..."}).',
    )


class FrontendBootstrapConfig(BaseModel):
    """Static frontend bootstrap configuration served by control-plane."""

    feature_flags: FrontendFeatureFlags = Field(default_factory=FrontendFeatureFlags)
    upload_warning: UploadWarning | None = Field(
        default=None,
        description=(
            "Optional banner shown on upload surfaces (document upload drawer, "
            "chat attachments). Omit to show nothing."
        ),
    )


class RuntimeCatalogSourceConfig(BaseModel):
    """Configured runtime endpoint used for read-only template aggregation."""

    runtime_id: str = Field(..., min_length=1)
    base_url: str = Field(..., min_length=1)
    enabled: bool = True
    preparation_client_id: str | None = Field(
        default=None,
        min_length=1,
        description="Verified service client allowed to prepare this runtime's capabilities.",
    )
    preparation_enabled: bool = False
    ingress_prefix: str | None = Field(
        default=None,
        pattern=r"^/[A-Za-z0-9._~/-]+$",
        description=(
            "Canonical root-relative URL prefix for browser-facing runtime access, "
            "e.g. /runtime/agents-v2. Required for execution preparation. "
            "Absolute URLs, encoded characters, and path traversal are rejected."
        ),
    )

    @field_validator("ingress_prefix")
    @classmethod
    def _validate_ingress_prefix(cls, value: str | None) -> str | None:
        if value is None:
            return None
        if (
            "//" in value
            or value.endswith("/")
            or any(segment in {".", ".."} for segment in value.split("/"))
        ):
            raise ValueError("ingress_prefix must be a canonical root-relative path")
        return value


class ManagedAgentUiHints(BaseModel):
    """Small UI metadata kept compatible with runtime tuning fields."""

    multiline: bool = False
    max_lines: int = 6
    placeholder: str | None = None
    markdown: bool = False
    textarea: bool = False
    group: str | None = None
    hide: bool = False
    # Mirrors fred_sdk UIHints.widget: names a frontend stock form
    # widget (e.g. "document_libraries"); unknown/None falls back to the
    # type-derived default input.
    widget: str | None = None
    # Mirrors fred_sdk UIHints.visible_when: sibling-field key gating this
    # field's visibility (display-only; the value is kept while hidden).
    visible_when: str | None = None
    # Mirrors fred_sdk UIHints.advanced: rendered inside the collapsed
    # "Advanced settings" disclosure instead of the main section.
    advanced: bool = False


class ManagedAgentFieldSpec(BaseModel):
    """Locally owned tunable-field shape sent back to fred-runtime."""

    key: str
    type: str
    title: str
    description: str | None = None
    description_by_lang: dict[str, str] | None = None
    required: bool = False
    default: Any | None = None
    default_by_lang: dict[str, str] | None = None
    enum: list[str] | None = None
    min: float | None = None
    max: float | None = None
    pattern: str | None = None
    item_type: str | None = None
    ui: ManagedAgentUiHints = Field(default_factory=ManagedAgentUiHints)


class ManagedAgentTuning(BaseModel):
    """Minimal runtime-compatible tuning payload owned by control-plane."""

    role: str = Field(..., min_length=1)
    description: str = Field(..., min_length=1)
    usage_statement: str = Field(
        default="",
        description=(
            "User-authored statement of the intended use case for this agent "
            "instance (purpose, target users/impacted parties, data handled, "
            "outputs, error impact) — used to screen for platform/organization "
            "risk (#2105). Defaults to '' so pre-#2105 rows without this key in "
            "their stored tuning_json still deserialize; the product-facing "
            "requiredness is enforced by the API layer (CreateAgentInstanceRequest "
            "and the agent form), not by this default."
        ),
    )
    tags: list[str] = Field(default_factory=list)
    fields: list[ManagedAgentFieldSpec] = Field(default_factory=list)
    recommended_chat_profile_id: str | None = Field(
        default=None,
        description=(
            "Chat profile this instance's conversations start on, above the "
            "team default. None follows the team default, including later "
            "changes. Validated on write against the team's usable and enabled "
            "models on the instance's pod; the pod re-checks it every turn. "
            "Legacy `reasoning_enabled` / `reasoning_default_on` keys in stored "
            "rows are ignored."
        ),
    )

    # The MCP tuning trio (mcp_servers / selected_mcp_server_ids /
    # mcp_config_values) was retired at Tier 1 (#1978, RFC §3.8): an MCP server
    # is now an ordinary capability keyed by its plain catalog server id
    # (#1988). Its activation lives in `selected_capability_ids` and its
    # per-server config in `capability_config`.
    selected_capability_ids: list[str] | None = Field(
        default=None,
        description=(
            "Explicit capability selection. None follows the template selection "
            "and [] clears the explicit selection. The platform may contribute "
            "inherited tools separately. Validated against the capabilities the "
            "instance's bound pod advertises (unknown ids -> HTTP 422)."
        ),
    )
    excluded_inherited_capability_ids: list[str] = Field(default_factory=list)
    capability_config: dict[str, dict[str, Any]] = Field(
        default_factory=dict,
        description=(
            "Per-capability stored config keyed by capability id. Each slice "
            "is the pod-validated {'schema_version', 'config'} envelope "
            "returned by the pod's validate-config round-trip, persisted "
            "VERBATIM — opaque to control-plane; the pod is the schema "
            "authority (RFC §3.8). Asset binaries never appear here — only "
            "KF storage keys."
        ),
    )
    values: dict[str, TuningValue] = Field(
        default_factory=dict,
        description=(
            "User-set agent tuning values keyed by ManagedAgentFieldSpec.key. "
            "Only keys present in `fields` are stored. Frozen snapshot — not "
            "re-merged when the template evolves."
        ),
    )


class CapabilitiesConfig(BaseModel):
    """Deployment policy for agent-capability team scoping (CAPAB-01 / #1980).

    RFC AGENT-CAPABILITY §8.3. Security-sensitive operators can start every
    capability admin-gated (`default_policy: explicit`) instead of honoring the
    `manifest.team_scope: default_on` seeds.

    The personal-space class position is now pure FGA runtime state, admin-
    toggleable via `PUT /admin/capabilities/{id}/personal-scope` (RFC §8.4,
    amended 2026-07-16 — the former `personal_defaults` config-seeding list is
    withdrawn).
    """

    default_policy: Literal["seed", "explicit"] = Field(
        default="seed",
        description=(
            "seed = honor manifest default-on seeds at first registration; "
            "explicit = ignore seeds, start everything admin-gated."
        ),
    )


class PlatformConfig(BaseModel):
    """
    Control-plane deployment configuration for product/runtime coordination.

    Contains ONLY infrastructure references (which runtime pods exist).
    Managed agent instance enrollment (which team has which agents) is
    DB-backed and never stored in this deployment config.
    """

    frontend: FrontendBootstrapConfig = Field(default_factory=FrontendBootstrapConfig)
    capabilities: CapabilitiesConfig = Field(default_factory=CapabilitiesConfig)
    knowledge_flow_base_url: str = Field(
        default="http://127.0.0.1:8111/knowledge-flow/v1",
        description=(
            "Server-side base URL used by control-plane when it must orchestrate "
            "Knowledge Flow attachment cleanup on behalf of the authenticated user."
        ),
    )
    runtime_catalog_sources: list[RuntimeCatalogSourceConfig] = Field(
        default_factory=list
    )
    # Model defined next to its catalog projection in
    # `control_plane_backend.applications.catalog`.
    application_sources: list[ApplicationSourceConfig] = Field(
        default_factory=list,
        description=(
            "Applications this deployment serves. Each entry names the "
            "browser-facing prefix Fred frames at /apps/<app_id>/ and, "
            "optionally, the server-side upstream behind /app-services/<app_id>/."
        ),
    )

    @model_validator(mode="after")
    def _validate_unique_application_ids(self) -> "PlatformConfig":
        app_ids = [source.app_id for source in self.application_sources]
        duplicates = sorted({app_id for app_id in app_ids if app_ids.count(app_id) > 1})
        if duplicates:
            raise ValueError(
                f"Duplicate application_sources app_id: {duplicates}. "
                "A duplicate id silently shadows an application route."
            )
        return self


class SchedulerConfig(BaseModel):
    enabled: bool = False
    backend: SchedulerBackend = SchedulerBackend.TEMPORAL
    temporal: TemporalSchedulerConfig = Field(default_factory=TemporalSchedulerConfig)


class KnowledgeBasePublisher(BaseModel):
    """A client allowed to publish Knowledge Base definitions, and the one
    prefix it owns."""

    client_id: str = Field(
        min_length=1,
        description="The publishing client, as the token's `azp` names it.",
    )
    # The publication request's own constraints: a registration it would refuse
    # must fail at startup, not at every publication.
    prefix: str = Field(
        min_length=1,
        max_length=256,
        pattern=PREFIX_PATTERN,
        description=(
            "The prefix this client owns: it may publish only definitions "
            "named under it, and must present exactly it when publishing."
        ),
    )


class KnowledgeBasesConfig(BaseModel):
    """What Fred decides about running a Knowledge Base, wherever its image
    came from.

    A Knowledge Base pod is contributed, often by somebody outside this
    repository, so anything Fred must be able to change without waiting for a
    new image belongs here rather than in the SDK.
    """

    publishers: list[KnowledgeBasePublisher] = Field(
        default_factory=list,
        description=(
            "The clients allowed to publish Knowledge Base definitions, each "
            "with the prefix it owns. Empty by default: nobody may publish. "
            "A prefix appears once, and no registered prefix may cover another."
        ),
    )
    run_max_attempts: int = Field(
        default=2,
        ge=1,
        description=(
            "How many times one synchronization run is attempted before it is "
            "recorded as failed. Without a bound the workflow engine retries "
            "for ever, so a handler that fails the same way every time never "
            "reaches a terminal state and its instance shows a run that is "
            "permanently in progress. Counts the first attempt: 1 means no "
            "retry."
        ),
    )

    @model_validator(mode="after")
    def _validate_disjoint_publisher_prefixes(self) -> "KnowledgeBasesConfig":
        # Two overlapping registrations would make one name publishable by two
        # clients; the store would then hand it to whichever publishes first.
        for index, first in enumerate(self.publishers):
            for second in self.publishers[index + 1 :]:
                if prefix_covers(first.prefix, second.prefix) or prefix_covers(
                    second.prefix, first.prefix
                ):
                    raise ValueError(
                        "knowledge_bases.publishers overlap: "
                        f"{first.prefix!r} ({first.client_id}) and "
                        f"{second.prefix!r} ({second.client_id}). "
                        "Each prefix must be registered once, and none may "
                        "cover another."
                    )
        return self


class PolicyConfig(BaseModel):
    purge_catalog_path: str = "./conversation_policy_catalog.yaml"


def _default_security() -> SecurityConfiguration:
    return SecurityConfiguration.model_validate(
        {
            "m2m": {
                "enabled": False,
                "realm_url": "http://localhost:8080/realms/app",
                "client_id": "control-plane",
                "secret_env_var": "KEYCLOAK_CONTROL_PLANE_CLIENT_SECRET",  # nosec B105 # pragma: allowlist secret
            },
            "user": {
                "enabled": False,
                "realm_url": "http://localhost:8080/realms/app",
                "client_id": "app",
            },
            "authorized_origins": [],
            "rebac": None,
        }
    )


def _default_postgres_store() -> PostgresStoreConfig:
    return PostgresStoreConfig(
        sqlite_path="~/.fred/control-plane/control_plane.sqlite3"
    )


class MinioContentStorageConfig(BaseModel):
    type: Literal["minio"]
    endpoint: str = Field(default="http://localhost:9000", description="MinIO API URL")
    access_key: str = Field(..., description="MinIO access key")
    secret_key: str | None = Field(
        default_factory=lambda: os.getenv("MINIO_SECRET_KEY"),
        description="MinIO secret key (from MINIO_SECRET_KEY env by default)",
    )
    bucket_name: str = Field(
        default="control-plane-content",
        description="Content store bucket name (suffix '-objects' is used for banner objects)",
    )
    secure: bool = Field(default=False, description="Use TLS (https)")
    public_endpoint: str | None = Field(
        default=None,
        description="Optional public endpoint used to generate browser-facing presigned URLs",
    )
    public_secure: bool | None = Field(
        default=None,
        description="Optional TLS override for public endpoint (auto-inferred when omitted)",
    )

    @model_validator(mode="before")
    @classmethod
    def load_env_if_missing(cls, values: dict[str, object]) -> dict[str, object]:
        values.setdefault("secret_key", os.getenv("MINIO_SECRET_KEY"))
        if not values.get("secret_key"):
            raise ValueError("Missing MINIO_SECRET_KEY environment variable")
        return values


class LocalContentStorageConfig(BaseModel):
    type: Literal["local"] = "local"
    root_path: str = Field(
        default=str(Path("~/.fred/control-plane/content-storage")),
        description="Local storage directory",
    )


class GcsContentStorageConfig(BaseModel):
    """
    Google Cloud Storage content store. Authentication uses Application Default
    Credentials / Workload Identity (no JSON key required).
    """

    type: Literal["gcs"]
    bucket_name: str = Field(
        default="control-plane-content",
        description="Content store bucket name (suffix '-objects' is used for banner objects)",
    )
    project_id: str | None = Field(
        default=None, description="GCP project id; inferred from ADC when empty."
    )
    signing_service_account_email: str | None = Field(
        default=None,
        description=(
            "Service account email used to sign V4 signed URLs for browser-facing "
            "banner/logo images, via IAM signBlob under Workload Identity (no JSON "
            "key). Required for content_storage.type=gcs; startup fails clearly when "
            "omitted. The Workload Identity service account must hold "
            "iam.serviceAccounts.signBlob on this account, which must have "
            "storage.objects.get on the objects bucket."
        ),
    )


ContentStorageConfig = Annotated[
    Union[
        LocalContentStorageConfig, MinioContentStorageConfig, GcsContentStorageConfig
    ],
    Field(discriminator="type"),
]


def _default_content_storage() -> LocalContentStorageConfig:
    return LocalContentStorageConfig()


class StorageConfig(BaseModel):
    postgres: PostgresStoreConfig = Field(default_factory=_default_postgres_store)
    content_storage: ContentStorageConfig = Field(
        default_factory=_default_content_storage
    )
    opensearch: Optional[OpenSearchStoreConfig] = None
    log_store: Optional[LogStorageConfig] = None


class Configuration(BaseModel):
    app: AppConfig
    platform: PlatformConfig = Field(default_factory=PlatformConfig)
    scheduler: SchedulerConfig
    security: SecurityConfiguration = Field(default_factory=_default_security)
    storage: StorageConfig = Field(default_factory=StorageConfig)
    observability: ObservabilityConfig = Field(default_factory=ObservabilityConfig)
    policies: PolicyConfig = Field(default_factory=PolicyConfig)
    knowledge_bases: KnowledgeBasesConfig = Field(default_factory=KnowledgeBasesConfig)
    conversation_trace_local_development: bool = Field(
        default=False,
        description="Enable default capture and consent-free inspection only on a loopback, unsecured development stack.",
    )

    @model_validator(mode="after")
    def _require_local_trace_configuration(self) -> Configuration:
        if self.conversation_trace_local_development and (
            self.app.address not in {"localhost", "127.0.0.1", "::1"}
            or self.security.profile is not None
            or self.security.user.enabled
            or self.security.m2m.enabled
            or (self.security.rebac is not None and self.security.rebac.enabled)
        ):
            raise ValueError(
                "conversation_trace_local_development requires loopback and disabled authentication and ReBAC"
            )
        return self


class AppState(BaseModel):
    service: str = "control-plane"
    loaded_config_file: Optional[str] = None
    loaded_env_file: Optional[str] = None
