# Control Plane REST inventory

One row per registered operation, grouped by URL prefix, to review naming and API
consistency. Routes are generated from the same OpenAPI contract as the frontend
client. Authentication does not grant content access: see the [SSI matrices](A7-action-role-matrix.md).

Full request/response types and status codes remain in OpenAPI. Generate the contract
with `make -C apps/control-plane generate-openapi` (`apps/control-plane/openapi.json`);
the [generated TypeScript client](../../apps/frontend/src/slices/controlPlane/controlPlaneOpenApi.ts)
provides a versioned view. Regenerate this inventory with `make -C docs/architecture generate-models`.

Under `/spaces/{space_id}/agent-instances/{agent_instance_id}`, POST
`/prepare-execution` and GET/POST `/runtime` accept the optional
`reasoning_effort` query parameter (`none|minimal|low|medium|high|xhigh|max`). Supplying
`reasoning` as well returns 422. Preparation exposes the available levels in
`PreparationModelOffer.reasoning_efforts` and reports an unsupported choice
in `model_error`. Runtime admission rejects that choice with HTTP 409 and
`reasoning_effort_unsupported` before execution. See the
[model reference](A13-models.md#responsibility-and-implementation) for
level selection and validation.

## Root application transport

The [application proxy](../../apps/control-plane/src/applications/proxy.rs) mounts
outside `/control-plane/v1` and the generated OpenAPI inventory. These are
implementation references, not evidence of deployed application acceptance.

| Root path | Boundary |
| --- | --- |
| `/apps/{registration_uuid}/...` | Organization-authorized application's static GET/HEAD assets; no authentication required, no bearer or cookies forwarded. |
| `/app-services/{logical_name}/teams/{space_uuid}/...` | Authenticated person, current entry permission and capability policy; forwards the verified bearer to the registered API with the same space path. |

Redirects and ambiguous paths are rejected. Request bodies are bounded to 16 MiB
and 60 seconds; responses stream up to 64 MiB within the 180-second upstream
deadline. Admission completes before the network call; no SQL transaction spans
upstream work. The service still enforces its own business and resource rights.

## Generated business API inventory

The application registry operations below describe registration and catalogue
contracts; they do not establish acceptance of a service's business workflows.

<!-- generated: openapi-index apps/control-plane/openapi.json -->
Paths are relative to `/control-plane/v1`.

Operations: [`/admin`](#admin-routes) · [`/agent-actions`](#agent-actions-routes) · [`/agents`](#agents-routes) · [`/analytics`](#analytics-routes) · [`/authorize`](#authorize-routes) · [`/bootstrap`](#bootstrap-routes) · [`/capability-preparations`](#capability-preparations-routes) · [`/deletions`](#deletions-routes) · [`/document-processing`](#document-processing-routes) · [`/document-uploads`](#document-uploads-routes) · [`/documents`](#documents-routes) · [`/folders`](#folders-routes) · [`/frontend`](#frontend-routes) · [`/gcu`](#gcu-routes) · [`/healthz`](#healthz-routes) · [`/import-export`](#import-export-routes) · [`/internal`](#internal-routes) · [`/knowledge-base-definitions`](#knowledge-base-definitions-routes) · [`/knowledge-base-runs`](#knowledge-base-runs-routes) · [`/knowledge-bases`](#knowledge-bases-routes) · [`/mcp-oauth`](#mcp-oauth-routes) · [`/me`](#me-routes) · [`/notices`](#notices-routes) · [`/organizations`](#organizations-routes) · [`/powerpoint-uploads`](#powerpoint-uploads-routes) · [`/session-forks`](#session-forks-routes) · [`/spaces`](#spaces-routes) · [`/team-join-links`](#team-join-links-routes) · [`/users`](#users-routes).

## /admin routes

| Method | Path | Operation | Authentication |
| --- | --- | --- | --- |
| GET | `/admin/conversation-traces/{session_id}/history-access` | `get_conversation_trace_history_access` | Required |
| GET | `/admin/conversation-traces/{session_id}/http-access` | `get_conversation_trace_http_access` | Required |
| GET | `/admin/conversation-traces/{session_id}/masked-access` | `get_conversation_trace_masked_access` | Required |
| GET | `/admin/conversation-traces/{session_id}/model-access` | `get_conversation_trace_model_access` | Required |
| GET | `/admin/conversation-traces/{session_id}/sse-access` | `get_conversation_trace_sse_access` | Required |
| GET | `/admin/conversation-traces/{session_id}/sse-header-access` | `get_conversation_trace_sse_header_access` | Required |
| GET | `/admin/conversation-traces/{session_id}/tool-access` | `get_conversation_trace_tool_access` | Required |
| GET | `/admin/organizations` | `organization_registry` | Required |
| POST | `/admin/organizations` | `create_organization` | Required |
| GET | `/admin/organizations/candidates` | `search_organization_candidates` | Required |
| GET | `/admin/organizations/{id}` | `get_organization` | Required |
| PATCH | `/admin/organizations/{id}` | `update_organization` | Required |
| GET | `/admin/platform/ui-settings` | `platform_ui_settings` | Required |
| PUT | `/admin/platform/ui-settings` | `set_platform_ui_settings` | Required |
| GET | `/admin/teams` | `team_registry` | Required |

## /agent-actions routes

| Method | Path | Operation | Authentication |
| --- | --- | --- | --- |
| GET | `/agent-actions/{id}` | `agent_action` | Required |
| POST | `/agent-actions/{id}/acceptance` | `accept_agent_action` | Required |
| POST | `/agent-actions/{id}/refusal` | `refuse_agent_action` | Required |

## /agents routes

| Method | Path | Operation | Authentication |
| --- | --- | --- | --- |
| POST | `/agents/execute/stream` | `execute_stream` | Required |
| GET | `/agents/sessions/{session_id}/messages` | `messages` | Required |

## /analytics routes

| Method | Path | Operation | Authentication |
| --- | --- | --- | --- |
| POST | `/analytics/query` | `query_analytics` | Required |

## /authorize routes

| Method | Path | Operation | Authentication |
| --- | --- | --- | --- |
| POST | `/authorize/document` | `authorize_document` | Required |
| POST | `/authorize/platform` | `authorize_platform` | Required |
| POST | `/authorize/scope` | `authorize_scope` | Required |
| POST | `/authorize/space` | `authorize_space` | Required |

## /bootstrap routes

| Method | Path | Operation | Authentication |
| --- | --- | --- | --- |
| POST | `/bootstrap/platform-admin` | `bootstrap_platform_admin` | Required |

## /capability-preparations routes

| Method | Path | Operation | Authentication |
| --- | --- | --- | --- |
| GET | `/capability-preparations/cleanup` | `capability_preparation_cleanup` | Required |
| GET | `/capability-preparations/worker` | `capability_preparation_worker` | Required |
| GET | `/capability-preparations/{id}` | `capability_preparation_context` | Required |
| POST | `/capability-preparations/{id}/cleaned` | `capability_preparation_cleaned` | Required |
| POST | `/capability-preparations/{id}/confirm` | `capability_preparation_confirm` | Required |
| GET | `/capability-preparations/{id}/content` | `capability_preparation_content` | Required |
| GET | `/capability-preparations/{id}/text-admission` | `capability_preparation_text_admission` | Required |

## /deletions routes

| Method | Path | Operation | Authentication |
| --- | --- | --- | --- |
| GET | `/deletions/{operation_id}` | `deletion_status` | Required |

## /document-processing routes

| Method | Path | Operation | Authentication |
| --- | --- | --- | --- |
| GET | `/document-processing/cleanup` | `cleanup` | Required |
| POST | `/document-processing/cleanup` | `cleaned` | Required |
| GET | `/document-processing/retrievable/{id}` | `retrieval_work` | Required |
| POST | `/document-processing/retrievable/{id}` | `confirm_retrievable` | Required |
| POST | `/document-processing/retrievable/{id}/abandon` | `abandon_retrieval` | Required |
| GET | `/document-processing/vector-reindex/retired` | `retired_corpora` | Required |
| POST | `/document-processing/vector-reindex/retired` | `retired_corpus_progress` | Required |
| POST | `/document-processing/vector-reindex/{id}` | `vector_reindex_progress` | Required |
| POST | `/document-processing/vector-reindex/{id}/claim` | `vector_reindex_work` | Required |
| POST | `/document-processing/{id}/abandon` | `abandon` | Required |
| POST | `/document-processing/{id}/claim` | `claim` | Required |
| POST | `/document-processing/{id}/commit` | `commit` | Required |
| GET | `/document-processing/{id}/original` | `original` | Required |
| POST | `/document-processing/{id}/vectors` | `vectors` | Required |
| GET | `/document-processing/{id}/work` | `work` | Required |
| POST | `/document-processing/{id}/writes` | `writes` | Required |

## /document-uploads routes

| Method | Path | Operation | Authentication |
| --- | --- | --- | --- |
| GET | `/document-uploads/{id}` | `receipt` | Required |
| PUT | `/document-uploads/{id}/acknowledgment` | `acknowledge` | Required |

## /documents routes

| Method | Path | Operation | Authentication |
| --- | --- | --- | --- |
| PATCH | `/documents/{id}` | `rename_document` | Required |
| DELETE | `/documents/{id}` | `delete_document` | Required |
| GET | `/documents/{id}/content` | `content` | Required |
| PUT | `/documents/{id}/folder` | `move_document` | Required |
| GET | `/documents/{id}/preview` | `preview` | Required |
| GET | `/documents/{id}/processing` | `history` | Required |
| POST | `/documents/{id}/processing` | `start` | Required |
| PUT | `/documents/{id}/retrievable` | `set_retrievable` | Required |
| GET | `/documents/{id}/versions` | `versions` | Required |
| POST | `/documents/{id}/versions` | `add_version` | Required |
| POST | `/documents/{id}/versions/copies` | `copy_version` | Required |
| GET | `/documents/{id}/versions/{version_id}/content` | `version_content` | Required |

## /folders routes

| Method | Path | Operation | Authentication |
| --- | --- | --- | --- |
| POST | `/folders` | `create_folder` | Required |
| PATCH | `/folders/{id}` | `rename_folder` | Required |
| DELETE | `/folders/{id}` | `delete_folder` | Required |
| POST | `/folders/{id}/documents` | `upload` | Required |
| POST | `/folders/{id}/documents/copies` | `copy_document` | Required |
| POST | `/folders/{id}/documents/preflight` | `preflight` | Required |
| PUT | `/folders/{id}/parent` | `move_folder` | Required |

## /frontend routes

| Method | Path | Operation | Authentication |
| --- | --- | --- | --- |
| GET | `/frontend/config` | `frontend_config` | Public |

## /gcu routes

| Method | Path | Operation | Authentication |
| --- | --- | --- | --- |
| POST | `/gcu` | `accept_terms` | Required |

## /healthz routes

| Method | Path | Operation | Authentication |
| --- | --- | --- | --- |
| GET | `/healthz` | `health` | Public |

## /import-export routes

| Method | Path | Operation | Authentication |
| --- | --- | --- | --- |
| POST | `/import-export/import` | `import_blueprint` | Required |

## /internal routes

| Method | Path | Operation | Authentication |
| --- | --- | --- | --- |
| POST | `/internal/runtimes/{runtime_id}/conversation-traces/admit` | `admit_trace_turn` | Required |
| POST | `/internal/runtimes/{runtime_id}/conversation-traces/cleanup` | `claim_trace_storage_cleanup` | Required |
| PUT | `/internal/runtimes/{runtime_id}/conversation-traces/cleanup/{work_id}` | `acknowledge_trace_storage_cleanup` | Required |
| POST | `/internal/runtimes/{runtime_id}/conversation-traces/owner-hidden` | `get_trace_owner_hidden_sessions` | Required |
| PUT | `/internal/runtimes/{runtime_id}/conversation-traces/reconcile/{segment_id}` | `reconcile_trace_admission` | Required |
| PUT | `/internal/runtimes/{runtime_id}/conversation-traces/{capture_id}` | `finalize_trace_turn` | Required |
| PUT | `/internal/runtimes/{runtime_id}/conversation-traces/{capture_id}/publications/{publication_id}` | `settle_incremental_trace_storage` | Required |
| POST | `/internal/runtimes/{runtime_id}/conversation-traces/{capture_id}/reserve` | `reserve_trace_storage` | Required |

## /knowledge-base-definitions routes

| Method | Path | Operation | Authentication |
| --- | --- | --- | --- |
| POST | `/knowledge-base-definitions/publish` | `publish` | Required |

## /knowledge-base-runs routes

| Method | Path | Operation | Authentication |
| --- | --- | --- | --- |
| GET | `/knowledge-base-runs/{id}` | `context` | Required |
| POST | `/knowledge-base-runs/{id}/claim` | `claim_knowledge_base_run` | Required |
| POST | `/knowledge-base-runs/{id}/complete` | `complete` | Required |
| GET | `/knowledge-base-runs/{id}/documents` | `catalogue` | Required |
| POST | `/knowledge-base-runs/{id}/documents` | `upload_knowledge_base_document` | Required |
| DELETE | `/knowledge-base-runs/{id}/documents` | `retract` | Required |
| GET | `/knowledge-base-runs/{id}/documents/tasks/{task}` | `outcome` | Required |

## /knowledge-bases routes

| Method | Path | Operation | Authentication |
| --- | --- | --- | --- |
| GET | `/knowledge-bases/worker` | `binding` | Required |
| PATCH | `/knowledge-bases/{id}` | `update_knowledge_base` | Required |
| GET | `/knowledge-bases/{id}/runs` | `knowledge_base_runs` | Required |
| POST | `/knowledge-bases/{id}/runs` | `start_knowledge_base_run` | Required |

## /mcp-oauth routes

| Method | Path | Operation | Authentication |
| --- | --- | --- | --- |
| GET | `/mcp-oauth/callback` | `mcp_oauth_callback` | Public |
| POST | `/mcp-oauth/credentials/{connection_id}` | `mcp_oauth_credential` | Required |

## /me routes

| Method | Path | Operation | Authentication |
| --- | --- | --- | --- |
| GET | `/me` | `me` | Required |
| GET | `/me/access-events` | `access_events` | Required |
| GET | `/me/marketplace-proposal-spaces` | `marketplace_proposal_spaces` | Required |
| GET | `/me/marketplaces` | `marketplaces` | Required |
| GET | `/me/onboarding` | `onboarding_status` | Required |
| POST | `/me/organization-assignment` | `apply_sso_assignment` | Required |
| POST | `/me/personal-space` | `create_personal_space` | Required |
| GET | `/me/spaces` | `my_spaces` | Required |

## /notices routes

| Method | Path | Operation | Authentication |
| --- | --- | --- | --- |
| GET | `/notices` | `active_notices` | Required |
| POST | `/notices` | `create_notice` | Required |
| GET | `/notices/manage` | `manage_notices` | Required |
| PUT | `/notices/{id}` | `update_notice` | Required |
| DELETE | `/notices/{id}` | `delete_notice` | Required |
| PUT | `/notices/{id}/acknowledgement` | `acknowledge_notice` | Required |

## /organizations routes

| Method | Path | Operation | Authentication |
| --- | --- | --- | --- |
| GET | `/organizations/{organization_id}/agents` | `organization_agents` | Required |
| GET | `/organizations/{organization_id}/applications` | `organization_applications` | Required |
| POST | `/organizations/{organization_id}/applications` | `create_application` | Required |
| PUT | `/organizations/{organization_id}/applications/{application_id}` | `update_application` | Required |
| GET | `/organizations/{organization_id}/capabilities` | `organization_capabilities` | Required |
| POST | `/organizations/{organization_id}/capabilities/{source_id}/refresh` | `refresh_organization_capabilities` | Required |
| PUT | `/organizations/{organization_id}/capabilities/{source_id}/{capability_id}/auto-add` | `set_organization_capability_auto_add` | Required |
| GET | `/organizations/{organization_id}/capabilities/{source_id}/{capability_id}/revoke-impact` | `organization_capability_revoke_impact` | Required |
| GET | `/organizations/{organization_id}/conversation-traces` | `list_conversation_traces` | Required |
| DELETE | `/organizations/{organization_id}/conversation-traces/captures` | `flush_conversation_trace_captures` | Required |
| POST | `/organizations/{organization_id}/conversation-traces/delete` | `delete_conversation_traces` | Required |
| POST | `/organizations/{organization_id}/conversation-traces/export` | `export_conversation_traces` | Required |
| GET | `/organizations/{organization_id}/conversation-traces/settings` | `get_conversation_trace_settings` | Required |
| PUT | `/organizations/{organization_id}/conversation-traces/settings` | `set_conversation_trace_settings` | Required |
| GET | `/organizations/{organization_id}/conversation-traces/teams` | `list_conversation_trace_teams` | Required |
| GET | `/organizations/{organization_id}/conversation-traces/{session_id}` | `get_conversation_trace` | Required |
| PUT | `/organizations/{organization_id}/conversation-traces/{session_id}/consent` | `record_trace_consent` | Required |
| GET | `/organizations/{organization_id}/conversation-traces/{session_id}/failures` | `list_conversation_trace_failures` | Required |
| GET | `/organizations/{organization_id}/conversation-traces/{session_id}/history/{exchange_id}` | `get_conversation_trace_history` | Required |
| GET | `/organizations/{organization_id}/conversation-traces/{session_id}/http/{exchange_id}` | `list_conversation_trace_http_attempts` | Required |
| GET | `/organizations/{organization_id}/conversation-traces/{session_id}/http/{exchange_id}/{ref}` | `get_conversation_trace_http_evidence` | Required |
| GET | `/organizations/{organization_id}/conversation-traces/{session_id}/masked/{exchange_id}/{kind}` | `get_conversation_trace_masked_evidence` | Required |
| GET | `/organizations/{organization_id}/conversation-traces/{session_id}/model/{exchange_id}` | `list_conversation_trace_model_calls` | Required |
| GET | `/organizations/{organization_id}/conversation-traces/{session_id}/model/{exchange_id}/{ref}` | `get_conversation_trace_model_evidence` | Required |
| GET | `/organizations/{organization_id}/conversation-traces/{session_id}/spans/{exchange_id}` | `list_conversation_trace_spans` | Required |
| GET | `/organizations/{organization_id}/conversation-traces/{session_id}/sse-frames/{exchange_id}/{ref}/{page}` | `get_conversation_trace_sse_frame_page` | Required |
| GET | `/organizations/{organization_id}/conversation-traces/{session_id}/sse-headers/{exchange_id}/{ref}` | `get_conversation_trace_sse_headers` | Required |
| GET | `/organizations/{organization_id}/conversation-traces/{session_id}/sse-index/{exchange_id}/{ref}/{page}` | `get_conversation_trace_sse_index_page` | Required |
| GET | `/organizations/{organization_id}/conversation-traces/{session_id}/sse/{exchange_id}` | `list_conversation_trace_sse_segments` | Required |
| GET | `/organizations/{organization_id}/conversation-traces/{session_id}/sse/{exchange_id}/{ref}/{index}` | `get_conversation_trace_sse_frame` | Required |
| GET | `/organizations/{organization_id}/conversation-traces/{session_id}/tool/{exchange_id}` | `list_conversation_trace_tool_calls` | Required |
| GET | `/organizations/{organization_id}/conversation-traces/{session_id}/tool/{exchange_id}/{ref}` | `get_conversation_trace_tool_evidence` | Required |
| GET | `/organizations/{organization_id}/knowledge-base-services` | `organization_knowledge_base_services` | Required |
| POST | `/organizations/{organization_id}/knowledge-base-services` | `register_knowledge_base_service` | Required |
| PUT | `/organizations/{organization_id}/knowledge-base-services/{runtime_id}` | `update_knowledge_base_service` | Required |
| GET | `/organizations/{organization_id}/model-policy` | `organization_model_policy` | Required |
| PUT | `/organizations/{organization_id}/model-policy` | `replace_organization_model_policy` | Required |
| POST | `/organizations/{organization_id}/model-sources` | `create_model_catalog` | Required |
| PUT | `/organizations/{organization_id}/model-sources/{source_id}` | `update_model_catalog` | Required |
| DELETE | `/organizations/{organization_id}/model-sources/{source_id}` | `delete_model_catalog` | Required |
| PUT | `/organizations/{organization_id}/model-sources/{source_id}/metadata` | `replace_model_complements` | Required |
| POST | `/organizations/{organization_id}/model-sources/{source_id}/refresh` | `refresh_model_source` | Required |
| GET | `/organizations/{organization_id}/models` | `organization_models` | Required |
| POST | `/organizations/{organization_id}/models/reasoning-test/runtime` | `admit_reasoning_probe` | Required |
| GET | `/organizations/{organization_id}/resource-activation` | `read_resource_activation` | Required |
| PUT | `/organizations/{organization_id}/resource-activation` | `replace_resource_activation` | Required |
| GET | `/organizations/{organization_id}/resource-activation/teams` | `list_activation_teams` | Required |
| GET | `/organizations/{organization_id}/resource-activations` | `list_resource_activations` | Required |
| GET | `/organizations/{organization_id}/resources` | `organization_resources` | Required |
| GET | `/organizations/{organization_id}/supervision` | `organization_supervision` | Required |
| GET | `/organizations/{organization_id}/supervision/teams/{team_id}` | `team_supervision` | Required |
| GET | `/organizations/{organization_id}/teams` | `organization_teams` | Required |
| GET | `/organizations/{organization_id}/vector-reindex` | `vector_reindex_status` | Required |
| POST | `/organizations/{organization_id}/vector-reindex` | `start_vector_reindex` | Required |

## /powerpoint-uploads routes

| Method | Path | Operation | Authentication |
| --- | --- | --- | --- |
| GET | `/powerpoint-uploads/{request_key}` | `powerpoint_upload_receipt` | Required |

## /session-forks routes

| Method | Path | Operation | Authentication |
| --- | --- | --- | --- |
| POST | `/session-forks/{session_id}/confirm` | `confirm_session_fork` | Required |
| POST | `/session-forks/{session_id}/files` | `copy_session_fork_file` | Required |
| GET | `/session-forks/{session_id}/work` | `session_fork_context` | Required |

## /spaces routes

| Method | Path | Operation | Authentication |
| --- | --- | --- | --- |
| POST | `/spaces` | `create_space` | Required |
| PATCH | `/spaces/{id}` | `update_team_parameters` | Required |
| DELETE | `/spaces/{id}` | `delete_space` | Required |
| GET | `/spaces/{id}/avatar` | `get_team_avatar` | Required |
| PUT | `/spaces/{id}/avatar` | `put_team_avatar` | Required |
| DELETE | `/spaces/{id}/avatar` | `delete_team_avatar` | Required |
| GET | `/spaces/{id}/conversation-retention` | `team_conversation_retention` | Required |
| PUT | `/spaces/{id}/conversation-retention` | `replace_team_conversation_retention` | Required |
| GET | `/spaces/{id}/deletion` | `project_deletion_status` | Required |
| GET | `/spaces/{id}/discovery` | `team_metadata` | Required |
| GET | `/spaces/{id}/document-activity` | `team_document_activity` | Required |
| GET | `/spaces/{id}/document-uploads` | `receipts` | Required |
| GET | `/spaces/{id}/entries` | `entries` | Required |
| POST | `/spaces/{id}/join` | `join_team` | Required |
| GET | `/spaces/{id}/join-link` | `team_join_link` | Required |
| POST | `/spaces/{id}/join-link` | `create_team_join_link` | Required |
| DELETE | `/spaces/{id}/join-link` | `revoke_team_join_link` | Required |
| GET | `/spaces/{id}/member-candidates` | `space_member_candidates` | Required |
| GET | `/spaces/{id}/members` | `space_members` | Required |
| DELETE | `/spaces/{id}/members/{user}` | `remove_space_member` | Required |
| GET | `/spaces/{id}/projects` | `team_projects` | Required |
| PUT | `/spaces/{id}/roles/{role}/{user}` | `grant` | Required |
| DELETE | `/spaces/{id}/roles/{role}/{user}` | `revoke` | Required |
| GET | `/spaces/{id}/storage` | `summary` | Required |
| GET | `/spaces/{marketplace_space_id}/marketplace/entries` | `marketplace_entries` | Required |
| GET | `/spaces/{marketplace_space_id}/marketplace/entries/{entry_id}` | `marketplace_entry` | Required |
| POST | `/spaces/{marketplace_space_id}/marketplace/entries/{entry_id}/installations` | `install_marketplace_entry` | Required |
| POST | `/spaces/{marketplace_space_id}/marketplace/entries/{entry_id}/use` | `use_marketplace_prompt` | Required |
| PUT | `/spaces/{marketplace_space_id}/marketplace/entries/{entry_id}/withdrawal` | `withdraw_marketplace_entry` | Required |
| GET | `/spaces/{marketplace_space_id}/marketplace/proposals` | `marketplace_proposals` | Required |
| POST | `/spaces/{marketplace_space_id}/marketplace/proposals` | `submit_marketplace_proposal` | Required |
| GET | `/spaces/{marketplace_space_id}/marketplace/proposals/{proposal_id}` | `marketplace_proposal` | Required |
| PUT | `/spaces/{marketplace_space_id}/marketplace/proposals/{proposal_id}/cancellation` | `cancel_marketplace_proposal` | Required |
| PUT | `/spaces/{marketplace_space_id}/marketplace/proposals/{proposal_id}/decision` | `decide_marketplace_proposal` | Required |
| GET | `/spaces/{organization_id}/home` | `organization_home` | Required |
| GET | `/spaces/{organization_id}/home-candidates` | `organization_home_candidates` | Required |
| GET | `/spaces/{organization_id}/home-settings` | `organization_home_settings` | Required |
| PUT | `/spaces/{organization_id}/home-settings` | `set_organization_home` | Required |
| GET | `/spaces/{organization_id}/home/projects` | `organization_home_projects` | Required |
| GET | `/spaces/{organization_id}/inactive-sessions` | `inactive_sessions` | Required |
| GET | `/spaces/{organization_id}/personal-retention` | `personal_retention` | Required |
| PUT | `/spaces/{organization_id}/personal-retention` | `set_personal_retention` | Required |
| GET | `/spaces/{organization_id}/prompt-settings/common` | `get_common_prompt_settings` | Required |
| PUT | `/spaces/{organization_id}/prompt-settings/common` | `put_common_prompt_settings` | Required |
| GET | `/spaces/{organization_id}/prompt-settings/{assistant}` | `get_assistant_settings` | Required |
| PATCH | `/spaces/{organization_id}/prompt-settings/{assistant}` | `patch_assistant_settings` | Required |
| DELETE | `/spaces/{organization_id}/prompt-settings/{assistant}` | `reset_assistant_prompt` | Required |
| GET | `/spaces/{organization_id}/sso` | `sso_settings` | Required |
| PUT | `/spaces/{organization_id}/sso` | `set_sso_rule` | Required |
| PUT | `/spaces/{organization_id}/sso/discovery` | `set_sso_discovery` | Required |
| GET | `/spaces/{space_id}/agent-instances` | `list_agent_instances` | Required |
| POST | `/spaces/{space_id}/agent-instances` | `create_agent_instance` | Required |
| GET | `/spaces/{space_id}/agent-instances/callable` | `list_callable_agents` | Required |
| GET | `/spaces/{space_id}/agent-instances/inherited` | `list_inherited_agent_instances` | Required |
| GET | `/spaces/{space_id}/agent-instances/inherited/candidates` | `list_team_agent_candidates` | Required |
| PUT | `/spaces/{space_id}/agent-instances/inherited/{agent_instance_id}` | `add_team_agent` | Required |
| DELETE | `/spaces/{space_id}/agent-instances/inherited/{agent_instance_id}` | `remove_team_agent` | Required |
| POST | `/spaces/{space_id}/agent-instances/profiles` | `agent_profiles` | Required |
| GET | `/spaces/{space_id}/agent-instances/{agent_instance_id}` | `get_agent_instance` | Required |
| PATCH | `/spaces/{space_id}/agent-instances/{agent_instance_id}` | `update_agent_instance` | Required |
| DELETE | `/spaces/{space_id}/agent-instances/{agent_instance_id}` | `delete_agent_instance` | Required |
| GET | `/spaces/{space_id}/agent-instances/{agent_instance_id}/memory` | `agent_memory` | Required |
| POST | `/spaces/{space_id}/agent-instances/{agent_instance_id}/memory` | `remember_agent_memory_note` | Required |
| POST | `/spaces/{space_id}/agent-instances/{agent_instance_id}/memory/proposals/{proposal_id}` | `decide_agent_memory_proposal` | Required |
| PATCH | `/spaces/{space_id}/agent-instances/{agent_instance_id}/memory/{note_id}` | `edit_agent_memory_note` | Required |
| DELETE | `/spaces/{space_id}/agent-instances/{agent_instance_id}/memory/{note_id}` | `forget_agent_memory_note` | Required |
| POST | `/spaces/{space_id}/agent-instances/{agent_instance_id}/prepare-execution` | `prepare_execution` | Required |
| GET | `/spaces/{space_id}/agent-instances/{agent_instance_id}/runtime` | `resolve_runtime` | Required |
| POST | `/spaces/{space_id}/agent-instances/{agent_instance_id}/runtime` | `admit_runtime` | Required |
| POST | `/spaces/{space_id}/agent-instances/{agent_instance_id}/transcriptions` | `transcribe_agent_audio` | Required |
| GET | `/spaces/{space_id}/agent-templates` | `space_agent_templates` | Required |
| POST | `/spaces/{space_id}/agent-templates/{template_id}/creation-assistant/draft` | `draft_agent` | Required |
| POST | `/spaces/{space_id}/agent-templates/{template_id}/creation-assistant/runtime` | `admit_agent_draft` | Required |
| POST | `/spaces/{space_id}/agent-templates/{template_id}/creation-assistant/starter-prompts` | `suggest_starter_prompts` | Required |
| GET | `/spaces/{space_id}/applications` | `space_applications` | Required |
| GET | `/spaces/{space_id}/capability-policies` | `space_capability_policies` | Required |
| PUT | `/spaces/{space_id}/capability-policies/{source_id}` | `replace_space_capability_policy` | Required |
| GET | `/spaces/{space_id}/context` | `get_space_context` | Required |
| PUT | `/spaces/{space_id}/context` | `put_space_context` | Required |
| GET | `/spaces/{space_id}/context-chain` | `get_space_context_chain` | Required |
| GET | `/spaces/{space_id}/knowledge-base-definitions` | `available_knowledge_base_definitions` | Required |
| GET | `/spaces/{space_id}/knowledge-bases` | `space_knowledge_bases` | Required |
| POST | `/spaces/{space_id}/knowledge-bases` | `create_knowledge_base` | Required |
| GET | `/spaces/{space_id}/marketplace-installations/{installation_id}` | `marketplace_installation` | Required |
| GET | `/spaces/{space_id}/mcp-connections` | `mcp_connections` | Required |
| POST | `/spaces/{space_id}/mcp-connections` | `create_mcp_connection` | Required |
| PUT | `/spaces/{space_id}/mcp-connections/{id}` | `update_mcp_connection` | Required |
| POST | `/spaces/{space_id}/mcp-connections/{id}/publish` | `publish_mcp_connection` | Required |
| POST | `/spaces/{space_id}/mcp-connections/{id}/test` | `test_mcp_connection` | Required |
| GET | `/spaces/{space_id}/mcp-credentials` | `mcp_credentials` | Required |
| GET | `/spaces/{space_id}/mcp-oauth/connections` | `list_mcp_oauth_connections` | Required |
| POST | `/spaces/{space_id}/mcp-oauth/connections/{connection_id}` | `start_mcp_oauth_connection` | Required |
| DELETE | `/spaces/{space_id}/mcp-oauth/connections/{connection_id}` | `disconnect_mcp_oauth_connection` | Required |
| PUT | `/spaces/{space_id}/model-policy` | `replace_space_model_policy` | Required |
| GET | `/spaces/{space_id}/models` | `space_models` | Required |
| GET | `/spaces/{space_id}/powerpoint-template` | `resolve_powerpoint_template` | Required |
| PUT | `/spaces/{space_id}/powerpoint-template` | `upload_powerpoint_template` | Required |
| DELETE | `/spaces/{space_id}/powerpoint-template` | `remove_powerpoint_template` | Required |
| POST | `/spaces/{space_id}/powerpoint-template/prepare` | `rerun_powerpoint_template` | Required |
| GET | `/spaces/{space_id}/powerpoint-template/settings` | `get_powerpoint_settings` | Required |
| PUT | `/spaces/{space_id}/powerpoint-template/settings` | `put_powerpoint_settings` | Required |
| GET | `/spaces/{space_id}/powerpoint-template/{file_id}/content` | `download_powerpoint_template` | Required |
| GET | `/spaces/{space_id}/process` | `process_get_project` | Required |
| POST | `/spaces/{space_id}/process` | `process_associate` | Required |
| GET | `/spaces/{space_id}/process-assistant` | `process_assistant_get` | Required |
| POST | `/spaces/{space_id}/process-assistant/conversations` | `process_assistant_create_conversation` | Required |
| POST | `/spaces/{space_id}/process/actions` | `process_act` | Required |
| POST | `/spaces/{space_id}/process/activities/{activity_key}/page` | `process_open_activity_page` | Required |
| POST | `/spaces/{space_id}/process/apply` | `process_apply` | Required |
| POST | `/spaces/{space_id}/process/apply/preview` | `process_preview_apply` | Required |
| GET | `/spaces/{space_id}/process/available` | `process_available` | Required |
| PUT | `/spaces/{space_id}/process/draft` | `process_save_project_draft` | Required |
| PUT | `/spaces/{space_id}/process/roles` | `process_assign_roles` | Required |
| GET | `/spaces/{space_id}/processes` | `process_list` | Required |
| POST | `/spaces/{space_id}/processes` | `process_create` | Required |
| POST | `/spaces/{space_id}/processes/validate` | `process_validate` | Required |
| GET | `/spaces/{space_id}/processes/{process_id}` | `process_get` | Required |
| DELETE | `/spaces/{space_id}/processes/{process_id}` | `process_archive` | Required |
| PUT | `/spaces/{space_id}/processes/{process_id}/draft` | `process_save_draft` | Required |
| POST | `/spaces/{space_id}/processes/{process_id}/publish` | `process_publish` | Required |
| GET | `/spaces/{space_id}/prompt-categories` | `list_prompt_categories` | Required |
| POST | `/spaces/{space_id}/prompt-categories` | `create_prompt_category` | Required |
| PATCH | `/spaces/{space_id}/prompt-categories/{category_id}` | `rename_prompt_category` | Required |
| DELETE | `/spaces/{space_id}/prompt-categories/{category_id}` | `delete_prompt_category` | Required |
| GET | `/spaces/{space_id}/prompts` | `list_prompts` | Required |
| POST | `/spaces/{space_id}/prompts` | `create_prompt` | Required |
| GET | `/spaces/{space_id}/prompts/{prompt_id}` | `get_prompt` | Required |
| PATCH | `/spaces/{space_id}/prompts/{prompt_id}` | `update_prompt` | Required |
| DELETE | `/spaces/{space_id}/prompts/{prompt_id}` | `delete_prompt` | Required |
| PUT | `/spaces/{space_id}/prompts/{prompt_id}/favorite` | `add_prompt_favorite` | Required |
| DELETE | `/spaces/{space_id}/prompts/{prompt_id}/favorite` | `remove_prompt_favorite` | Required |
| GET | `/spaces/{space_id}/sessions` | `list_sessions` | Required |
| POST | `/spaces/{space_id}/sessions` | `create_session` | Required |
| POST | `/spaces/{space_id}/sessions/search` | `search_sessions` | Required |
| GET | `/spaces/{space_id}/sessions/{session_id}` | `get_session` | Required |
| PATCH | `/spaces/{space_id}/sessions/{session_id}` | `update_session` | Required |
| DELETE | `/spaces/{space_id}/sessions/{session_id}` | `delete_session` | Required |
| GET | `/spaces/{space_id}/sessions/{session_id}/attachments` | `list_attachments` | Required |
| POST | `/spaces/{space_id}/sessions/{session_id}/attachments` | `upload_attachment` | Required |
| DELETE | `/spaces/{space_id}/sessions/{session_id}/attachments/{document_id}` | `delete_attachment` | Required |
| GET | `/spaces/{space_id}/sessions/{session_id}/attachments/{document_id}/content` | `download_attachment` | Required |
| POST | `/spaces/{space_id}/sessions/{session_id}/children` | `create_child_session` | Required |
| POST | `/spaces/{space_id}/sessions/{session_id}/exchanges/{exchange_id}/usage` | `record_usage` | Required |
| GET | `/spaces/{space_id}/sessions/{session_id}/files` | `list_conversation_files` | Required |
| POST | `/spaces/{space_id}/sessions/{session_id}/files` | `write_conversation_file` | Required |
| GET | `/spaces/{space_id}/sessions/{session_id}/files/write-target` | `file_write_target` | Required |
| GET | `/spaces/{space_id}/sessions/{session_id}/files/{document_id}/content` | `download_conversation_file` | Required |
| GET | `/spaces/{space_id}/sessions/{session_id}/files/{document_id}/preview` | `preview_conversation_file` | Required |
| POST | `/spaces/{space_id}/sessions/{session_id}/forks` | `create_session_fork` | Required |
| POST | `/spaces/{space_id}/sessions/{session_id}/generated-title` | `record_title` | Required |
| POST | `/spaces/{space_id}/sessions/{session_id}/prompt-uses` | `record_session_prompt_uses` | Required |
| GET | `/spaces/{space_id}/sessions/{session_id}/trace-consent` | `get_trace_consent` | Required |
| PUT | `/spaces/{space_id}/sessions/{session_id}/trace-consent` | `set_trace_consent` | Required |
| DELETE | `/spaces/{space_id}/sessions/{session_id}/trace-consent` | `revoke_trace_consent` | Required |
| GET | `/spaces/{space_id}/sessions/{session_id}/trace-incident/{error_ref}` | `get_trace_incident_offer` | Required |
| PUT | `/spaces/{space_id}/sessions/{session_id}/trace-incident/{error_ref}` | `share_trace_incident` | Required |
| PUT | `/spaces/{space_id}/sessions/{session_id}/trace-stop/{segment_id}` | `record_chat_stream_stop` | Required |
| GET | `/spaces/{space_id}/skills` | `list_skills` | Required |
| POST | `/spaces/{space_id}/skills` | `create_skill` | Required |
| GET | `/spaces/{space_id}/skills/scope` | `skill_scope` | Required |
| GET | `/spaces/{space_id}/skills/scope/{skill_id}` | `preview_skill` | Required |
| GET | `/spaces/{space_id}/skills/{skill_id}` | `get_skill` | Required |
| PUT | `/spaces/{space_id}/skills/{skill_id}` | `put_skill` | Required |
| DELETE | `/spaces/{space_id}/skills/{skill_id}` | `delete_skill` | Required |
| GET | `/spaces/{space_id}/users/{user_id}/avatar` | `get_user_avatar` | Required |
| GET | `/spaces/{space_id}/wiki/availability` | `wiki_availability` | Required |
| POST | `/spaces/{space_id}/wiki/format` | `prepare_wiki_document` | Required |
| POST | `/spaces/{space_id}/wiki/import` | `import_wiki` | Required |
| GET | `/spaces/{space_id}/wiki/pages` | `wiki_pages` | Required |
| POST | `/spaces/{space_id}/wiki/pages` | `create_wiki_page` | Required |
| GET | `/spaces/{space_id}/wiki/pages/{page_id}` | `wiki_page` | Required |
| PATCH | `/spaces/{space_id}/wiki/pages/{page_id}` | `patch_wiki_page` | Required |
| DELETE | `/spaces/{space_id}/wiki/pages/{page_id}` | `delete_wiki_page` | Required |
| PUT | `/spaces/{space_id}/wiki/pages/{page_id}/content` | `write_wiki_page` | Required |
| GET | `/spaces/{space_id}/wiki/pages/{page_id}/revisions` | `wiki_revisions` | Required |
| POST | `/spaces/{space_id}/wiki/pages/{page_id}/revisions/{revision_id}/restore` | `restore_wiki_revision` | Required |
| GET | `/spaces/{space_id}/wiki/proposals` | `wiki_proposals` | Required |
| POST | `/spaces/{space_id}/wiki/proposals/edit` | `propose_wiki_edit` | Required |
| POST | `/spaces/{space_id}/wiki/proposals/file` | `propose_wiki_file` | Required |
| POST | `/spaces/{space_id}/wiki/proposals/page` | `propose_wiki_page` | Required |
| GET | `/spaces/{space_id}/wiki/proposals/{proposal_id}` | `wiki_proposal` | Required |
| DELETE | `/spaces/{space_id}/wiki/proposals/{proposal_id}` | `withdraw_wiki_proposal` | Required |
| POST | `/spaces/{space_id}/wiki/proposals/{proposal_id}/accept` | `accept_wiki_proposal` | Required |
| POST | `/spaces/{space_id}/wiki/proposals/{proposal_id}/submit` | `submit_wiki_proposal` | Required |
| GET | `/spaces/{space_id}/wiki/revisions/{revision_id}/{part}` | `wiki_revision_file` | Required |
| GET | `/spaces/{space_id}/wiki/rules` | `wiki_rules` | Required |
| PUT | `/spaces/{space_id}/wiki/rules` | `write_wiki_rules` | Required |
| GET | `/spaces/{space_id}/wiki/search` | `wiki_search` | Required |
| GET | `/spaces/{space_id}/word-template-library` | `resolve_word_template_library` | Required |
| PUT | `/spaces/{space_id}/word-template-library` | `save_word_template_library` | Required |
| PUT | `/spaces/{space_id}/word-template-library/uploads` | `upload_word_template` | Required |

## /team-join-links routes

| Method | Path | Operation | Authentication |
| --- | --- | --- | --- |
| GET | `/team-join-links/{token}` | `preview_team_join_link` | Required |
| POST | `/team-join-links/{token}` | `redeem_team_join_link` | Required |

## /users routes

| Method | Path | Operation | Authentication |
| --- | --- | --- | --- |
| GET | `/users/me/avatar` | `get_my_avatar` | Required |
| PUT | `/users/me/avatar` | `put_my_avatar` | Required |
| DELETE | `/users/me/avatar` | `delete_my_avatar` | Required |
| GET | `/users/me/context` | `get_my_context` | Required |
| PUT | `/users/me/context` | `put_my_context` | Required |
| POST | `/users/me/onboarding` | `begin_onboarding` | Required |
| POST | `/users/me/onboarding/complete` | `complete_onboarding` | Required |
| GET | `/users/me/preferences` | `get_my_preferences` | Required |
| PATCH | `/users/me/preferences` | `patch_my_preferences` | Required |
| GET | `/users/platform-roles` | `list_platform_roles` | Required |
| PUT | `/users/{user}/platform-roles/{role}` | `grant_platform_role` | Required |
| DELETE | `/users/{user}/platform-roles/{role}` | `revoke_platform_role` | Required |
<!-- end generated -->

## Consumption analytics

`POST /analytics/query` replaces the two consumption GET routes. The
[component README](../../apps/control-plane/README.md#consumption-analytics) retains
request/response examples and native activity retention semantics.
[analytics/mod.rs](../../apps/control-plane/src/analytics/mod.rs) validates the batch,
reuses the existing authorization decisions and executes compatible reads once
inside a read-only repeatable-read transaction. The journal aggregation stays in
[read.rs](../../apps/control-plane/src/sessions/usage/read.rs) and
[read.sql](../../apps/control-plane/src/sessions/usage/read.sql); no frontend project
expansion or raw-fact aggregation is required.

### Recording consumption

Control Plane accepts reports from authenticated runtime workloads and derives
the person, space and agent from the session. Each report is recorded atomically.
Its identifier prevents duplicate accounting: an identical replay has no effect;
a conflicting replay is refused. Several reports may belong to one exchange,
including when execution resumes after human validation. Provenance survives
resource retirement and purge.

The [usage contract](../../apps/control-plane/src/sessions/usage.rs) and
[embedded-agent reporting](../../apps/control-plane/src/embedded_agent/usage.rs)
provide the write-path details. Read scopes and aggregation rules follow below.

### Scopes, measures and budgets

A batch names 1..8 results. Names are distinct ASCII alphanumeric/underscore
strings, 1..64 bytes. Scope is
mandatory: `{"kind":"self","organization_id":"<working-organization UUID>"}`, or
`{"kind":"space","id":"<team-or-project UUID>"}`. Self combines the verified
subject AND that one organization. The organization must be active and the person
must retain a live non-personal role somewhere in it, including governance roles.
An old personal-space grant alone is insufficient; no organization or no current
right is a refusal, never a global fallback. Within an authorized organization,
old team/project memberships are not required to read one's own recorded facts.
No additional consent gate is introduced for self. Service
accounts and the `service_agent` role are refused. Collective reads retain
admission/consent and direct `ReadUsage` (Owner/Analyst), with the existing
outside-context, retirement and permission refusal precedence. Teams include
active, retired and purged projects; projects include only themselves. No user,
session or exchange identity is returned or accepted as a filter/group.

Every result requires `[since, until)` with explicit offset-bearing timestamps,
`since < until`, duration <=366 days and timezone `UTC`. Grouping is omitted/empty
for a total, or exactly one of `time`, `agent`, `model`. Only time grouping accepts
an optional bucket (`hour`, `day`, `week`); otherwise it is resolved automatically:
hour through 48 hours, day through 92 days, week thereafter. Weeks start Monday.
The first bucket may start before `since`, but facts remain clipped to the period.
Empty time buckets contain zero. Groups with no facts are absent. The bounded
`time.calendar` options and other unreceived team measure extensions are specified
in the [component contract](../../apps/control-plane/README.md#team-and-personal-activity-implementation-reception-pending);
they use the same UTC convention and never change current stock into past stock.

Exact consumption measures are a distinct selection of `usage.input_tokens`,
`usage.output_tokens`, `usage.cache_read_tokens`, `usage.cache_creation_tokens`,
`usage.total_tokens`, `usage.recorded_exchanges`. Total tokens mean input + output,
without adding cache counters again. All values are non-negative decimal integer
strings, including SQL sums larger than bigint; JavaScript consumers must retain
strings or use `BigInt`, never silently convert to `Number`. Units are `token` or
`exchange`, and `value_type` is `integer`.

Recorded exchanges are distinct `(session_id, exchange_id)` whose first recorded
consumption belongs to the period. Previous reports are consulted even before
`since`: HITL resumes add tokens but not an exchange. Generated titles also create
recorded exchanges, so this measure does not count user messages. An exchange may
appear under multiple models; model distinct counts are not additive. Agent keys
are `(agent_instance_id, space_id)` with a nullable current/retained name; model
keys are `(model_source_id, upstream_model_id)`.

Agent/model rankings alone accept `limit` (1..100, default 100), ordered by input +
output tokens descending and stable identity keys for ties. An additional SQL row
detects truncation; `truncated:true` must be disclosed. Totals always include all
facts, independent of rankings. No implicit Other row or inferred remainder is
returned. Time series are never silently truncated.

Each result selects 1..12 distinct measures. Limits are 64 KiB request,
1000 points per series, 5000 maximum returned rows per
batch and 2 MiB serialized response. Invalid fields/combinations return 422
`invalid_fields`; row/byte budget failures return 422 `query_too_large`; oversized
requests return 413 `request_too_large`. Unknown fields, additional dimensions,
arbitrary filters, implicit comparison, multiple spaces in one scope, organization/platform scopes
and non-UTC calendars are rejected. There is no storage selection or expression API.

The service validates every query and authorizes every scope before reading data.
All SQL result reads use one `REPEATABLE READ READ ONLY` transaction. Compatible
scope/period requests share the full journal reader; multiple requested series
intervals need separate reads, while totals/rankings reuse one. The output limit
does not bound scanned facts or prior-exchange lookups: statements have a 5-second
timeout, locks a 1-second timeout, and the whole operation (including pool waits)
a 10-second deadline. A database/deadline failure returns 503
`dependency_unavailable` without partial results or fabricated zeros.

`calculation:exact` describes recorded facts only. Collection is best effort and
`collection_completeness:unknown` states that no completeness watermark is measured.
Each measure declares `calculation:exact` or `estimated`; the batch summary is
`mixed` when both occur. Token-only consumers retain `calculation:exact`.

The usage screen uses the generated RTK query client (POST remains the HTTP method).
One SQL batch contains the five consumption results below, for one explicit period
and either `scope:{kind:"self",organization_id:"<active UUID>"}` or
`scope:{kind:"space",id:"<team/project UUID>"}`. Personal skills share this SQL
batch, only in personal space:

| Batch | Result name | Measures | Grouping |
| --- | --- | --- | --- |
| SQL | `total` | `usage.input_tokens`, `usage.output_tokens`, `usage.total_tokens`, `usage.cache_read_tokens`, `usage.cache_creation_tokens` | total |
| SQL | `series` | `usage.total_tokens` | time |
| SQL | `agents` | `usage.total_tokens` | agent, limit 100 |
| SQL | `models` | `usage.total_tokens` | model, limit 100 |
| SQL | `impact` | `usage.cost_eur`, `usage.co2e_grams`, `usage.energy_kwh` | total |
| SQL | `skills` | `skills.user_loads`, `skills.agent_loads`, `skills.total_loads` | skill, limit 100 |

SQL returns `results.total/series/agents/models/impact/skills/skills_total`.
A row's `values` contains exact integer strings. Estimated decimals are instead in
`estimates`, for example `"usage.cost_eur":{"value":null,"coverage":"unavailable","fallback":true}`.
`coverage` is `complete`, `partial` or `unavailable`; `value:null` is not zero.
Empty SQL consumption yields a calculated zero. Partial sums include only fully
covered reports for that measure; they are not estimates of the uncovered portion.

Estimates use every journal report before ranking truncation, with PostgreSQL numeric
arithmetic. CO2e and energy follow EcoLogits: output tokens and generation time,
never input tokens, with each source's declared hosting. The
[footprint reference](A14-footprint.md) gives the formula, constants, fallbacks and
their maintenance. For cost, input includes cache reads and creation: cost
subtracts the clamped cache-read subset before charging its separate rate, and never
adds creation again. USD cost is converted with the catalog's static `usd_per_eur:1.12`,
copied from Swift's display convention, not a market quote. Currently all cost
coefficients are unpopulated, so nonempty usage has no cost estimate. No pricing or
measurement claims follow from these estimates.

Native activity uses [history.rs](../../apps/control-plane/src/analytics/history.rs)
and its bounded [SQL aggregation](../../apps/control-plane/src/analytics/history.sql)
in the same authorized snapshot. Runtime supplies SELECT-only views over
conversation-owned activity and anonymous collective daily counts. Full UTC days
survive conversation/child-space purge; organization purge removes the daily data.
Partial days and hourly series remain exact when their facts survive. Missing
contributions produce `availability:unavailable_after_purge`, not rounded windows
or zero. Explicit tool/skill recording failure produces
`availability:unavailable_incomplete_activity`; collection completeness remains
unknown because crashes before any terminal commit cannot be detected this way.
External pods without native recording are not covered. Absent runtime views return
`availability:unavailable_source` without invalidating CP-owned results in the batch.

Personal measures and collective identity/depth/frequency measures declare
`availability:retained_conversations`. They exclude pending conversation/space
deletion. Distincts and medians are aggregated in SQL without returning identities.
Collective dimensions reveal only agents/skills sourced in the authorized perimeter
or built-in skills. Private/out-of-scope contributions remain in anonymous totals.
Successful skill loads support a total and a bounded named ranking; tools support
all four outcomes and capability rankings excluding human approval waits.

### Frontend consumption wiring and verification boundary

[TeamUsagePage](../../apps/frontend/src/rework/components/pages/TeamUsagePage/TeamUsagePage.tsx)
uses `useWorkingOrganization()` and its server-owned `memberships.currentData`.
The route UUID must match a team/project in the working organization, with a direct
Owner or Analyst role. Missing, loading, failed or mismatched context skips the
collective batch. Organization ownership and technical administration do not imply
child-space ReadUsage. Backend admission, consent and authorization remain final.
The sidebar and usage page share the direct-membership prefilter
[`canReadSpaceUsage`](../../apps/frontend/src/rework/core/utils/spaceUsage.ts).
The [space navigation](../../apps/frontend/src/rework/components/shared/layouts/Sidebar/TeamContentNavbar/TeamContentNavbar.tsx)
keeps Consumption in the existing settings navigation, reached through the header
gear, with no entry in the main content menu. The gear opens the menu's first entry:
for an Analyst without Manage, the read-only roster; Consumption stays in the same
menu, with no management links;
the personal shortcut remains separate. The
[navigation tests](../../apps/frontend/src/rework/components/shared/layouts/Sidebar/TeamContentNavbar/TeamContentNavbar.test.tsx)
cover these entry points and their context/error/revocation gates.
The existing provider refreshes authority through its bounded membership refresh
and window-focus handling; this screen adds no polling.

The collective subscription is independent of Swift bootstrap and uses one
`useQueryAnalyticsQuery` batch for total, time, agents, models and impact. It is
separate from the self batch, which also includes personal skills. `sessionQueryArgs` binds the RTK
cache to identity; the scope and explicit period form the rest of the key.
`currentData`, current membership gating and error/fetching states prevent previous
results being presented after a context change or revocation. Explicit refresh
refetches collective consumption even for an unchanged fixed period.
[ConsumptionUsage](../../apps/frontend/src/rework/components/pages/TeamUsagePage/ConsumptionUsage.tsx)
shares precision, graphs and Rust estimates with
[PersonalUsage](../../apps/frontend/src/rework/components/pages/TeamUsagePage/PersonalUsage.tsx).
Totals retain `BigInt`; an unsafe chart counter becomes an exact table. Rankings
show truncation and estimates retain coverage/fallback markers. No browser estimate
is recomputed from total tokens.

Scope, calendar rules and metric definitions are available through contextual
information buttons using the shared central help dialog. Loading errors,
unavailable results and truncated rankings remain visible alongside the data.

The collective team page uses the common POST for consumption and observations;
it no longer uses the legacy resource-count hooks. The
[component contract](../../apps/control-plane/README.md#team-and-personal-activity-implementation-reception-pending)
records the unreceived inventory, frequency, calendar and tool-attempt extensions,
including absent publication data and retention limits. Personal and administration
surfaces retain their own existing scope. This source wiring is not an assertion
of browser or deployment reception.

The [usage integration fixtures](../../apps/control-plane/tests/support/usage.rs)
cover isolation, collective rights, purge, HITL, numeric precision, refusal limits,
source failures and concurrent snapshots. Planner tests cover compatible read reuse.
Native activity regressions in the same SQL test module cover retained facts,
anonymous totals, private dimensions and purge boundaries. The
[collective UI tests](../../apps/frontend/src/rework/components/pages/TeamUsagePage/collectiveUsage.test.tsx)
exercise the actual generated client, working-organization provider and RTK cache
against a simulated HTTP boundary, including role, scope, revocation, late-response
and explicit-refresh cases. The
[shared rendering tests](../../apps/frontend/src/rework/components/pages/TeamUsagePage/personalUsage.test.tsx)
cover exact counters, chart overflow, missing values, errors and estimate coverage.
This consumption wiring is implemented; its new tests, code quality and browser
reception are to be executed by Dimi, not attested by source presence.

The home activity wiring also uses this service: the
[personal activity contract](../../apps/control-plane/README.md#team-and-personal-activity-implementation-reception-pending)
defines retained SQL creations separately from observed completed turns and exact
distinct agents. `HomePage::ActivityTab` shares generated-client requests for counters
and rankings; the native SQL reader aggregates terminal executions.
Current memberships are applied server-side before space ranking limits. This source
wiring uses native execution placement and does not establish
browser or deployment reception; the existing consumption/impact wiring is preserved.
