# A15. Configuration and data classes

Every Control Plane table belongs to exactly one class. The class is the first word
of the table's SQL comment in the [schema migrations](../../apps/control-plane/migrations/),
its single source; the catalogue below is generated from it. The class says how a
table's rows are treated when an organization's configuration is separated from its
data. [Resources and ownership](06-resources.md) explains who owns each resource;
[storage responsibilities](A2-manager-contracts.md) groups the same tables by owner.

## A15.1. Classes

| Class | Meaning | Configuration export |
| --- | --- | --- |
| `configuration` | How an organization works, authored by its people | Exported |
| `platform` | Deployment- or platform-wide, discovered | Referred to by name |
| `data` | Known or produced: originals and what is derived from them | Data export; referenced through anchors |
| `state` | Operational, rebuilt or transient | Never |
| `personal` | One person's identity, consent or preferences | Never |
| `secret` | Credentials | Never |

A credential lives only in a `secret` table. A copy elsewhere is refused where SQL can
see it: the persisted admission of a vector reindex cannot hold an encrypted credential,
and each worker claim reads the current one.

## A15.2. Column rules

A table holds the columns of one class. Three rules decide where a column belongs:

- **R1.** A row's own lifecycle stays with the row: its status, retirement marker,
  purge of its own object and single-use fence.
- **R2.** An observation of an external system, or a cache derived from another table,
  is `state` and lives in its own table. A source's discovery observation, an MCP
  connection's last test, a collection schedule and the storage inventory sweep are
  examples.
- **R3.** `platform` includes discovery and reachability.

## A15.3. Named exceptions

- `document.retrieval_*` stays in `document`: search inclusion is the document's own
  lifecycle (R1).
- `model_source` is `platform`, including the managed rows that hold an organization's
  own catalogue. The organization refers to them through `organization_model_catalog`,
  which is `configuration`; only the source's observation leaves the table
  ([model governance](A13-models.md)).
- The embedding model is configuration. `organization_model_policy.embedding_locked_at`
  and `corpus_generation` stay with the policy as its lifecycle (R1); a configuration
  import must reset them.
- `capability_offer` and `capability_source` are `platform` projections rebuilt by their
  owner: the pod catalogue refresh, or an application, MCP connection or knowledge-base
  service in the transaction that changes it. `kb_definition` is likewise published by
  its `kb_service`. An application's presentation is authored
  in `application.metadata`.
- The Wiki is `data`, including its `__rules__` page.
- `session_fork_file` is `data`: an exact copied identity or terminal unavailability
  belongs to the target conversation, survives source removal and is independent of
  `session_fork_delivery` observations. Its pending upload reference follows R1.
- Private editor manifests in runtime history and their conversation-owned objects
  are conversation data. They retain the selected reply's Word/PowerPoint editing
  inputs, not diagnostics or configuration authority; conversation erasure removes
  them through the existing SQL ownership and object write fence.
- Native runtime activity is conversation data: typed receipts contain no prompt,
  tool arguments, response content or raw errors, and cascade with the conversation.
  Its separate collective daily counters have an organization lifecycle. They
  retain no user, conversation or execution identifiers or private resource
  dimensions; source placement still restricts named collective dimensions at
  read time. Counts over small groups are not a guarantee against reidentification.

## A15.4. Anchors and references

An anchor is a reference from configuration to data. SQL declares it with a column
comment starting with `anchor:`, and the catalogue check refuses a foreign key from a
`configuration` table to a `data` table without one. A reference from configuration
to `state` is allowed and listed: it names a retirement or a generation, not content.

Some references to data are invisible to foreign keys. In `agent_instance.tuning`,
capability configuration (`capability_config.<id>.config`) references `folder` rows
through `library_tag_ids` for document access or `chat_options.bound_library_ids` for
an MCP capability, and `document` rows through document access's `document_uids`.
The column comment declares these JSON anchors. A business-process framework's
workspace definition is configuration, but it
is stored under `x-fred-workspace` in the frontmatter of a Wiki procedure, so in a
`data` table; where it should live is still open. Its sources are documents, Drive
documents or published Wiki file copies, which the definition references by identity
and exact version ([business processes](../../apps/control-plane/README.md#what-is-implemented)).

`make -C docs/architecture er` writes the catalogue from the migrated schema to
[`control-plane.classes.json`](generated/control-plane.classes.json); `check-er`
refuses a table without a class, an unknown class or an undeclared anchor, and a stale
catalogue.

<!-- generated: classes docs/architecture/generated/control-plane.classes.json -->
| Class | Tables |
| --- | --- |
| `configuration` (32) | `agent_instance`, `agent_template_policy`, `application`, `application_service`, `conversation_trace_settings`, `kb_instance`, `kb_service`, `mcp_connection`, `organization_capability`, `organization_home_agent`, `organization_home_settings`, `organization_model_catalog`, `organization_model_metadata`, `organization_model_permission`, `organization_model_policy`, `organization_model_scope`, `organization_model_source`, `organization_powerpoint_settings`, `organization_prompt_settings`, `process_definition`, `process_version`, `project_team_agent`, `prompt`, `prompt_category`, `skill`, `space`, `space_capability_permission`, `space_capability_policy`, `space_context`, `space_model_policy`, `space_model_setting`, `space_role_grant` |
| `platform` (11) | `capability_offer`, `capability_source`, `document_storage`, `kb_definition`, `model_offer`, `model_source`, `platform_bootstrap`, `platform_role_grant`, `platform_ui_settings`, `runtime_catalog`, `runtime_template_capability` |
| `data` (25) | `agent_memory_note`, `agent_memory_proposal`, `artifact`, `avatar`, `business_process_workspace`, `business_process_workspace_decision`, `conversation_trace`, `conversation_trace_model_origin`, `conversation_trace_segment`, `document`, `document_content`, `embedded_agent_conversation`, `folder`, `generation`, `model_usage`, `powerpoint_file`, `process_conversation`, `process_event`, `process_instance`, `prompt_usage`, `session_fork_file`, `session_metadata`, `wiki_page`, `wiki_page_index`, `wiki_revision` |
| `state` (22) | `agent_action`, `capability_preparation`, `conversation_trace_object`, `deletion`, `document_move`, `document_processing`, `document_storage_inventory`, `document_upload`, `kb_run`, `kb_schedule`, `kb_source_document`, `marketplace_entry`, `marketplace_installation`, `marketplace_proposal`, `marketplace_proposal_original`, `mcp_connection_observation`, `model_source_observation`, `organization_model_initialization`, `organization_vector_reindex`, `session_fork_delivery`, `storage_budget`, `vector_corpus_retirement` |
| `personal` (7) | `conversation_trace_consent`, `prompt_favorite`, `prompt_use_receipt`, `terms_acceptance`, `user_context`, `user_identity`, `users_preferences` |
| `secret` (5) | `mcp_oauth_callback`, `mcp_oauth_grant`, `mcp_oauth_workforce_session`, `organization_model_credential`, `team_join_link` |

| Anchor | Data | Declared as |
| --- | --- | --- |
| `agent_instance.tuning` | JSON, no foreign key | capability configuration in tuning references folder rows through library_tag_ids or chat_options.bound_library_ids, and document rows through document_uids, without foreign keys |
| `kb_instance(folder_id, space_id)` | `folder` | the managed mirror's dedicated root folder (data) |
| `organization_powerpoint_settings.file_id` | `powerpoint_file` | the organization's PowerPoint template original (data) |

| Configuration key | State |
| --- | --- |
| `organization_model_policy(organization_id, corpus_generation)` | `organization_vector_reindex` |
| `space.deletion_id` | `deletion` |
<!-- end generated -->

## A15.5. Stores outside the schema

| Store | Class |
| --- | --- |
| Keycloak | `personal`; passwords are `secret` |
| Pod checkpoints, OpenSearch, S3 objects | `data` |
| Temporal | `state` |
