# Control Plane contracts and evidence

The [resource map](06-resources.md) explains ownership and use. This reference
keeps the storage responsibilities and a few implementation anchors; permissions
are in the [SSI matrices](A7-action-role-matrix.md), routes in the [REST inventory](A12-control-plane-api.md).

## control-plane HTTP surface

| Boundary | Contract |
| --- | --- |
| Authentication | Public exceptions are marked in the REST inventory; other operations require a bearer token. |
| Admission | Business routes require current personal terms acceptance when configured. |
| Space access | Direct organization context, then the permission on the target space; no tenant selected by a token group. |
| Refusal order | Missing/outside-context space: 404; retired space: 409; missing permission: 403. Authorization probes return a decision instead. |
| Invalid input | Malformed JSON: 400; invalid typed fields: 422; oversized JSON: 413. Errors do not echo sensitive input. |

[Authentication and authorization](A6-security.md) explain exceptions and trusted delegation.

## Resource identity contracts

The [resource identity principle](06-resources.md#names-and-identity) separates
presentation, reference and authorization. Similar names do not imply a shared
identifier format or lookup API.

| Resource | Technical reference and scope | Human name and current use |
| --- | --- | --- |
| Agent instance | `agent_instance_id` UUID; immutable `logical_name`, unique within `space_id` | Editable `display_name`, unique ignoring case within the space. The [UI create request](../../apps/frontend/src/rework/components/pages/TeamAgentsPage/weaverAgents.ts) omits `logical_name`; [`create`](../../apps/control-plane/src/agent_instances.rs) defaults it to `agent-<UUID>`. Delegation selects the UUID, not this logical name. |
| Agent template | [`template_id`](../../apps/control-plane/src/agents.rs) derives a UUID from organization, runtime and the pod's template identifier | The pod's title supplies `display_name`; it is not the template key. |
| Prompt | `prompt_id` UUID; immutable `logical_name`, unique within `space_id` | Editable `display_name`; [`prompts`](../../apps/control-plane/src/prompts.rs) uses `logical_name` for the slash command. |
| Skill | `skill_id` UUID; package `name` unique within `space_id` | No separate display/logical-name pair. [`save` and `resolve`](../../apps/control-plane/src/skills/mod.rs) preserve identity on package replacement and distinguish cross-space homonyms by UUID and owning space. |
| Model offer | [`ModelOfferKey`](../../libs/fred-rust-sdk/src/inference.rs): `source_id` + `upstream_model_id` | The source distinguishes identical upstream names. Selection and policy use the complete key; a provider-reported name is not [admission evidence](A13-models.md#responsibility-and-implementation). |

The [base schema](../../apps/control-plane/migrations/0001_schema.sql), its
`skill` table included, enforces the stored keys and uniqueness. Conversation metadata retains the agent UUID,
configuration revision and display label without cascading deletion of provenance;
[`usage/read.sql`](../../apps/control-plane/src/sessions/usage/read.sql) prefers the
current label and falls back to the retained label. This is not a universal
versioned-resource system: skills copy their package at admission, while prompt
[marketplace publications](06-resources.md#publishing-a-prompt) freeze submitted
content. Historical labels describe the selection; they never authorize a new call.

Fork provenance and readiness remain conversation data in
[`session_metadata`](../../apps/control-plane/migrations/0003_session_fork.sql),
including the preparation attempt fence (A15 R1). `session_fork_delivery` stores
only Temporal delivery observations (A15 R2); it is not an authority for readiness.
The [CP preparation contract](../../apps/control-plane/README.md#conversation-metadata-and-browser-preparation-m5a)
requires a complete runtime capability advertisement before reservation. These
structures and API contracts do not establish an integrated fork journey.
A fork owns its copied history, editor objects and file receipts independently:
source retirement does not cascade to forks. Its ordinary conversation deletion
waits for attachments, runtime object erasure and trace-object cleanup before the
root SQL cascade. Python's [object HTTP boundary](../../libs/fred-runtime/fred_runtime/app/conversation_filesystem_routes.py)
closes durable writers before erasing every namespace; partial filesystem deletion
is not a separate lifecycle operation.

## Control-plane SQL catalogue

Control Plane owns its PostgreSQL schema; object storage holds binary content.
The [immutable migrations](../../apps/control-plane/migrations/) define constraints;
`cp_read` views are the bounded reader surface. Other services' private schemas
are outside this catalogue.

### Table responsibilities

| SQL group | Authority and lifecycle |
| --- | --- |
| `space`, `space_role_grant` | Placement and direct business roles; grants disappear with their space. |
| `team_join_link` | One rotating, expiring link per team; redemption writes the existing Member grant. Revoking the link does not revoke acquired membership. |
| `notice`, `notice_acknowledgement` | Finite organization/platform publications and personal dismissals. Organization retirement denies access immediately; physical organization/notice deletion cascades dismissals. No account-erasure journey is implied by the personal data class. |
| `avatar` | Personal or team image and durable object-cleanup receipt; retired objects survive owner deletion until cleanup. |
| `prompt`, `prompt_category`, `prompt_favorite` | Space-owned definitions and categories; caller preferences. |
| `marketplace_entry`, `marketplace_proposal`, `marketplace_installation` | Frozen packages, catalogue decisions and independent-installation receipts; see the [backend contract](../../apps/control-plane/README.md#local-marketplace-api). |
| `agent_instance`, `session_metadata` | Assistant configuration and placement of private conversations. |
| `conversation_trace_consent` | Personal consent provenance (`owner` or `manual`, actor and private external reference). External consent requires direct organization observation; the writer verifies the runtime boundary and serializes consent versions. The reference is absent from diagnostic responses, exports and audit logs. Session retirement revokes consent through the existing lifecycle. This implemented contract does not establish deployed journey acceptance. |
| `agent_memory_note` | Shared notes of one agent instance; forgotten and revised notes stay as history, the instance's deletion removes them. Sessions are provenance only. |
| `agent_memory_proposal` | A member's pending remember, edit or forget, then its decision; an approved one records the resulting note, authored by the proposer. Removed with the instance. |
| `runtime_catalog`, `capability_source`, `capability_offer`, template/capability policies | Pod, managed MCP and application offers; shared organization and local authorization ceilings. |
| `application` | Organization-owned application registry: immutable UUID/logical name/owner, trusted UI/API destinations and entry permission. It owns its presentation metadata, which Control Plane projects onto the linked offer in the same transaction; authorization uses organization capability policy; see [implementation references](#hosted-application-implementation-references). |
| `mcp_connection`, `mcp_connection_observation` | Space-owned configuration and published tools; the observation is the last test of the current configuration, discarded when it changes. Purge removes offer projections and permissions. The organization management journey awaits [functional reception](../../apps/control-plane/README.md#managed-mcp-connections-reception-pending). |
| Model source, offer and policy tables | [Organization model governance](A13-models.md). |
| `folder`, `document`, `document_content`, `document_current` | Document placement, stored-content references and current content; bytes live in object storage. |
| `document_upload`, `document_processing`, `generation`, `artifact`, `document_storage`, `document_storage_inventory` | Upload receipts, exact-content processing attempts, derived output inventories, installation storage binding and its orphan sweep. |
| `kb_definition`, `kb_instance`, `kb_schedule`, `kb_run`, `kb_source_document` | [Managed-mirror admission](A9-documents.md#managed-mirror-admission), the scheduler's next admission, durable collection runs and source-to-document identity; document storage and policy remain shared. |
| `powerpoint_file`, `capability_preparation` | [Managed PowerPoint originals and prepared data](A9-documents.md#powerpoint-builder-data). |
| `wiki_page`, `wiki_revision` | Space-owned Wiki tree of pages and files and every proposal; a draft is bound to its conversation, accepted provenance survives it. That conversation is the Wiki's space's, or its agent belongs to that space (a team agent run in a project proposes to the team's Wiki on request). A file revision owns one `purpose='wiki'` document copy of an output of that conversation. |
| `deletion` | Durable cleanup receipt, deliberately surviving removal of its target. `document_session_id` retains attachment provenance so team activity excludes private documents even after purge. |
| `platform_bootstrap`, `platform_role_grant` | Bootstrap receipt and canonical direct platform grants. |
| `user_identity`, `terms_acceptance` | Observed directory profile and personal consent; neither grants content access. |

The ER diagram lists all tables, columns and keys; this table groups responsibilities.
[Configuration and data classes](A15-configuration-and-data.md) gives each table its class.
The [document storage reference](A9-documents.md#processing-behavior) distinguishes
the shared replacement and reprocessing foundation from human admission, which
still refuses processing after success, and the run-scoped managed-mirror boundary.

### Physical relationships

The [complete ER diagram](generated/control-plane.er.mmd) is generated from the
migration chain. It remains available for database inspection without duplicating
all columns in the architectural reading path.

### Storage assertions and effects

[Chapter 9](09-quality.md#structural-invariants-in-postgresql) explains the three
kinds of rule. This catalogue serves diagnosis and maintenance.

| Kind | SQL signal | Control Plane response |
| --- | --- | --- |
| Assertion: immutability or consistency | `23514`, rule named in `constraint` | 500 `invariant_violation` without detail; the error log carries `constraint` and `table` |
| Business refusal: storage quota | `FR001` | 422 `quota_exceeded` |
| Effect | None | Related rows change in the same transaction |

Declarative CHECK constraints raise the same assertion signal.
Assertion triggers in the [baseline schema](../../apps/control-plane/migrations/0001_schema.sql)
report constraint/table diagnostics with their SQLSTATE. Every trigger needs
a comment starting with `assertion: immutability - `, `assertion: consistency - `
or `effect: `. `make -C docs/architecture check-models` rejects a missing or
malformed comment and a stale table.

<!-- generated: triggers docs/architecture/generated/control-plane.triggers.json -->
| Family | Table | Trigger / function | When | Why |
| --- | --- | --- | --- | --- |
| 1. Immutability | `agent_action` | `agent_action_lifecycle` / `protect_agent_action` | BEFORE INSERT OR UPDATE / ROW | a proposal starts undecided, never changes, and each execution is one new attempt |
| 1. Immutability | `agent_instance` | `agent_definition` / `protect_agent_definition` | BEFORE INSERT OR UPDATE / ROW | agent identity, placement and creation provenance; edit attribution |
| 1. Immutability | `application` | `application_identity` / `preserve_application_identity` | BEFORE UPDATE / ROW | application UUID, logical name and owning organization |
| 1. Immutability | `document` | `document_copy_frozen` / `forbid_document_copy_change` | BEFORE UPDATE / ROW | published Wiki and marketplace copies keep their bytes until retirement |
| 1. Immutability | `document_content` | `document_content_immutable` / `protect_document_content` | BEFORE UPDATE / ROW | content bytes, publication and replacement; no current-content cleanup |
| 1. Immutability | `document_processing` | `document_processing_identity` / `protect_processing_identity` | BEFORE UPDATE / ROW | processing identity and terminal outcome |
| 1. Immutability | `document_upload` | `document_upload_request_immutable` / `protect_upload_request_fingerprint` | BEFORE UPDATE / ROW | Wiki and marketplace copy request identity survives proposal deletion |
| 1. Immutability | `kb_definition` | `kb_definition_identity` / `protect_kb_identity` | BEFORE UPDATE / ROW | authenticated definition owner |
| 1. Immutability | `kb_instance` | `kb_instance_identity` / `protect_kb_identity` | BEFORE UPDATE / ROW | managed mirror source and placement |
| 1. Immutability | `kb_run` | `kb_run_identity` / `protect_kb_identity` | BEFORE UPDATE / ROW | admitted run scope and terminal outcome |
| 1. Immutability | `kb_service` | `kb_service_identity` / `protect_kb_service` | BEFORE UPDATE / ROW | dedicated collector identity and organization |
| 1. Immutability | `marketplace_entry` | `marketplace_entry_identity` / `protect_marketplace_entry` | BEFORE INSERT OR UPDATE / ROW | marketplace identity and successive publication versions |
| 1. Immutability | `marketplace_installation` | `marketplace_installation_immutable` / `protect_marketplace_installation` | BEFORE INSERT OR UPDATE / ROW | installation receipt and snapshot provenance |
| 1. Immutability | `marketplace_proposal` | `marketplace_prompt_source` / `protect_marketplace_prompt_source` | BEFORE INSERT OR UPDATE / ROW | verified prompt source survives independent publication lifecycle |
| 1. Immutability | `marketplace_proposal` | `marketplace_proposal_immutable` / `protect_marketplace_proposal` | BEFORE INSERT OR UPDATE / ROW | submitted package, attribution and final decision |
| 1. Immutability | `mcp_connection` | `mcp_owner` / `protect_mcp_owner` | BEFORE UPDATE / ROW | MCP connection owner |
| 1. Immutability | `organization_resource_activation` | `resource_activation_identity` / `preserve_resource_activation_identity` | BEFORE UPDATE / ROW | activation identity, organization and typed target |
| 1. Immutability | `powerpoint_file` | `powerpoint_file_identity` / `protect_powerpoint_file` | BEFORE INSERT OR UPDATE / ROW | PowerPoint identity and terminal retirement; live upload owner |
| 1. Immutability | `powerpoint_file` | `template_scope` / `protect_template_scope` | BEFORE UPDATE / ROW | a template receipt keeps its capability and bounded library slot |
| 1. Immutability | `process_definition` | `process_definition_key_immutable` / `protect_process` | BEFORE UPDATE / ROW | a published process key never changes |
| 1. Immutability | `process_event` | `process_event_immutable` / `protect_process` | BEFORE UPDATE / ROW | a process decision or journal event never changes |
| 1. Immutability | `process_version` | `process_version_immutable` / `protect_process` | BEFORE UPDATE / ROW | a published process version never changes |
| 1. Immutability | `prompt` | `prompt_definition` / `protect_prompt_definition` | BEFORE INSERT OR UPDATE / ROW | prompt identity and creation provenance |
| 1. Immutability | `prompt_usage` | `prompt_usage_identity` / `protect_prompt_usage_identity` | BEFORE UPDATE / ROW | source prompt identity and organization of its total |
| 1. Immutability | `session_fork_file` | `session_fork_file_coherence` / `protect_session_fork_file` | BEFORE INSERT OR UPDATE / ROW | exact copy receipts belong only to their pending target conversation |
| 1. Immutability | `session_metadata` | `session_fork_lifecycle` / `protect_session_fork` | BEFORE UPDATE / ROW | fork provenance and completed preparation survive independently of delivery |
| 1. Immutability | `session_metadata` | `session_identity_not_reused` / `forbid_session_recreation` | BEFORE INSERT / ROW | retired conversation identifiers cannot be reused |
| 1. Immutability | `space` | `space_immutable` / `forbid_space_move` | BEFORE UPDATE / ROW | space identity and hierarchy |
| 1. Immutability | `wiki_revision` | `wiki_revision_immutable` / `protect_wiki_revision` | BEFORE INSERT OR UPDATE / ROW | wiki revision content and provenance; conversation provenance only through a draft of its owner's live conversation; file revisions copy a catalogue output or an authenticated editable-document or workspace export; only acceptance clears the proposed parent |
| 2. Cross-row consistency | `agent_instance` | `agent_discovery` / `protect_resource_discovery` | BEFORE INSERT OR UPDATE / ROW | personal resource metadata stays private |
| 2. Cross-row consistency | `application` | `application_organization` / `require_model_policy_organization` | BEFORE INSERT OR UPDATE / ROW | application owner is an organization |
| 2. Cross-row consistency | `avatar` | `avatar_space_kind` / `require_team_avatar` | BEFORE INSERT OR UPDATE / ROW | collective avatars belong only to teams and projects; personal avatars belong to subjects |
| 2. Cross-row consistency | `document` | `document_current_valid` / `protect_document_current` | BEFORE INSERT OR UPDATE / ROW | live owned content, atomic exact-content source publication or an unprocessed document's stored version |
| 2. Cross-row consistency | `document` | `document_immutable` / `forbid_document_move` | BEFORE UPDATE / ROW | a document stays in its space; an idle live drive document moves between its folders |
| 2. Cross-row consistency | `document` | `document_moved` / `check_moved_placement` | AFTER UPDATE / ROW | a moved document in search re-projects |
| 2. Cross-row consistency | `document` | `kb_source_placement` / `protect_kb_source_placement` | BEFORE UPDATE / ROW | managed source placement and name are immutable; no document moves into a managed folder |
| 2. Cross-row consistency | `document_content` | `document_preview_valid` / `protect_document_preview` | BEFORE INSERT / ROW | preview belongs to its primary content |
| 2. Cross-row consistency | `document_processing` | `kb_processing_scope` / `protect_kb_document_scope` | BEFORE INSERT OR UPDATE / ROW | immutable processing run and source content |
| 2. Cross-row consistency | `document_processing` | `processing_source` / `require_processing_source` | BEFORE INSERT OR UPDATE / ROW | ingestion only accepts source documents |
| 2. Cross-row consistency | `document_upload` | `document_upload_source_reservation` / `require_source_reservation` | BEFORE INSERT OR UPDATE / ROW | source uploads reserve initial bytes or replacement growth until it is published |
| 2. Cross-row consistency | `document_upload` | `kb_upload_scope` / `protect_kb_document_scope` | BEFORE INSERT OR UPDATE / ROW | immutable source transfer bound to its run |
| 2. Cross-row consistency | `document_upload` | `upload_placement` / `require_upload_placement` | BEFORE INSERT OR UPDATE / ROW | upload target matches its declared destination |
| 2. Cross-row consistency | `folder` | `folder_immutable` / `forbid_folder_move` | BEFORE INSERT OR UPDATE / ROW | a folder stays in its space; it moves with no work in flight on its documents; a managed folder neither moves nor holds a folder |
| 2. Cross-row consistency | `folder` | `folder_moved` / `check_moved_placement` | AFTER UPDATE / ROW | a moved folder path follows its parent; its documents in search re-project |
| 2. Cross-row consistency | `folder` | `folder_pending_uploads` / `protect_pending_document_uploads` | BEFORE DELETE / ROW | no folder removal with pending uploads |
| 2. Cross-row consistency | `kb_instance` | `kb_instance_folder` / `require_kb_folder` | BEFORE INSERT / ROW | managed mirror owns an empty dedicated root folder |
| 2. Cross-row consistency | `kb_instance` | `kb_instance_organization` / `require_kb_instance_organization` | BEFORE INSERT / ROW | collection stays in its collector organization |
| 2. Cross-row consistency | `kb_service` | `kb_service_organization` / `require_model_policy_organization` | BEFORE INSERT OR UPDATE / ROW | collector owner is an organization |
| 2. Cross-row consistency | `kb_source_document` | `kb_source_scope` / `protect_kb_document_scope` | BEFORE INSERT OR UPDATE / ROW | source identity, placement and published version |
| 2. Cross-row consistency | `marketplace_proposal` | `marketplace_proposal_document` / `protect_marketplace_document` | BEFORE INSERT OR UPDATE / ROW | marketplace file descriptors refer to a verified immutable copy in the catalogue organization |
| 2. Cross-row consistency | `notice` | `notice_immutable` / `protect_notice` | BEFORE UPDATE / ROW | immutable placement and started publication content |
| 2. Cross-row consistency | `notice` | `notice_organization` / `require_organization_space` | BEFORE INSERT OR UPDATE / ROW | a notice belongs to an organization or the platform |
| 2. Cross-row consistency | `organization_home_agent` | `organization_home_agent_placement` / `protect_organization_home_agent` | BEFORE INSERT OR UPDATE / ROW | home agents are ordinary agents in shared spaces of the same organization |
| 2. Cross-row consistency | `organization_home_settings` | `home_settings_organization` / `require_organization_space` | BEFORE INSERT OR UPDATE / ROW | home settings belong to an organization |
| 2. Cross-row consistency | `organization_model_catalog` | `model_catalog_credential` / `require_model_credential` | AFTER INSERT OR UPDATE / ROW | an active catalogue has its credential, a deleted one none |
| 2. Cross-row consistency | `organization_model_catalog` | `model_catalog_organization` / `require_model_policy_organization` | BEFORE INSERT OR UPDATE / ROW | a catalogue belongs to an organization |
| 2. Cross-row consistency | `organization_model_credential` | `model_credential_catalog` / `require_model_credential` | AFTER INSERT OR UPDATE OR DELETE / ROW | a credential belongs to an active catalogue, which keeps it |
| 2. Cross-row consistency | `organization_model_initialization` | `model_initialization_organization` / `require_model_policy_organization` | BEFORE INSERT OR UPDATE / ROW | model initialization belongs to an organization |
| 2. Cross-row consistency | `organization_model_policy` | `model_policy_organization` / `require_model_policy_organization` | BEFORE INSERT OR UPDATE / ROW | model policy belongs to an organization |
| 2. Cross-row consistency | `organization_model_policy` | `organization_embedding_locked` / `keep_locked_embedding` | BEFORE UPDATE OR DELETE / ROW | an indexed corpus changes models only after successful reconstruction |
| 2. Cross-row consistency | `organization_model_source` | `model_source_organization` / `require_model_policy_organization` | BEFORE INSERT OR UPDATE / ROW | model source belongs to an organization |
| 2. Cross-row consistency | `organization_model_source` | `model_source_owner` / `require_owned_model_source` | BEFORE INSERT OR UPDATE / ROW | only the owning organization can assign its managed catalogue |
| 2. Cross-row consistency | `organization_powerpoint_settings` | `powerpoint_settings_file` / `protect_powerpoint_settings` | BEFORE INSERT OR UPDATE / ROW | settings reference the effective organization file |
| 2. Cross-row consistency | `organization_powerpoint_settings` | `powerpoint_settings_organization` / `require_organization_space` | BEFORE INSERT OR UPDATE / ROW | PowerPoint settings belong to an organization |
| 2. Cross-row consistency | `organization_prompt_settings` | `organization_prompt_settings_organization` / `require_organization_space` | BEFORE INSERT OR UPDATE / ROW | execution prompt settings belong to an organization |
| 2. Cross-row consistency | `organization_resource_activation` | `resource_activation_organization` / `require_organization_space` | BEFORE INSERT OR UPDATE / ROW | resource activation belongs to an organization |
| 2. Cross-row consistency | `organization_resource_activation` | `resource_activation_owned_offer_scope` / `require_owned_offer_permission_scope` | BEFORE INSERT OR UPDATE / ROW | owned offer activation stays in its organization |
| 2. Cross-row consistency | `organization_resource_activation_team` | `resource_activation_team_kind` / `require_resource_activation_team` | BEFORE INSERT OR UPDATE / ROW | activation selection names an active team, never a project or personal space |
| 2. Cross-row consistency | `organization_sso_discovery` | `organization_sso_discovery_target` / `require_organization_space` | BEFORE INSERT OR UPDATE / ROW | only organizations can collect SSO suggestions |
| 2. Cross-row consistency | `organization_sso_rule` | `organization_sso_target` / `require_organization_space` | BEFORE INSERT OR UPDATE / ROW | only organizations can accept SSO membership |
| 2. Cross-row consistency | `prompt` | `prompt_discovery` / `protect_resource_discovery` | BEFORE INSERT OR UPDATE / ROW | personal resource metadata stays private |
| 2. Cross-row consistency | `prompt_usage` | `prompt_usage_organization` / `require_organization_space` | BEFORE INSERT OR UPDATE / ROW | prompt totals belong to an organization |
| 2. Cross-row consistency | `prompt_use_receipt` | `prompt_use_receipt_scope` / `protect_prompt_use_receipt` | BEFORE INSERT OR UPDATE / ROW | immutable insertion receipt in the conversation organization |
| 2. Cross-row consistency | `session_metadata` | `session_association` / `protect_session_association` | BEFORE INSERT OR UPDATE / ROW | same-organization conversation association and immutable ownership |
| 2. Cross-row consistency | `skill` | `skill_discovery` / `protect_resource_discovery` | BEFORE INSERT OR UPDATE / ROW | personal resource metadata stays private |
| 2. Cross-row consistency | `space` | `space_hierarchy` / `require_space_hierarchy` | AFTER INSERT / ROW | organization root and project team parent |
| 2. Cross-row consistency | `space` | `space_pending_uploads` / `protect_pending_document_uploads` | BEFORE DELETE / ROW | no space removal with pending uploads |
| 2. Cross-row consistency | `space_capability_permission` | `local_owned_offer_scope` / `require_owned_offer_permission_scope` | BEFORE INSERT OR UPDATE / ROW | local owned offer permission stays in its organization |
| 2. Cross-row consistency | `space_capability_policy` | `space_capability_policy_kind` / `require_local_capability_space` | BEFORE INSERT OR UPDATE / ROW | local capability policy belongs to a team or project |
| 2. Cross-row consistency | `space_model_policy` | `space_model_policy_kind` / `require_local_model_policy` | BEFORE INSERT OR UPDATE / ROW | local model policy belongs to a team or project |
| 2. Cross-row consistency | `space_role_grant` | `space_role_membership` / `require_space_membership` | AFTER INSERT OR UPDATE OR DELETE / ROW | every space role holder is a member of that space |
| 2. Cross-row consistency | `space_role_grant` | `space_role_scope` / `require_space_role_scope` | BEFORE INSERT OR UPDATE / ROW | personal owner and organization admin scope |
| 2. Cross-row consistency | `storage_budget` | `storage_budget_scope` / `require_storage_budget_scope` | BEFORE INSERT OR UPDATE / ROW | immutable budget owner and valid local or organization scope |
| 2. Cross-row consistency | `team_join_link` | `team_join_link_space` / `require_team_join_link` | BEFORE INSERT OR UPDATE / ROW | shareable membership links belong only to teams |
| 3. Effects | `agent_instance` | `capability_agent_retirement` / `invalidate_capability_preparation` | BEFORE DELETE / ROW | mark agent capability preparations obsolete |
| 3. Effects | `agent_instance` | `powerpoint_agent_retirement` / `retire_powerpoint_owner` | BEFORE DELETE / ROW | retire the agent PowerPoint files and schedule cleanup |
| 3. Effects | `conversation_trace` | `conversation_trace_erasure` / `retire_trace_objects` | BEFORE DELETE / ROW | deleting capture metadata preserves durable evidence cleanup inventory |
| 3. Effects | `document` | `document_account` / `account_document` | BEFORE INSERT OR DELETE / ROW | adjust local and organization used storage bytes |
| 3. Effects | `document` | `document_contents_retirement` / `retire_document_contents` | AFTER UPDATE / ROW | keep replaced versions for their retention, schedule retired contents and superseded generation cleanup |
| 3. Effects | `document` | `document_updates_account` / `account_document_updates` | AFTER UPDATE / STATEMENT | aggregate local and organization used storage byte changes |
| 3. Effects | `document_processing` | `document_processing_content_finished` / `finish_processing_content` | AFTER UPDATE / ROW | release replacement growth reservation and schedule failed candidate cleanup |
| 3. Effects | `document_upload` | `document_upload_account` / `account_document_upload` | AFTER INSERT OR UPDATE OR DELETE / ROW | adjust local and organization reserved storage bytes |
| 3. Effects | `marketplace_entry` | `marketplace_publication_retirement` / `retire_marketplace_publication` | AFTER UPDATE / ROW | erase the former publication payload on replacement or withdrawal, preserving installation receipts |
| 3. Effects | `marketplace_proposal` | `marketplace_document_deletion` / `retire_marketplace_document` | AFTER DELETE / ROW | retire the original when its owning proposal is deleted |
| 3. Effects | `marketplace_proposal` | `marketplace_document_retirement` / `retire_marketplace_document` | AFTER UPDATE / ROW | retire the original and release quota when its proposal payload is erased |
| 3. Effects | `marketplace_proposal` | `marketplace_originals` / `bind_marketplace_originals` | AFTER INSERT / ROW | bind every verified configuration original to its immutable proposal |
| 3. Effects | `organization_model_policy` | `remember_model_policy` / `remember_model_policy_initialization` | AFTER INSERT / ROW | record organization model-policy initialization |
| 3. Effects | `organization_model_policy` | `retire_organization_corpus` / `retire_organization_corpus` | BEFORE DELETE / ROW | retain physical corpus retirement after organization deletion |
| 3. Effects | `powerpoint_file` | `capability_file_retirement` / `invalidate_capability_preparation` | AFTER UPDATE / ROW | mark file capability preparations obsolete |
| 3. Effects | `powerpoint_file` | `powerpoint_file_account` / `account_powerpoint_file` | AFTER INSERT OR UPDATE OR DELETE / ROW | adjust local and organization used and reserved storage bytes |
| 3. Effects | `powerpoint_file` | `powerpoint_settings_retirement` / `retire_powerpoint_settings` | AFTER UPDATE / ROW | clear organization settings referencing a retired or ineffective file |
| 3. Effects | `runtime_catalog` | `runtime_catalog_source` / `register_pod_capability_source` | AFTER INSERT / ROW | register the pod capability source |
| 3. Effects | `session_metadata` | `session_drafts_retirement` / `retire_conversation_drafts` | AFTER UPDATE / ROW | delete the Wiki drafts of a conversation marked for deletion |
| 3. Effects | `session_metadata` | `session_trace_retirement` / `retire_session_traces` | AFTER UPDATE / ROW | session retirement immediately revokes diagnostics and schedules physical evidence erasure |
| 3. Effects | `space` | `powerpoint_space_retirement` / `retire_powerpoint_owner` | BEFORE DELETE / ROW | retire the space PowerPoint files and schedule cleanup |
| 3. Effects | `space` | `space_avatar_retirement` / `retire_space_avatar` | BEFORE DELETE / ROW | retire team avatars while retaining their durable object cleanup journal |
| 3. Effects | `wiki_revision` | `wiki_copy_retirement` / `retire_wiki_copy` | AFTER DELETE / ROW | retire the Wiki copy of a removed file revision |
<!-- end generated -->

### Resource identity and conversation placement

| Identity | Meaning |
| --- | --- |
| UUID | Stable identity of a prompt or agent instance. |
| Logical name | Immutable reference, unique per resource type and space; a prompt's slash command. |
| Display name | Editable title, not an authorization fact. |
| Conversation | Owned by a person in a space; association with an agent does not transfer ownership. |

Placement and creation provenance are protected by SQL. Copies have independent
identities. Prepared schema capacity does not establish an integrated cross-space journey.

### Prompt implementation anchors

The prompt contract is described once in the [resource map](06-resources.md#prompts)
and [role matrix](A7-action-role-matrix.md#content-actions). These three anchors trace
write authorization, departure and deletion to existing common mechanisms.

<!-- generated: source-map apps/control-plane/src/spaces.rs::authorized_mutation apps/control-plane/src/spaces.rs::revoke apps/control-plane/src/prompts.rs::delete -->
| Implementation anchor | Responsibility declared in source |
| --- | --- |
| [`spaces.rs::authorized_mutation`](../../apps/control-plane/src/spaces.rs#L1003) | Acquire the bounded shared content guard, then decide against current facts. |
| [`spaces.rs::revoke`](../../apps/control-plane/src/spaces.rs#L897) | Revoke access without deleting space-owned resources or their publications. A personal space is managed from its organization: its owner's roles can be removed there, never added, so an organization can always let a member go. |
| [`prompts.rs::delete`](../../apps/control-plane/src/prompts.rs#L257) | Delete the definition and its favorites. Catalogue snapshots are independent. The HTTP caller checks Write permission in the space mutation transaction. |
<!-- end generated -->

| Evidence | What it checks |
| --- | --- |
| [Backend prompt tests](../../apps/control-plane/tests/support/prompts.rs) | Four spaces, direct rights, independent field updates, categories, favorites, departure and deletion. |
| [Browser journey](../../apps/frontend/tests/prompts-browser.mjs) | Real UI, Control Plane and disposable PostgreSQL/Keycloak; four spaces, consumers and role isolation. No model generation. |
| [Editor tests](../../apps/frontend/src/rework/components/pages/PromptsPage/PromptsPage.test.tsx) | Omitted edits survive a refreshed server response; no stale form is reused. |
| [Scenario](../../apps/frontend/src/rework/features/pipeline/scenarios/promptsScenario.test.ts) | Explicit space, generated requests, pagination and cleanup with simulated HTTP. |

The generator checks anchor existence, adjacent comments and link freshness;
it does not prove the function's behavior. Test presence is not an execution result
or deployed acceptance. [SQL publication constraints](../../apps/control-plane/migrations/0001_schema.sql)
remain separate from the source prompt's ownership. The
[marketplace transactions](../../apps/control-plane/src/marketplaces/store.rs)
implement snapshot approval, withdrawal and installation receipts; the
[audience policy](../../apps/control-plane/src/marketplaces.rs) limits publication
to the source's organization. The [catalogue reader](../../apps/frontend/src/rework/components/pages/marketplace/MarketplacePage.tsx)
filters the complete loaded catalogue before display pagination; the
[package reader](../../apps/frontend/src/rework/components/pages/marketplace/MarketplacePackageView.tsx)
presents the submitted content without reading the source library. Their
[UI checks](../../apps/frontend/src/rework/components/pages/marketplace/MarketplacePage.test.tsx)
and [package checks](../../apps/frontend/src/rework/components/pages/marketplace/MarketplacePackageView.test.tsx)
use simulated responses, not deployed acceptance.

### Pod capability offers

A pod supplies offers; organization policy authorizes them; an agent selects among
usable offers. Local restrictions narrow the organization ceiling. Permission
changes affect new admissions, not an already admitted turn. See the
[capability journey](02.3-agent-administration.md#which-capabilities-can-an-assistant-use)
and [catalogue implementation](../../apps/control-plane/src/agents/catalog.rs).

The shared [space settings page](../../apps/frontend/src/rework/components/pages/TeamSettingsPage/SpaceOffers.tsx)
shows names and authorization switches, with scope explained in a help dialog.
Organization writes reuse the existing offer authorization operation; team and
project writes retain the source's local policy revision. A first restriction
captures currently permitted, advertised offers. Subsequent edits preserve saved
references, including those hidden by a parent restriction. Following the parent
clears local restrictions source by source, stopping and reloading on a conflict;
it is not an atomic multi-source replacement. Catalogue management remains in
the organization's administration area. These UI contracts do not establish
deployed acceptance.

The [agent catalogue](../../apps/control-plane/src/agents.rs) keeps healthy sources
in UI lists and logs omitted sources. Operations with saved runtime/template
provenance query only the owning pod; the embedded Ralph catalogue stays local.
Enabling a template by its derived UUID still discovers its provenance, while
revoking its organization default needs no pod discovery.

### Hosted application implementation references

Registration and entry admission are separate from each application's business
journey. The [registry and proxy contract](../../apps/control-plane/README.md#hosted-applications-reception-pending)
is the component entry point; these references do not establish end-to-end
acceptance of an application's business operations.

| Source | Responsibility |
| --- | --- |
| [`application`](../../apps/control-plane/migrations/0001_schema.sql) | Organization-owned registry and one linked `capability_offer` under `$applications`; no runtime entry. Logical names are unique within an organization; purge cascades to its registry and offers. |
| [Registry handlers](../../apps/control-plane/src/applications/http.rs) | Organization Owner registration, unauthorized initially; revision-checked updates; authorized collective-space catalogue without internal URLs. |
| [Admission](../../apps/control-plane/src/applications/mod.rs) and [capability policy](../../apps/control-plane/src/agents/enablement.rs) | Existing entry permission and organization ceiling, narrowed by team/project policy; personal spaces excluded. |
| [Proxy](../../apps/control-plane/src/applications/proxy.rs) | Approved destination, bounded transport and credential separation; see the [root transport inventory](A12-control-plane-api.md#root-application-transport). |
| [Application host](../../apps/frontend/src/rework/components/pages/TeamApplicationHostPage/TeamApplicationHostPage.tsx) and [bridge contract](../../apps/frontend/src/rework/features/applications/applicationHost.ts) | Stable logical name for the SDK; host-owned authenticated requests, no token in frame messages. |

Registered services are trusted extensions approved by their organization Owner, including private
service addresses. A same-origin iframe is not hostile-code isolation. Entry
admission does not replace the application's own resource ownership and business
permissions; its database and workers remain owned by that service. Application
offers are excluded from agent tool selection.

### Model storage

[Model governance](A13-models.md) owns the source/offer/policy mapping. Credentials
stay on the trusted execution path; the browser receives public choices.

### Chat model preparation and turn admission

| Selection | Rule |
| --- | --- |
| Precedence | Explicit chat choice, otherwise instance recommendation, otherwise nearest project/team default, otherwise organization default. No choice means refusal. |
| Local policy | Team/project restrictions only narrow the parent ceiling. The nearest saved policy supplies reasoning defaults; an explicit question choice overrides this preference within the model's aptitude and organization ceiling. |
| Eligibility | A model is identified by source and upstream ID; observation does not grant permission. An unknown, forbidden or unusable choice produces a diagnostic, never an arbitrary substitute. |
| Fallback | Only confirmed withdrawal can use the approved fallback, within the same source and provisioning account, and only when still permitted and usable. Failed discovery alone is not withdrawal. |
| Administrative writes | A new selection requires successful observation at the current source revision. |
| Browser preparation | Public choices and diagnostics; no credential and no grant to execute. |
| Turn admission | Control Plane makes a fresh decision; the runtime validates the trusted binding against local provisioning and retains it through the turn. |

[Model governance](A13-models.md) supplies the wire contracts and runtime limits;
[managed turn authority](A6-security.md#managed-agent-turn-authority) explains identity
and conversation binding. An enabled agent is not a model-readiness guarantee.

### Constraints and operational indexes

The [migration chain](../../apps/control-plane/migrations/) and generated ER diagram
are the authority for keys, constraints and indexes. The [quality guarantees](09-quality.md)
record the architectural invariants, separately from measured capacity.

## Permission storage and evaluation

PostgreSQL stores placement and direct grants. [The typed evaluator](../../apps/control-plane/src/authorization.rs)
returns decisions used by all business handlers; [roles](../../apps/control-plane/src/roles.rs)
define permissions. Mutations recheck authority under the shared organization lock.
No role inheritance, second permission engine or author-specific prompt grant is introduced.

## Provisioning declarations

The [provisioning journey](02.1-user-journeys.md#provisioning-the-business-account)
and [organization contract](A8-organizations.md#provisioning-people-and-spaces)
explain account and role import. The [declaration parser](../../apps/control-plane/src/blueprint.rs)
owns the ZIP contract; [component instructions](../../apps/control-plane/README.md#import-a-provisioning-bundle)
provide commands and examples. Optional `skills.json` and `prompts.json` declare
instruction content per declared space. The
[importer](../../apps/control-plane/src/provisioning.rs) creates absent entries in
the space transaction and keeps present ones unchanged, identified by skill name
or prompt logical name. Categories are resolved or created only for new prompts;
replay preserves existing prompt content, category choices and category renames.

## Space deletion contract

Retirement closes new access before physical cleanup. A durable receipt survives
the deleted target; cleanup resumes after failure. Author departure is a role
change, not space deletion. See [lifecycle authority](A6-security.md#space-retirement-and-cleanup-authority)
and [the lifecycle implementation](../../apps/control-plane/src/lifecycle/mod.rs).

### Announcement implementation

[`notices`](../../apps/control-plane/src/notices/mod.rs) owns publication, listing and
personal dismissal. The [HTTP module](../../apps/control-plane/src/notices/http.rs)
uses admission and existing organization/platform authority. Organization writes keep
the governance lock through commit and compose direct `Manage` or
`AdministerOrganization`; platform publication reuses the platform role lock.
Dismissals share the notice row lock, allowing concurrent people to close it while
serializing against updates/deletion. Content, severity and start freeze once the
server window begins; extending its end retains dismissals. Both endpoints paginate
by stable notice identity. The frontend traverses active pages through its existing
bounded catalog reader and keeps management pages separate.

The [migration](../../apps/control-plane/migrations/0026_notices.sql) declares classes,
placement and finite-window constraints. Subjects are not foreign keys to the directory
cache. No expiration worker, account-erasure handler, generic consent system or
workload-reader projection is added. [Targeted HTTP/SQL checks](../../apps/control-plane/tests/support/notices.rs)
exercise this implementation; local checks do not establish deployed reception.
