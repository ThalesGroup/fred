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

import asyncio
import logging
from collections.abc import Callable
from pathlib import Path

import httpx
from fred_core import (
    BaseSessionStore,
    M2MAuthConfig,
    M2MTokenProvider,
    PostgresSessionStore,
    RebacEngine,
    rebac_factory,
)
from fred_core.kpi.base_kpi_store import BaseKPIStore
from fred_core.kpi.base_kpi_writer import BaseKPIWriter
from fred_core.kpi.kpi_factory import build_kpi_writer
from fred_core.kpi.kpi_process import emit_process_kpis, emit_sql_pool_kpis
from fred_core.kpi.noop_kpi_writer import NoOpKPIWriter
from fred_core.kpi.opensearch_kpi_store import OpenSearchKPIStore
from fred_core.kpi.postgres_kpi_store import PostgresKPIStore
from fred_core.scheduler import (
    SchedulerBackend,
    TemporalClientProvider,
    resolve_scheduler_backend,
)
from fred_core.security.fork_workload import uses_loopback_credential
from fred_core.security.structure import LOCAL_DEV_CLIENT_ID
from fred_core.sql import create_async_engine_from_config
from fred_core.sql.bounded_work import BoundedSqlWork
from fred_core.store import (
    ContentStore,
    GcsContentStore,
    LocalContentStore,
    MinioContentStore,
)
from fred_core.tasks.service import TaskService
from fred_core.teams.metadata_store import TeamMetadataStore
from fred_pod.security.oidc_endpoints import resolve_endpoints
from prometheus_client import start_http_server
from sqlalchemy.ext.asyncio import AsyncEngine

from control_plane_backend.agent_instances.store import AgentInstanceStore
from control_plane_backend.agent_marketplace.store import AgentMarketplaceStore
from control_plane_backend.announcements.store import AnnouncementStore
from control_plane_backend.bootstrap.store import PlatformBootstrapStore
from control_plane_backend.capabilities.display_name_store import (
    ModelDisplayNameOverrideStore,
)
from control_plane_backend.capabilities.reasoning_store import ModelReasoningStore
from control_plane_backend.capabilities.settings_store import (
    TeamCapabilitySettingsStore,
)
from control_plane_backend.config.loader import get_loaded_config_file_path
from control_plane_backend.config.models import (
    Configuration,
    GcsContentStorageConfig,
    LocalContentStorageConfig,
    MinioContentStorageConfig,
)
from control_plane_backend.conversation_traces.store import ConversationTraceStore
from control_plane_backend.evaluations.store import EvaluationStore
from control_plane_backend.knowledge_bases.instance_store import (
    KnowledgeBaseInstanceStore,
)
from control_plane_backend.knowledge_bases.store import KnowledgeBaseDefinitionStore
from control_plane_backend.marketplace_settings.store import (
    PlatformMarketplaceSettingsStore,
)
from control_plane_backend.model_discovery.store import (
    ModelDiscoveryStateStore,
    PodChatDefaultStore,
)
from control_plane_backend.models.task_models import TASK_TABLES
from control_plane_backend.platform_prompt.store import (
    CreationAssistantSettingsStore,
    PlatformPromptStore,
)
from control_plane_backend.platform_skills.store import PlatformSkillPolicyStore
from control_plane_backend.platform_ui_settings.store import PlatformUiSettingsStore
from control_plane_backend.prompts.category_store import PromptCategoryStore
from control_plane_backend.prompts.store import PromptStore
from control_plane_backend.routing_policy.store import (
    PlatformModelBindingStore,
    TeamRoutingPolicyStore,
)
from control_plane_backend.scheduler.policies.policy_loader import (
    load_conversation_policy_catalog,
)
from control_plane_backend.scheduler.policies.policy_models import (
    ConversationPolicyCatalog,
)
from control_plane_backend.scheduler.queue_store import PurgeQueueStore
from control_plane_backend.sessions.attachment_store import SessionAttachmentStore
from control_plane_backend.sessions.store import SessionMetadataStore
from control_plane_backend.team_wiki.store import TeamWikiStore
from control_plane_backend.teams.admin_charter_store import TeamAdminCharterStore
from control_plane_backend.teams.default_team_store import PlatformDefaultTeamStore

logger = logging.getLogger(__name__)

_RUNTIME_HTTP_TIMEOUT_SECONDS = 15.0


class ApplicationContext:
    def __init__(self, configuration: Configuration):
        self.configuration = configuration
        self._temporal_client_provider: TemporalClientProvider | None = None
        self._policy_catalog: ConversationPolicyCatalog | None = None
        self._policy_catalog_path = self._resolve_policy_catalog_path()
        self._pg_async_engine: AsyncEngine | None = None
        self._kpi_writer: BaseKPIWriter | None = None
        self._retained_opensearch_kpi: OpenSearchKPIStore | None = None
        self._retained_postgres_kpi: PostgresKPIStore | None = None
        self._session_store: BaseSessionStore | None = None
        self._purge_queue_store: PurgeQueueStore | None = None
        self._team_metadata_store: TeamMetadataStore | None = None
        self._platform_bootstrap_store: PlatformBootstrapStore | None = None
        self._content_store: ContentStore | None = None
        self._rebac_engine: RebacEngine | None = None
        self._agent_instance_store: AgentInstanceStore | None = None
        self._team_capability_settings_store: TeamCapabilitySettingsStore | None = None
        self._team_routing_policy_store: TeamRoutingPolicyStore | None = None
        self._platform_model_binding_store: PlatformModelBindingStore | None = None
        self._model_discovery_state_store: ModelDiscoveryStateStore | None = None
        self._pod_chat_default_store: PodChatDefaultStore | None = None
        self._platform_prompt_store: PlatformPromptStore | None = None
        self._creation_assistant_settings_store: (
            CreationAssistantSettingsStore | None
        ) = None
        self._platform_ui_settings_store: PlatformUiSettingsStore | None = None
        self._platform_skill_policy_store: PlatformSkillPolicyStore | None = None
        self._marketplace_settings_store: PlatformMarketplaceSettingsStore | None = None
        self._agent_marketplace_store: AgentMarketplaceStore | None = None
        self._announcement_store: AnnouncementStore | None = None
        self._knowledge_base_instance_store: KnowledgeBaseInstanceStore | None = None
        self._knowledge_base_definition_store: KnowledgeBaseDefinitionStore | None = (
            None
        )
        self._platform_default_team_store: PlatformDefaultTeamStore | None = None
        self._team_admin_charter_store: TeamAdminCharterStore | None = None
        self._model_reasoning_store: ModelReasoningStore | None = None
        self._model_display_name_override_store: (
            ModelDisplayNameOverrideStore | None
        ) = None
        self._session_metadata_store: SessionMetadataStore | None = None
        self._conversation_trace_store: ConversationTraceStore | None = None
        self._session_attachment_store: SessionAttachmentStore | None = None
        self._prompt_store: PromptStore | None = None
        self._team_wiki_store: TeamWikiStore | None = None
        self._prompt_category_store: PromptCategoryStore | None = None
        self._task_service: TaskService | None = None
        self._evaluation_store: EvaluationStore | None = None
        self._service_token_provider: M2MTokenProvider | None = None
        self._runtime_http_client: httpx.AsyncClient | None = None
        self.conversation_search_work = BoundedSqlWork(8, queued=8)
        self._kpi_tasks: list[asyncio.Task[None]] = []

    def _resolve_policy_catalog_path(self) -> Path:
        configured = Path(self.configuration.policies.purge_catalog_path)
        if configured.is_absolute():
            return configured

        loaded_config = get_loaded_config_file_path()
        if loaded_config:
            config_dir = Path(loaded_config).resolve().parent
            return (config_dir / configured).resolve()

        return configured.resolve()

    def get_policy_catalog_path(self) -> Path:
        return self._policy_catalog_path

    def get_policy_catalog(self, *, reload: bool = False) -> ConversationPolicyCatalog:
        if self._policy_catalog is None or reload:
            self._policy_catalog = load_conversation_policy_catalog(
                self._policy_catalog_path
            )
            logger.info(
                "Loaded conversation policy catalog from %s",
                self._policy_catalog_path,
            )
        return self._policy_catalog

    def get_scheduler_backend(self) -> SchedulerBackend:
        if not self.configuration.scheduler.enabled:
            return SchedulerBackend.MEMORY
        return resolve_scheduler_backend(self.configuration.scheduler.backend)

    def get_temporal_client_provider(self) -> TemporalClientProvider:
        scheduler_backend = self.get_scheduler_backend()
        if scheduler_backend != SchedulerBackend.TEMPORAL:
            raise ValueError(
                "Temporal client requested but scheduler backend is "
                f"{scheduler_backend}"
            )
        if self._temporal_client_provider is None:
            self._temporal_client_provider = TemporalClientProvider(
                self.configuration.scheduler.temporal,
                log_connection_details=False,
            )
        return self._temporal_client_provider

    def get_pg_async_engine(self) -> AsyncEngine:
        if self._pg_async_engine is None:
            self._pg_async_engine = create_async_engine_from_config(
                self.configuration.storage.postgres
            )
        return self._pg_async_engine

    def get_kpi_writer(self) -> BaseKPIWriter:
        if self._kpi_writer is None:
            self._kpi_writer = build_kpi_writer(
                kpi_config=self.configuration.observability.kpi,
                opensearch_config=self.configuration.storage.opensearch,
                service_name="control-plane",
                log_level=self.configuration.app.log_level,
            )
        return self._kpi_writer

    def get_kpi_store(self) -> BaseKPIStore | None:
        """The store the KPI dashboards read, or None when no event store is
        configured (log or Prometheus only). Its wrappers pass reads through."""
        from fred_core.kpi.kpi_writer import KPIWriter

        kpi = self.configuration.observability.kpi
        opensearch = kpi.opensearch.enabled and self.configuration.storage.opensearch
        writer = self.get_kpi_writer()
        if not (kpi.postgres.enabled or opensearch) or not isinstance(
            writer, KPIWriter
        ):
            return None
        return writer.store

    def get_kpi_stores_for_erasure(
        self,
    ) -> tuple[Callable[[], BaseKPIStore | None], ...]:
        kpi = self.configuration.observability.kpi
        postgres_configured = all(
            (kpi.postgres.host, kpi.postgres.database, kpi.postgres.username)
        )
        stores: list[Callable[[], BaseKPIStore | None]] = [self.get_kpi_store]
        # A cutover changes the writer while the retained connections still own history.
        if postgres_configured and not kpi.postgres.enabled:
            stores.append(self._get_retained_postgres_kpi)
        if (
            postgres_configured
            and not kpi.opensearch.enabled
            and self.configuration.storage.opensearch is not None
        ):
            stores.append(self._get_retained_opensearch_kpi)
        return tuple(stores)

    def _get_retained_postgres_kpi(self) -> PostgresKPIStore:
        if self._retained_postgres_kpi is None:
            self._retained_postgres_kpi = PostgresKPIStore(
                self.configuration.observability.kpi.postgres
            )
        return self._retained_postgres_kpi

    def _get_retained_opensearch_kpi(self) -> OpenSearchKPIStore | None:
        config = self.configuration.storage.opensearch
        if config is not None and self._retained_opensearch_kpi is None:
            self._retained_opensearch_kpi = OpenSearchKPIStore.from_config(
                config,
                self.configuration.observability.kpi.opensearch.index,
                provision_index=False,
            )
        return self._retained_opensearch_kpi

    def start_metrics_exporter(self) -> None:
        """Start the Prometheus scrape endpoint when configured."""
        prom_cfg = self.configuration.observability.kpi.prometheus
        if not prom_cfg.enabled:
            return
        start_http_server(prom_cfg.port, addr=prom_cfg.address)
        logger.info(
            "[control-plane] Prometheus metrics exporter ready at %s:%s",
            prom_cfg.address,
            prom_cfg.port,
        )

    def start_kpi_tasks(self) -> None:
        """Start background KPI flush tasks (process + SQL pool health).

        control-plane previously had no periodic process.*/event_loop_lag_ms
        sampler (unlike fred-runtime and knowledge-flow), leaving it with no
        CPU/RSS/event-loop-lag visibility. Mirrors
        `PodApplicationContext.start_kpi_tasks`.
        """
        kpi_writer = self.get_kpi_writer()
        interval_s = float(
            self.configuration.observability.kpi.process_metrics_interval_sec
        )
        if interval_s <= 0 or isinstance(kpi_writer, NoOpKPIWriter):
            return
        self._kpi_tasks = [
            asyncio.create_task(emit_process_kpis(interval_s, kpi_writer)),
            asyncio.create_task(
                emit_sql_pool_kpis(
                    interval_s,
                    kpi_writer,
                    self.get_pg_async_engine(),
                    pool_name="control-plane-postgres",
                )
            ),
        ]

    def get_session_store(self) -> BaseSessionStore:
        if self._session_store is None:
            self._session_store = PostgresSessionStore(
                engine=self.get_pg_async_engine(),
            )
        return self._session_store

    def get_purge_queue_store(self) -> PurgeQueueStore:
        if self._purge_queue_store is None:
            self._purge_queue_store = PurgeQueueStore(
                engine=self.get_pg_async_engine(),
            )
        return self._purge_queue_store

    def get_team_metadata_store(self) -> TeamMetadataStore:
        if self._team_metadata_store is None:
            self._team_metadata_store = TeamMetadataStore(
                engine=self.get_pg_async_engine()
            )
        return self._team_metadata_store

    def get_platform_bootstrap_store(self) -> PlatformBootstrapStore:
        if self._platform_bootstrap_store is None:
            self._platform_bootstrap_store = PlatformBootstrapStore(
                engine=self.get_pg_async_engine()
            )
        return self._platform_bootstrap_store

    def get_content_store(self) -> ContentStore:
        if self._content_store is None:
            cfg = self.configuration.storage.content_storage
            if isinstance(cfg, MinioContentStorageConfig):
                self._content_store = MinioContentStore(
                    endpoint=cfg.endpoint,
                    access_key=cfg.access_key,
                    secret_key=cfg.secret_key or "",
                    bucket_name=f"{cfg.bucket_name}-objects",
                    secure=cfg.secure,
                    public_endpoint=cfg.public_endpoint,
                    public_secure=cfg.public_secure,
                )
            elif isinstance(cfg, GcsContentStorageConfig):
                # Fail fast at startup: banner/logo images are served straight to the
                # browser via get_presigned_url, which needs a signing SA to mint V4
                # signed URLs via IAM signBlob (no per-feature flag to detect that
                # usage later, so a missing email must stop the boot here rather than
                # surfacing as an opaque runtime error on first team-banner render).
                if not cfg.signing_service_account_email:
                    raise ValueError(
                        "content_storage.type=gcs requires 'signing_service_account_email' "
                        "to sign V4 signed URLs for team banner/logo images (IAM signBlob "
                        "under Workload Identity, no JSON key). Set it to the signing "
                        "service account that holds storage.objects.get on the objects "
                        "bucket and on which the Workload Identity service account has "
                        "iam.serviceAccounts.signBlob."
                    )
                self._content_store = GcsContentStore(
                    bucket_name=f"{cfg.bucket_name}-objects",
                    project_id=cfg.project_id,
                    signing_service_account_email=cfg.signing_service_account_email,
                )
            elif isinstance(cfg, LocalContentStorageConfig):
                self._content_store = LocalContentStore(root_path=cfg.root_path)
            else:
                raise ValueError(
                    f"Unsupported content storage configuration: {type(cfg)}"
                )
        return self._content_store

    def get_rebac_engine(self) -> RebacEngine:
        if self._rebac_engine is None:
            self._rebac_engine = rebac_factory(
                self.configuration.security, kpi_writer=self.get_kpi_writer()
            )
        return self._rebac_engine

    def get_service_token_provider(self) -> M2MTokenProvider:
        """Client-credentials token minter for the control-plane service account.

        CTRLP-12 C2: the server-initiated erase path (lifecycle erase-at-expiry)
        has no user bearer, so it authenticates as the platform service principal
        using the **existing** ``control-plane`` Keycloak service account
        (``security.m2m``). Reuses the shared ``M2MTokenProvider`` (cached,
        refreshing client-credentials grant) — no bespoke token code. The SA's
        token carries a ``sub`` (so the runtime/KF accept it) and, once granted
        ``can_manage_platform``, the delete endpoints' C1 admin branch waives
        ownership.
        """
        if self._service_token_provider is None:
            m2m = self.configuration.security.m2m
            token_endpoint = resolve_endpoints(
                provider=m2m.provider,
                realm_url=str(m2m.realm_url).rstrip("/"),
                token_url=str(m2m.token_url) if m2m.token_url else None,
            ).token_endpoint
            self._service_token_provider = M2MTokenProvider(
                M2MAuthConfig(
                    keycloak_realm_url=str(m2m.realm_url).rstrip("/"),
                    client_id=m2m.client_id,
                    scope=m2m.scope,
                    token_url_override=token_endpoint,
                    secret_env=m2m.secret_env_var,
                )
            )
        return self._service_token_provider

    async def get_service_bearer(self) -> str:
        """Mint (or reuse a cached) service token as an ``Authorization`` value.

        Returns ``"Bearer <token>"`` for the lifecycle erase calls. Fails closed:
        ``M2MTokenProvider.get_token`` raises when the client secret is missing or
        the token endpoint refuses — the lifecycle treats that as a retryable
        error and leaves the queue entry un-done (CTRLP-12 C2/E1).
        """
        token = await self.get_service_token_provider().get_token()
        return f"Bearer {token}"

    def get_runtime_http_client(self) -> httpx.AsyncClient:
        """Return the pod-lifetime client for calls to configured runtimes.

        Runtime erasure can issue several ordered requests per conversation.
        Reuse this client so those calls share one connection pool; application
        shutdown owns closing it.
        """
        if self._runtime_http_client is None:
            local_preparations = (
                self.configuration.scheduler.enabled
                and self.get_scheduler_backend() == SchedulerBackend.MEMORY
                and any(
                    source.enabled
                    and source.preparation_enabled
                    and source.preparation_client_id == LOCAL_DEV_CLIENT_ID
                    for source in self.configuration.platform.runtime_catalog_sources
                )
            )
            self._runtime_http_client = httpx.AsyncClient(
                timeout=_RUNTIME_HTTP_TIMEOUT_SECONDS,
                # Never route private loopback credentials through an environment proxy.
                trust_env=not local_preparations
                and not uses_loopback_credential(
                    self.configuration.security,
                    self.configuration.storage.postgres.sqlite_path,
                ),
            )
        return self._runtime_http_client

    def get_agent_instance_store(self) -> AgentInstanceStore:
        if self._agent_instance_store is None:
            self._agent_instance_store = AgentInstanceStore(
                engine=self.get_pg_async_engine()
            )
        return self._agent_instance_store

    def get_team_capability_settings_store(self) -> TeamCapabilitySettingsStore:
        if self._team_capability_settings_store is None:
            self._team_capability_settings_store = TeamCapabilitySettingsStore(
                engine=self.get_pg_async_engine()
            )
        return self._team_capability_settings_store

    def get_team_routing_policy_store(self) -> TeamRoutingPolicyStore:
        if self._team_routing_policy_store is None:
            self._team_routing_policy_store = TeamRoutingPolicyStore(
                engine=self.get_pg_async_engine()
            )
        return self._team_routing_policy_store

    def get_platform_model_binding_store(self) -> PlatformModelBindingStore:
        if self._platform_model_binding_store is None:
            self._platform_model_binding_store = PlatformModelBindingStore(
                engine=self.get_pg_async_engine()
            )
        return self._platform_model_binding_store

    def get_model_discovery_state_store(self) -> ModelDiscoveryStateStore:
        if self._model_discovery_state_store is None:
            self._model_discovery_state_store = ModelDiscoveryStateStore(
                engine=self.get_pg_async_engine()
            )
        return self._model_discovery_state_store

    def get_pod_chat_default_store(self) -> PodChatDefaultStore:
        if self._pod_chat_default_store is None:
            self._pod_chat_default_store = PodChatDefaultStore(
                engine=self.get_pg_async_engine()
            )
        return self._pod_chat_default_store

    def get_platform_prompt_store(self) -> PlatformPromptStore:
        if self._platform_prompt_store is None:
            self._platform_prompt_store = PlatformPromptStore(
                engine=self.get_pg_async_engine()
            )
        return self._platform_prompt_store

    def get_creation_assistant_settings_store(self) -> CreationAssistantSettingsStore:
        if self._creation_assistant_settings_store is None:
            self._creation_assistant_settings_store = CreationAssistantSettingsStore(
                engine=self.get_pg_async_engine()
            )
        return self._creation_assistant_settings_store

    def get_platform_ui_settings_store(self) -> PlatformUiSettingsStore:
        if self._platform_ui_settings_store is None:
            self._platform_ui_settings_store = PlatformUiSettingsStore(
                engine=self.get_pg_async_engine()
            )
        return self._platform_ui_settings_store

    def get_platform_skill_policy_store(self) -> PlatformSkillPolicyStore:
        """Reuse one store backed by the configured shared database pool."""
        if self._platform_skill_policy_store is None:
            self._platform_skill_policy_store = PlatformSkillPolicyStore(
                engine=self.get_pg_async_engine()
            )
        return self._platform_skill_policy_store

    def get_marketplace_settings_store(self) -> PlatformMarketplaceSettingsStore:
        if self._marketplace_settings_store is None:
            self._marketplace_settings_store = PlatformMarketplaceSettingsStore(
                engine=self.get_pg_async_engine()
            )
        return self._marketplace_settings_store

    def get_agent_marketplace_store(self) -> AgentMarketplaceStore:
        if self._agent_marketplace_store is None:
            self._agent_marketplace_store = AgentMarketplaceStore(
                engine=self.get_pg_async_engine()
            )
        return self._agent_marketplace_store

    def get_announcement_store(self) -> AnnouncementStore:
        if self._announcement_store is None:
            self._announcement_store = AnnouncementStore(
                engine=self.get_pg_async_engine()
            )
        return self._announcement_store

    def get_knowledge_base_definition_store(self) -> KnowledgeBaseDefinitionStore:
        if self._knowledge_base_definition_store is None:
            self._knowledge_base_definition_store = KnowledgeBaseDefinitionStore(
                engine=self.get_pg_async_engine()
            )
        return self._knowledge_base_definition_store

    def get_knowledge_base_instance_store(self) -> KnowledgeBaseInstanceStore:
        if self._knowledge_base_instance_store is None:
            self._knowledge_base_instance_store = KnowledgeBaseInstanceStore(
                engine=self.get_pg_async_engine()
            )
        return self._knowledge_base_instance_store

    def get_platform_default_team_store(self) -> PlatformDefaultTeamStore:
        if self._platform_default_team_store is None:
            self._platform_default_team_store = PlatformDefaultTeamStore(
                engine=self.get_pg_async_engine()
            )
        return self._platform_default_team_store

    def get_team_admin_charter_store(self) -> TeamAdminCharterStore:
        if self._team_admin_charter_store is None:
            self._team_admin_charter_store = TeamAdminCharterStore(
                engine=self.get_pg_async_engine()
            )
        return self._team_admin_charter_store

    def get_model_reasoning_store(self) -> ModelReasoningStore:
        if self._model_reasoning_store is None:
            self._model_reasoning_store = ModelReasoningStore(
                engine=self.get_pg_async_engine()
            )
        return self._model_reasoning_store

    def get_model_display_name_override_store(self) -> ModelDisplayNameOverrideStore:
        if self._model_display_name_override_store is None:
            self._model_display_name_override_store = ModelDisplayNameOverrideStore(
                engine=self.get_pg_async_engine()
            )
        return self._model_display_name_override_store

    def get_conversation_trace_store(self) -> ConversationTraceStore:
        if self._conversation_trace_store is None:
            postgres = self.configuration.storage.postgres
            pool_size = postgres.pool_size or 5
            overflow = 10 if postgres.max_overflow is None else postgres.max_overflow
            # Share the configured pool, preserving capacity for product traffic.
            runtime_write_slots = min(12, (pool_size + max(0, overflow)) // 2)
            self._conversation_trace_store = ConversationTraceStore(
                self.get_pg_async_engine(),
                local_development=self.configuration.conversation_trace_local_development,
                runtime_write_slots=runtime_write_slots,
            )
        return self._conversation_trace_store

    def get_session_metadata_store(self) -> SessionMetadataStore:
        if self._session_metadata_store is None:
            self._session_metadata_store = SessionMetadataStore(
                engine=self.get_pg_async_engine()
            )
        return self._session_metadata_store

    def get_session_attachment_store(self) -> SessionAttachmentStore:
        if self._session_attachment_store is None:
            self._session_attachment_store = SessionAttachmentStore(
                engine=self.get_pg_async_engine()
            )
        return self._session_attachment_store

    def get_prompt_store(self) -> PromptStore:
        if self._prompt_store is None:
            self._prompt_store = PromptStore(engine=self.get_pg_async_engine())
        return self._prompt_store

    def get_team_wiki_store(self) -> TeamWikiStore:
        if self._team_wiki_store is None:
            self._team_wiki_store = TeamWikiStore(engine=self.get_pg_async_engine())
        return self._team_wiki_store

    def get_prompt_category_store(self) -> PromptCategoryStore:
        if self._prompt_category_store is None:
            self._prompt_category_store = PromptCategoryStore(
                engine=self.get_pg_async_engine()
            )
        return self._prompt_category_store

    def get_task_service(self) -> TaskService:
        if self._task_service is None:
            backend = self.get_scheduler_backend()
            temporal_provider = (
                self.get_temporal_client_provider()
                if backend == SchedulerBackend.TEMPORAL
                else None
            )
            self._task_service = TaskService.build(
                engine=self.get_pg_async_engine(),
                tables=TASK_TABLES,
                backend=backend,
                temporal_client_provider=temporal_provider,
                postgres_dsn=self.configuration.storage.postgres.dsn()
                if backend == SchedulerBackend.TEMPORAL
                else None,
            )
        return self._task_service

    def get_evaluation_store(self) -> EvaluationStore:
        if self._evaluation_store is None:
            self._evaluation_store = EvaluationStore(engine=self.get_pg_async_engine())
        return self._evaluation_store

    async def shutdown(self) -> None:
        for task in self._kpi_tasks:
            task.cancel()
        if self._kpi_tasks:
            await asyncio.gather(*self._kpi_tasks, return_exceptions=True)
        self._kpi_tasks = []
        if self._retained_postgres_kpi is not None:
            await asyncio.to_thread(self._retained_postgres_kpi.engine.dispose)
            self._retained_postgres_kpi = None
        if self._retained_opensearch_kpi is not None:
            await asyncio.to_thread(self._retained_opensearch_kpi.client.close)
            self._retained_opensearch_kpi = None
        if self._runtime_http_client is not None:
            try:
                await self._runtime_http_client.aclose()
            finally:
                self._runtime_http_client = None
        if self._rebac_engine is not None:
            try:
                await self._rebac_engine.close()
            except Exception:
                logger.debug("[REBAC] Failed to close ReBAC engine", exc_info=True)
            finally:
                self._rebac_engine = None

        if self._pg_async_engine is not None:
            try:
                await self._pg_async_engine.dispose()
            finally:
                self._pg_async_engine = None
