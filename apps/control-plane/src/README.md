# Control-plane source map

Start with the [arc42 question map](../../../docs/architecture/README.md).
This file locates implementation owners; it does not duplicate their contracts.
Paths in the frontend column are relative to `apps/frontend/src/`.

| Question / responsibility | Rust owner | Frontend entry or consumer | Focused evidence |
| --- | --- | --- | --- |
| Validate an authenticated caller | [shared authentication](../../../libs/fred-rust-sdk/src/security/authentication.rs), [onboarding.rs](onboarding.rs) | `security/AuthContext.tsx` | `tests/integration.rs` |
| Accept current CGU | [onboarding.rs](onboarding.rs), handlers in [api.rs](api.rs) | `rework/core/guards/OnboardingGuard.tsx`, `rework/components/pages/GcuPage/GcuPage.tsx` | `tests/integration.rs`; `OnboardingGuard.test.tsx` beside the guard |
| [Independent platform initialization with shared SSO](../../../docs/architecture/A6-security.md#independent-platform-initialization) | [onboarding.rs](onboarding.rs), [bootstrap.rs](bootstrap.rs), handlers in [api.rs](api.rs) | `rework/core/guards/OnboardingGuard.tsx`, `rework/components/pages/BootstrapPage/BootstrapPage.tsx` | Bootstrap cases in `tests/integration.rs`; `app/Onboarding.test.tsx`; `OnboardingGuard.test.tsx` |
| Select platform versus business navigation | [platform.rs](platform.rs), [api.rs](api.rs) | `rework/core/guards/ManagerArea.tsx`, `rework/components/shared/layouts/Sidebar/AdminNavbar/AdminNavbar.tsx` | `ManagerArea.test.tsx` beside the guard |
| Read/save personal display choices | [user_preferences.rs](user_preferences.rs), `0001_schema.sql` (`users_preferences`) | `app/userPreferences.ts`, `UserSettingsPage` | `tests/support/user_preferences.rs`; `app/userPreferences.test.ts` |
| Read/replace/remove the caller's profile photo | [user_avatar.rs](user_avatar.rs), `0001_schema.sql` (`avatar`), shared [content cleanup](documents/cleanup.rs) | `UserSettingsPage`, `UserProfile`, personal-space navigation; generated Control Plane client | Image validation and OpenAPI fixtures; functional reception pending |
| Search owner/admin accounts | [users.rs](users.rs), [keycloak.rs](keycloak.rs), `search_organization_candidates` in [api.rs](api.rs) | `rework/components/pages/admin/OrganizationsPage/OrganizationsPage.tsx` | `tests/support/organization_console.rs`; `OrganizationsPage.test.tsx` |
| Create/list organizations | `create_managed_organization` in [spaces.rs](spaces.rs), [api.rs](api.rs) | `rework/components/pages/admin/OrganizationsPage/OrganizationsPage.tsx` | `tests/support/organization_console.rs`; HTTP fixtures in `tests/support/mod.rs` |
| Import a provisioning ZIP | [blueprint.rs](blueprint.rs), [provisioning.rs](provisioning.rs), [keycloak.rs](keycloak.rs) | `rework/components/pages/admin/ProvisioningPage/ProvisioningPage.tsx` | `tests/browser_provisioning.rs`, `tests/fixtures/provisioning/` |
| Resolve organization and accessible spaces | [spaces.rs](spaces.rs), [db.rs](db.rs), [authorization.rs](authorization.rs) | `slices/controlPlane/controlPlaneApiEnhancements.ts`, `rework/components/shared/layouts/Sidebar/OrganizationNavPanel/OrganizationNavPanel.tsx` | `tests/support/resource_browsing.rs` |
| Create a team/project or open personal space | [spaces.rs](spaces.rs), handlers in [api.rs](api.rs) | Team/project creation in `rework/components/pages/TeamSettingsPage/SpaceCreationDialog.tsx`; personal entry in `rework/components/shared/layouts/Sidebar/OrganizationNavPanel/OrganizationNavPanel.tsx` | `tests/integration.rs`, `tests/support/resource_browsing.rs` |
| Query recorded consumption | [analytics](analytics/mod.rs) validates/authorizes and shares reads; [journal reader](sessions/usage/read.rs) owns aggregation; [history reader](analytics/history.rs) queries native runtime activity aggregates in PostgreSQL | Operator pipeline and explicit-organization `TeamUsagePage` adapter through generated RTK `queryAnalytics`; shared UI context raccord pending, collective dashboards unchanged | `tests/support/usage.rs`, planner tests and frontend `partition.test.ts` |
| Authorize a business route (404, 409, 403) | `load_facts`, `decide` and `authorize` in [authorization.rs](authorization.rs); `spaces::authorized_mutation` retains the organization lock for writes | Every business consumer, through the generated client | `business_routes_share_one_authorization_answer` in `tests/integration.rs` |
| Browse Resources / create folders | Listing: `entries` and `summary` in [documents/http.rs](documents/http.rs), [documents/reads.rs](documents/reads.rs); mutations: `create_folder` in [spaces.rs](spaces.rs), `rename_folder`/`delete_folder` in [api.rs](api.rs), [lifecycle/store.rs](lifecycle/store.rs), [lifecycle/cleanup.rs](lifecycle/cleanup.rs), [db.rs](db.rs) | `rework/components/pages/TeamResourcesPage/DocumentWorkspace/DocumentWorkspace.tsx`, `rework/components/pages/TeamResourcesPage/CreateFolderModal/CreateFolderModal.tsx` | `tests/support/resource_browsing.rs`, `tests/support/folder_deletion.rs`, `tests/support/browser_resources.rs`; `DocumentWorkspace.manager.test.tsx` |
| Manage organization/team/project memberships | [space_members.rs](space_members.rs) for roster/candidates/removal; [spaces.rs](spaces.rs) for grants, revocations and removal rules; [authorization.rs](authorization.rs) `write_role` for the implied membership | `TeamLandingPage`, `TeamSettingsPage`, `TeamContentNavbar` | `owner_team_membership_governance`, `every_space_role_implies_member`, `removing_a_person_needs_authority_over_each_role`; frontend page and sidebar tests |
| Evaluate roles and parent relationships | [roles.rs](roles.rs), [authorization.rs](authorization.rs) | Generated authorization queries, no independent frontend grant authority | `tests/integration.rs` |
| Stream the embedded Ralph agent | [embedded_agent](embedded_agent/mod.rs), [agent library](../../../libs/fred-rust-agent/src/lib.rs) | Managed chat preparation and SSE transport | [execution contract](../../../libs/fred-rust-agent/README.md#managed-execution); deployed acceptance remains separate |
| Discover runtime agent definitions and change organization defaults | [agents.rs](agents.rs), command in [main.rs](main.rs) | `FeaturesPage.tsx` Agents tab; organization-scoped default switch and operator discovery CLI | `tests` module in [agents.rs](agents.rs) |
| Govern capability offers and space skills | [catalog](agents/catalog.rs), [inventory](agents/inventory.rs), [local ceilings](agents/local_policy.rs), [skills](skills/mod.rs), `0001_schema.sql` | OrganizationCapabilities, SpaceOffers, managed preparation/admission | `tests/support/pod_skills.rs`: fresh disposable SQL, role ceilings, concurrency, unavailable/withdrawn sources; deployed acceptance remains separate |
| Administer platform model observations and organization policy | [model_catalog](model_catalog/mod.rs), [HTTP](model_catalog/http.rs), [policy](model_catalog/policy.rs), `0001_schema.sql` (`model_*`, `organization_model_*`) | `admin/FeaturesPage/OrganizationModels.tsx`, `TeamSettingsPage/SpaceModels.tsx`; generated client | `tests/support/model_catalog.rs`, `OrganizationModels.test.tsx`, `SpaceModels.test.tsx` |
| Save instance model settings and resolve trusted candidate data | [instance models](model_catalog/instance.rs), [instance HTTP](agent_instances/http.rs), [runtime resolver](agent_instances/runtime.rs) | `TeamAgentsPage/weaverAgents.ts`, existing `AgentFormBody` display; generated client | [Python managed admission](../../../libs/fred-runtime/fred_runtime/app/agent_app.py), [admission contract](../../../libs/fred-sdk/fred_sdk/contracts/weaver.py); deployed acceptance remains separate |
| Register/read/list/rename private conversations and search their visible messages | [sessions.rs](sessions.rs), [search](sessions/search.rs), `session_metadata` | `ManagedChatPage/useManagedChat.ts`, `ChatList/ConversationSearchDialog.tsx`; generated Control Plane client | `tests/support/session_deletion.rs`, search module tests and adjacent frontend tests |
| Prepare browser execution/history routing | [preparation.rs](agent_instances/preparation.rs), [runtime resolver](agent_instances/runtime.rs), [M3 model facts](model_catalog/instance.rs) | `ManagedChatPage/useComposerSettings.ts`, `useSessionHistory.ts`, `core/hooks/useChatSse.ts`; generated client | `tests/support/agent_instances.rs`, `useChatSse.weaver.test.tsx` |
| Manage space prompt categories and assignments | [prompts.rs](prompts.rs), [prompts/http.rs](prompts/http.rs), [prompts/categories.rs](prompts/categories.rs), `0001_schema.sql` | `PromptsPage`, `ManageCategoriesDialog`, `CategoryPicker`, `PromptSelectionChatPanel`; generated Control Plane client | `tests/support/prompts.rs`; adjacent component tests (functional validation remains separate) |
| Author and use team/project processes | [process](process/mod.rs), [pure process library](../../../libs/fred-business-process/src/process/mod.rs) | YAML definitions, project state and human checkpoint decisions | [Business processes (Beta)](../README.md#business-processes-beta) |
| Publish/dismiss organization or platform announcements | [notices](notices/mod.rs), [HTTP](notices/http.rs) | `rework/features/notices`, generated Control Plane client | `tests/support/notices.rs`; frontend `notices.test.tsx` |
| Initialize/check the SQL schema | [main.rs](main.rs), [db.rs](db.rs), [migrations](../migrations/) | None | `tests/integration.rs` |
| Configure/start the process | [config.rs](config.rs), [main.rs](main.rs) | Public configuration handler in `api.rs` | [component commands](../README.md) |

Evidence paths above are relative to `apps/control-plane/` unless a frontend path
is explicitly named. Presence of a test is not a claim that it has passed on the
current revision.

## Contract and generated code

[Agent instances](agent_instances.rs) own shared creation, persistence and revision
checks; [HTTP handlers](agent_instances/http.rs) and [marketplace installation](marketplaces/agent.rs)
reuse those primitives. HTTP extraction and response mapping stay in the handlers.
[Creation drafts](agents/creation_assistant.rs) reuse space Write, template enablement,
capability policy and model admission without creating an instance. The public relay
returns only the draft; the pod obtains organization settings and inference through
its private delegated admission. `creation_assistant_prompt_key` in the template
catalogue identifies the visible prompt field that can receive the draft.

HTTP registration and OpenAPI annotations are in `api.rs`: one registration list
(`registrations`) serves `routes`/`router` and produces `openapi`. Document and
processing routes are registered from `documents/http.rs` and `processing/http.rs`.
`domain.rs` owns shared domain types; `error.rs` owns API error conversion;
`extract.rs` owns the path, query and JSON extractors of every route.
The frontend uses `slices/controlPlane/controlPlaneOpenApi.ts` (generated) through
`controlPlaneApiEnhancements.ts`. Change the source contract and regenerate;
do not manually patch generated types. `legacyControlPlane` is a separate preserved
client, not the implementation of the Rust routes.

## Beyond folder creation

`documents/` owns Resources directory reads (`/entries`), original upload, receipts
and storage reads. `processing/` owns
processing admission, dispatch, publication and callbacks. `lifecycle/` owns space
retirement and cleanup. The empty-folder mutation remains in `spaces`/`api`; opening Resources uses `documents`.
[Document copies](documents/copies.rs) share reservation and publication for Wiki
and [marketplace agent originals](marketplaces/agent.rs); domain owners retain
access and attachment checks. The upload journal, quota accounting and
[cleanup](documents/cleanup.rs) remain common. See the
[marketplace contract](../README.md#local-marketplace-api) for retention and file limits.
`processing/store.rs` binds each attempt to immutable `document_content`;
`processing/publication.rs` compares the expected content/generation pair before
publishing both. The schema prepares source
replacement and repeated successful processing without opening public admission.
`knowledge_bases/` admits source workers through shared offer policy and delivers
durable runs; its document boundary reuses upload, processing and lifecycle owners.
The `kb_*` tables bind definitions, instances, runs and source keys to
those existing resources. Human KB administration remains a separate UI integration.
Their contracts are in the [documents chapter](../../../docs/architecture/05-documents.md)
and the [storage/processing reference](../../../docs/architecture/A9-documents.md).

The local application profile is in [deploy/k3d](../../../deploy/k3d/README.md).
Infrastructure belongs to the deployment factory. Do not infer an application
contract from an infrastructure resource name.

Managed MCP implementation (reception pending): [mcp_connections](mcp_connections/mod.rs),
shared offer governance in [agents](agents.rs), and `admin/McpConnectionsPage` in the frontend.
Targeted fixtures are `src/mcp_connections/tests.rs`, `tests/support/managed_mcp.rs`
and `libs/fred-runtime/tests/test_managed_mcp.py`. See the
[operating procedure](../README.md#managed-mcp-connections-reception-pending) before reception.

Hosted application registration and routing live in [applications](applications/mod.rs):
SQL identity/destinations, shared offer governance, credential-free static UI and
user-authenticated API proxy. The root proxy routes are separate from the generated
JSON API; see [operations](../README.md#hosted-applications-reception-pending).

Organization home settings use `organization_home`: direct Owner management,
existing space Read permissions for agent selection and per-viewer filtering.
`/spaces/{organization_id}/home` also returns five authorized launchers, ordered
by the caller's retained conversation activity and then stable agent identity.
The settings do not publish agents or grant access. Selected agents are limited
to teams/projects in the organization; personal agents may appear only in their
owner's launcher suggestions. Classic is the default; deleting an agent removes
its saved home references.
