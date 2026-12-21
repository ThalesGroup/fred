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

from datetime import datetime
from typing import Any, Literal
from uuid import UUID

from fred_core.common import TeamId
from fred_core.history.conversation_search import (
    ConversationSearchMatch,
    SearchResultLimit,
    SearchText,
)
from fred_sdk.contracts.capability import CapabilityCatalogEntry, ChatControlDescriptor
from fred_sdk.contracts.context import ModelBinding
from fred_sdk.contracts.execution import (
    SESSION_ID_RESERVED_CHAR,
    check_session_id,
    is_managed_fork_session_id,
)
from fred_sdk.contracts.models import TuningValue
from pydantic import AwareDatetime, BaseModel, Field, JsonValue, field_validator

from control_plane_backend.agent_instances.names import CopyLocale
from control_plane_backend.agent_instances.suspension import SuspensionReason
from control_plane_backend.config.models import (
    FrontendFeatureFlags,
    ManagedAgentFieldSpec,
    ManagedAgentTuning,
    UploadWarning,
)
from control_plane_backend.platform_ui_settings.schemas import HomeLayout
from control_plane_backend.sessions.fork_state import ForkStatus
from control_plane_backend.teams.schemas import Team, TeamWithPermissions
from control_plane_backend.users.schemas import PlatformRoleRelation, UserSummary


class PermissionSummary(BaseModel):
    """Frontend-friendly permission projection for product bootstrap flows.

    AUTHZ-05 review item 11: this used to also carry `items` (a flattened
    `resource:action` list from `list_display_permissions()`, itself derived
    from Keycloak app roles) plus six always-`False` placeholder booleans
    (`can_view_team_agents`, `can_manage_team_agents`, `can_manage_mcp_servers`,
    `can_view_feedback`, `can_submit_feedback`, `can_create_sessions`). Both
    were dead: Keycloak app roles were removed platform-wide in item 8a, so
    `items` was permanently `[]` for every user, and the six booleans were
    never populated by anything. Org-scoped gating is exactly the two fields
    below; team-scoped gating goes through `TeamWithPermissions.permissions`
    (already OpenFGA-derived, see `teams/service.py::_get_team_permissions_for_user`)
    instead of a bespoke org-level flag per feature.

    The `is_platform_admin` / `is_platform_observer` booleans became
    `platform_roles` when the admin tier split into five delegated roles, so a
    new role costs one enum member instead of a field in every consumer.
    """

    platform_roles: list[PlatformRoleRelation] = Field(
        default_factory=list,
        description=(
            "OpenFGA-derived org-level roles the caller EFFECTIVELY holds — the "
            "single source of truth for gating admin UI surfaces, never Keycloak "
            "roles. Union-resolved, so a platform_admin holds every role here; "
            "that is deliberately unlike `GET /users/platform-roles`, which "
            "reports directly-granted tuples only because those are what a "
            "revoke can actually delete."
        ),
    )


class FrontendBootstrap(BaseModel):
    """Small frontend bootstrap payload owned by control-plane."""

    current_user: UserSummary
    active_team: TeamWithPermissions
    available_teams: list[Team] = Field(default_factory=list)
    gcu_version: str | None = None
    team_admin_charter_enabled: bool
    kpi_analytics_available: bool = Field(
        description=(
            "True when an OpenSearch KPI store backs the `/kpi` read routes. "
            "When false they answer 503, so the frontend hides KPI surfaces."
        ),
    )
    compliance_export_available: bool = Field(
        default=False,
        description="Whether the deployment supports the compliance inventory export.",
    )
    feature_flags: FrontendFeatureFlags
    permissions: PermissionSummary
    upload_warning: UploadWarning | None = Field(
        default=None,
        description=(
            "Deployer-configured banner for upload surfaces (document upload "
            "drawer, chat attachments), from `platform.frontend.upload_warning` "
            "(MIGR-01.01). `None` when the deployment configures none — the "
            "frontend then renders nothing. Deliberately on the authenticated "
            "bootstrap, not the pre-auth `FrontendConfig`: upload surfaces only "
            "render post-auth, and `FrontendConfig` stays minimal."
        ),
    )


class FrontendUserAuthConfig(BaseModel):
    """Public pre-auth user-authentication config for frontend bootstrap.

    Mirrors `fred_core` `SecurityConfiguration.user`. Served unauthenticated so the
    frontend can initialize the configured OIDC provider before login. Carries
    public OIDC client and identity-mapping values, never secrets; issuer URL and
    client ID are emitted only when auth is enabled.
    """

    enabled: bool
    realm_url: str | None = None
    client_id: str | None = None
    provider: str = "keycloak"
    scope: str | None = None
    user_directory: str = "keycloak"
    uid_claim: str = "sub"
    roles_claim: list[str] | None = None


class FrontendUiThemes(BaseModel):
    """Platform default UI theme and hidden theme ids, as the frontend reads them."""

    default_theme: str | None = None
    hidden_themes: list[str] = Field(default_factory=list)


class FrontendConfig(BaseModel):
    """Public pre-auth frontend configuration surface.

    Served by an unauthenticated endpoint and consumed at Stage 0 of frontend
    startup, before the auth decision. Kept intentionally minimal — user auth
    plus the Terms-of-Use (CGU) gating switch. No product/session/team state
    (that stays on `FrontendBootstrap`).
    """

    platform_access_enabled: bool = False
    user_auth: FrontendUserAuthConfig
    gcu_version: str | None = None
    """Active Terms-of-Use / CGU version the deployment requires, or `None` when
    gating is off. This is the **authoritative** source the frontend GCU guard
    reads: it must be available *before* authentication, because the
    authenticated `/frontend/bootstrap` is itself GCU-gated (it 403s with
    `user_not_accept_gcu` until the user accepts) — a chicken-and-egg that would
    otherwise hide the very version needed to render the acceptance page. The
    value is `None` whenever gating is effectively disabled (user auth off, per
    `security.user.enabled`, or `app.gcu_version` unset), so deployments without
    CGU are never routed to the acceptance screen."""
    root_bootstrap_completed: bool = Field(
        ...,
        description=(
            "Whether POST /bootstrap/platform-admin (AUTHZ-07) has ever "
            "succeeded on this deployment. True once the durable "
            "PlatformBootstrapStore marker is set, permanently — never "
            "re-derived from live OpenFGA state, so removing every "
            "platform_admin relation later does not flip this back to False "
            "(same rationale as BootstrapAlreadyCompletedError). Not "
            "sensitive: it reveals only 'has anyone ever bootstrapped this "
            "instance', never who, never the secret, never any identity — "
            "safe on this public/unauthenticated surface, same as gcu_version."
        ),
    )
    root_bootstrap_required: bool = Field(
        ...,
        description=(
            "The authoritative frontend gating decision for BootstrapGuard — "
            "true only when `security.user.enabled AND security.rebac.enabled "
            "AND NOT root_bootstrap_completed`. Deliberately distinct from "
            "`root_bootstrap_completed`, which stays the truthful durable "
            "historical marker and is never reinterpreted: on deployments "
            "where user authentication or ReBAC is disabled, "
            "`root_bootstrap_completed` is still False on a fresh database "
            "even though `POST /bootstrap/platform-admin` deliberately "
            "refuses with 503 there, so the frontend must not treat "
            "'not completed' alone as 'must show the bootstrap page'. The "
            "frontend must gate on this field, not re-derive the ReBAC/auth "
            "predicate itself."
        ),
    )
    ui_themes: FrontendUiThemes | None = Field(
        default=None,
        description=(
            "Platform UI theme settings, omitted when never saved. Public on "
            "purpose: the frontend resolves the theme before its first paint, "
            "before authentication. Theme ids only, no admin-authored content."
        ),
    )
    onboarding_tour_enabled: bool = Field(
        default=False,
        description=(
            "Document-start setting for automatic tutorial offers. Eligible first-time "
            "terms acceptance offers Getting started; other accounts receive Discover once."
        ),
    )
    capitalize_user_names: bool = Field(
        default=False,
        description=(
            "Display the signed-in user's OIDC first and full names properly cased "
            '("DANIEL DUPONT" as "Daniel Dupont"). Off shows them exactly as the '
            "identity provider sends them."
        ),
    )


class AgentTemplateSummary(BaseModel):
    """Catalog summary for one instantiable managed-agent template."""

    template_id: str
    source_runtime_id: str
    source_agent_id: str
    display_name: str
    description: str
    description_by_lang: dict[str, str] | None = None
    category: str
    tags: list[str] = Field(default_factory=list)
    capabilities: list[str] = Field(default_factory=list)
    team_instantiable: bool = True
    status: Literal["available", "unavailable"] = "available"
    default_tuning_fields: list[ManagedAgentFieldSpec] = Field(
        default_factory=list,
        description=(
            "Tunable field descriptors declared by the template. "
            "The frontend renders these dynamically at enrollment time. "
            "Empty when the template declares no tunable fields."
        ),
    )
    available_capabilities: list[CapabilityCatalogEntry] = Field(
        default_factory=list,
        description=(
            "Capabilities installed on this template's source pod (#1974/#1978, "
            "RFC AGENT-CAPABILITY §3.8), aggregated from the pod's manifest "
            "advertisement. MCP servers surface here as ordinary capabilities "
            "keyed by their plain catalog server id (#1988). Drives the one "
            "Tools tab in agent creation; config_fields render through the "
            "metadata-driven form. For a template with "
            "`supports_capabilities=False` it lists only the capabilities "
            "included with the agent."
        ),
    )
    supports_capabilities: bool = Field(
        default=True,
        description=(
            "Whether this template genuinely participates in capability "
            "selection, unfiltered by the team's can_use grants — unlike "
            "available_capabilities, which an empty team grant also empties. "
            "False means the agent offers no free selection: every entry of "
            "available_capabilities is included with it, always active and "
            "configurable, and a submitted selection is ignored."
        ),
    )
    inherited_capability_ids: list[str] = Field(
        default_factory=list,
        description="Capabilities required by platform auto-add for eligible instances of this template.",
    )
    default_capability_ids: list[str] = Field(
        default_factory=list,
        description=(
            "Capability ids this template activates by default (RFC "
            "AGENT-CAPABILITY §2), verbatim from the pod's "
            "`definition.default_mcp_servers` — MCP-derived and native ids "
            "alike. Unlike `available_capabilities` this list is NOT filtered "
            "by the team's `can_use`: intersect the two client-side to get "
            "the defaults a team may actually activate. The agent-creation "
            "form uses it to pre-tick a new instance's capabilities so a "
            "template's declared defaults are not silently dropped by an "
            "explicit empty selection.\n\n"
            "Affects NEW instances only. An instance enrolled before this "
            "field existed persisted a genuine `selected_capability_ids: []` "
            "(the form always submitted an explicit selection), which is "
            "indistinguishable from a deliberate 'no capabilities' — so "
            "`materialize_default_capability_selections` skips it by design "
            "(it backfills `None` rows only). Such instances do not gain "
            "their template's defaults retroactively and must be re-ticked "
            "by hand."
        ),
    )


class AgentMarketplaceState(BaseModel):
    """The agent's marketplace entry as its team card shows it."""

    state: Literal["published", "removed", "dismissed"] = Field(
        description=(
            "`removed` after an automatic or platform admin removal (shown "
            "until hidden); `dismissed` after a removal by the team or Hide."
        )
    )
    version: int = Field(
        description="Entry version, sent back as `expected_version` by publish and unpublish."
    )
    published_at: datetime = Field(description="Date of the current publication.")
    modified: bool = Field(
        default=False,
        description="The agent changed since the published snapshot was taken.",
    )
    removed_reason: str | None = None
    removed_message: str | None = Field(
        default=None, description="Optional reason given by a platform admin."
    )
    removed_at: datetime | None = None
    like_count: int = 0
    import_count: int = 0


class ManagedAgentInstanceSummary(BaseModel):
    """Primary team-visible managed agent identity exposed to the frontend."""

    agent_instance_id: str
    team_id: TeamId
    template_id: str
    display_name: str
    description: str | None = None
    role: str = Field(
        description=(
            "Short one-line summary of what this agent does, distinct from "
            "the longer `description` — shown on the agent card so a "
            "teammate can recall the agent's purpose without reading the "
            "full description. Server-set to `display_name` at enrollment "
            "until independently edited (#2076)."
        ),
    )
    usage_statement: str = Field(
        default="",
        description=(
            "User-authored intended-use statement (purpose, target/impacted "
            "users, data handled, outputs, error impact) captured in the "
            "agent form's Engagement tab, used to screen for platform/"
            "organization risk (#2105). Empty for agents enrolled before "
            "#2105 until independently edited — required at creation and "
            "enforced by the agent edit form on save, but omittable on "
            "`UpdateAgentInstanceRequest` (like `role`) so partial updates "
            "such as the enable/disable toggle are unaffected."
        ),
    )
    recommended_chat_profile_id: str | None = Field(
        default=None,
        description=(
            "Chat profile this agent's new conversations start on. Null "
            "follows the team default."
        ),
    )
    status: Literal["enabled", "disabled"]
    suspension_reason: SuspensionReason | None = Field(
        default=None,
        description=(
            "Platform-forced suspension reason (#1975, RFC §3.9), or null when "
            "the instance is not suspended. Distinct from `status` (the "
            "editor's enable/disable toggle): a suspended instance is hidden "
            "from chat-only members and shows editors a warning with a locked "
            "enable toggle. One of capability_unavailable / "
            "capability_access_revoked / capability_config_invalid / "
            "capability_pending (a capability is still preparing its saved "
            "configuration, or failed to)."
        ),
    )
    suspension_detail: str | None = Field(
        default=None,
        description=(
            "Plain-language failure message carried with "
            "`suspension_reason=capability_pending` when a capability "
            "reported that preparing its configuration failed; null while it "
            "is still pending and for every other reason."
        ),
    )
    created_at: datetime | None = None
    updated_at: datetime | None = None
    created_by: str | None = None
    updated_by: str | None = Field(
        default=None,
        description=(
            "Uid of the last user who edited the instance (#1952). "
            "Server-authoritative and read-only; null when the instance was "
            "never user-edited (seed/startup saves have no acting user)."
        ),
    )
    tuning_field_values: dict[str, TuningValue] = Field(
        default_factory=dict,
        description=(
            "Current user-set values for this instance's tunable fields. "
            "Keyed by ManagedAgentFieldSpec.key. Empty when no fields have been customised."
        ),
    )
    excluded_inherited_capability_ids: list[str] = Field(default_factory=list)
    inherited_capability_ids: list[str] | None = Field(
        default=None,
        description="Capabilities required by platform auto-add in the team agent list.",
    )
    selected_capability_ids: list[str] | None = Field(
        default=None,
        description=(
            "Explicit selection for this instance. Null follows the template's "
            "selection. The team agent list reports inherited tools separately."
        ),
    )
    capability_config: dict[str, dict[str, Any]] = Field(
        default_factory=dict,
        description=(
            "Per-capability stored config envelopes "
            "({'schema_version', 'config'}) keyed by capability id, as "
            "validated by the pod at save time. The edit form re-renders the "
            "capability's config_fields from the inner 'config' object."
        ),
    )
    runtime_status: Literal["ok", "unavailable"] = Field(
        default="ok",
        description=(
            "ok when the pod is reachable at listing time; "
            "unavailable when the pod cannot be contacted."
        ),
    )
    catalog_warnings: list[str] = Field(
        default_factory=list,
        description=(
            "Non-empty when stored MCP server IDs are absent from the live pod catalog. "
            "Admin must delete and recreate the instance to resolve."
        ),
    )
    marketplace: AgentMarketplaceState | None = Field(
        default=None,
        description=(
            "Null when the agent was never published. Members who are not "
            "editors or team admin only get a `published` state, "
            "never `modified` nor a removal."
        ),
    )


class HomeAgentsResponse(BaseModel):
    """Bounded home launchers and explicit history degradation status."""

    agents: list[ManagedAgentInstanceSummary]
    history_unavailable: bool = False


class FeaturedHomeAgent(BaseModel):
    """A carousel agent the user can chat with, with its admin-written extras."""

    agent: ManagedAgentInstanceSummary
    badge: str | None = None
    highlights: list[str] = Field(default_factory=list)


class HomeShowcaseResponse(BaseModel):
    """Platform home mode plus the featured and question agents usable by the current user."""

    layout: HomeLayout = "classic"
    show_trends: bool = True
    show_responsible_ai: bool = True
    featured: list[FeaturedHomeAgent] = Field(default_factory=list)
    ask_agent: ManagedAgentInstanceSummary | None = None
    ask_max_chat_input_chars: int | None = Field(
        default=None,
        ge=1,
        description=(
            "Chat message limit of the question agent's runtime pod; null when "
            "unpublished or not read in time (the chat still enforces it)."
        ),
    )


class RuntimeAgentExecutionPreparation(BaseModel):
    """
    Execution preparation for a direct runtime agent target (not a managed instance).

    Returned by POST /teams/{team_id}/runtimes/{runtime_id}/prepare-execution.
    Gives the evaluation worker an ingress-safe URL and a short-lived grant
    without exposing cluster-internal hostnames.
    """

    runtime_id: str
    agent_id: str
    team_id: TeamId
    evaluate_url: str = Field(
        ..., description="Ingress-relative URL for POST /agents/evaluate."
    )


class ExecutionPreparation(BaseModel):
    """
    Control-plane contract returned by prepare-execution.

    Gives the frontend everything needed to call one runtime pod securely
    without learning cluster topology.

    URL fields (execute_url, execute_stream_url, messages_url_template) MUST be:
    - relative, ingress-facing, opaque to the frontend
    - MUST NOT be *.svc.cluster.local, Pod IPs, or cluster-internal hostnames

    messages_url_template uses RFC 6570 Level 1 URI Template syntax.
    Example: /runtime/agents-v2/agents/sessions/{session_id}/messages
    """

    agent_instance_id: str
    team_id: TeamId
    runtime_id: str
    execution_transport: Literal["sse"] = "sse"
    execute_url: str = Field(
        ..., description="Ingress-relative URL for non-streaming execution."
    )
    execute_stream_url: str = Field(
        ..., description="Ingress-relative URL for SSE streaming execution."
    )
    messages_url_template: str = Field(
        ...,
        description=(
            "RFC 6570 Level 1 URI Template for runtime history. "
            "Example: /runtime/agents-v2/agents/sessions/{session_id}/messages"
        ),
    )
    supports_streaming: bool = True
    supports_hitl: bool = True
    supports_ui_parts: bool = True
    max_chat_input_chars: int | None = Field(
        default=None,
        ge=1,
        description=(
            "Maximum Unicode code points accepted in one submitted chat message, "
            "as advertised by the selected runtime pod. Null when an older runtime "
            "does not publish the policy."
        ),
    )
    chat_controls: list[ChatControlDescriptor] = Field(
        default_factory=list,
        description=(
            "Computed chat-time composer controls for this instance (CAPAB-01 "
            "#1976, RFC §3.3/§3.7), evaluated per capability on the pod at "
            "session prep and flattened in capability-registration then "
            "returned-list order. Supersedes the retired `effective_chat_options`: "
            "the composer resolves each `widget` id against the owning "
            "capability's plugin registry (§9) and silently skips unknown ids. "
            "Never persisted — a cache-aside projection of stored config."
        ),
    )
    runtime_display_name: str | None = None
    max_session_idle_seconds: int | None = None
    context_prompt_text: str | None = Field(
        default=None,
        description=(
            "Resolved text of the session's context prompt, if one is set. "
            "The runtime injects this as a conversation-level context. "
            "Null when no context prompt is configured for the session."
        ),
    )
    capability_base_urls: dict[str, str] = Field(
        default_factory=dict,
        description=(
            "Ingress-relative base URL of each selected capability's auto-mounted "
            "router, keyed by capability id (AGENT-CAPABILITY-RFC §9.1, #1979). "
            "The instance-bound (in-session) counterpart of the template catalog's "
            "route_base_url: the frontend calls these pod routes directly (no "
            "proxy), with the same bearer it already uses for execution."
        ),
    )
    chat_default_profile_id: str | None = Field(
        default=None,
        description=(
            "Team's default chat model profile id, resolved from its stored "
            "TeamRoutingPolicy at session prep (TEAM-ROUTING-POLICY-RFC.md §8.2, "
            "TEAM-05, #2118). Null when the team has no routing policy — the "
            "runtime then uses its own deployment default. The frontend folds this "
            "onto RuntimeContext exactly like context_prompt_text (same three-hop "
            "channel, same 'resolved once per session, not re-fetched per turn' "
            "contract)."
        ),
    )
    chat_profile_id: str | None = Field(
        default=None,
        description=(
            "User-level chat profile for this call only, set solely from the "
            "evaluator's `agent_model_override`. Forwarded as "
            "`RuntimeContext.chat_profile_id`; the pod re-validates it."
        ),
    )
    reasoning_enabled_model_ids: list[str] = Field(
        default_factory=list,
        description=(
            'kind="model" capability ids whose reasoning a platform admin has '
            "switched on (REASON-01, `MODEL-REASONING-ENABLEMENT-RFC.md` §5.5). "
            "Resolved once here at session prep and folded onto RuntimeContext "
            "by the frontend, exactly like chat_default_profile_id — the same "
            "three-hop channel, deliberately not a per-turn lookup. GLOBAL, not "
            "per team: an activation ('does this model run with reasoning'), "
            "not a permission — per-team model access is untouched (§5.1). "
            "**Empty means no model reasons** (§5.6, off by default); the "
            "runtime strips the reasoning settings for every model absent from "
            "this list at client construction (§5.6.2)."
        ),
    )


class SessionListItem(BaseModel):
    """One session entry in the sidebar session list."""

    session_id: str
    team_id: TeamId
    agent_instance_id: str | None = None
    agent_display_name: str | None = Field(
        default=None,
        description="Agent display name retained after deletion; legacy rows may have no snapshot.",
    )
    title: str | None = None
    context_prompt_ids: list[str] = Field(
        default_factory=list,
        description=(
            "Ordered prompt-library ids attached to this session as chat context "
            "(personal/team prompt UUIDs or 'default:{category}'). Empty when none "
            "are attached. Concatenated in order as conversation context at "
            "execution time."
        ),
    )
    created_at: datetime | None = None
    updated_at: datetime | None = None
    fork_status: ForkStatus | None = None


class ConversationSearchCursor(BaseModel):
    created_at: AwareDatetime
    session_id: str


class ConversationSearchRequest(BaseModel):
    query: SearchText
    before: ConversationSearchCursor | None = None
    limit: SearchResultLimit | None = None


class ConversationSearchResult(ConversationSearchMatch):
    agent_instance_id: str
    agent_display_name: str | None = None
    title: str | None = None


class ConversationSearchResponse(BaseModel):
    results: list[ConversationSearchResult]
    next_page: ConversationSearchCursor | None = None
    history_unavailable: bool = False
    timed_out: bool = False


class SessionDetails(SessionListItem):
    """Owned conversation metadata and routing for direct runtime history reads."""

    agent_deleted: bool = False
    messages_url: str | None = Field(
        default=None,
        description="Browser-facing history URL, independent of agent execution availability.",
    )
    fork_source_status: Literal["available", "deleted", "unavailable"] | None = None
    fork_source_session_id: str | None = None
    fork_error: str | None = None
    fork_retryable: bool | None = None
    fork_final_rank: int | None = None
    fork_composer_settings: dict[str, JsonValue] | None = None


class CreateConversationForkRequest(BaseModel):
    exchange_id: str = Field(min_length=1, max_length=255)
    creation_key: UUID


class InactiveSessionItem(BaseModel):
    """Inactive conversation with its current or preserved agent display name."""

    session_id: str
    team_id: TeamId
    title: str | None = None
    agent_name: str | None = None
    updated_at: datetime | None = None


class InactiveSessionsResponse(BaseModel):
    sessions: list[InactiveSessionItem]


class BulkDeleteSessionRef(BaseModel):
    """A (session, space) pair to delete. team_id is required because a session
    is only addressable within its team; ownership is still enforced per session
    server-side, so a wrong pair simply fails rather than deleting anything."""

    session_id: str
    team_id: TeamId


class BulkDeleteSessionsRequest(BaseModel):
    sessions: list[BulkDeleteSessionRef]


class BulkDeleteSessionsResponse(BaseModel):
    """Partial-success report: bulk delete never aborts the whole batch on one
    failure (a since-deleted or non-owned session just lands in `failed`)."""

    deleted: list[str]
    failed: list[str]


class SessionAttachmentSummary(BaseModel):
    """Persisted conversation-level attachment metadata owned by control-plane."""

    attachment_id: str
    name: str
    mime: str | None = None
    size_bytes: int | None = None
    summary_md: str
    document_uid: str | None = None
    storage_key: str | None = None
    created_at: datetime | None = None
    updated_at: datetime | None = None
    cleanup_pending: Literal[True] | None = None


class CreateSessionAttachmentRequest(BaseModel):
    """Payload used to persist one attachment after upload and fast-ingest."""

    attachment_id: str
    name: str
    mime: str | None = None
    size_bytes: int | None = None
    summary_md: str
    document_uid: str | None = None
    storage_key: str | None = None


class PromptSummary(BaseModel):
    """Small team-scoped prompt-library projection used for listings."""

    id: str
    name: str
    command: str | None = None
    description: str | None = None
    category_id: str | None = None
    emoji: str | None = None
    tags: list[str] = []
    text_preview: str | None = None
    created_by: str | None = None
    version: int = 1
    published: bool = False
    import_count: int = 0
    session_count: int = 0
    score: float | None = None
    avg_input_tokens: int | None = None
    avg_output_tokens: int | None = None
    created_at: datetime | None = None
    updated_at: datetime | None = None
    # For the caller only; set on the team listing, False elsewhere.
    is_favorite: bool = False


class PromptCommandSummary(BaseModel):
    """One invocable prompt of a team, as the chat composer's menu needs it.

    Its own payload rather than a filter over `PromptSummary`: the composer
    resolves a typed command against every command the team holds, so this
    listing is not capped, and it must stay small enough for that to be free.
    """

    prompt_id: str
    command: str
    name: str
    description: str | None = None
    emoji: str | None = None


class PromptDetail(PromptSummary):
    """Full team-scoped prompt-library payload including prompt text."""

    team_id: TeamId
    text: str


class MarketplacePromptSummary(PromptSummary):
    """One published prompt card in the global prompts marketplace listing.

    Extends the lightweight ``PromptSummary`` (``text_preview`` only, not the
    full text) with the author team id and display name — the name is both the
    card label and the team filter chip. The full prompt text is fetched on
    demand via ``MarketplacePromptDetail`` when a card is opened, so the listing
    payload stays small even with many published prompts. ``published`` is
    always ``True`` here.
    """

    team_id: TeamId
    team_name: str


class MarketplacePromptDetail(PromptDetail):
    """Full published prompt (with text) for the marketplace read-only view.

    Fetched on demand when a marketplace card is opened, so the "copy to
    clipboard" action has the full text without the listing carrying every
    prompt's text. Adds the author team display name.
    """

    team_name: str


class ContextPromptSummary(BaseModel):
    """One prompt entry in the chat-context picker (union of personal + team prompts)."""

    id: str
    name: str
    description: str | None = None
    scope: Literal["personal", "team"]
    category_id: str | None = None
    version: int
    session_count: int
    score: float | None = None
    is_favorite: bool = False


class PromptScoreUpdateRequest(BaseModel):
    """Request body for updating the quality score of one prompt."""

    score: float = Field(..., ge=0.0, le=5.0)


class PromptPromoteRequest(BaseModel):
    """Request body for promoting (copy-by-value) one prompt to another team."""

    target_team_id: str = Field(..., min_length=1)


class AgentCopyCapability(BaseModel):
    """One capability of the agent, as shown to the user."""

    id: str
    name: str = Field(description="i18n key of the capability's display name.")


class AgentCopyTarget(BaseModel):
    """Readiness of one destination for copying an agent (advisory)."""

    team_id: TeamId
    template_enabled: bool
    missing_capabilities: list[AgentCopyCapability] = Field(default_factory=list)


class AgentCopyTargetsResponse(BaseModel):
    """Destinations the caller can copy an agent to: personal space and edited teams."""

    targets: list[AgentCopyTarget]


class AgentCopyRequest(BaseModel):
    """Copy one agent into one or more destinations.

    `display_name` is the "Duplicate" case: allowed only for a single target
    equal to the source team, and kept as is. Otherwise the source name is
    kept when free in the destination, else named ``<name> (copy N)`` from 1,
    the word following `locale`.
    """

    target_team_ids: list[str] = Field(..., min_length=1)
    display_name: str | None = Field(default=None, min_length=1)
    locale: CopyLocale | None = Field(
        default=None,
        description="Caller's UI language, picking the word of a renamed copy (`copie`/`copy`); English when absent.",
    )

    # Stored without surrounding spaces: names are unique per team, compared trimmed.
    @field_validator("display_name", mode="before")
    @classmethod
    def _strip_display_name(cls, value: object) -> object:
        return value.strip() if isinstance(value, str) else value


class AgentCopyNotice(BaseModel):
    """A capability copied with something left for an editor to redo."""

    capability: AgentCopyCapability
    message: str


class AgentCopyResult(BaseModel):
    """Outcome of copying an agent into one destination."""

    team_id: str
    agent: ManagedAgentInstanceSummary | None = None
    dropped_capabilities: list[AgentCopyCapability] = Field(
        default_factory=list,
        description="Capabilities left out: not usable in the destination, or rejected there.",
    )
    notices: list[AgentCopyNotice] = Field(
        default_factory=list,
        description="What an editor must redo in the destination, per capability.",
    )
    error: str | None = None
    error_code: str | None = Field(
        default=None,
        description="Stable code of the failure, e.g. `agent_name_conflict` for a duplicate under a taken name.",
    )


class AgentCopyResponse(BaseModel):
    """Per-destination results of an agent copy."""

    results: list[AgentCopyResult]


class MarketplaceImportRequest(BaseModel):
    """Request body for importing a published prompt into one or more teams.

    Copy-by-value into every target space the caller can edit (personal space
    or a team where the caller is editor). Each copy is a fresh instance with a
    reset usage counter; on name collision the server appends a ``_imported-N``
    suffix.
    """

    target_team_ids: list[str] = Field(..., min_length=1)


class MarketplaceImportResult(BaseModel):
    """Outcome of importing a published prompt into one target space."""

    team_id: str
    prompt: PromptSummary | None = None
    error: str | None = None
    error_code: str | None = None


class MarketplaceImportResponse(BaseModel):
    """Per-target results of a marketplace import into several teams."""

    results: list[MarketplaceImportResult]


# Lowercase ASCII, digits, hyphen and underscore. Deliberately rejected
# rather than repaired: a caller sending "Résumé" gets an error, not "resume".
_COMMAND_PATTERN = r"^[a-z0-9_-]+$"
# Matches `PromptRow.command`; the import suffixer trims against it too.
COMMAND_MAX_LENGTH = 64


class CreatePromptRequest(BaseModel):
    """Request body for creating one team-scoped prompt-library record."""

    name: str = Field(..., min_length=1, max_length=255)
    description: str | None = Field(default=None, max_length=500)
    category_id: str | None = Field(default=None)
    emoji: str | None = Field(default=None, max_length=8)
    tags: list[str] = Field(default_factory=list)
    text: str = Field(..., min_length=1)
    command: str | None = Field(
        default=None,
        pattern=_COMMAND_PATTERN,
        max_length=COMMAND_MAX_LENGTH,
        description=(
            "Optional slug identifying this prompt for invocation from the chat "
            "composer. Lowercase ASCII letters, digits, '-' and '_'. Unique per "
            "team. Empty or whitespace-only input is stored as no command."
        ),
    )

    @field_validator("command", mode="before")
    @classmethod
    def _blank_command_is_none(cls, value: object) -> object:
        """Collapse "" and whitespace to None so storage has one empty form."""

        if isinstance(value, str) and not value.strip():
            return None
        return value


class UpdatePromptRequest(BaseModel):
    """Request body for replacing one team-scoped prompt-library record."""

    name: str = Field(..., min_length=1, max_length=255)
    description: str | None = Field(default=None, max_length=500)
    category_id: str | None = Field(default=None)
    emoji: str | None = Field(default=None, max_length=8)
    tags: list[str] = Field(default_factory=list)
    text: str = Field(..., min_length=1)
    command: str | None = Field(
        default=None,
        pattern=_COMMAND_PATTERN,
        max_length=COMMAND_MAX_LENGTH,
        description=(
            "Optional slug identifying this prompt for invocation from the chat "
            "composer. Lowercase ASCII letters, digits, '-' and '_'. Unique per "
            "team. Empty or whitespace-only input is stored as no command."
        ),
    )

    @field_validator("command", mode="before")
    @classmethod
    def _blank_command_is_none(cls, value: object) -> object:
        """Collapse "" and whitespace to None so storage has one empty form."""

        if isinstance(value, str) and not value.strip():
            return None
        return value


class PromptCategorySummary(BaseModel):
    """Team-owned prompt category (PROMPT-09) — not a shared global taxonomy."""

    id: str
    team_id: TeamId
    name: str
    created_at: datetime | None = None
    updated_at: datetime | None = None


class CreatePromptCategoryRequest(BaseModel):
    """Request body for creating one team-scoped prompt category."""

    name: str = Field(..., min_length=1, max_length=120)


class UpdatePromptCategoryRequest(BaseModel):
    """Request body for renaming one team-scoped prompt category."""

    name: str = Field(..., min_length=1, max_length=120)


class CreateSessionRequest(BaseModel):
    """Register session metadata in control-plane at session creation time."""

    session_id: str = Field(
        ...,
        min_length=1,
        description=(
            "Frontend-generated UUID. Must not contain "
            f"{SESSION_ID_RESERVED_CHAR!r}, which pods reserve to name graph threads."
        ),
    )
    agent_instance_id: str | None = Field(default=None)
    title: str | None = Field(default=None, max_length=500)

    @field_validator("session_id")
    @classmethod
    def _session_id_is_runnable(cls, session_id: str) -> str:
        # A session id no pod accepts would be registered but never runnable.
        check_session_id(session_id)
        if is_managed_fork_session_id(session_id):
            raise ValueError("Fork session identifiers are assigned by the server.")
        return session_id


class UpdateSessionRequest(BaseModel):
    """Update control-plane-owned session metadata.

    All fields are optional — send only what needs changing.
    Typical callers:
    - frontend after a completed turn: ``{ "updated_at": "<iso>" }``
    - user renames a session: ``{ "title": "My analysis" }``
    - user sets chat context: ``{ "context_prompt_ids": ["<id1>", "<id2>"] }``
    - user clears chat context: ``{ "context_prompt_ids": [] }``
    """

    updated_at: datetime | None = Field(
        default=None,
        description=(
            "Frontend-observed last activity timestamp. Used only for "
            "control-plane session metadata freshness, not runtime message history."
        ),
    )
    title: str | None = Field(
        default=None,
        max_length=500,
        description="Human-readable session title shown in the sidebar.",
    )
    context_prompt_ids: list[str] | None = Field(
        default=None,
        description=(
            "Full ordered replacement set of prompt-library ids to attach as chat "
            "context (personal/team prompt UUIDs or 'default:{category}'). The "
            "server diffs against the current set: removed ids are detached, new "
            "ids attached, order rewritten. An empty list clears the context. "
            "Omit the field entirely to leave the context unchanged (e.g. on a "
            "freshness-only PATCH); a present null is treated as a clear."
        ),
    )


class CreateAgentInstanceRequest(BaseModel):
    """Request body for enrolling a discovered template for a team."""

    template_id: str = Field(
        ...,
        min_length=1,
        description=(
            "Composite template identity: '{source_runtime_id}:{source_agent_id}'. "
            "Obtained from GET /teams/{team_id}/agent-templates."
        ),
    )
    display_name: str = Field(..., min_length=1, max_length=255)

    # Stored without surrounding spaces: names are unique per team, compared trimmed.
    @field_validator("display_name", mode="before")
    @classmethod
    def _strip_display_name(cls, value: object) -> object:
        return value.strip() if isinstance(value, str) else value

    description: str | None = Field(default=None, max_length=500)
    role: str | None = Field(
        default=None,
        min_length=1,
        max_length=255,
        description=(
            "Optional short one-line summary of what this agent does. "
            "Defaults to `display_name` when omitted (#2076)."
        ),
    )
    usage_statement: str = Field(
        ...,
        min_length=1,
        description=(
            "Required intended-use statement (purpose, target/impacted users, "
            "data handled, outputs, error impact) — used to screen for "
            "platform/organization risk (#2105). Hard-required at creation, "
            "unlike the optional `role`."
        ),
    )
    tuning_field_values: dict[str, TuningValue] | None = Field(
        default=None,
        description=(
            "Optional initial values for the template's tunable fields. "
            "Keys must match ManagedAgentFieldSpec.key values from the template. "
            "Unknown keys are ignored. Known values are validated against the "
            "declared field type and constraints."
        ),
    )
    capability_ids: list[str] | None = Field(
        default=None,
        description=(
            "Optional explicit capability selection. None follows the template "
            "selection. The platform activates required tools separately. "
            "IDs not advertised by the template's source pod are rejected "
            "with HTTP 422."
        ),
    )
    excluded_inherited_capability_ids: list[str] = Field(
        default_factory=list,
        max_length=100,
        description="Legacy compatibility field. It does not affect capability activation.",
    )
    capability_config_values: dict[str, dict[str, Any]] | None = Field(
        default=None,
        description=(
            "Optional per-capability configuration values keyed by capability "
            "id. You can configure manually selected tools and tools required by "
            "the platform. The source pod validates the values and returns "
            "the stored envelope. Values for inactive tools are ignored."
        ),
    )
    recommended_chat_profile_id: str | None = Field(
        default=None,
        description=(
            "Optional recommended chat profile. Must be a chat profile the "
            "team can use and has not disabled, served by the template's pod "
            "(else 422). Null follows the team default."
        ),
    )


class UpdateAgentInstanceRequest(BaseModel):
    """Request body for patching a managed agent instance's metadata and field values."""

    display_name: str | None = Field(default=None, min_length=1, max_length=255)

    # Stored without surrounding spaces: names are unique per team, compared trimmed.
    @field_validator("display_name", mode="before")
    @classmethod
    def _strip_display_name(cls, value: object) -> object:
        return value.strip() if isinstance(value, str) else value

    description: str | None = Field(default=None, max_length=500)
    role: str | None = Field(
        default=None,
        min_length=1,
        max_length=255,
        description=(
            "Short one-line summary of what this agent does. Omit to leave "
            "the current role unchanged (#2076)."
        ),
    )
    usage_statement: str | None = Field(
        default=None,
        min_length=1,
        description=(
            "Intended-use statement (#2105). Omit to leave the current value "
            "unchanged — same convention as `role`, so partial updates like "
            "the enable/disable toggle (which PATCHes only `status`) are not "
            "forced to resupply it. The agent edit form always submits it "
            "(enforced client-side, same as `display_name`), so in practice "
            "every full-form save keeps this current, including for agents "
            "enrolled before #2105 whose stored value starts out empty."
        ),
    )
    status: Literal["enabled", "disabled"] | None = Field(
        default=None,
        description="Set to 'enabled' or 'disabled' to toggle the instance. None leaves the current status unchanged.",
    )
    tuning_field_values: dict[str, TuningValue] | None = Field(
        default=None,
        description=(
            "Replaces the stored field values for this instance. "
            "Keys must match ManagedAgentFieldSpec.key values frozen at enrollment. "
            "Unknown keys are ignored. Known values are validated against the "
            "declared field type and constraints. "
            "Omit the field to leave existing values unchanged; pass null to "
            "clear the stored agent tuning values."
        ),
    )
    capability_ids: list[str] | None = Field(
        default=None,
        description=(
            "Replaces the explicit capability selection. Omit to keep the "
            "selection or pass null to follow the template. The selection status of tools "
            "required by the platform is preserved while auto-add is active. IDs not advertised "
            "by the source pod are rejected with HTTP 422."
        ),
    )
    excluded_inherited_capability_ids: list[str] | None = Field(
        default=None,
        max_length=100,
        description="Legacy compatibility field. It does not affect capability activation.",
    )
    capability_config_values: dict[str, dict[str, Any]] | None = Field(
        default=None,
        description=(
            "Replaces the per-capability configuration values (keyed by "
            "capability id). Omit to keep the stored configs; pass null to "
            "reset active tools to defaults. Settings for inactive tools eligible "
            "for auto-add are retained. The source pod validates submitted "
            "settings for manually selected and required tools."
        ),
    )
    recommended_chat_profile_id: str | None = Field(
        default=None,
        description=(
            "Recommended chat profile. Omit to leave it unchanged; pass null "
            "to follow the team default. Validated like on create."
        ),
    )


class ManagedAgentRuntimeBinding(BaseModel):
    """Internal control-plane mapping consumed by fred-runtime resolution flows."""

    agent_instance_id: str
    template_agent_id: str
    display_name: str
    owner_scope: Literal["team"] = "team"
    owner_user_id: str | None = None
    owner_team_id: TeamId
    enabled: bool = True
    tuning: ManagedAgentTuning
    inherited_capability_ids: list[str] = Field(default_factory=list)
    preparation_results: dict[str, str] = Field(default_factory=dict)
    platform_preparation_settings: dict[str, dict[str, Any]] = Field(
        default_factory=dict
    )
    preparation_blocked: bool = False
    # Per-team enablement settings resolved at session prep (CAPAB-01 / #1980,
    # RFC §8.2), keyed by capability id and restricted to the instance's
    # selected capabilities. The pod carries each slice to its capability as
    # `CapabilityContext.team_settings` — it never enters an LLM tool signature.
    team_capability_settings: dict[str, dict[str, Any]] = Field(default_factory=dict)
    # Which models currently have reasoning switched on, resolved fresh on this
    # call rather than trusted from the caller. Routing-profile choice
    # (elsewhere in the request) stays client-forwarded because it's a
    # frugality/comfort lever already bounded by the per-turn model
    # authorization check; the reasoning toggle is different — it's an admin
    # kill switch, and a stale or tampered client-forwarded value could keep
    # reasoning on past the moment an admin switched it off. This endpoint is
    # already called once per turn for the instance/team-settings resolution
    # above, so adding this list costs one extra cheap store read, not a new
    # round trip.
    reasoning_enabled_model_ids: list[str] = Field(default_factory=list)
    # Fresh shared packaged-skill opt-outs. Only server resolution can supply
    # this restriction set; browsers never choose execution policy.
    disabled_platform_skills: list[str] = Field(default_factory=list)
    # Model capability ids the team disabled, resolved on this same per-turn
    # call: the pod ignores a user choice or recommendation naming one.
    team_disabled_model_ids: list[str] = Field(default_factory=list)
    # Platform-operator `chat` model binding, resolved fresh on this same
    # per-turn call — same trust boundary and same reasoning as
    # reasoning_enabled_model_ids immediately above: a stale or
    # client-forwarded copy could keep routing to a binding an admin already
    # cleared. `None` means no platform chat binding is set (every
    # deployment before this feature). V1 is chat-only — no
    # language/embedding/image sibling field exists here.
    platform_chat_model_binding: ModelBinding | None = None
    pod_chat_default_profile_id: str | None = None
    platform_chat_model_fallback: ModelBinding | None = None
    pod_chat_fallback_profile_id: str | None = None
    model_discovery_urls: dict[str, str] = Field(default_factory=dict)
    model_discovery_revisions: dict[str, int] = Field(default_factory=dict)
    confirmed_removed_chat_profiles: dict[str, str] = Field(default_factory=dict)
    # Platform-wide platform prompt, resolved fresh on this same per-turn call —
    # same trust boundary as the two fields above: it becomes the FIRST block
    # of the composed system prompt, ahead of every agent template, so a stale or
    # client-forwarded copy is exactly what must never reach the pod. `None`
    # means no admin has ever saved one and the pod falls back to its
    # `config/platform_prompt.json`; `""` is an admin deliberately suppressing
    # the block, and the two are NOT interchangeable.
    platform_prompt: str | None = None
    # Admin-chosen chat profile for generated conversation titles.
    title_model_profile_id: str | None = None
    # Fresh prefilter only, present on authenticated Runtime binding calls.
    trace_eligible: bool | None = None
