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

from dataclasses import dataclass
from typing import TYPE_CHECKING, Awaitable, Callable

import httpx
from fastapi import BackgroundTasks, Request
from fred_core.kpi.base_kpi_writer import BaseKPIWriter
from fred_core.security.fork_workload import ForkWorkload, uses_loopback_credential
from fred_core.sql import make_session_factory
from fred_core.store.base_content_store import ContentStore
from fred_core.tasks.service import TaskService
from fred_core.teams.metadata_store import TeamMetadataStore

if TYPE_CHECKING:
    from fred_core.kpi.base_kpi_store import BaseKPIStore
    from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
    from temporalio.client import Client as TemporalClient

from control_plane_backend.agent_instances.store import AgentInstanceStore
from control_plane_backend.agent_marketplace.store import AgentMarketplaceStore
from control_plane_backend.announcements.store import AnnouncementStore
from control_plane_backend.app.container import ControlPlaneContainer
from control_plane_backend.app.dependencies import get_application_container
from control_plane_backend.bootstrap.store import PlatformBootstrapStore
from control_plane_backend.capabilities.display_name_store import (
    ModelDisplayNameOverrideStore,
)
from control_plane_backend.capabilities.reasoning_store import ModelReasoningStore
from control_plane_backend.capabilities.settings_store import (
    TeamCapabilitySettingsStore,
)
from control_plane_backend.config.models import Configuration
from control_plane_backend.knowledge_bases.instance_store import (
    KnowledgeBaseInstanceStore,
)
from control_plane_backend.knowledge_bases.store import KnowledgeBaseDefinitionStore
from control_plane_backend.model_discovery.store import (
    ModelDiscoveryStateStore,
    PodChatDefaultStore,
)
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
from control_plane_backend.scheduler.policies.policy_models import (
    ConversationPolicyCatalog,
)
from control_plane_backend.scheduler.queue_store import PurgeQueueStore
from control_plane_backend.sessions.attachment_store import SessionAttachmentStore
from control_plane_backend.sessions.store import SessionMetadataStore
from control_plane_backend.team_wiki.store import TeamWikiStore
from control_plane_backend.teams.dependencies import (
    TeamServiceDependencies,
    build_team_service_dependencies,
)


@dataclass(slots=True)
class ProductServiceDependencies:
    """
    Bundle the collaborators required by product/session control-plane operations.

    Why this type exists:
    - Slice 3 moves `product/` away from hidden singleton lookups and toward
      explicit dependency injection
    - grouping the collaborators keeps route handlers small while making the
      product service contract visible and testable

    How to use it:
    - build it from the application container in FastAPI dependencies
    - pass it to `control_plane_backend.product.service` functions

    Example:
    - `deps = build_product_service_dependencies(container)`
    """

    configuration: Configuration
    team_dependencies: TeamServiceDependencies
    get_agent_instance_store: Callable[[], AgentInstanceStore]
    get_agent_marketplace_store: Callable[[], AgentMarketplaceStore]
    get_team_capability_settings_store: Callable[[], TeamCapabilitySettingsStore]
    get_team_routing_policy_store: Callable[[], TeamRoutingPolicyStore]
    get_platform_model_binding_store: Callable[[], PlatformModelBindingStore]
    get_model_discovery_state_store: Callable[[], ModelDiscoveryStateStore]
    get_pod_chat_default_store: Callable[[], PodChatDefaultStore]
    get_platform_prompt_store: Callable[[], PlatformPromptStore]
    get_creation_assistant_settings_store: Callable[[], CreationAssistantSettingsStore]
    get_platform_ui_settings_store: Callable[[], PlatformUiSettingsStore]
    get_platform_skill_policy_store: Callable[[], PlatformSkillPolicyStore]
    get_announcement_store: Callable[[], AnnouncementStore]
    get_knowledge_base_definition_store: Callable[[], KnowledgeBaseDefinitionStore]
    get_knowledge_base_instance_store: Callable[[], KnowledgeBaseInstanceStore]
    # Awaited, not held: the connection is a lazy singleton inside the provider,
    # so a deployment with no workflow engine configured only fails where a run
    # is actually dispatched.
    get_temporal_client: Callable[[], Awaitable["TemporalClient"]]
    get_model_reasoning_store: Callable[[], ModelReasoningStore]
    get_model_display_name_override_store: Callable[[], ModelDisplayNameOverrideStore]
    get_session_metadata_store: Callable[[], SessionMetadataStore]
    get_team_metadata_store: Callable[[], TeamMetadataStore]
    get_session_attachment_store: Callable[[], SessionAttachmentStore]
    get_prompt_store: Callable[[], PromptStore]
    get_prompt_category_store: Callable[[], PromptCategoryStore]
    get_team_wiki_store: Callable[[], TeamWikiStore]
    get_kpi_writer: Callable[[], BaseKPIWriter]
    get_kpi_store: Callable[[], "BaseKPIStore | None"]
    get_kpi_stores_for_erasure: Callable[
        [], "tuple[Callable[[], BaseKPIStore | None], ...]"
    ]
    get_policy_catalog: Callable[[], ConversationPolicyCatalog]
    get_purge_queue_store: Callable[[], PurgeQueueStore]
    get_task_service: Callable[[], TaskService]
    get_platform_bootstrap_store: Callable[[], PlatformBootstrapStore]
    get_runtime_http_client: Callable[[], httpx.AsyncClient]
    # Lets one service call batch several short reads on one pooled
    # connection; `None` (test fakes) falls back to one session per read.
    get_sql_session_factory: Callable[[], "async_sessionmaker[AsyncSession]"] | None = (
        None
    )
    get_content_store: Callable[[], ContentStore] | None = None
    get_service_bearer: Callable[[], Awaitable[str]] | None = None
    fork_workload: ForkWorkload = ForkWorkload()
    background_tasks: BackgroundTasks | None = None
    preparation_ids: list[str] | None = None


def build_product_service_dependencies(
    container: ControlPlaneContainer,
) -> ProductServiceDependencies:
    """
    Build explicit product-service collaborators from the application container.

    Why this function exists:
    - `product/` still relies on shared stores and `teams/` resolution, but
      Slice 3 needs those dependencies to be visible instead of global
    - this helper keeps container-to-service wiring centralized in one place

    How to use it:
    - call from FastAPI dependencies for request-scoped product routes
    - reuse it from compatibility bridges until all legacy callers are migrated

    Example:
    - `deps = build_product_service_dependencies(container)`
    """
    config = container.configuration
    return ProductServiceDependencies(
        configuration=config,
        fork_workload=ForkWorkload(
            client_id=config.security.m2m.client_id,
            loopback_only=config.app.address in {"127.0.0.1", "::1", "localhost"}
            and uses_loopback_credential(
                config.security, config.storage.postgres.sqlite_path
            ),
        ),
        team_dependencies=build_team_service_dependencies(container),
        get_agent_instance_store=container.get_agent_instance_store,
        get_agent_marketplace_store=container.get_agent_marketplace_store,
        get_team_capability_settings_store=container.get_team_capability_settings_store,
        get_team_routing_policy_store=container.get_team_routing_policy_store,
        get_platform_model_binding_store=container.get_platform_model_binding_store,
        get_model_discovery_state_store=container.get_model_discovery_state_store,
        get_pod_chat_default_store=container.get_pod_chat_default_store,
        get_platform_prompt_store=container.get_platform_prompt_store,
        get_creation_assistant_settings_store=container.get_creation_assistant_settings_store,
        get_platform_ui_settings_store=container.get_platform_ui_settings_store,
        get_platform_skill_policy_store=container.get_platform_skill_policy_store,
        get_announcement_store=container.get_announcement_store,
        get_knowledge_base_definition_store=container.get_knowledge_base_definition_store,
        get_knowledge_base_instance_store=container.get_knowledge_base_instance_store,
        get_temporal_client=lambda: (
            container.get_temporal_client_provider().get_client()
        ),
        get_model_reasoning_store=container.get_model_reasoning_store,
        get_model_display_name_override_store=container.get_model_display_name_override_store,
        get_session_metadata_store=container.get_session_metadata_store,
        get_team_metadata_store=container.get_team_metadata_store,
        get_session_attachment_store=container.get_session_attachment_store,
        get_prompt_store=container.get_prompt_store,
        get_prompt_category_store=container.get_prompt_category_store,
        get_team_wiki_store=container.get_team_wiki_store,
        get_kpi_writer=container.get_kpi_writer,
        get_kpi_store=container.get_kpi_store,
        get_kpi_stores_for_erasure=container.get_kpi_stores_for_erasure,
        get_policy_catalog=container.get_policy_catalog,
        get_purge_queue_store=container.get_purge_queue_store,
        get_task_service=container.get_task_service,
        get_platform_bootstrap_store=container.get_platform_bootstrap_store,
        get_runtime_http_client=container.get_runtime_http_client,
        get_service_bearer=container.get_service_bearer,
        get_sql_session_factory=lambda: make_session_factory(
            container.get_pg_async_engine()
        ),
        get_content_store=container.get_content_store,
    )


def get_product_service_dependencies(
    request: Request, background_tasks: BackgroundTasks
) -> ProductServiceDependencies:
    """
    Resolve request-scoped product-service collaborators from FastAPI state.

    Why this function exists:
    - product routes should consume explicit dependencies from the app container
      instead of relying on hidden globals in business code

    How to use it:
    - declare it with `Depends(...)` in product route handlers
    - pass the returned bundle to product service functions

    Example:
    - `deps: ProductServiceDependencies = Depends(get_product_service_dependencies)`
    """
    deps = build_product_service_dependencies(get_application_container(request))
    deps.background_tasks = background_tasks
    return deps
