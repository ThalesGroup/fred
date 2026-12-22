# Control Plane Product Contract — Phase 3a

> ✅ **`prepare-execution` issues no `ExecutionGrant` (RUNTIME-07 rev. 2, 2026-06-28 — RFC
> decision D5).** The control-plane is the **catalogue + display-filtering + resolution**
> authority: `prepare-execution` returns the runtime URLs and the session's resolved context,
> never an authorization token. Authorization happens at the agent pod (Keycloak JWT +
> pod-side OpenFGA on `runtime_context.team_id`). Any `ExecutionGrant` / grant-issuance /
> `.well-known/grant-jwks` mention left below is a historical record, marked as such. See
> [`RUNTIME-EXECUTION-CONTRACT.md`](./RUNTIME-EXECUTION-CONTRACT.md) §2.2 and §8.11.

> ✅ **Service-agent team gate — 2026-07-01 (EVAL-03 / RFC EVAL-AUTH, Solution A).** The
> shared team check `_validate_team_and_check_permission` recognizes a **service
> identity** (`service_agent` role — the evaluation worker — without the delegation
> caller role) for **read-only** team access
> (`can_read`), **scoped to the request `team_id`**, without any OpenFGA tuple. A **write**
> permission (e.g. `can_update_agents`) is NOT bypassed: it falls through to the normal
> ReBAC check and is therefore denied (the worker holds no team relation). Regular users
> are unchanged. This covers the `prepare-execution` path the async worker calls.
> A caller holding the delegation caller role is never recognized here, whatever
> the delegation switches; where the control plane accepts delegated calls, team
> permissions are decided on the person a grant names — see the 2026-09-19 section
> below.

This document is the authoritative design reference for the first
control-plane product migration slice.

Its purpose is to make Phase 3 codable without improvisation:

- keep `fred-runtime` focused on execution
- move only product/session/admin concerns to `control-plane-backend`
- freeze the smallest typed contracts the frontend needs next
- avoid copying `agentic-backend` DTOs or behavior into a new place

**Read this before touching:**

- `docs/platform/PLATFORM_RUNTIME_MAP.md`
- `docs/design/RUNTIME-EXECUTION-CONTRACT.md`
- `BACKLOG.md`
- `apps/control-plane-backend/control_plane_backend/main.py`
- `apps/frontend/src/common/config.tsx`
- `apps/frontend/src/rework/components/pages/TeamAgentsPage/TeamAgentsPage.tsx`
- `apps/frontend/src/rework/components/shared/organisms/ChatList/ChatList.tsx`

---

## 1. Goal

Define the minimum typed product surface that `control-plane-backend` must own
before the frontend can leave `agentic-backend`.

Phase 3a is a contract-and-boundary slice, not a full migration.

It exists to freeze:

- what belongs in control-plane
- what must stay in runtime
- which typed frontend-facing models should exist first
- which pieces are still intentionally deferred

---

## 2. Boundary Freeze

### 2.1 `control-plane-backend` owns

- frontend bootstrap/configuration
- user permission summary
- agent template discovery
- managed agent instance metadata
- team-scoped managed agent instance CRUD
- team-scoped prompt library CRUD
- session metadata list/create/delete
- session preferences
- feedback metadata
- MCP server administration
- attachment metadata only

### 2.2 `fred-runtime` still owns

- execution itself
- SSE streaming
- HITL pause/resume
- checkpoints
- runtime history messages
- runtime event contracts
- `RuntimeExecuteRequest`
- pod-side execution authorization (Keycloak JWT + OpenFGA on `runtime_context.team_id`)

### 2.3 `control-plane-backend` must not own

- `POST /agents/execute`
- `POST /agents/execute/stream`
- runtime history payloads returned from `/agents/sessions/{session_id}/messages`
- custom pod discovery or routing logic
- topology-aware runtime failover behavior

### 2.4 `agentic-backend` must not regain

- new frontend product/admin/session APIs
- new execution convergence behavior
- new schema-generation responsibility for migrated paths

---

## 3. Phase 3a Contract Freeze

Phase 3a now has an implemented read-only surface. The models below are the
frozen public shape unless a concrete frontend blocker proves them insufficient.

### 3.1 Frontend bootstrap

Phase 3a uses one control-plane-owned bootstrap payload:

- `FrontendBootstrap`
  - `current_user`
  - `active_team`
  - `available_teams`
    - `Team.my_relations` — **added 2026-08-08 (#2298).** Each `available_teams`
      entry now carries the caller's own folded role relations
      (`team_admin`/`team_editor`/`team_analyst`/`team_member`), the same
      unambiguous field `active_team`/`TeamWithPermissions` already exposed.
      Moved onto the base `Team` model (it is caller-specific, exactly like the
      pre-existing `Team.is_member`) so the Home team list can render per-team
      role labels without a per-team refetch. Costs **no extra ReBAC read**: the
      value is sliced from the `roles_by_user` fold `_bulk_team_membership`
      already computes per team (it was previously discarded). Empty list for
      the personal/system space and for any team the caller is not a member of.
  - `gcu_version`
    - optional Terms of Use / CGU gating switch exposed by deployment config
  - `team_admin_charter_enabled`
    - whether `app.team_admin_charter_version` is configured; see §54
  - `kpi_analytics_available`
    - true only when a KPI event store (OpenSearch or PostgreSQL, see §77)
      backs the `/kpi` read routes; without it, the frontend hides KPI
      analytics surfaces
  - `feature_flags`
  - `permissions`
  - `upload_warning`
    - optional deployer-configured upload notice (severity + locale→message
      map) shown on upload surfaces — see Contract Note §23 (MIGR-01.01)

`FrontendBootstrap` must not carry deployment branding labels. Static branding
and frontend display strings (`siteDisplayName`, `siteTitle`, `siteSubtitle`,
agent nicknames, logos, favicons, banners, support links) are owned by the
frontend static configuration surface, `config.json` `properties`, so a
deployment has one branding source of truth. The former control-plane
`ui_settings` bootstrap block was removed; do not reintroduce a parallel
branding channel in control-plane.

Permissions are exposed via:

- `PermissionSummary`
  - `platform_roles: PlatformRoleRelation[]` — the only field, OpenFGA-derived
    (the organization role relations) and union-resolved, so a `platform_admin`
    carries every role. See Contract Note §51: it replaced the
    `is_platform_admin` / `is_platform_observer` booleans when the admin tier
    split into five delegated roles. Contract Note §14 records the earlier
    removal of the Keycloak-derived `items` list and six unwired `can_*`
    booleans.
  - no raw RBAC/REBAC graph internals

Org-level gating stops at this one list. Team-scoped gating (agents,
resources, member administration, evaluation, …) does not belong on
`PermissionSummary` at all — it is exposed per team on
`TeamWithPermissions.permissions` (`list[TeamPermission]`), already returned
by every team-fetching endpoint. Permission booleans/lists must reflect the
product actor model defined in `docs/swift/platform/REBAC.md §Product
authorization model`. In particular: `team_admin` and `team_editor` are
orthogonal — a flag true for one must not imply it is also true for the
other.

Keep this contract small and frontend-oriented. If it becomes insufficient,
extend `FrontendBootstrap`; do not add parallel bootstrap DTOs.

Terms-gating behavior and current deployment limitations are documented in
[`docs/platform/TERMS_OF_USE.md`](../platform/TERMS_OF_USE.md).

#### 3.1.1 Public pre-auth config (FRONT-08)

`FrontendBootstrap` is authenticated and answers post-login product questions. It
**cannot** carry the "is user security enabled?" decision: the frontend must make
that decision _before_ it can authenticate (chicken-and-egg). That single pre-auth
value is served by a separate **public (unauthenticated)** surface:

- `GET /control-plane/v1/frontend/config` → `FrontendConfig`
  - `user_auth` → `FrontendUserAuthConfig`
    - `enabled`
    - `realm_url` — emitted only when `enabled`
    - `client_id` — emitted only when `enabled`
    - `provider`, `scope`, `user_directory`, `uid_claim`, `roles_claim` — added 2026-09-30 for the common browser OIDC flow; public provider and identity mapping only, with Keycloak defaults when authentication is disabled.
  - `gcu_version` — **added 2026-06-22 (FRONT-10)** — active Terms-of-Use / CGU
    version the deployment requires, or omitted/`null` when gating is off. This
    is the **authoritative** source the frontend GCU guard reads.
  - `ui_themes` → `FrontendUiThemes` — **added 2026-10-02 (#2933)** — platform
    default UI theme and hidden theme ids, omitted until an admin saves them
    (§57). Pre-auth for the same reason as `gcu_version`: the frontend resolves
    the theme before its first paint.

The handler derives `user_auth` directly from `fred_core` `SecurityConfiguration.user`
(`security.user`), the same config that drives backend JWT validation — so the backend
is the single source of truth and the frontend `config.json` no longer pins it. This
restores the production (`main`) pattern (`…/config/frontend_settings`). The surface is
intentionally minimal: **only** the public values the frontend needs before login —
the OIDC client values and the CGU gating switch. It must not grow into a second
bootstrap payload — no secrets (client secret, M2M, ReBAC internals), no
team/session/product state. Those stay on the authenticated `FrontendBootstrap`.

**Why `gcu_version` lives here and not (only) on the bootstrap.** The CGU version
is a pre-auth value for the same reason `user_auth` is: the GCU guard must decide
whether to show the acceptance page _before_ the user has accepted, but
`/frontend/bootstrap` is `get_current_user`-gated and **403s with
`user_not_accept_gcu` until acceptance** — it cannot deliver the version needed to
render its own acceptance page (chicken-and-egg, FRONT-10). `build_frontend_config`
reports the **effective** value (mirroring the `get_current_user` predicate): `null`
whenever `security.user.enabled` is false or `app.gcu_version` is unset, so no-CGU
and standalone/dev deployments are never routed to the acceptance screen.
`FrontendBootstrap.gcu_version` is kept as a post-auth informational mirror (control-plane
CLI display) and must **not** be used to gate the UI. See
`docs/swift/platform/TERMS_OF_USE.md`.

#### 3.1.2 Root platform-admin bootstrap (AUTHZ-07, added 2026-07-13, revised 2026-07-15)

- `POST /control-plane/v1/bootstrap/platform-admin` → `BootstrapPlatformAdminResponse`
  - Request: `{ token: str }`, `min_length=16` (422 below the floor) — no
    `identifier` field. The grant always targets the calling JWT's own
    `sub`; this endpoint cannot promote a third party under any input.
  - Response: `{ user_id: str, username: str }` — the caller's own identity,
    now `platform_admin`.

**Requires authentication** (`get_current_user` — a valid Keycloak JWT) **and**
the deploy-time secret. Neither alone is sufficient: the JWT proves a real
identity in this realm, the secret proves legitimate deploy-time access. This
does not reopen the bootstrap chicken-and-egg — Keycloak authentication
depends on nothing Fred/OpenFGA owns, only _authorization_ did, and there is
none here. The secret is never generated or logged by Fred, in any
environment: it is supplied externally, via `bootstrap_token_env_var` (an
environment variable sourced from a Kubernetes Secret — the deployment's
existing secrets pipeline, RFC-0001 §6) or `bootstrap_token_file` (local dev
only, created explicitly with `make bootstrap-token`).

Permanently refuses (409) once root bootstrap has ever completed — a durably
persisted marker (`PlatformBootstrapStore`), **not** a live count of
`platform_admin` relations. Removing every `platform_admin` later must not
silently reopen this endpoint; that is a separate, deliberate break-glass
recovery procedure, not a side effect of bootstrap. Refuses (503) if ReBAC is
disabled in this deployment — checked before the durable marker is written,
since granting would otherwise be a silent no-op that still burns the
one-time completion. Also refuses (503) if authentication (Keycloak/OIDC) is
disabled in this deployment — checked even before the ReBAC guard, since a
mocked identity would make the JWT proof meaningless (same shape as
Kubernetes' cluster-admin bootstrap, ArgoCD's `argocd-initial-admin-secret`,
Rancher's bootstrap password, and Keycloak's own `KC_BOOTSTRAP_ADMIN_*`
variables) — replaces the config-seeded
`platform_admin_subjects`/`platform_observer_subjects` path entirely (removed
from `security.rebac` config, AUTHZ-07 Step 6). No path grants a platform
role from deployment config anymore; the only other path is the declarative
platform import (§27).
Endpoint authorization matrix entry:
`docs/swift/platform/authz-endpoint-matrix.yaml` (`external_or_public`).

**`FrontendConfig` gating fields (revised 2026-07-15).** `GET /frontend/config`
(§3.1.1) carries two distinct root-bootstrap booleans — do not conflate them:

- `root_bootstrap_completed` — the truthful **durable historical marker**.
  True once `POST /bootstrap/platform-admin` has ever succeeded, permanently,
  per §3.1.2 above (`PlatformBootstrapStore`). Never reinterpreted based on
  live `security.user`/ReBAC state.
- `root_bootstrap_required` — the **authoritative frontend gating decision**
  for `BootstrapGuard`. Computed by `build_frontend_config()` as
  `security.user.enabled AND security.rebac.enabled AND NOT
root_bootstrap_completed`.

These necessarily diverge on deployments where user authentication or ReBAC is
disabled: `root_bootstrap_completed` stays `false` on a fresh database (no one
has ever bootstrapped it), but `POST /bootstrap/platform-admin` deliberately
refuses with 503 there (auth-disabled and ReBAC-disabled guards above), so the
bootstrap form can never succeed. Before this revision, `BootstrapGuard` gated
directly on `NOT root_bootstrap_completed` and was permanently trapped on that
unusable form on such deployments (the default insecure/dev configuration
included). `root_bootstrap_required` is the fix: the frontend must gate on it
exclusively and must not re-derive the auth/ReBAC predicate itself.

### 3.2 Managed agent discovery

Two distinct concepts:

**`AgentTemplateSummary`** — what can be instantiated (read-only, derived from runtime pod catalog):

- `template_id` — composite `"{source_runtime_id}:{source_agent_id}"`
- `source_runtime_id`, `source_agent_id`
- `display_name`, `description`, `category`
- `tags`, `capabilities`, `team_instantiable`, `status`
- `default_tuning_fields: list[ManagedAgentFieldSpec]` — field descriptors the frontend renders dynamically at enrollment
- `default_capability_ids: list[str]` — **added 2026-08-28 (#2458).** The
  capability ids the template activates by default, verbatim from the pod's
  `definition.default_mcp_servers`. Deliberately NOT filtered by the team's
  `can_use`, unlike `available_capabilities` beside it — see §45.
- `mcp_servers: list[ManagedMcpServerRef]` — MCP tool references advertised by the template; `display_name` enriched from the pod's MCP catalog; `config_fields` for per-instance tool configuration declared by the tool catalog

The control plane is a **pure proxy** for these values — it does not interpret them. The runtime pod is the author; the control plane aggregates and forwards.

**`ManagedAgentInstanceSummary`** — a team-scoped enrolled instance (DB-backed):

- `agent_instance_id` — primary identifier
- `team_id`, `template_id`
- `display_name`, `description`, `status`. `display_name` is unique within the
  team or personal space, ignoring case and surrounding spaces, and stored
  trimmed (§60).
- `role: str` — **added 2026-07-23 (#2076).** Short one-line summary of what
  the agent does, distinct from the longer `description`; shown on the agent
  card. Independently settable via `CreateAgentInstanceRequest.role` /
  `UpdateAgentInstanceRequest.role` (both optional); server-defaults to
  `display_name` when omitted at creation, and is left unchanged on update
  when omitted.
- `usage_statement: str` — **added 2026-07-24 (#2105).** User-authored
  statement of the agent's intended use (purpose, target/impacted users,
  data handled, outputs, error impact), captured by the agent form's
  Engagement tab and used to screen for platform/organization risk. Stored
  inside the `ManagedAgentTuning` JSON blob (`tuning_json` column) like
  `role`/`description` — no dedicated DB column, no migration.
  Hard-required (`min_length=1`) on `CreateAgentInstanceRequest`. Optional
  on `UpdateAgentInstanceRequest` (omit = leave unchanged, same convention
  as `role`) so partial updates that don't touch content — e.g. the
  enable/disable toggle, which PATCHes only `status` — are unaffected.
  Requiredness for pre-#2105 agents (whose stored value defaults to `""`)
  is enforced by the agent edit form blocking Save when empty, the same
  pattern already used for `display_name`, not by the API contract itself.
- ~~`effective_chat_options: EffectiveChatOptions`~~ — **REMOVED 2026-07-11 (CAPAB-01 #1976).** `EffectiveChatOptions` is retired; chat controls are a session-prep projection shipped on `ExecutionPreparation.chat_controls`, not a listing-surface field. The composer fetches them via an eager prepare-execution at chat open.
- `created_at`, `updated_at`, `created_by`
- `tuning_field_values: dict[str, TuningValue]` — frozen snapshot of user-set
  agent tuning values at enrollment; keys constrained to
  `ManagedAgentFieldSpec.key`
- `mcp_config_values: dict[str, dict[str, TuningValue]]` — per-server MCP
  configuration keyed by server id then config-field key
- `selected_mcp_server_ids: list[str] | null`
  - `null` = inherit template default selection (all declared servers active)
  - `[]` = activate no MCP servers
  - non-empty list = activate exactly that subset

Do not expose runtime pod URLs or Kubernetes topology to the frontend.

**`ManagedAgentFieldSpec`** — field descriptor (shared between tuning fields and MCP `config_fields`):

- `key`, `type`, `title`, `description`, `required`, `default`, `enum`, `min`, `max`, `pattern`, `item_type`
- `ui: ManagedAgentUiHints` — `hide`, `group`, `multiline`, `textarea`, `max_lines`, `placeholder`, `markdown`

#### Managed tuning taxonomy

`ManagedAgentFieldSpec.key` values are not one undifferentiated bag.

For the first `swift` release, treat them as three distinct families:

- `prompts.*`
  - author-defined instructions
  - `prompts.system` is the broad per-instance system prompt override
  - `prompts.<step_or_operation>` is a narrower phase-specific prompt
- `settings.*`
  - typed business or runtime behavior knobs
  - thresholds, limits, booleans, delays, verbosity flags
- `chat_options.*`
  - frontend-only chat configuration hints
  - whether the UI exposes attachments, library pickers, document pickers, and similar affordances

This split is intentional:

- the control plane remains a pure proxy for field descriptors and stored values
- the frontend may render all three families
- the runtime should only interpret the families that belong to execution
- on create/update, control-plane validates known values against the declared
  field contract (type, enum, min/max, pattern) before persisting them
- when the frontend imports a saved prompt, the prompt text is copied into the
  matching `prompts.*` key; managed agent instances do not store a `prompt_id`
  or any other live prompt-library reference
- MCP `config_fields` are **not** stored in `tuning_field_values`; they live in
  dedicated `mcp_config_values` keyed by server id

Do not model platform-owned selectors as generic tuning fields. In particular:

- MCP server selection belongs in typed managed-agent contract fields such as
  `selected_mcp_server_ids`
- model selection belongs in typed managed-agent contract fields such as
  `model_profile_id` and the model-routing policy surface

**`ManagedMcpServerRef`** — MCP tool reference in a template:

- `id` — logical server id
- `display_name` — human label (enriched from runtime MCP catalog at proxy time)
- `require_tools: list[str]` — tool names the agent requires
- `config_fields: list[ManagedAgentFieldSpec]` — configurable parameters owned by the MCP tool and persisted via `mcp_config_values`

#### Skill catalog for a managed instance

`GET /control-plane/v1/teams/{team_id}/agent-instances/{agent_instance_id}/skills`
requires `CAN_USE_TEAM_AGENTS`, verifies the instance belongs to that team and
is enabled, and proxies only its enabled `source_runtime_id`. It forwards the
verified bearer identity to that runtime's authenticated metadata route; it never
merges other pod catalogs. `SkillCatalog` contains only support, revision and
name/description and optional advisory `argument_hint` metadata (defined by the
runtime contract). A 404 from an older runtime means unsupported during
rolling upgrades; an unavailable source and invalid upstream metadata fail safely.
The composer fetches the actual selected instance and ignores stale data from
previous selections. Runtime selection and load attribution are defined in the
runtime execution contract.

`GET /control-plane/v1/teams/{team_id}/agent-instances/{agent_instance_id}/skills/{skill_name}`
provides a separate `SkillDetail` preview with the same `CAN_USE_TEAM_AGENTS`, team,
instance availability and configured-source checks. It forwards verified identity,
validates the typed response and selected skill name, and never falls back to another
runtime. Runtime 404 remains an unavailable preview; malformed responses return 502.
Only opening the inline skill label requests content. Preview leaves the composer
and execution state intact and reads the current runtime snapshot. Technical
version details are not exposed in the user preview.

Successful `read_skill_file` trace activation previews the exact stored tool
result in the same resizable right-hand panel (2026-10-07), replacing its current
skill/file view. It performs no new read and leaves the draft intact; activating
the same reference again closes it. Pending/failed reads retain ordinary trace
details. Markdown is sanitized; other accepted text references are escaped.
Successful native Deep `read_file` references under `/skills/<name>/` use the
same panel. They are labeled as excerpts and render the exact returned window,
including native pagination/line information, as escaped text.

`GET /control-plane/v1/kpi/presets/skill_usage` reports successful procedure loads
by skill and user/model origin on the existing date range. It shares KPI scope:
`can_read_members` for an explicit team, `can_observe_platform` for the platform.
The typed response contains `rows` (`skill_name`, `user_count`, `model_count`,
`total`), `since`, `until` and `truncated`. It returns at most 100 skills ranked
by total descending/name ascending. Platform, team and personal dashboards reuse a dedicated subsection, sortable table and
five-minute query cache. Each space shows only its matching skill subsection;
team display retains existing elevated-role gating and does not query personal
skill usage.
`GET /control-plane/v1/kpi/presets/user_skill_usage` (2026-10-07) returns the same
shape for the authenticated user's own conversations across teams. Like existing
personal presets it requires authentication, filters `dims.user_id` server-side,
and rejects team parameters; user/model columns describe invocation origin,
not which user's conversations are included. Members can view personal usage
without elevated team permissions.
Collection starts with instrumentation deployment, with no historical backfill.

### 3.3 Runtime binding stays internal

`RuntimeBinding` is not a primary frontend product contract.

It exists so control-plane can resolve:

- one `agent_instance_id`
- one runtime-facing agent reference
- one runtime identity/binding payload

Use it for runtime resolution and backend validation only.

**Field value forwarding:** `ManagedAgentTuning.values` (the user-set field values
dict) is forwarded verbatim as `AgentTuning.values` in the runtime binding
response. `ManagedAgentTuning.mcp_config_values` is forwarded separately as
`AgentTuning.mcp_config_values`.

Execution semantics:

- all known values are forwarded for all agent types so the runtime or frontend
  can read them through the normal typed surfaces
- `prompts.system` is special:
  - ReAct/Deep runtime also mirrors non-blank `prompts.system` onto
    `ReActAgentDefinition.system_prompt_template`
  - blank value means "keep the author-defined default prompt"
  - Platform skill bodies, including Mermaid diagram rules, are **not** part
    of this editable value or the author-defined default. Configured runtime
    catalogs advertise metadata; explicit user or model loading supplies the
    instructions through the ordinary conversation context. Overriding
    `prompts.system` does not alter the runtime catalog or skill-loading tools.
- Graph agents read prompt and setting values through `context.tuning_values`
- tool-owned chat affordances are computed on the pod by
  `capability.chat_controls(config)` and shipped as
  `ExecutionPreparation.chat_controls` (CAPAB-01 #1976; the old
  `mcp_config_values → effective_chat_options` resolution is retired)

This contract is intentionally narrow:

- prompt fields describe instructions
- settings fields describe agent behavior
- chat-time UI affordances are computed capability controls
  (`ExecutionPreparation.chat_controls`, RFC §3.3/§3.7), not a stored option set
- MCP/model selection stays in dedicated typed product/runtime contracts

### 3.4 Managed agent instance writes

Freeze typed write payloads before implementing CRUD:

- `CreateAgentInstanceRequest`
- `UpdateAgentInstanceRequest`
- `DeleteAgentInstanceResponse` only if a non-empty response is needed

These requests should describe product intent, not runtime wiring internals.

### 3.5 Session identity, metadata, and observability

_This section supersedes `SESSION-IDENTITY-CONTRACT.md` (deleted 2026-05-11 — content merged here)._

#### 3.5.1 The one identifier: `session_id`

**`session_id` is the only public identity for a conversation.**

It is a caller-supplied or frontend-generated UUID that uniquely identifies one
multi-turn conversation between a user and an agent.

Rules:

- `session_id` is the primary key used in every public API, every CLI command, every log line, and every metric dimension that refers to a conversation.
- `session_id` must never be called `thread_id`, `conversation_id`, or any other synonym in any public-facing surface (API, CLI, docs, UI).
- `session_id` is generated by the frontend (or CLI) before the first message is sent and remains stable for the lifetime of the conversation.
- For one-shot calls with no `session_id`, the runtime generates a per-request UUID. That UUID is ephemeral and not tracked by any registry. One-shot calls produce checkpoint state that will never be resumed.

**`thread_id` implementation note (internal only):**

Internally, LangGraph requires a key named `thread_id` in its `configurable` dict to address checkpoint state. Fred maps `session_id → thread_id` at the adapter boundary in `react_message_codec.py`:

```python
configurable["thread_id"] = config.session_id
```

This mapping is a **private implementation detail of the LangGraph adapter**. It must never appear in any public API response field, CLI command name, documentation, or log line shown to end users. The LangGraph checkpoint tables store the value under a column named `thread_id` — this is also an implementation detail.

#### 3.5.2 Complete conversation record

A complete conversation record requires the following fields. All must be available for admin queries, retention policies, and audit.

| Field               | Source                            | Stored in                                 | Required        |
| ------------------- | --------------------------------- | ----------------------------------------- | --------------- |
| `session_id`        | Frontend / CLI                    | `session_history` (PK), checkpoint tables | ✅ always       |
| `user_id`           | Keycloak token / `ctx["user_id"]` | `session_history` (PK)                    | ✅ always       |
| `team_id`           | Execution context                 | `session_history`                         | ✅ managed exec |
| `agent_instance_id` | `RuntimeExecuteRequest`           | `session_history`                         | ✅ managed exec |
| `created_at`        | First message timestamp           | derivable from `MIN(rank)` row            | derived         |
| `last_active_at`    | Last message timestamp            | derivable from `MAX(rank)` row            | derived         |
| `exchange_id`       | Per-turn UUID                     | `session_history`                         | ✅ per message  |

For no-security / dev mode: `user_id` defaults to `"unknown"` and `team_id` defaults to `"personal"`. These must still be persisted so queries remain consistent.

#### 3.5.3 Data ownership split

The two types of conversation data have distinct owners and must never be merged.

**Session History (Message Content) — owned by `fred-runtime`**

Stored in the `session_history` table. Contains every message (user, assistant, tool calls, tool results), exchange grouping, timestamps, model metadata, token usage, sources, `team_id`, and `agent_instance_id`.

Accessed via:

- `GET /agents/sessions/{session_id}/messages` — full message list for one session
- `GET /agents/sessions` — session list for one user (or all users for admin)

**Control-plane must not proxy or cache message content.** The frontend reads history directly from the runtime using `SessionDetails.messages_url`, independently of execution preparation.

**Session Metadata — owned by `control-plane-backend`** _(target state — implementation pending Phase 3b/FRONT-04)_

Will contain: session title (user-editable or auto-generated), creation timestamp, last activity timestamp, status (active, archived, deleted), preferences (language, display settings), `agent_instance_id` and `team_id` for sidebar grouping.

Session metadata is created by control-plane at `prepare-execution` time or on first turn. It is never stored in `fred-runtime`.

`session_metadata` also carries an internal-only `source_runtime_id` (captured from the
agent instance at `create_session` time, immutable, never returned by any API model). It
lets `ConversationErasureService` resolve the owning runtime for checkpoint/history erasure
even after the session's `agent_instance_id` row is later deleted — resolving solely through
the live instance row let an agent-instance deletion permanently block erasure of any session
that had used it (issue #2089, §35).

Until control-plane session metadata is implemented, the sidebar omits session listing. The intentional placeholder (no session list in sidebar) is acceptable. Adding a session list before the backend is ready is not.

**Checkpoint State — owned by `fred-runtime` checkpointer**

Stored in LangGraph tables (`checkpoints`, `blobs`, `writes`). Contains serialized graph state enabling HITL resume and multi-turn continuity. Keyed internally by `session_id` (stored in LangGraph's `thread_id` column).

Checkpoint state and message history are independent — deleting one does not delete the other.

#### 3.5.4 Session metadata contract models

Freeze session metadata as a control-plane contract separate from runtime history:

- `SessionListItem`
- `SessionAttachmentSummary`
- `CreateSessionRequest`
- `CreateSessionAttachmentRequest`
- `CreateSessionResponse`
- `DeleteSessionResponse` if needed
- `SessionPreferences`
- `UpdateSessionPreferencesRequest`

`SessionListItem` may include: `session_id`, `team_id`, `title`, `updated_at`, `created_at`, `agent_instance_id`, `agent_display_name`, `context_prompt_ids` (ordered chat-context prompts - see §13).

`SessionAttachmentSummary` is the dedicated persisted attachment projection for the
managed chat drawer. Freeze it as:

- `attachment_id`
- `name`
- `mime`
- `size_bytes`
- `summary_md`
- `document_uid`
- `storage_key`
- `created_at`
- `updated_at`

Session attachment routes live under the existing session surface:

- `GET /teams/{team_id}/sessions/{session_id}/attachments`
- `POST /teams/{team_id}/sessions/{session_id}/attachments`
- `DELETE /teams/{team_id}/sessions/{session_id}/attachments/{attachment_id}`

It must not inline full message history.

The single-session GET returns `SessionDetails`, extending `SessionListItem`
with `agent_deleted` and optional `messages_url`. Team membership and session
ownership are both required; unknown, foreign-team and foreign-owner IDs return
404. List, create and update responses retain `SessionListItem`.

`agent_display_name` is a nullable session snapshot captured at creation and
refreshed to the latest instance name atomically at deletion, without advancing
conversation activity dates. Session details prefer the live name while the agent
exists; list consumers prefer the live catalog name and fall back to this snapshot.
Creation captures routing and name in the insertion transaction using the same
instance lock as deletion; a missing or foreign-team instance returns 404 without
inserting a session. Inactive-conversation previews retain the name too. One
migration backfills names from still-present agents; names deleted before that
migration remain unavailable.

History routing uses the session's captured runtime ID, with the current live
instance as a fallback only for legacy sessions without that snapshot. The URL
uses the configured browser ingress and never exposes an internal runtime
address. No execution preparation or runtime catalog call is needed. Missing
routing leaves history explicitly unavailable; it does not imply agent deletion.

#### 3.5.5 Admin observability requirements

The following capabilities are **mandatory** for any operator or system admin managing a Fred deployment. They must be achievable from the CLI without the frontend.

| Requirement                           | CLI command                | API endpoint                                    |
| ------------------------------------- | -------------------------- | ----------------------------------------------- |
| List all sessions for a user          | `/sessions [user_id]`      | `GET /agents/sessions?user_id=<id>`             |
| List all sessions across all users    | `/sessions --all`          | `GET /agents/sessions` (no filter, admin guard) |
| List all sessions for a team          | _(pending)_                | `GET /agents/sessions?team_id=<id>`             |
| List all sessions for a managed agent | _(pending)_                | `GET /agents/sessions?agent_instance_id=<id>`   |
| Read conversation messages            | `/history <session_id>`    | `GET /agents/sessions/{session_id}/messages`    |
| List checkpoint state                 | `/checkpoints`             | `GET /agents/checkpoints`                       |
| Inspect checkpoints for one session   | `/checkpoint <session_id>` | `GET /agents/checkpoints/{session_id}`          |
| Purge checkpoint state for a session  | _(CLI pending)_            | `DELETE /agents/checkpoints/{session_id}`       |
| Pod storage stats                     | `/stats`                   | `GET /agents/checkpoints/_stats`                |

The CLI must show for `/checkpoints` and `/sessions` listings: `session_id`, `user_id`, `team_id`, `agent_instance_id`, `latest_created_at`, a `◀` marker on the active session, and a `pending` warning when checkpoint writes are uncommitted (indicates a crashed turn).

**What admin must never need to know:** LangGraph's internal `thread_id` column name, checkpoint blob structure or serialization format, physical DB paths, or pod-internal service names.

#### 3.5.6 Retention and purge model

- **Retention policy is owned by control-plane**, not by `fred-runtime`.
- **Purge execution targets runtime APIs**, not direct DB access.
- `session_history` and checkpoint state are purged independently.

Planned purge surfaces:

| Target                           | Planned endpoint                                             |
| -------------------------------- | ------------------------------------------------------------ |
| Checkpoint state for one session | `DELETE /agents/checkpoints/{session_id}` ✅ exists          |
| Message history for one session  | `DELETE /agents/sessions/{session_id}` _(pending)_           |
| All data for one session         | Combined call to both above _(pending)_                      |
| Bulk purge by team / age         | `POST /agents/sessions/purge` with policy filter _(pending)_ |

**`session_purge_queue` — deferred-delete scheduler (CTRLP-12, §35):** The _scheduler_ for governed deferred deletes: the delete button hides the conversation (`session_metadata.deleted_at`) and enqueues a `USER_DELETED` entry due at `now + window`. The queue is only a timer — the retention _mechanism_ is `ConversationErasureService.erase_session` (which fans out over the runtime purge endpoints above plus KPI anonymise, attachments, and metadata). The lifecycle worker (`scheduler/lifecycle_actions.py`) invokes `erase_session` at expiry and marks the queue entry done only on `receipt.ok` — see §35 for the full contract.

**Soft-deleted session read contract (CTRLP-12 A5):** During the deferred-delete window a soft-deleted conversation is hidden from the session _list_ (`list_by_team` filters `deleted_at IS NULL`) but remains directly fetchable by id (`SessionMetadataStore.get` does not filter `deleted_at`) and its attachments remain listable — intentional, to support a bounded post-incident / evaluation read. The row is fully erased only at window expiry. `DELETE /teams/{id}/sessions/{session_id}` returns 404 for a missing or non-owned session.

#### 3.5.7 Session lifecycle

```
Frontend / CLI
  │  1. generate session_id (UUID)
  │  2. call prepare-execution → ExecutionPreparation
  │  3. POST /agents/execute/stream  { session_id, agent_instance_id, ... }
Fred Runtime
  │  4. persist turn to session_history  { session_id, user_id, team_id, agent_instance_id }
  │  5. persist checkpoint state         { thread_id=session_id (internal) }
  │  6. emit TurnPersistedEvent          { session_id }
  │  ... subsequent turns reuse the same session_id ...
Control-plane  (target state)
  │  7. create session metadata record at prepare-execution or first turn
  │     { session_id, user_id, team_id, agent_instance_id, created_at, title }
```

#### 3.5.8 Open tasks — session admin

- [ ] `GET /agents/sessions` admin endpoint (no required `user_id`, filterable by `team_id`, `agent_instance_id`, date range)
- [ ] `DELETE /agents/sessions/{session_id}` to purge message history
- [ ] `POST /agents/sessions/purge` for bulk retention-policy execution
- [ ] Control-plane session metadata CRUD (Phase 3b / Phase FRONT-04)
- [ ] CLI `/sessions --all` and `/sessions --team <team_id>` commands
- [ ] CLI `/checkpoint delete <session_id>` command
- [ ] SQLite → Postgres migration path for existing `session_history` tables

#### 3.5.9 Open tasks — per-turn KPI observability

`exchange_id` is the per-turn identity that bridges session history and the KPI layer. It must appear in every KPI emission for a turn so that tool calls, LLM calls, and the final turn summary can all be correlated back to a single user request.

- [ ] `exchange_id` added to `_kpi_base_dims()` in `ContextAwareTool`
- [ ] `runtime_id` added to all KPI dims
- [ ] `session_id` and `user_id` removed from Prometheus label dimensions (high-cardinality — emit only via structured log/OpenSearch)
- [ ] `agent.turn_completed` KPI event emitted per turn with `session_id`, `exchange_id`, `user_id`, `team_id`, `agent_instance_id`, `total_latency_ms`, `llm_latency_ms`, `tool_count`, `input_tokens`, `output_tokens`, `model_name`, `finish_reason`
- [ ] `agent.llm_call` KPI event emitted per model invocation via `KPIWriter.log_llm()` (currently defined but never called)
- [ ] CLI `/kpi session <session_id>` command renders per-turn KPI table

### Global platform skills

`GET /platform/skills` and `PUT /platform/skills/{name}` require
`organization#can_manage_capabilities`. The global Features > Skills tab and
CLI `/platform-skills` and `/platform-skills <name> on|off` use these contracts.
Inventory aggregates metadata-only packaged entries from configured runtime
sources concurrently with bounded timeouts. It identifies source runtime IDs,
invocation controls, effective enablement, unavailable and unsupported sources,
and persisted disabled names even when no source currently advertises them.
Custom-directory skills are excluded using runtime-provided provenance.

All skills default to enabled. Atomic per-name upserts store operator identity
and time in the control-plane database, shared by replicas; runtime pods never
write local policy. Disabling requires a known packaged name and verified runtime
sources (unsupported returns 409, unavailable returns 503). Re-enabling a stored
disabled name is possible during a complete source outage. Successful changes
use the existing audit mechanism.

Authenticated `GET /platform/skills/policy` returns only disabled names for direct
runtime executions. Managed runtime bindings carry fresh `disabled_platform_skills`
from the same shared store on every turn. When opt-outs exist, managed resolution
requires `X-Fred-Skill-Policy: 1`. New runtimes filter discovery and all new reads
at the next turn/resume. Ongoing turns and already-read context are retained.
See the [rollout note](../ops/migrations/platform-skills-evolution.md) for mixed
version deployment ordering and its raw-template limitation.

### 3.6 Prompt library

Freeze prompt management as a first-class control-plane contract separate from
managed agent instances:

- `PromptSummary` (includes `published: bool`, PROMPT-06)
- `PromptDetail`
- `CreatePromptRequest`
- `UpdatePromptRequest`
- `PromptCategorySummary`
- `CreatePromptCategoryRequest`
- `UpdatePromptCategoryRequest`
- `MarketplacePromptSummary` (PROMPT-06 — `PromptSummary` + `team_id` +
  author `team_name`; preview only, no full text)
- `MarketplacePromptDetail` (PROMPT-06 — `PromptDetail` + `team_name`; full text)
- `MarketplaceImportRequest` / `MarketplaceImportResponse` (PROMPT-06)

Rules:

- prompt ownership is team-scoped
- `skill` is reserved for platform skills; command assignment/copy rules and legacy handling are defined in `PROMPTS.md` §3.2
- the reserved system team `personal` is the personal prompt library; do not
  introduce a parallel user-scoped prompt API
- prompt `text` uses the same template-validation contract as agent
  `prompts.*` tuning values
- importing or saving a prompt from the agent form is a control-plane workflow,
  but the managed agent instance stores only copied `prompts.*` text, never a
  live prompt reference
- prompt categories are team-owned content (`category_id`, PROMPT-09) — there
  is no platform-wide category taxonomy and no platform default-prompt
  catalog; see §32 for the full contract change

The global prompt marketplace shipped 2026-08-10 (PROMPT-06, #2317) as a
**live visibility flag**, not a snapshot (this supersedes the earlier
snapshot-only requirement; see §33 and `PROMPTS.md` §6.1 for the rationale):

- publishing sets `PromptRow.published` on the team's own row — the marketplace
  shows that live record, so edits and the shared `session_count` usage counter
  propagate immediately; publishing never changes team ownership
- nothing persistently references the published row: _use_ is a clipboard copy,
  _import_ is copy-by-value (a fresh row via `promote`, counter reset to 0), so
  no agent instance or team prompt record ever points at a marketplace row
- only real team prompts are publishable; personal-space prompts stay private
- endpoints: `POST .../prompts/{id}/publish` and `.../unpublish`
  (`can_update_resources` on the author team), `GET /marketplace/prompts`
  (any authenticated user), `POST /marketplace/prompts/{id}/use` (open, published
  only), `POST /marketplace/prompts/{id}/import` (per-target
  `can_update_resources`, `_imported-N` naming)

Per-user favorites (2026-10-01):

- table `prompt_favorite (user_id, prompt_id → prompt ON DELETE CASCADE)`;
  personal data, never read on behalf of another user
- `PUT` / `DELETE /teams/{team_id}/prompts/{prompt_id}/favorite`: idempotent,
  `204`, `can_use_team_agents` (reading the prompt is enough), `404` for a
  prompt outside the team
- `PromptSummary.is_favorite` (team listing) and `ContextPromptSummary.is_favorite`
  (chat picker) are computed for the caller; other payloads carry `false`
- removed with the prompt, when the user leaves or is removed from the
  prompt's team (`remove_team_member`), and on account deletion (`DELETE /users/{id}`)

### 3.7 Feedback

Feedback must align with managed execution semantics:

- use `agent_instance_id`, not only legacy `agent_id`
- stay product/audit oriented
- do not depend on runtime transport DTOs

### 3.8 MCP server administration

MCP endpoints belong in control-plane, but this migration should not drag the
entire legacy agent authoring model with them.

Prefer a neutral control-plane contract over direct reuse of
`agentic_backend.core.agents.agent_spec.MCPServerConfiguration` if reuse would
keep a hard dependency on `agentic-backend`.

### 3.9 Attachment metadata and file upload routing

**2026-06-18 — Decision refreshed (AGENT-FILESYSTEM):** Binary upload and agent
file exchange route through `knowledge-flow-backend`, not through the control-plane.

```
POST /knowledge-flow/v1/storage/user/upload   (knowledge-flow-backend, existing endpoint)
  Auth: Keycloak bearer token
  Body: multipart/form-data  { file }
  Response: { download_url, key, file_name, size, … }
```

The control-plane does not proxy or store binary content. Users browse corpus
documents in Resources; conversation attachments use their existing document
path. Knowledge Flow retains technical `/fs` paths for capability configuration
assets and generated PPT outputs under
`/teams/{team}/agents/{agent_instance_id}/...`. The runtime writes PPT outputs
through `workspace_fs.write` and returns a Knowledge Flow download link. The
control-plane manages sessions and agent instances, not file bytes.

Implementation note: the system must stay compatible with open-source storage stacks
without hard-coding MinIO, OpenSearch, or any other specific vendor service into the
contract. Browser-facing download references remain Fred/Knowledge Flow links represented
as `LinkPart`; storage-provider URLs and credentials are implementation details.

The attachment inventory includes active references by default. A conversation
owner using their own credential can request `include_pending_cleanup=true`
to see released items whose physical cleanup can still be retried. A pending
item has its attachment ID, name and `cleanup_pending: true`, with an empty
summary. The same attachment DELETE retries cleanup. Released references stay
out of retrieval and fork inheritance while cleanup is pending.

See `docs/swift/design/FILESYSTEM.md`.

---

## 4. Implemented Surface (Phase 3a + 3c)

**Agent template discovery (read-only, runtime proxy):**

- `GET /teams/{team_id}/agent-templates` → `AgentTemplateSummary[]`
  - Aggregates live catalogs from all configured `runtime_catalog_sources`
  - `mcp_servers` enriched with `display_name` from runtime MCP catalog
  - Optional `?include_non_public=true` query (default false) — honored **only for
    platform admins**; lists internal (`AgentDefinition.public=False`) templates that are
    otherwise hidden from the create-agent catalog

> **2026-06-25 (VALID-02):** internal (`public=False`) agents are
> hidden from non-admins across control-plane paths. **Managed path** — listing honors
> `include_non_public` only for admins; `enroll_agent_instance` resolves with the caller's
> privilege, so a non-admin who guesses a hidden `template_id` gets 404, an admin may enroll.
> Enforcement is completed at the runtime, which refuses direct execution of
> non-public agents (`RUNTIME-EXECUTION-CONTRACT.md`).
>
> **2026-06-26 (VALID-02, amends the above):** the **direct path** is closed to non-public
> agents for _everyone_. `prepare_runtime_agent_execution` now resolves with
> `include_non_public=False` unconditionally → a hidden `agent_id` is 404 even for admins.
> Reason: the runtime refuses direct execution of non-public agents regardless of caller, so
> an admin direct-prepare would resolve an **unusable** target. Non-public agents are reachable
> only via the managed (enrollment) path; the direct/evaluation path serves public agents only.

**Agent instance CRUD (DB-backed, team-scoped):**

- `GET /teams/{team_id}/agent-instances` → `ManagedAgentInstanceSummary[]`
- `POST /teams/{team_id}/agent-instances` → `ManagedAgentInstanceSummary`
- `PATCH /teams/{team_id}/agent-instances/{id}` → `ManagedAgentInstanceSummary`
- `DELETE /teams/{team_id}/agent-instances/{id}` → 204
- `GET /teams/{team_id}/agent-instances/{id}/copy-targets` → `AgentCopyTargetsResponse`
- `POST /teams/{team_id}/agent-instances/{id}/copy` → `AgentCopyResponse` (§58)

> **2026-07-17 (CAPAB-01, PR review finding — closes an unmet #1980 acceptance
> criterion).** `capability_ids` omitted (or explicitly `null`) on
> `POST`/`PATCH` no longer means "inherit the template's default MCP servers
> live, unchecked." It is resolved **once, at save time**, into an explicit
> list — the template's default capability ids narrowed to what the team
> currently `can_use` (ReBAC-filtered, no 403 for this implicit-default case)
> — and that resolved list is always what gets persisted in
> `ManagedAgentTuning.selected_capability_ids`; it is never left `null`.
> Previously a `null` selection skipped the `can_use` ReBAC check entirely at
> every layer (save, session prep, and the runtime's MCP-server activation),
> letting a team obtain an admin-gated capability for free by submitting no
> selection. Fixed with a required one-off backfill for instances persisted
> before this change.

**Execution preparation:**

- `POST /teams/{team_id}/agent-instances/{id}/prepare-execution` → `ExecutionPreparation`

**Session metadata:**

- `GET /teams/{team_id}/sessions`, `POST`, `PATCH`, `DELETE`
- `POST /teams/{team_id}/conversation-search` (2026-12-10) takes a text query and
  optional continuation cursor and result limit (1 to 5). It requires
  `can_read_conversations` and uses the authenticated owner's visible managed
  sessions in the canonical space. The control plane scans batches of up to
  50 sessions, newest-created first, until the requested group is ready or
  history is exhausted. An omitted limit keeps the single-batch response for
  older clients. Each group has up to 60 seconds after the access check. A
  `timed_out` response includes any completed results and a cursor to resume
  from the last completed work. Runtime calls have their own deadlines, and
  unreachable history is reported with `history_unavailable`. The frontend
  proxy allows 75 seconds for authentication and the search response.
  The workload-only runtime route trusts the exact batch authorized by the
  configured control-plane identity and filters by history owner and space.
  The compatibility route rechecks candidate IDs against product visibility
  for calls using a user credential. Persisted user messages, free-text user
  answers to an approval or clarification, final assistant replies and explicitly
  marked assistant progress messages are eligible. Native reasoning and technical
  trace entries stay outside conversation search.
  For user turns launched with a prompt command, search uses the command and
  text shown in the message bubble. The expanded prompt is kept for replay.
- Search results (2026-12-11) include the agent's current or retained display
  name. A runtime returns the newest matching message's history rank and
  timestamp and counts distinct matching message rows per conversation.
  The rank is scoped to the session. Older runtime responses can omit these
  fields during rollout, in which case a result opens the conversation normally.

**Bootstrap:**

- `GET /frontend/bootstrap` → `FrontendBootstrap`

**Internal runtime helper (admin/ops only):**

- `GET /agent-instances/{agent_instance_id}/runtime` → `ManagedAgentRuntimeBinding`

All public endpoints are product/metadata-oriented and independent of runtime message transport.

---

## 5. Source Of Truth Map

| Concern                                  | Source of truth                                                | Notes                            |
| ---------------------------------------- | -------------------------------------------------------------- | -------------------------------- |
| Runtime execution contracts              | `docs/design/RUNTIME-EXECUTION-CONTRACT.md` + `libs/fred-sdk`  | Do not redefine in control-plane |
| Product/session/admin migration sequence | `BACKLOG.md`                                                   | Phase order and next slice       |
| API ownership                            | `docs/platform/PLATFORM_RUNTIME_MAP.md`                        | Architecture boundary            |
| Phase 3a control-plane contracts         | this document                                                  | Product-surface source of truth  |
| Generated frontend runtime types         | `apps/frontend/src/slices/runtime/runtimeOpenApi.ts`           | Generated; never hand-edit       |
| Generated frontend control-plane types   | `apps/frontend/src/slices/controlPlane/controlPlaneOpenApi.ts` | Generated; never hand-edit       |

---

## 6. What Not To Do

Do not:

- proxy runtime execution through control-plane
- recreate `agentic-backend` WebSocket behavior in control-plane
- move runtime message history into control-plane
- expose pod URLs, service names, or routing details to the frontend
- copy `AgentSettings` wholesale as the control-plane public contract
- preserve `/schemas/echo`-style hacks for migrated product APIs
- add new abstraction layers "for later"

If a frontend type is missing, add or strengthen the source control-plane
contract and regenerate codegen.

Do not add parallel handwritten frontend DTOs.

---

## 7. Explicitly Deferred

The following remain outside the first Phase 3a implementation slice:

- managed runtime endpoint resolution payloads exposed to the frontend
- runtime history migration details beyond linking to `fred-runtime`
- frontend SSE transport migration
- prompt marketplace **moderation** surface (publication itself shipped
  2026-08-10, PROMPT-06 — see §39; only moderation remains deferred)
- removal of legacy `agentic-backend` code paths
- feedback CRUD and full MCP server administration surface

---

## 8. Backend Completeness Gate Before Frontend

Before frontend rewiring begins, the backend path must be complete enough to
validate managed execution without browser assumptions.

That gate must cover:

1. Team-scoped managed execution remains authoritative even when a runtime pod
   also exposes the same capability through raw `agent_id` or template listing.
2. A team-scoped call resolved through `agent_instance_id` behaves correctly
   end-to-end for execution, history, checkpoints, and resume.
3. The runtime CLI (`fred-agents-cli`) remains a first-class validation
   consumer for managed team-scoped flows, not only raw template calls.
4. Runtime observability is enriched consistently for logs, KPI, metrics, and
   tracing payloads, including exports to Langfuse.

Required observability identity set:

- `user_id`
- `team_id`
- `agent_instance_id`
- `template_agent_id` when known
- `session_id`
- `trace_id`
- `correlation_id`
- runtime identity (`runtime_id` or equivalent pod/service discriminator)

If these guarantees are not yet true in code, do not bypass them by starting
the frontend SSE migration early.

---

## 9. Continuation Gate After Phase 3a

Phase 3a is now implemented as a read-only product surface.

Further coding should continue only if these gates remain true:

1. New control-plane APIs describe product metadata, not runtime execution.
2. Managed agent APIs use `agent_instance_id` as the primary frontend identity.
3. Session APIs in control-plane stay metadata-only; history remains in runtime.
4. No new control-plane DTO depends on `agentic-backend` runtime transport
   types.
5. Frontend rewiring stays blocked until the Phase 3b backend completeness gate
   is green.
6. The next control-plane slices stay minimal and typed before broad CRUD or
   frontend rewiring.

If any of these are not true, stop and update this document and `BACKLOG.md`
before adding more code.

---

## 10. Contract Notes — CHAT-08 (May 2026)

### `/documents/:uid` frontend route

A new frontend route `/documents/:uid` was registered in `router.tsx` (CHAT-08).
It renders `MarkdownDocumentViewer` using the Keycloak session token to call
`GET /knowledge-flow/v1/markdown/{uid}` — no signed URL or additional contract
changes are required.

`VectorSearchHit.citation_url` (schema unchanged) now has a valid navigation
target. The `SourceDetailModal` renders a conditional "Open document ↗" link to
`/documents/{source.uid}` when `source.uid` is known and non-empty.

---

## 11. Contract Notes — OPS-04 (June 2026)

### Task event stream — new product/admin surface

Three new endpoints added to `control-plane-backend` as part of OPS-04 (unified
task event stream). These are **product/admin surface** — they belong to
control-plane, not to the runtime execution contract.

```
POST   /api/v1/tasks
       Body:     StartTaskRequest  (oneOf discriminated by kind; see RFC §2.7)
                 kind="migration"  → params: { step_id, dry_run }
                 kind="ingestion"  → params: { resource_ids, profile }
       Response: 202  { task_id: uuid }
       no generic duplicate-task detection in P1
  Auth:     platform owner for kind="migration";
                 authenticated user for kind="ingestion"

GET    /api/v1/tasks/{task_id}/events
       Response: text/event-stream  (TaskEvent discriminated union, see RFC §2.1)
                 Replays task_event_log WHERE seq > Last-Event-ID, then streams live
                 Terminal state (succeeded | failed | cancelled) closes the stream
       Auth:     view rule — task creator, platform owner, or a CAN_READ_MEMBERS
                 member of the task's team (identical to GET /tasks; RFC §7.2).
                 Single owner: fred_core.tasks.authz.authorize_task_access.

POST   /api/v1/tasks/{task_id}/cancel
       Response: 202  (idempotent — no-op if task is already terminal)
                 404  if task_id not found
       409  if the task kind does not support cancellation
       Auth:     mutation rule — task creator or platform owner ONLY (deliberately
                 stricter than the view rule: a team reader may watch a task but not
                 cancel it). Single owner: authorize_task_mutation.
```

All request/response types are Pydantic models in `fred-core`; the frontend uses
generated `controlPlaneOpenApi.ts` types — no hand-written DTOs. Adding a new `kind`
requires model extension + OpenAPI + codegen regeneration (see RFC §2.5 for the rule).

For OPS-04 P2, migration tasks are treated as non-cancellable in the cockpit UI.
The generic cancel endpoint remains part of the product/admin surface for future
task kinds that support cooperative cancellation.

### Persistence

**One pair of tables per task-producing backend, prefixed by its owner** (settled
2026-08-14, issue #2170 — supersedes the "dedicated database per backend" design
in `TASK-EVENT-STREAM-RFC.md` rev. 4 §2.9, which was confirmed but never built):

| Owner          | Tables                             | Alembic tree                              |
| -------------- | ---------------------------------- | ----------------------------------------- |
| control-plane  | `cp_task_run`, `cp_task_event_log` | `alembic_version_control_plane`           |
| knowledge-flow | `kf_task_run`, `kf_task_event_log` | `alembic_version_knowledge_flow`          |
| evaluation     | `task_run`, `task_event_log`       | its own database (provisioned 2026-07-07) |

- `<prefix>task_run` — current-state summary (one row per task, updated in place)
- `<prefix>task_event_log` — append-only event journal (one row per `TaskEvent`, source of truth for SSE replay)

Column definitions live once, in `fred_core.tasks.orm_models`, as declarative
mixins (`TaskRunColumns` / `TaskEventLogColumns`); each backend declares the
concrete pair on **its own** `Base` and hands the pair to `TaskStore` /
`TaskService.build` as a `TaskTables`. fred-core maps nothing itself.

**Why prefixes rather than a database per backend.** control-plane and
knowledge-flow share the `fred` database, and both mapped the _same_ `task_run`
on the shared `CoreBase`. Nothing scoped either backend's `GET /tasks` to the
rows it created, so each returned the other's and the Activity page — which
queries every backend and merges client-side, by design — listed every task
twice. Distinct names per owner fix that at the schema layer with no new
infrastructure, no second engine, and no `RemoteTaskClient`-style coupling. They
also take these two tables out of the shared-`CoreBase` ownership ambiguity of
issue #2314: each pair now appears in exactly one backend's metadata, which is
what `make_alembic_env`'s `include_name` filter reads to decide what a tree owns.

Postgres scopes index names per schema, so **every** index and constraint name
embeds its table name (`ix_cp_task_run_kind`, `uq_kf_task_event_log_task_seq`, …)
— built by `task_run_table_args` / `task_event_log_table_args`, never hand-written.
`import_export/api.py` derives the single-active-migration index name it matches
in an `IntegrityError` from `single_active_migration_index_name` for the same reason.

Task rows are progress bookkeeping, so the split shipped with **no backfill**. The
old shared `task_run`/`task_event_log` stayed orphaned for one release and were
dropped in a later one (control-plane revision `d3f8a2c6e174`, issue #2377). The
two Temporal workers have no `migration:` block in `deploy/charts/fred/values.yaml`,
so they get no scale-down hook and run the **previous** image through a rollout:
a table they write can only be dropped once the release before already stopped
writing it. Any future rename of a worker-written table needs the same two-release
split.

### Ownership boundary

`/api/v1/tasks*` is product/admin surface. It must never proxy runtime execution,
expose pod internals, or duplicate runtime authorization concerns. The task system
tracks job metadata and progress; it does not replace the runtime SSE contract
defined in `RUNTIME-EXECUTION-CONTRACT.md`.

RFC: `docs/swift/rfc/TASK-EVENT-STREAM-RFC.md`

---

## 12. Evaluation API Surface — EVAL-01 (June 2026)

### Ownership

The Control Plane owns campaign authorization, target resolution, task lifecycle,
canonical result persistence, and the product API consumed by the frontend.
The evaluation worker (a separate process/image) owns batch orchestration and scoring.
`fred-runtime` owns agent execution and `EvalTrace` production only.

### Models

```
EvaluationCampaign       — campaign record with operational state, verdict, and aggregates
EvaluationCaseResult     — per-case record with outcome, verdict, metrics, and errors
EvaluationMetricResult   — per-metric score, threshold, verdict, and explanation
EvaluationTarget         — discriminated union: ManagedInstanceTarget | RuntimeAgentTarget
```

Schema version field (`schema_version: Literal["1"]`) is mandatory on all models.

### Endpoints

```
POST   /control-plane/v1/evaluation-campaigns                        — create and start a campaign
GET    /control-plane/v1/evaluation-campaigns                        — list campaigns (scope, state, target filters)
GET    /control-plane/v1/evaluation-campaigns/{campaign_id}          — campaign detail
GET    /control-plane/v1/evaluation-campaigns/{campaign_id}/cases    — paginated case results
GET    /control-plane/v1/evaluation-campaigns/{campaign_id}/cases/{case_id}
```

Task progress and cancellation reuse generic task endpoints:

```
GET    /control-plane/v1/tasks/{task_id}/events
POST   /control-plane/v1/tasks/{task_id}/cancel
```

### Authorization

| Operation                            | Required permission                                                       |
| ------------------------------------ | ------------------------------------------------------------------------- |
| List/read team campaigns and results | `TeamPermission.CAN_READ`                                                 |
| Create a campaign for a team         | `TeamPermission.CAN_UPDATE_AGENTS`                                        |
| Cancel a running campaign            | campaign creator, platform owner, or `CAN_UPDATE_AGENTS` on campaign team |
| Read own campaign                    | campaign creator                                                          |

No new OpenFGA relation is introduced in the MVP.

### Target resolution

The frontend never supplies raw runtime URLs or bearer tokens.
`runtime_id` must resolve via configured `runtime_catalog_sources`.
`agent_instance_id` must resolve via the existing managed instance model.
Unknown IDs are rejected with `422 Unprocessable Entity`.

### Server-side limits (strict — requests may choose lower values)

| Limit                    | Default | Hard max |
| ------------------------ | ------: | -------: |
| Cases per campaign       |      50 |      200 |
| Concurrent cases         |       3 |       10 |
| Agent execution timeout  |   600 s |    900 s |
| Judge timeout per metric |   120 s |    300 s |
| Input size per case      |  32 KiB |   64 KiB |

### RFC reference

`docs/swift/rfc/AGENT-EVALUATION-RFC.md` — EVAL-01 v2

## 13. Contract Notes — PROMPT-05 (June 2026)

> **Superseded in part by §32 (PROMPT-09, 2026-07-30):** every `lang`
> parameter and `default:{category}` prompt id described below no longer
> exists — the platform default-prompt catalog they served was removed. This
> section stays a historical record of the ordered-context-list decision
> itself, which is otherwise still current.

### Multi-prompt chat context — session context becomes an ordered list

**2026-06-19 — Decision (PROMPT-05 / `PROMPTS.md` §5):** a conversation
may have **0, 1, or many** prompts attached as chat context, cumulative and ordered.
This supersedes the single scalar `context_prompt_id` introduced in May 2026.

Backend changes (control-plane only; `fred-sdk` / `fred-runtime` untouched):

- **Persistence** — new ordered association table `session_context_prompts`
  (`session_id`, `prompt_id`, `position`, PK `(session_id, prompt_id)`,
  FK → `session_metadata.session_id` `ON DELETE CASCADE`). The scalar
  `session_metadata.context_prompt_id` column is dropped; the migration backfills
  each non-null scalar as the `position=0` row.
  (Alembic `e7f8a9b0c1d2_multi_prompt_chat_context`.)
- **`UpdateSessionRequest`** — `context_prompt_id` + `clear_context_prompt` are
  replaced by `context_prompt_ids: list[str] | None`. Semantics: a **present**
  field is a full ordered-set replacement (the server diffs, detaches removed ids,
  attaches new ones, rewrites `position`); `[]` or a present `null` **clears**; an
  **absent** field leaves the context unchanged (so freshness-only PATCHes never
  wipe attached prompts).
- **`SessionListItem`** — `context_prompt_id: str | null` → `context_prompt_ids:
list[str]` (ordered; empty when none attached). Rehydrates the composer pills on
  session open.
- **`ExecutionPreparation.context_prompt_text`** — **unchanged scalar type**.
  Control-plane resolves each attached id in `position` order (library prompts via
  `PromptStore`, `default:{category}` via the platform defaults), skips
  stale/deleted ids silently, and concatenates with `\n\n` into the existing
  single field. Blast radius stays inside control-plane + frontend.
  **Scope (2026-07-06, PROMPT-08):** library-prompt resolution uses
  `PromptStore.get_for_team` over the caller's active team **and** personal team
  (the union the picker surfaces), not a raw primary-key `get(prompt_id)`. An id
  outside that scope is treated like a stale id — skipped, never resolved — so a
  session cannot pull another team's prompt text into its context.
- **`POST …/prepare-execution` `lang` query param** (added 2026-06-19) —
  optional, `default="en"`, mirroring `GET …/prompts/context`. Localizes
  `default:` prompt resolution so a French user gets the French default text shown
  in the picker; library prompts stay language-agnostic (stored text). The client
  sends the same UI lang it passes to `/prompts/context`. Back-compatible: absent
  ⇒ English. (`KeycloakUser` carries no locale, so lang must be threaded from the
  request.)
- **Usage** — `PromptRow.session_count` (and `default_prompt_usage`) increments on
  **first attach only** (id present in the new set, absent from the previous set);
  re-sending an attached id does not double-count; removing never decrements.

`controlPlaneOpenApi.ts` was regenerated (breaking field rename on
`UpdateSessionRequest` and `SessionListItem`). Shipped 2026-06-19 (PROMPT-05);
`ContextPromptSummary` also gained `category`. Authoritative design:
[`PROMPTS.md`](PROMPTS.md) §5.

**`POST …/prepare-execution` `agent_model_override` query param** (added
2026-09-10) — optional, evaluator-only. When set, `prepare_execution`
validates it against the team's `can_use`-enabled chat profiles (fails
closed, 422, on an unknown or disabled profile) and overwrites this
instance's entry in the returned `agent_profile_overrides` snapshot for
**this call only** — never persisted, never visible via
`GET …/routing-policy`. Restricted to the evaluator's M2M service identity
(`service_agent` without the delegation caller role, whatever the switches); rejected
(403) for a regular user token and for a delegation caller acting as itself. Where the
control plane accepts delegated calls and a grant names a person, the override is
authorized on the workload caller holding the delegation caller role instead: the
grant's subject carries no roles, so the decision is made on the bearer, not on a
service role. This sits at the "team override" precedence level — a platform chat
binding or pod static override still wins silently over it; `fred-agent-evaluator` detects
that by comparing the requested override against the model that actually
answered (`EvalTrace.model_name`), not by anything this endpoint can
guarantee.

## 14. Contract Notes — AUTHZ-05 review item 11 (2026-07-11)

### `PermissionSummary` shrunk to its two OpenFGA-derived booleans

**2026-07-11 — Decision (AUTHZ-05 post-implementation review, item 11):**
`PermissionSummary` dropped `items: list[str]` and six always-empty booleans
(`can_view_team_agents`, `can_manage_team_agents`, `can_manage_mcp_servers`,
`can_view_feedback`, `can_submit_feedback`, `can_create_sessions`). Both were
populated by `list_display_permissions()` (`fred_core/security/permission_catalog.py`,
now deleted), which iterated **Keycloak app roles** — removed platform-wide by
AUTHZ-05 review item 8a, so every seeded user had `app_roles: []` and these
fields were permanently empty/`false` for everyone, including `platform_admin`.
Live impact before the fix: 6 frontend routes and 3 in-page controls were
unreachable/disabled for all users.

`PermissionSummary` now carries exactly `is_platform_admin` and
`is_platform_observer` — unchanged, already OpenFGA-derived since review item 4. (Superseded 2026-09-09 by §51: both booleans became `platform_roles`.)
Team-scoped gating was never this field's job; it goes through
`TeamWithPermissions.permissions` (`list[TeamPermission]`), already returned
by every team-fetching endpoint and unaffected by this change.

`controlPlaneOpenApi.ts` was regenerated (`PermissionSummary` loses the 7
removed fields; no other change). Frontend consumption pattern documented in
[`docs/swift/platform/FRONTEND-AUTHZ-PATTERN.md`](../platform/FRONTEND-AUTHZ-PATTERN.md).

## 15. Contract Notes — AUTHZ-06, cumulative team roles (2026-07-12)

### `TeamMember.relation` (singular) → `relations` (list)

**2026-07-12 — Decision:** a team member may now hold `team_admin`, `team_editor`, and
`team_analyst` on the same team simultaneously (e.g. a small team's sole
admin who is also its editor and evaluator) — the product's write path
previously enforced exactly one role per user per team. `schema.fga` did not
change: OpenFGA already permitted multiple relation tuples per user per
object; the exclusivity was a service-layer convention only.

`TeamMember.relation: UserTeamRelation` becomes
`TeamMember.relations: list[UserTeamRelation]` — the full set of roles the
member currently holds, priority-ordered (`team_admin` first, then
`team_editor`, then `team_analyst`, falling back to `[team_member]` when none
of the three elevated roles apply). Returned by `GET /teams/{team_id}/members`
and by `control_plane_backend/cli/main.py`'s member table.

### `PATCH /teams/{team_id}/members/{user_id}` retired

Replaced by two granular endpoints — grant/revoke one role at a time, never a
bulk role-set replace, so every change stays an individually
permission-checked, auditable action (same principle applied throughout this
RFC):

- `POST /teams/{team_id}/members/{user_id}/roles` — body
  `{"relation": UserTeamRelation}` (`GrantTeamMemberRoleRequest`, replaces
  `UpdateTeamMemberRequest`). Grants one additional role. Checked against
  `can_administer_{admins,editors,analysts,members}` for the granted role,
  exactly as before.
- `DELETE /teams/{team_id}/members/{user_id}/roles/{relation}` - revokes one
  role, leaving any other stored role untouched. When it is the person's only
  stored elevated role (`team_admin`, `pending_team_admin`, `team_editor`, or
  `team_analyst`), the service first grants a direct `team_member` relation,
  requiring `can_administer_members` as well as permission for the revoked role.
  This retains the person as a simple member. A role not held returns `404`;
  revoking the sole direct `team_member` returns `409` (`TeamMemberLastRoleError`).
  Full removal uses `DELETE /teams/{team_id}/members/{user_id}`. The "team must
  keep at least one `team_admin`" guard applies exactly when `team_admin` is
  the role being revoked, by either endpoint. Both endpoints serialize their
  role reads and writes for the same team member with a Postgres advisory lock
  and force a higher-consistency direct-role read after acquiring it, so a
  concurrent demotion cannot recreate membership after full removal.

`AddTeamMemberRequest` (`POST /teams/{team_id}/members`, for a brand-new
member) and `DELETE /teams/{team_id}/members/{user_id}` (full removal) are
unchanged.

`controlPlaneOpenApi.ts` regenerated (`make update-control-plane-api`):
`TeamMember.relation` → `relations`, `UpdateTeamMemberRequest` replaced by
`GrantTeamMemberRoleRequest`, the PATCH member-role hook replaced by grant/
revoke hooks. `TeamSettingsMembersTable.tsx` (the only frontend consumer)
updated in the same change. Design detail: RFC Part 7 (§33-39).

## 16. Contract Notes — AUTHZ-07 Step 3, `TaskSummary.detail` (2026-07-14)

**Decision:** `TaskSummary` (`GET /tasks`) gains an optional `detail` field —
the last persisted per-kind detail (`IngestionDetail | EvaluationDetail |
TaskLogDetail | MigrationDetail | ErasureDetail | None`), typed per the
sibling `kind` field exactly like the existing per-kind `TaskEvent` union.
`None` for a kind with no detail model (`log`) or a task recorded before this
field existed — backward compatible, no migration. Rationale and full
backend/frontend design: §27 above,
`AUTHZ-MIGRATION-BACKLOG.md` Step 3.

`MigrationDetail.result: MigrationResult | None = None` is populated only on
the terminal `succeeded` event of a platform import — a typed projection of
the import's internal `MigrationReport` (every counter named in
`AUTHZ-MIGRATION-BACKLOG.md`'s Step 3 exit gate, plus `warnings: list[str]`).
A non-empty `warnings` list is what distinguishes a partial reconciliation
from full success; the task `state` stays `succeeded` either way — no new
`TaskState` value.

**`POST /import-export/import` — `ImportLaunchResponse.target: TaskTarget`
(2026-07-14, close-out amendment):** the launch response now returns the
exact `TaskTarget` the backend created the task with
(`type="platform_import"`, `id=import_id`, `label=` trimmed operator label →
uploaded filename → `"Platform import"` fallback — computed once in
`_import_target()`, never re-derived). Frontend consumers must register the
task with this returned `target` value, not reconstruct one locally — the
backend is the single source of truth for the target's precedence rules.

`controlPlaneOpenApi.ts` regenerated (`make update-control-plane-api`): new
`MigrationResult`/`MigrationDetail`/`ErasureDetail` schemas, `TaskSummary.detail`,
`ImportLaunchResponse.target`. Frontend: `TaskActivity.tsx` (the shared task/
activity surface, OPS-04 §3.4) narrows `detail` on `task.kind === "migration"`
to render the result; `launchPlatformImport.ts`/`MigrationPage.tsx` consume
`ImportLaunchResponse.target` directly (no hand-built duplicate).

**`POST /import-export/import` + new `POST /import-export/reset-full`
(2026-07-24, MIGR-05.18):** `POST
/import-export/import`'s multipart body gains an optional second field,
`realm_file` (a standalone Keycloak realm export JSON), which — when present
— the importer uses in place of the zip's own `keycloak/realm.json`. New
`POST /import-export/reset-full` (`ResetLaunchResponse`, same shape as
`/reset`) wipes the full platform configuration graph — Postgres, every
OpenFGA tuple, every Keycloak user — back to bootstrap-only state, preserving
only `platformbootstrap.completed_by` and the calling operator. Distinct
endpoint from `/reset`, which keeps its narrow data-only scope unchanged.
Both `/import` and `/reset-full` (and `/reset`) now reject (`409`) with an
active migration task already running/pending. `controlPlaneOpenApi.ts`
regenerated: `BodyImportSnapshotControlPlaneV1ImportExportImportPost.realm_file`,
`useResetPlatformFullControlPlaneV1ImportExportResetFullPostMutation` (aliased
`useResetPlatformFullMutation` in `controlPlaneApiEnhancements.ts`). Frontend:
`MigrationPage.tsx` gains a second optional dropzone (realm.json) and a
distinct "Full teardown" button/confirmation, never sharing a click target
with "Reset platform". New authz-endpoint-matrix.yaml row for `POST
/import-export/reset-full` (`pending_review`, matching its sibling rows).

## 17. Contract Notes — CAPAB-01 (July 2026)

### Admin capability-enablement routes

**2026-07-11 — Routes fixed (CAPAB-01, backend #1980, admin dashboard #1981).** The Tier 3 admin surface over the
capability enablement model. All routes are platform-admin-gated: the mutations
check `capability#can_manage` (the capability is anchored first, idempotently);
the aggregate list checks the equivalent `organization#can_manage_platform`.
Structural FGA tuples (`enabled` / `disabled` / `default_on`) are written **only**
through this surface — every other caller checks the computed `can_use`.
Implemented in `control_plane_backend/capabilities/api.py`, mounted under
`/control-plane/v1`.

**2026-07-16 — `can_use` subject corrected to the team.** No route shape
changed, but the enforcement semantics did: `can_use` is now checked with the
TEAM in the URL as subject (RFC §8.1 amendment). Consequence visible on this
surface: `GET /teams/{team_id}/agent-templates` filters each template's
`available_capabilities` to what THAT team can use — a capability enabled for
another of the caller's teams no longer appears (and can no longer be saved, 403) outside its enabled team.

| Method + path                                                | Request                                        | Response                                                 | Effect                                                                                                                                                                                                                                                                                   |
| ------------------------------------------------------------ | ---------------------------------------------- | -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /admin/capabilities`                                    | —                                              | `CapabilityEnablementList`                               | Aggregated pod catalog with, per capability: `id`, `name` (i18n key), `version`, `icon`, `team_scope` (`default_on` \| `admin_gated`), `default_on`, `enabled_team_ids`, `team_settings_fields` (the enable-with-settings form specs), `default_capability_ids` (2026-08-25, see below). |
| `PUT /admin/capabilities/{capability_id}/teams/{team_id}`    | `EnableTeamCapabilityRequest` (`settings`)     | `TeamCapabilityEnablementResult`                         | Enable-with-settings: validates `settings` against `team_settings_fields`, writes the settings row then the `enabled` tuple.                                                                                                                                                             |
| `DELETE /admin/capabilities/{capability_id}/teams/{team_id}` | —                                              | `TeamCapabilityEnablementResult` (`suspended_instances`) | Revoke: deletes the `enabled` tuple (writes a `disabled` opt-out for a default-on cap), reconciles dependent instances → suspension.                                                                                                                                                     |
| `PUT /admin/capabilities/{capability_id}/default-on`         | `SetCapabilityDefaultOnRequest` (`default_on`) | `CapabilityDefaultOnResult` (`suspended_instances`)      | Toggle the platform-wide `default_on` marker; turning it off revokes inherited access team-by-team and may suspend instances.                                                                                                                                                            |

`suspended_instances` on the two revoking mutations is the **delta** the action
caused (#1975 reconciliation), surfaced by the #1981 dashboard as post-action
feedback. Frontend consumes the generated hooks via the friendly aliases
`useAdminCapabilitiesQuery` / `useEnableTeamCapabilityMutation` /
`useDisableTeamCapabilityMutation` / `useSetCapabilityDefaultOnMutation` in
`controlPlaneApiEnhancements.ts`; the dashboard lives at `/admin/capabilities`.

`PUT /admin/capabilities/{capability_id}/agent-default` requires an eligible
native tool on every compatible managed agent in a space that has `can_use`.
The setting requires `capability#can_manage` and is reported as `agent_default`
in the catalog. Pods declare eligibility with `supports_default_activation`.
Runtime service availability and the template's execution model narrow it.

`capability_ids` stores manual selections. `inherited_capability_ids` reports
which tools platform policy requires, including tools already selected manually.
An agent save preserves the existing manual selection for a required tool and
can update that tool's settings and assets. Turning off auto-add removes only
the inherited activation. Retained configuration and files are available when
the editor reactivates the tool. A retained preparation does not gate the agent
while its capability is inactive. The legacy `excluded_inherited_capability_ids`
field is accepted for compatibility and has no effect on activation.

**2026-07-16 — personal-space class scope (CAPAB-01 / #1961 amendment).** The personal-space capability class
is now pure FGA runtime state, admin-toggleable like `default_on` — replacing the
withdrawn config-only `platform.capabilities.personal_defaults` first-touch
seeding. One new route (org-admin-gated on `capability#can_manage`, same as
`/default-on`), and one new field on the aggregate list item.

| Method + path                                            | Request                                                                             | Response                                                         | Effect                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------- | ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PUT /admin/capabilities/{capability_id}/personal-scope` | `SetCapabilityPersonalScopeRequest` (`scope: "enabled" \| "disabled" \| "default"`) | `CapabilityPersonalScopeResult` (`scope`, `suspended_instances`) | Set the personal-space class tri-state: `enabled` writes the `personal_on` org tuple (usable by ALL personal spaces), `disabled` writes `personal_disabled` (blocked for all), `default` clears both. Idempotent. A transition that loses access for personal spaces (enabled→disabled, enabled→default without default_on, default→disabled with default_on) suspends dependent **personal-space** instances whose team lacks an explicit `enabled` grant. `enabled` is rejected (409) for a capability with a required team setting, mirroring `default_on`. |

The `GET /admin/capabilities` item gains **`personal_scope`** (`"enabled" \|
"disabled" \| "default"`), derived from the two org-subject class tuples, and
**`total_personal_space_count`** (the realm user count — one personal space per
user; `0` = user directory unavailable, read as "unknown" like
`total_team_count`), the denominator the dashboard uses to render personal-class
reach as an `X personal space(s)` line under the team count. Precedence
across the whole matrix: a team's explicit `enabled`/`disabled` beats the
personal-class position, which beats `default_on`. Frontend consumes the
`useSetCapabilityPersonalScopeMutation` friendly alias; the team-matrix drawer
renders the class as a synthetic pinned "All personal spaces" first row and drops
the admin's own personal team from the ordinary per-team rows.

**2026-07-17 — agent templates join this surface (CAPAB-01).** `CapabilityEnablementItem` and
`CapabilityCatalogEntry` gained `kind: "tool" | "agent"` (defaults `"tool"`,
so existing rows are unchanged). `GET /admin/capabilities` now also lists a
`kind="agent"` row per registered agent template (control-plane-side
projection — never a runtime pod change), enabled/disabled through the exact
same `PUT`/`DELETE .../teams/{team_id}` and gated the exact same way. The
frontend (`FeaturesPage.tsx`) filters the one dataset by `kind` (a
"Tools"/"Agents" toggle) rather than adding a second page or route. Also
newly gated on `can_use`, using the same `capability` object space with id
`f"{runtime_id}__{agent_id}"`: `GET /teams/{team_id}/agent-templates` (hides
a template the team isn't granted, not just its nested
`available_capabilities` as before) and `POST /teams/{team_id}/agent-instances`
(404 on an ungranted `template_id`, matching the existing non-public-template
anti-guessing convention).

**Known gaps (deferred, tracked on #1975 / a future enablement-list extension):**
no **resting** per-capability suspended-instance count (only the mutation delta
exists — the suspension row records a typed reason, not the causing capability
id). The config-only `platform.capabilities.personal_defaults` list was removed
by the 2026-07-16 §8.4 amendment (replaced by the `personal-scope` route above).

**2026-07-16 (merge with swift) — `can_manage` re-anchored to `platform_admin`.**
AUTHZ-05 removed the legacy Keycloak `admin`/`editor`/`viewer` organization-role
bridge before this branch merged; `capability#can_manage` (`schema.fga`) is
updated in the same change from `admin from organization` to `platform_admin
from organization`, matching every other org-admin-tier capability. No route
shape or request/response change — enforcement now resolves through
`platform_admin` instead of the retired `admin` relation.

**2026-07-19 — `depends_on` gate for `kind="agent"` capabilities (GitHub
#2004, CTRLP-14).**
`CapabilityCatalogEntry` gained `default_capability_ids: tuple[str, ...]`
(the template's default tool/MCP capabilities, empty for `kind="tool"`).
`PUT /admin/capabilities/{capability_id}/teams/{team_id}` and
`PUT .../personal-scope` (`scope="enabled"`) now also 409 for a `kind="agent"`
entry when the team (or, for personal-scope, every personal space) isn't
already `can_use` on all of its `default_capability_ids` — prevents enabling
an agent whose tools aren't granted yet. `PATCH /teams/{team_id}/agent-instances/{id}`
now 403s once the instance's own template grant is revoked (previously only
_tool_ capability selections were re-checked on update; unenroll is still
always allowed).

**2026-07-26 — `kind="model"`, a third projection (CAPAB-01/OBSERV-02).**
`CapabilityCatalogEntry`/`CapabilityEnablementItem.kind` widens to `"tool" |
"agent" | "model"`. A model entry is a **catalog projection, not an authored
manifest** — like `kind="agent"`, no one hand-writes a `kind="model"`
`CapabilityManifest`; `models_catalog.yaml` (fred-agents, loaded by
`fred_runtime.model_routing.catalog`) stays the sole source of truth for
routing. Every mechanism already built for `kind="tool"`/`kind="agent"` —
schema, `can_use`, the enablement write path, the admin dashboard — governs
`kind="model"` uniformly; `FeaturesPage.tsx` needed only a widened
`KIND_FILTERS` value and one i18n key, no `kind`-specific branch anywhere
else (the team matrix, health column, and default-on toggle are all
kind-agnostic).

**Catalog projection, cross-pod.** `fred-runtime` exposes
`GET /agents/models-catalog`, projecting `catalog.profiles` into one entry
per distinct model identity — not per `profile_id` (a concrete model has one
enablement decision even if different typed consumers eventually use it) — and
deriving the id itself (`ModelProfile.capability_id`, which is
`model_capability_id(provider, model_id or name)` — see
`RUNTIME-EXECUTION-CONTRACT.md` §8.78). Control-plane
(`product/service.py::_model_capabilities_for_source`) fetches that endpoint
per runtime source as a third catalog fetch alongside the existing tool and
agent fetches (same best-effort contract — `None` on an unreachable pod),
under the reserved-prefix collision guard `MODEL_CAPABILITY_NAMESPACE_PREFIX`
(`model__`). **Multi-pod collision is a union, not last-write-wins**: on an id
collision across pods, `aggregate_capability_catalog` unions
`model_profile_ids`/`model_thinking_profile_ids` rather than letting the last
pod fetched overwrite the entry (fixed 2026-08-01 — the original
last-registration-wins shape silently dropped profiles from whichever pod
lost the race).

**`CapabilityCatalogEntry` is not a uniform shape across kinds — it is a
tagged union in practice.** `model_profile_ids: tuple[str, ...]`,
`model_chat_profile_ids: tuple[str, ...]`, and
`model_thinking_profile_ids: tuple[str, ...]` (REASON-01, §33) are real
fields carried **only** for `kind="model"` — empty for `tool`/`agent`, never
the reverse. `config_fields`, `team_settings_fields`, `assets`, and
`default_capability_ids` are conversely always empty for `kind="model"`.
Treat `kind` as the discriminator when reading this type; a per-kind field
being present or empty is the contract, not an implementation detail to
paper over. `model_profile_ids` preserves every profile for model enablement;
`model_chat_profile_ids` is its explicitly typed chat subset and is the only
subset the V1 team-routing picker/write path consumes. Capability is never
inferred from a profile-id prefix.

**Runtime enforcement is fail-closed and differs by kind, deliberately.**
`kind="tool"`/`kind="agent"` enforce at **write time** —
`can_team_use_capability`
gates tool selection and template enrollment, and both suspend/revive
dependent agent instances on revocation/grant (`enablement.py`, `impact.py`).
`kind="model"` has no equivalent write-time surface (model choice is a
per-turn runtime decision), so it enforces **per turn** instead:
`usable_model_capability_ids(rebac, team_id)` — the pod's own local OpenFGA
`ListObjects` query, computed once per turn at the same point
`_authorize_execution_or_raise` runs (not inside model routing itself) —
threads through `BoundRuntimeContext.usable_model_ids` (`None` = ReBAC
disabled, no restriction; a non-`None` tuple = exactly what's allowed).
`RoutedChatModelFactory.build_for_chat` checks the resolved model against it
and fails closed (`ModelNotUsableError`), never silently substituting. The
query itself lives in one place —
`fred_core.security.rebac.capability_authz.usable_capability_ids` (moved
2026-08-03; control-plane's `capabilities/authz.py` re-exports it,
fred-runtime's `usable_model_capability_ids` wraps it with the
ReBAC-disabled tolerance and `kind="model"`-prefix filter that are
runtime-specific) — not two independently-maintained copies.

**No auto-seeding migration, by design.** No team holds an explicit
`can_use` grant on any `model__*` capability until a `platform_admin`
opts one in via the existing kind-agnostic `PUT
/admin/capabilities/{id}/default-on` (`team_scope` for `kind="model"` stays
`ADMIN_GATED`, same as the other kinds). Consequence: on a deployment where
ReBAC is already active for a team, the platform_admin must toggle
default-on for the desired model(s) in the same deploy window ReBAC
enforcement reaches that team, or that team's chat fails closed until the
toggle is flipped — a deploy-runbook step, not a code gap.

**2026-08-25 — the enablement 409s become visible before the click (GitHub
#2408).** Activating some capabilities from the admin dashboard failed with a
bare HTTP 409: the gates were enforced server-side but invisible to the UI,
which offered the action anyway and then showed a generic "could not enable"
toast. One field added, no route, exception, or error-shape change.

`GET /admin/capabilities` items gain **`default_capability_ids: list[str]`** —
a verbatim projection of `CapabilityCatalogEntry.default_capability_ids`
(itself added by the 2026-07-19 `depends_on` entry above), empty for
`kind="tool"`/`kind="model"` by construction, following the tagged-union rule
stated for the other per-kind fields. This is the missing half of the
2026-07-19 gate: the write path already 409'd
(`AgentCapabilityDependencyNotSatisfied`) when an agent's default tool
capabilities were not usable by the target team, but the list contract carried
no way for the dashboard to know it.

Client-side consequences (`FeaturesPage.tsx`,
`CapabilityTeamMatrixDrawer.tsx`, predicates in `capabilityEnablement.ts`):
the drawer disables "Enable" and names the blocking dependencies for a team
that cannot use them; the personal-space class row does the same against the
org-level personal-access rule (`(personal_on OR default_on) AND NOT
personal_disabled`); the default-on Switch is disabled for a capability with a
required team setting (`DefaultOnNotAllowed`), while turning it OFF stays
possible. The predicates **fail open** on a dependency id absent from the list
— the backend remains the sole authority, and the client gate is a
better-error affordance, never an enforcement point. Residual 409s (stale
client, concurrent admin) are mapped through `normalizeApiError` to an
explanatory toast detail instead of being swallowed.

**Error contract unchanged.** These routes still answer a plain-string
`detail` and no `error_code`; the per-endpoint 409 semantics are unambiguous
on their own, so the frontend disambiguates by which mutation failed plus its
own locally-computed reason.

**Known caveat (accepted).** With ReBAC disabled, `usable_capability_ids`
returns `None` and the backend applies no dependency scoping at all, but the
client predicate still reads the (empty) grant lists and can render an agent
row as blocked. The team matrix is already decorative in that mode, so the
mismatch is cosmetic and not worth a second code path.

**2026-08-28 — the `depends_on` gate reaches the platform-wide switch, and the
UI offers to satisfy it (GitHub #2470).** Three write paths grant a
`kind="agent"` capability; only two of them enforced the 2026-07-19 gate.
`PUT /admin/capabilities/{capability_id}/default-on` had **no dependency check
at all** — so turning an agent template default-on handed it to _every_ team
while its `default_capability_ids` stayed ungranted, enrolling a
non-functional agent platform-wide with no error at any point. Surfaced by the
`platform_ops` template (#2458), the first shipped template that declares a
dependency.

**Behaviour change on an existing route.** `PUT .../default-on` with
`default_on: true` now 409s (`AgentCapabilityDependencyNotSatisfied`, the same
exception the other two paths raise) when the entry is `kind="agent"` and any
id in its `default_capability_ids` is not **itself `default_on`**. Turning
default-on **off** is never gated — a template already on whose dependency was
revoked afterwards must stay switchable off, or the admin is trapped in the
very state this prevents. No new field, exception type, or error shape; the
route's error contract is unchanged (plain-string `detail`, no `error_code`).

`default_on` is the only satisfying marker here, deliberately stricter than
the personal-scope rule (`(personal_on OR default_on) AND NOT
personal_disabled`): default-on reaches every team _present and future_, so a
dependency merely granted to the teams that exist today would still leave
tomorrow's team inheriting a template it cannot use.

Client-side consequences (`FeaturesPage.tsx`,
`CapabilityTeamMatrixDrawer.tsx`, `missingAgentDependenciesForPlatform` in
`capabilityEnablement.ts`): the 2026-08-25 entry's disabled "Enable" segment
is **replaced by an "Enable all" confirmation** on all three paths. The
segment stays clickable (a disabled segment is also keyboard-dead, which left
the admin with no in-place way forward); clicking it names the missing
dependencies and offers to grant them **at the same scope** as the template —
per team, personal-class, or default-on — before granting the template itself.
There is deliberately no "enable the template anyway": all three paths now
refuse it consistently. `selectChoice`/`submitEnable`/`onToggleDefault` remain
what keep an ungated grant off the wire, so the client gate is still a
better-error affordance and never an enforcement point.

**Not transactional, and ordered on purpose.** "Enable all" issues one write
per dependency and then the template, sequentially. A dependency that fails
aborts the sequence _before_ the template, so a partial failure always leaves
"dependency granted, template not" — never the inverse, which is the broken
state being fixed. The failing dependency is named in the error toast.

**Two consequences of that ordering, both deliberate.** (1) The client-side
#2408 pre-check in `submitEnable` is **skipped** for the final template write
of an "Enable all" run: `allCapabilities` comes from the RTK Query cache,
which has not refetched at that instant, so the pre-check would still see the
just-granted dependencies as missing and refuse the write the admin confirmed.
The backend re-checks either way, so nothing is weakened — the client gate
remains a better-error affordance, never an enforcement point. (2) When the
template itself declares `team_settings_fields`, the team-row flow grants the
dependencies and then **opens the settings form** rather than enabling
outright; the dialog says so up front, since the run stops there until the
form is saved.

## 18. Contract Notes — team-scoped candidate-member search (2026-07-20)

**New endpoint:** `GET /teams/{team_id}/candidate-members?query=<string>` →
`list[UserSummary]`. Gated on `can_administer_members` for `team_id` (owner-only,
no platform escalation).
`query` is required, `min_length=2`, enforced server-side. Returns Keycloak users
matching the query, excluding anyone already holding any role on the team.

**Why:** the existing `GET /users` listing is intentionally `platform_admin`-only
(`§24.9`); team admins need a way to find someone to invite without widening that
org-wide listing to every team admin. `TeamSettingsMembers.tsx`'s "add member"
search now calls this endpoint (`useSearchCandidateTeamMembersQuery`) instead of
`useListUsersQuery` — previously it called the `platform_admin`-gated listing
unconditionally and silently showed zero results for any team-admin-only caller.

`controlPlaneOpenApi.ts` regenerated (`make update-control-plane-api`). No other
route or schema changed.

## 19. Contract Notes — audit-name resolution + `updated_by` (2026-07-20, #1952)

**New endpoint:** `GET /users/by-ids?ids=<uid>&ids=<uid>` → `list[UserSummary]`
(max 100 ids). Open to any authenticated user — it only exposes display identity
(name/username/email), never roles or credentials. Every requested id yields
exactly one entry, in request order, deduplicated; unknown ids (or a disabled
Keycloak M2M client) degrade to an id-only summary so callers can always fall
back to rendering the uid. Wraps the pre-existing internal service
`users/service.py::get_users_by_ids`. The frontend agent-edit footer resolves
`created_by`/`updated_by` through it (`useUsersByIdsQuery`) instead of showing
raw uids (#1952); the unpaginated `platform_admin`-only `GET /users` stays
untouched.

**Schema:** `ManagedAgentInstanceSummary.updated_by: str | null` (read-only,
server-authoritative). Backed by a new nullable `agent_instance.updated_by`
column (Alembic `0285dc3a0cdc`, plain ADD COLUMN, SQLite-compatible), stamped
with the acting user's uid on every `PATCH
/teams/{team_id}/agent-instances/{id}`. NULL means never user-edited
(seed/startup saves have no acting user).

`controlPlaneOpenApi.ts` regenerated (`make update-control-plane-api`).

## 20. Contract Notes — prompts-context personal scoping (2026-07-20, #2023)

**Behavior change:** `GET /teams/{team_id}/prompts/context` no longer merges
the caller's personal prompts into a non-personal team's context (#2023) — a
team space returns only the team's own prompts; the personal space returns
only the caller's prompts (scope `personal`). Response shape unchanged.
Already-attached personal prompts keep resolving at prepare-execution (see
`design/PROMPTS.md` §5/§6). _(2026-07-30, PROMPT-09: "+ platform defaults" no
longer applies — the platform default-prompt catalog this note originally
described is removed, see §32.)_

## 21. Contract Notes — personal team isolation rule (CTRLP-10 / AUTHZ-08)

**Personal team isolation rule:** the personal team ID is `personal-{user.uid}`
(`fred_core.common.personal_team_id`) — no two users share a personal team.
Every team-scoped session, agent-instance, and prompt endpoint enforces
isolation by team membership; no additional per-resource `user_id` filter is
required or maintained for personal-space resources. The `"personal"` string
accepted on some routes is a bootstrap-era URL alias resolved server-side to
the caller's own canonical ID — it is never itself a stored value. Full
authorization mechanism (self-provisioned ReBAC tuple, write-guarded):
[`platform/REBAC.md` § Personal
teams](../platform/REBAC.md#personal-teams--self-provisioned-never-admin-writable-authz-08).

## 22. Contract Notes — #1903 capability asset uploads (2026-07-17)

### Multipart companion routes for agent saves that carry capability assets

An asset-bearing capability (first: `ppt_filler`)
needs its uploaded file to travel INSIDE the atomic agent save so the pod's
`validate_config` can parse it, store the binary, and persist the derived
config in one step. Two additive routes relay that multipart; the existing
JSON routes are unchanged and remain the path for every save without uploads:

- `POST /teams/{team_id}/agent-instances/with-assets`
- `PATCH /teams/{team_id}/agent-instances/{agent_instance_id}/with-assets`

Body (`multipart/form-data`):

| Field         | Meaning                                                                                                              |
| ------------- | -------------------------------------------------------------------------------------------------------------------- |
| `request`     | The corresponding JSON request (`CreateAgentInstanceRequest` / `UpdateAgentInstanceRequest`) as a JSON object string |
| `asset_slots` | One `{capability_id}:{slot_key}` reference per uploaded file, aligned by index with `asset_files`                    |
| `asset_files` | The uploaded binaries                                                                                                |

Semantics: files are read with a 64 MiB per-file bound, grouped per capability
and forwarded to the pod's
`POST /agents/capabilities/{id}/validate-config` as multipart fields keyed by
slot key; the pod's declared `AssetSlot` gate (cardinality, extension) and the
capability's own content validation both run pod-side, and their 422 wording
propagates verbatim (the uniform-422 convention of §17). Mismatched
`asset_slots`/`asset_files` lengths and malformed slot references are rejected
422 before any pod call. Files addressed to a capability that is not active in
the save are ignored, mirroring the config-values policy. Responses and
authorization (`CAN_UPDATE_AGENTS`) are identical to the JSON routes.

## 23. Contract Notes — upload warning banner (MIGR-01.01, 2026-07-23, #2077)

`FrontendBootstrap` gains one optional field, `upload_warning`
(`UploadWarning`: `severity: info|warning|error|success` + `messages: {locale
→ string}`), sourced from control-plane deployment config
`platform.frontend.upload_warning`. When set, the frontend renders one shared
banner (`UploadWarningBanner`) on upload surfaces — the document upload
drawer and the chat session-attachments drawer — resolving the message from
the active i18next locale with `en` fallback. `null`/omitted → nothing
rendered, the pre-#2077 behavior.

Ported from the main-branch `Properties.uploadWarning` (#1597, #1634), whose
serving surface (agentic-backend frontend properties) no longer exists on
swift.

Boundary rationale (§3.1): this is **not** a branding label — it is a
deployer _policy/compliance notice_ (e.g. "do not upload classified
documents"), structured (severity + locale map), which the static
`config.json` `properties` surface (`Record<string, string>`) cannot express.
It follows the `gcu_version` precedent: deployment-config-owned policy
exposed on the authenticated bootstrap. Deliberately not on the pre-auth
`FrontendConfig`, which stays minimal — upload surfaces only render
post-auth.

## 24. Contract Notes — TEAM-09, joining_mode replaces is_private (2026-07-23)

**`Team.is_private: bool` is removed; `Team.joining_mode: JoiningMode` is
added** (`Team`, `TeamWithPermissions`, `UpdateTeamRequest`). `JoiningMode` is
a 4-value enum: `open`, `request_only`, `invite_only`, `closed`. Full design:
`rfc/FRED-TEAM-CONFIG-RFC.md` §5.1.1.

Why a boolean was replaced rather than extended: `is_private` was being asked
to answer two different questions — is this team even discoverable, and how
does someone become a member — and could only answer one. Marketplace
discovery is now unconditional for every team regardless of `joining_mode`
(every team gets the ReBAC `public` relation, granting only the existing
profile/discovery `can_read` — never conversation access); `joining_mode`
governs solely whether/how a user can become a member. Existing teams migrate
to `request_only` on upgrade (Alembic `a4b5c6d7e8f9`) regardless of their
prior `is_private` value — that field never actually gated the marketplace's
former mailto-based join, so `request_only` changes no team's real-world
joinability on migration day.

**New endpoint — `POST /teams/{team_id}/join`.** Self-service: the caller
grants themselves `team_member` and only `team_member`, only when the
team's stored `joining_mode` is `open` (checked server-side, 403
`TeamNotOpenForJoiningError` otherwise — the client's belief about the mode
is never trusted). Every other membership-write route
(`add_team_member`/`grant_team_member_role`/`revoke_team_member_role` and
siblings) remains team-admin-gated; `remove_team_member` gains its own
same-identity, non-admin-gated path in `§25` below.

`request_only` and `invite_only` currently have identical server-side
enforcement (both simply reject self-join) — they differ only in marketplace
presentation (a disabled "Request" affordance vs. no affordance at all) until
a notification system exists to route `request_only` asks to team admins.

## 25. Contract Notes — AUTHZ-09, self-service team leave (2026-07-23)

**No route or schema change.** `DELETE /teams/{team_id}/members/{user_id}`
(`RemoveTeamMemberResponse`, unchanged) already accepted any `user_id`; the
service-layer permission check now bypasses the admin-only
"administer"-permission gate when the caller's own id equals the target
(`user.uid == user_id` — a "leave team" call is the same request an admin
would send to remove that member, just self-directed).

Everything else about the operation is unchanged and applies identically to
a self-removal:

- the "team must keep at least one `team_admin`" invariant still fires
  unconditionally whenever the caller holds `team_admin` — the sole
  remaining admin cannot remove themselves;
- the same session/conversation retention-policy purge that runs for an
  admin-initiated removal runs for a self-removal (`RemoveTeamMemberResponse`
  reports the same `sessions_enqueued`/`scheduled_delete_at`/`policy_mode`
  fields either way) — leaving a team has the same conversation-lifecycle
  consequence as being removed from it.

**Frontend:** the team-settings entry point (gear icon, previously gated on
`canAdministerAdmins`) is now gated on `canReadMembers` — every team member
reaches a settings surface, scoped by their existing per-section capability
gates (a plain member sees a read-only Members list plus a new "Leave team"
action; elevated roles keep today's full panel plus the same action). No new
`TeamPermission` was added — see RFC Part 9 §45 for why.

## 26. Contract Notes — #2100, `TeamWithPermissions.my_relations`

**New field, additive only.** `TeamWithPermissions` (`GET /teams/{team_id}`,
`create_team`, `update_team`, and the bootstrap's `active_team`) gains
`my_relations: list[UserTeamRelation]` — the caller's own raw role relations
on that team (`team_admin`/`team_editor`/`team_analyst`/`team_member`), the
same set already exposed for other members via `TeamMember.relations`.

**Why `permissions` alone was not enough:** `can_run_evaluations` and
`can_manage_evaluation_corpus` are granted to both `team_analyst` and
`team_admin` (schema.fga union), so a plain `team_admin` with no explicit
`team_analyst` grant would already show those permissions — deriving an
"Analyst" role badge from `permissions` would mislabel every admin as an
analyst too. `team_admin` (`can_administer_admins`) and `team_editor`
(`can_update_agents`) remain independently and reliably derivable from
`permissions`, but `my_relations` is now the single unambiguous source for
all three, used by the frontend's team-role display (§ below).

Personal teams report the fixed literal `["team_editor"]` (matching their
already-hardcoded `permissions`) rather than a live ReBAC lookup — see
`teams/system.py::build_personal_team`.

**Frontend:**

- `TeamSelectionItem` (left team rail): a 14×14 Shield badge (bottom-right of
  the avatar) appears when the current user is listed in that team's
  `admins` (`Team.admins`, already present — no new data needed for this
  part; `my_relations` is not involved here since the rail only needs a
  boolean, not the full role set).
- `TeamContentNavbar` (team banner): the name/gear row moves to the top of
  the banner; a new bottom-left label lists every role the user holds,
  joined by " · " (e.g. "Administrateur · Analyste"), reusing the existing
  `rework.teamRoles.*` i18n labels, falling back to "Membre" when no
  elevated role is held. Hidden for the personal space and for a non-member
  merely browsing a public/marketplace team pre-join (`is_member`).

`controlPlaneOpenApi.ts` regenerated (`make update-control-plane-api`).

## 27. Contract Notes — platform import/export/reset

The Kea→Swift production cutover is complete; the kea-import path, its
identity/team reconciliation, and the temporary dry-run preview tool have
been removed (2026-09). The permanent, load-bearing facts below are the
canonical contract for the swift-native backup/restore mechanism that
remains.

**Endpoints** (`/control-plane/v1/import-export/`, all `require_admin` +
`CAN_MANAGE_PLATFORM`):

- `POST /import` — multipart zip → async task; atomic import.
- `GET /export` — download a swift-native snapshot, re-importable through the
  same endpoint.
- `POST /reset` — atomic wipe of agents+tags+metadata only (Keycloak/OpenFGA/
  team_metadata/prompts/object store untouched) — the narrow, repeatable
  export→reset→import dev/test cycle.
- `GET /stats` — platform overview (teams, members by role, agents, prompts)
  — powers the **Platform data** admin page.

`POST /import` (and `POST /reset`) reject (`409`) while another
`kind="migration"` task is running/pending (`TaskService.list_tasks(kind="migration",
exclude_terminal=True)`) — a best-effort, non-atomic guard sized for one
human operator driving an import by hand, not for concurrent automated callers.

**Bundle format:** `manifest.json` (`bundle.py::SnapshotManifest`,
Pydantic-validated — `open_bundle()` rejects any `format_version`/
`users_schema_version` outside the set it understands, `{1}` today, no
silent default) + `postgres/{agent_instance,tag,metadata,team_metadata,
team_routing_policy}.jsonl` + optional top-level `users.json`. `document_uid`
is the stable join key across control-plane's `document_metadata` rows, the
knowledge-flow content store, and the vector store — never regenerated by
import, carried through 1:1 (fresh-target only, idempotent by primary key,
no upsert/merge).

**Content honesty:** the bundle never carries document binaries or vector
embeddings — never transported, permanently out of scope. `content_keys`
(every exported `document_uid`) surfaces as a `report.warnings` count-only
reminder, not a per-document presence check.

**Stage-reconciliation rule:** on import, `importer.py::_reset_transported_stages`
resets every restored `metadata` row's `VECTORIZED` and `SQL_INDEXED` stage to
`NOT_STARTED` — these are never transported, so a `DONE` claim would be a lie.
`PREVIEW_READY` is left untouched (trusted present).

**`users.json` — declarative team/platform role provisioning:** one entry per
identity (`schemas.py::BundleUserEntry`: `username` required; `email`/
`first_name`/`last_name`/`password` optional identity fields; `teams`/
`team_roles`/`platform_roles` role fields). Two phases, always in this order,
fail-closed (`BundleProvisioningError` aborts the whole users phase, never a
silently-partial `succeeded`):

1. **Identity** — creates a Keycloak user only if no existing identity
   resolves by username (`importer.py::UserSubResolver`, one paginated bulk
   sweep of the target realm per run, followed by in-memory lookups) **and**
   the entry carries a `password`; no password means assumed to already exist.
2. **Role** — resolves `username` → Keycloak `sub`, then grants
   `platform_roles` (`"admin"`→`platform_admin`, `"observer"`→`platform_observer`,
   the only path that can grant a platform role to a third party) and
   `team_roles`/`teams` (direct `RebacEngine.add_relation`, bypasses the
   ordinary `team_admin`-gated grant API since the importer isn't expected to
   already hold `team_admin` on every touched team). Idempotent — re-running
   an already-reconciled bundle re-writes the same tuples with no error.

## 28. Contract Notes — MIGR-07 corpus re-vectorization (retired)

The `/knowledge-flow/v1/corpus/*` maintenance API and its dedicated Temporal
revectorization and vector-metadata repair workflows were retired with #2984.
The independent document tree and ordinary ingestion APIs remain available.
See the [migration note](../ops/migrations/retire-corpus-filesystem-mcp.md).

## 29. Contract Notes — TEAM-09 amendment, `joining_mode` narrowed to 2 states (2026-07-26, #2084)

**`JoiningMode` drops `request_only` and `closed`**, leaving `open` /
`invite_only` — see §24 for the original 4-value contract and
`FRED-TEAM-CONFIG-RFC.md` §5.1.1 for the full amendment rationale.
`request_only` depended on a notification system that was never built and
shipped with its marketplace affordance permanently disabled; `closed` never
enforced anything `invite_only` didn't (identical write-path gating, only
marketplace copy differed).

**Default changes.** `Team.joining_mode`'s default (`Team`, `TeamWithPermissions`,
the ORM column, and the personal-space synthetic team previously hardcoded to
`closed`) moves from `request_only` to `invite_only`. Every row currently in
`request_only` or `closed` is backfilled to `invite_only` by migration
`9ee7b44b0d57` — the conservative mapping, no team becomes self-service `open`
as a side effect.

**Import/export.** A platform bundle exported before this change may still
carry `request_only`/`closed` literally in its `team_metadata.joining_mode`
field; `importer.py`'s `_LEGACY_JOINING_MODES` normalizes both to
`invite_only` on import so the row never lands with a value the current
enum — and therefore any later read of it — would reject.

**Marketplace (`TeamCard`).** Collapses from 4 branches to 2: `open` shows
the self-service Join button; every other state (now only `invite_only`)
shows a static "Invite only" label. No behavior change to the `open` branch
or to `POST /teams/{team_id}/join`'s server-side gate (`joining_mode == open`,
unchanged).

## 30. Contract Notes — TEAM-10, team visibility (public/private) (2026-07-26)

**New field: `Team.visibility: TeamVisibility` (`public`/`private`, default
`public`)** — added to `Team`, `TeamWithPermissions`, `UpdateTeamRequest`.
Full design: `FRED-TEAM-CONFIG-RFC.md` §5.1.2. Gates marketplace
discoverability, a question `joining_mode` (§5.1.1/§24/§29) never answered —
`INVITE_ONLY` still means "listed, join needs an admin," not "does not
appear at all."

**Mechanism — the ReBAC `public` relation becomes conditional.** §24's
`ensure_team_public_relations` (unconditional for every team) is now called
only for `PUBLIC` teams; `PRIVATE` teams get the new, symmetric
`RebacEngine.revoke_team_public_relations` instead (same relation shape,
`delete_relations`). Both are idempotent and called from the same two
sites as before (`_list_teams` lazily on every listing, `create_team`/
`update_team` immediately) — `update_team` syncs the affected team's
relation the moment `visibility` changes, not on the next list call. A
private team is not merely unlisted: `can_read = team_member or public`
means a non-member's direct `GET /teams/{team_id}` now also 403s (no
`public`-relation path left) — `team_member`-gated access is completely
unaffected, so a private team behaves identically to a public one for its
own members.

**Interaction with `joining_mode` — downgrade, never reject.** A `PRIVATE`
team cannot be `OPEN` (self-service join onto an undiscoverable,
unreadable-to-non-members team is incoherent). `update_team` resolves the
patch's _resulting_ `visibility`/`joining_mode` (an untouched field keeps
its current stored value) and, if that combination would be
`PRIVATE`+`OPEN`, silently rewrites `joining_mode` to `INVITE_ONLY` in the
same patch — never trusts which field the client "meant" to win, and never
returns a 4xx for this combination. Frontend enforcement
(`TeamSettingsParameters`) disables the joining-mode `ButtonGroup` entirely
while `visibility === private`, so the invalid combination is unreachable
from the UI in the first place; the server-side downgrade is the
authoritative backstop.

**Default and migration.** _(Superseded 2026-08-26 — new teams default to
`PRIVATE` since #2433, see §44; accurate for its own date below.)_
`PUBLIC` for both new and pre-existing teams
(migration `8092a626d4d0`, `server_default='public'`) — preserves every
team's current unconditional marketplace presence exactly; nothing becomes
private as a side effect of this rollout. A bundle exported before this
field existed has no `visibility` key at all; `importer.py` defaults the
row to `public` on import, same reasoning.

## 31. Contract Notes — `reset-full` and `reset-rebac` teardown endpoints removed (2026-09-05)

`POST /import-export/reset-full` (removed 2026-07-27) and
`POST /import-export/reset-rebac` (test/rehearsal teardown wiping
Postgres+OpenFGA, exposed only through the now-deleted kea-specific
`KeaMigrationPage.tsx`) are both gone — neither had a general-purpose UI
consumer once the Kea→Swift cutover finished. `POST /reset` (the narrow
agents+tags+metadata-only reset used for the export→reset→import dev/test
cycle) is unaffected and remains the only reset endpoint.

## 32. Contract Notes — PROMPT-09, team-owned prompt categories (2026-07-30)

**Platform default prompts and the global `PromptCategory` enum are removed.**
Every prompt returned by the API is now a real, persisted, editable team row
— there is no more synthetic `default:{category}` id, no `is_default` field on
`PromptSummary`/`ContextPromptSummary`, and no `default_prompt_usage` table
(usage is `PromptRow.session_count` for every prompt, uniformly).

**Categories are team-owned content**, not a platform-wide taxonomy:

- new table `prompt_category` (`category_id`, `team_id`, `name`), no DB-level
  FK to `prompt` (matches every other team-scoped table in this schema)
- `prompt.category` (free string, validated only against the old fixed enum at
  the API boundary) becomes `prompt.category_id: str | None`, referencing a
  `prompt_category` row scoped to the same team; nullable — an uncategorized
  prompt is valid
- new endpoints, all under `/teams/{team_id}/prompt-categories`: `GET`/`POST`
  (`CAN_USE_TEAM_AGENTS`/`CAN_UPDATE_RESOURCES` respectively), `PUT`/`DELETE`
  on `/{category_id}` (`CAN_UPDATE_RESOURCES`)
- `DELETE` returns **409** while any prompt in the team still references the
  category — a hard block, never an automatic reassignment of the orphaned
  prompt(s)
- `POST /teams/{team_id}/prompts/{prompt_id}/promote` (copy-by-value to
  `target_team_id`) carries over `emoji`/`tags` but never `category_id` —
  the source category belongs to the source team, so it cannot resolve in
  the target team; the copy lands uncategorized (2026-08-02)

**Team creation seeds a starter kit.** `create_team` now creates, right after
the ReBAC bootstrap succeeds: 4 categories ("Création agent", "Analyse et
synthèse", "Stratégie et idéation", "Communication") and one prompt per
category. From that point on the starter kit is normal team content — any
`team_editor` can rename, edit, or delete every part of it, including the
categories themselves. Seeding is **best-effort**: unlike the ReBAC relation
writes, a seeding failure logs a warning and does not fail team creation. The
personal prompt space is **not** seeded.

**Migration (`8ca7cafc292f`)** backfills the same starter kit into every
_existing_ team that had zero prompt rows at migration time (teams that
already authored custom prompts are left untouched), migrates every existing
prompt's legacy `category` string into a real per-team category row named
after the old enum's French label, then drops `prompt.category` and
`default_prompt_usage`.

**Breaking changes:**

- `PromptSummary.category` / `ContextPromptSummary.category` /
  `CreatePromptRequest.category` / `UpdatePromptRequest.category`: the fixed
  `PromptCategory` enum becomes `category_id: str | None`
- `is_default` removed from `PromptSummary` / `ContextPromptSummary`
- `ContextPromptSummary.scope` narrows from `"personal" | "team" | "default"`
  to `"personal" | "team"`; the `text` field (only ever populated for
  `scope="default"`) is removed
- `GET /teams/{team_id}/prompts` and `GET .../prompts/context` drop the `lang`
  query param (it only ever localized the removed default-prompt catalog)
- `POST /teams/{team_id}/agent-instances/{id}/prepare-execution` drops the
  `lang` query param for the same reason

**Frontend.** Categories are fetched per-team
(`useGetTeamPromptCategoriesControlPlaneV1TeamsTeamIdPromptCategoriesGetQuery`)
— the static `promptCategories.ts` catalog (fixed id → icon/color/i18n-label
map) is deleted. Category pills/tiles use a shared hash-based fallback palette
(`hashColorIndex`, same 5-family token set already used for uncategorized
prompts) instead of per-category curated icons — categories are free-form
team content now, not a curated taxonomy. `PromptCard`/`PromptsPage` drop the
`is_default` read-only branch entirely; `canManage` is computed from
`useTeamCapabilities(team).canUpdateResources` instead of `!prompt.is_default`
(which never reflected real permissions). New `ManageCategoriesDialog`
(Créer/Éditer/Supprimer, 409 surfaced as a toast) reachable from a button in
the category filter-chips row.

---

## 33. Contract Notes — REASON-01, per-model reasoning activation (2026-07-29, #2166)

Level 2 of REASON-01 (phase 1 = levels 1–2; levels
3–4 are phase 2 and not in this change).

### New route

`PATCH /admin/capabilities/{capability_id}/reasoning`, body
`SetModelReasoningRequest { reasoning_enabled: bool }`, returning
`ModelReasoningResult { capability_id, reasoning_enabled }`. Gated on
`capability#can_manage` (org admin), the same gate as the sibling `default-on`
and `personal-scope` routes it sits next to.

**409 when the capability is not a model, or is a model with no
thinking-capable profile** (`ReasoningNotSupported`). Aptitude is declared per
profile in `models_catalog.yaml` (`supports_thinking`) and no admin action can
grant it (RFC §5.3) — storing the row anyway would persist an activation that
could never take effect, and put a control in the UI that lies about what it
does.

### Why a table and not a ReBAC relation

Reasoning has **no subject**. It answers "does this model run with reasoning",
not "who may use this model" — so it is not a permission (RFC §5.1). Building
it as a grant would mean duplicating the `capability` type's seven-relation
enablement lattice for an axis with no per-subject semantics at all. It is one
row per `kind="model"` capability id in the new `model_reasoning` table
(migration `a7c3d91f2b40`), written only through the route above.

**Per-team model authorization is untouched.** ReBAC `can_use` on
`model__<provider>__<name>` still decides who may use a model; this decides how
it runs for whoever already may (RFC §5.4). The two axes share the admin screen
and must not be confused: on the models view, "Enabled for all" is access,
"Reasoning" is behaviour.

### Absent row = OFF (RFC §5.6)

Enabling a model and enabling its reasoning are two separate admin actions, in
that order; the second is never implied by the first. A stored `false` and no
row at all are indistinguishable by construction — the store's read side returns
only enabled ids.

**Consequence, deliberate:** a deployment that ran reasoning through
`models_catalog.yaml` alone **stops reasoning at this upgrade** until an
administrator switches it on (RFC §5.6.1). Release-noted, not silent. Chosen on
safety grounds — measured 10/10 turns
with duplicate tool calls on the profile this affects — and it puts the live
per-model off switch in place _before_ levels 3–4 widen exposure to it (RFC §9).

### Contract additions

| Field                                               | On                        | Meaning                                                                                                                                                               |
| --------------------------------------------------- | ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CapabilityEnablementItem.thinking_profile_ids`     | `GET /admin/capabilities` | The model's `supports_thinking` profile ids, from the pod. **Empty ⇒ the admin row shows no reasoning control at all**                                                |
| `CapabilityEnablementItem.reasoning_enabled`        | `GET /admin/capabilities` | Current activation; `false` when no row is stored                                                                                                                     |
| `CapabilityEnablementItem.model_display_name`       | `GET /admin/capabilities` | Effective display name. A saved administrator override takes priority over the pod catalog label; `name` remains the upstream wire id. |
| `CapabilityEnablementItem.model_display_name_override` | `GET /admin/capabilities` | Saved administrator label, if any. The admin UI edits this value and can clear it to restore the pod label or identifier fallback. |
| `CapabilityEnablementItem.model_context_window_tokens`, `model_max_input_tokens`, `model_max_output_tokens` | `GET /admin/capabilities` | Optional advisory token limits from the pod inventory. Missing metadata renders no value and never changes enablement. |
| `CapabilityCatalogEntry.model_thinking_profile_ids` | catalog projection        | Carried verbatim from `GET /agents/models-catalog`, same as `model_profile_ids`. Absent on a pre-REASON-01 pod ⇒ reads as "cannot reason", the safe direction         |
| `ExecutionPreparation.reasoning_enabled_model_ids`  | prepare-execution         | The activation snapshot the runtime enforces against                                                                                                                  |

### Delivery to the runtime

`ExecutionPreparation.reasoning_enabled_model_ids` is still returned at session
prep, for the frontend to render the composer control's initial state. It is
**not**, however, what the runtime enforces against per turn (updated
2026-08-01): `ManagedAgentRuntimeBinding.reasoning_enabled_model_ids` — resolved
fresh on every turn's own `GET /teams/{team_id}/agent-instances/{id}/runtime`
call, from the same store — is what `RoutedChatModelFactory` strips reasoning
settings against. The runtime-binding call already happens once per turn to
resolve the instance's tuning and team-capability settings, so this piggybacks
on it rather than adding a new round trip. This closes a gap where a session
that stayed open past an admin's platform-wide toggle would keep reasoning
active for the rest of that session: the enforced value is now current as of
the next turn, not the next session.

`chat_default_profile_id`/`agent_profile_overrides` are unaffected by this
change and remain resolved once at session prep and forwarded by the frontend
unchanged — routing-profile choice is a cost/comfort lever already bounded by
the per-turn model authorization check, not an admin control, so the same
freshness requirement does not apply to it. The platform-wide `chat` model
binding (§40, issue #2365) is a fourth, unrelated field that _does_ get the
freshness treatment — see `RUNTIME-EXECUTION-CONTRACT.md` §8.55.

### Addendum — REASON-01 phase 2, reasoning is an agent property (2026-07-30)

**2026-10-09 — retired by §63.** The per-agent offer and default below, and
the Amendment B, Capabilities-tab and #2473 addenda, no longer apply: the
platform activation alone gates reasoning, and the team sets per-model defaults.

Levels 3-4 shipped (`RUNTIME-EXECUTION-CONTRACT.md` §8.30). Reasoning is **not**
a capability (RFC §15, Amendment A) — it was built as one and withdrawn before
release, because an agent does not _use_ reasoning the way it uses a tool.

### Contract additions

| Field                | On                                                                                                | Meaning                                                                                                         |
| -------------------- | ------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `reasoning_enabled`  | `CreateAgentInstanceRequest` (default `False`), `UpdateAgentInstanceRequest` (`None` = unchanged) | Level 3: does this agent offer the composer's reasoning toggle                                                  |
| `reasoning_enabled`  | `ManagedAgentInstanceSummary`                                                                     | Current setting, so the edit and duplicate flows can hydrate it                                                 |
| `reasoning_enabled`  | `ManagedAgentTuning`                                                                              | Where it is persisted — a plain agent property beside `role`/`description`, **not** a `capability_config` slice |
| `reasoning_disabled` | `CapabilityDefaultOnResult`                                                                       | True when switching this **model** off also switched its reasoning off (RFC §5.7, 2026-07-30)                   |

`UpdateAgentInstanceRequest.reasoning_enabled` follows the same "omit means
unchanged" convention as `role` and `usage_statement`, so a partial update such
as the enable/disable toggle cannot silently switch an agent's reasoning offer
off.

**`reasoning_enabled` on the tuning is a security-relevant field, not a UI hint.**
The runtime resolves it server-side through
`GET /teams/{team_id}/agent-instances/{id}/runtime` and intersects it into the
reasoning ceiling it enforces (`RUNTIME-EXECUTION-CONTRACT.md` §8.30, RFC §14.5).
Dropping it from that binding response would silently re-open level 3.

### Switching a model off switches its reasoning off (RFC §5.7)

`PATCH /admin/capabilities/{id}/default-on` with `default_on: false` on a
`kind="model"` capability now also clears a stored `reasoning_enabled` for that
model, and reports it on `CapabilityDefaultOnResult.reasoning_disabled`. One
direction only — enabling a model still never enables its reasoning (§5.4). No
row is written when none existed: an absent row and a stored `false` are the same
state, so the cascade must not stamp `false` rows across the table.

### The composer control is emitted by the PLATFORM

`prepare-execution` appends the `reasoning_toggle` descriptor itself
(`_platform_reasoning_control`) instead of a capability producing it. Two
consequences worth stating:

1. **`ChatControlDescriptor.capability_id` now has a reserved value**,
   `PLATFORM_CHAT_CONTROL_OWNER = "platform"`. Before this, every chat control
   came from a capability (`docs/swift/capabilities/AUTHORING.md`); that statement is no
   longer true. The frontend needed no change — its registry already falls back
   to the capability-agnostic stock kit by widget id when no plugin claims the
   `(capability_id, widget)` pair.
2. **The value does not travel back on `turn_options`.** It rides
   `RuntimeContext.reasoning` like `search_policy` and `search_rag_scope`, which
   is what a per-turn platform chat option has always used.

### Addendum — REASON-01 Amendment B, the author seeds the toggle (2026-07-30, #2175)

`params.default` on the emitted `reasoning_toggle` descriptor was hardcoded
`False`; it is now the agent's own `reasoning_default_on` (RFC §16).

| Field                  | On                                                                                                | Meaning                                                                                   |
| ---------------------- | ------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `reasoning_default_on` | `CreateAgentInstanceRequest` (default `False`), `UpdateAgentInstanceRequest` (`None` = unchanged) | Does a new conversation start with the composer's reasoning toggle already on             |
| `reasoning_default_on` | `ManagedAgentInstanceSummary`                                                                     | Current setting, so the edit and duplicate flows hydrate it like `reasoning_enabled`      |
| `reasoning_default_on` | `ManagedAgentTuning`                                                                              | Where it is persisted — beside `reasoning_enabled`, still not a `capability_config` slice |

**This is a seed, not a gate, and the distinction is the contract.** §8's gates
are evaluated first and unchanged: with the offer off, or no model reasoning
platform-wide, **no descriptor is emitted at all** regardless of this field. A
stored `true` under a withdrawn offer is inert, never a back door that leaves
reasoning on for users.

**The two reasoning fields never write each other.** `reasoning_enabled: false`
does not clear `reasoning_default_on` — deliberately, so an author who withdraws
the offer and later restores it recovers their default instead of silently
reverting to off. Clients submit both fields independently; the "omit means
unchanged" convention applies to each on `UpdateAgentInstanceRequest`.

Unlike `reasoning_enabled`, this field is **not** security-relevant: it never
reaches the runtime binding and cannot widen the enforced ceiling (levels 1-2 ∩
level 3). It only decides where a switch the user still controls starts.

### §8 diagnosability — the control is absent, never inert

RFC §8 requires the composer control to be **absent** whenever an upstream gate
is closed: four gates stand between a user and a reasoning turn and three are
invisible from the chat page, so a present-but-dead toggle produces the support
ticket "I turned reasoning on and nothing happened" with no way to tell which
gate blocked. `_platform_reasoning_control` returns `None` when the agent does
not offer reasoning, or when no model has its reasoning enabled platform-wide.

**No catalog fetch is needed on this send path**, because the write path already
guarantees the aptitude gate: `PATCH /admin/capabilities/{id}/reasoning` 409s
(`ReasoningNotSupported`) for a model with no `supports_thinking` profile, so a
stored enabled row can only ever name a reasoning-capable model.

**Deliberately not narrowed to the profile the turn will route to.** Routing
resolves a profile per _operation_ at runtime while chat controls are computed
once per session (RFC §12 q3). Erring toward under-hiding — showing a control a
later operation might not honour — beats over-hiding one that would have worked.

### Addendum — the toggle's form location is the Capabilities tab (2026-08-02)

The level-3 offer toggle and Amendment B's `reasoning_default_on` render inside
the agent form's **Capabilities tab** (renamed from Tools), through the same
generalized `CapabilityCard` component every real capability uses (`name`/
`description`/`checked`/`onToggle` plus an optional `subForm` slot for the
nested default-on switch) — not a reasoning-specific component, and not the
General section it lived in briefly beforehand. This is a form-placement
change only: `AgentTuning.reasoning_enabled`/`reasoning_default_on` remain
plain agent properties (no `ConfigModel`, no `TurnOptionsModel`, no
middleware), enforced at the single `build_for_chat` point as before.

### Addendum — a template declares its reasoning defaults (2026-08-28, #2473)

Both reasoning fields were settable **per agent instance only**: whoever filled
in the creation form decided them, and a template had no way to say "this
agent's job needs reasoning". Amendment B's own title says "let an agent
**author** preselect reasoning ON", but the author had no surface to do it from
— the SDK's `AgentTuning` did not even declare `reasoning_default_on`. #2473
closes that gap.

| Field                                       | On                                   | Meaning                                                                                     |
| ------------------------------------------- | ------------------------------------ | ------------------------------------------------------------------------------------------- |
| `reasoning_enabled`, `reasoning_default_on` | `AgentDefinition` (fred-sdk)         | What a template DECLARES; both default `False`                                              |
| `reasoning_enabled`, `reasoning_default_on` | `AgentTuning` / pod `default_tuning` | How the declaration reaches control-plane — `_definition_to_agent_tuning` now projects both |
| `reasoning_enabled`, `reasoning_default_on` | `AgentTemplateSummary`               | What the agent-creation form reads to pre-tick its Reasoning card                           |

**A seed, not a gate — the same contract Amendment B set.** The form pre-ticks
from the template exactly as `default_capability_ids` pre-ticks capabilities
(#1974); the operator may untick either before saving, and enrollment keeps
overwriting both from the request, so the form stays authoritative once shown.

**The pre-tick is unconditional, and that is deliberate.** It does not consult
`reasoning_enabled_model_ids`. This copies existing behaviour rather than adding
any: the form's Reasoning card is already rendered unconditionally and the form
has never read the platform gate. Levels 1-2 stay enforced live on the send path
(`_platform_reasoning_control`, `build_for_chat`), so a declared `True` on a
deployment where no model has its reasoning enabled is simply inert — no
descriptor emitted — precisely as a hand-ticked `True` is today, and the control
reappears if an admin later enables a model. Suppressing the pre-tick instead
would make it vanish according to platform state invisible from that form, which
is the confusion §8's absent-not-inert rule exists to prevent.

**No migration.** `ManagedAgentTuning` already carried both fields with `False`
defaults, so stored rows and pods predating #2473 deserialize unchanged and
report both `False`. Only NEW instances of a declaring template are affected;
existing instances do not gain their template's reasoning defaults retroactively
(the same boundary `materialize_default_capability_selections` draws for
capabilities).

First adopter: `platform_ops` (#2458) declares both `True` — a diagnostic agent
whose turns are inherently multi-step.

---

## 34. Contract Notes — `prepare_execution` session ownership check (2026-07-31)

**Gap found and closed.** `prepare_execution` (`product/service.py`) accepts
an optional `session_id` and, when present, resolves that session's
`context_prompt_ids` into `context_prompt_text` for the returned
`ExecutionPreparation`. The session row was loaded via
`SessionMetadataStore.get(session_id)` — a raw, unscoped primary-key fetch —
with **no check** that the resolved session belonged to the calling user,
the requested `team_id`, or the requested `agent_instance_id`. The sibling
`get_session` (same file) already guards its identical raw fetch with a
`record.team_id != team_id` check; `prepare_execution` never applied that
idiom. Exploitability was accidentally limited (prompt _text_ resolution is
scoped to the caller's own team/personal team, not the session's team, so a
foreign-team session's prompt ids resolved to nothing) but the gap was real
and untested.

**Fix.** `prepare_execution` now rejects (`ExecutionPreparationError`, 404,
generic message — deliberately identical whether `session_id` is unknown or
belongs to another user/team/agent instance, so the error itself carries no
existence oracle) whenever a supplied `session_id` does not resolve to a
session owned by the same `user_id` and `team_id`, and — only when the
session was actually scoped to an instance at creation (`agent_instance_id`
is optional on `CreateSessionRequest`) — the same `agent_instance_id`. An
agent-agnostic session (created with no `agent_instance_id`) is unaffected
and matches any instance the same user/team requests.

**Behavior change to note:** previously, a `session_id` that did not resolve
at all (typo, deleted session, race with an in-flight creation) was silently
treated as "no context prompt" and the turn still executed. It now rejects
the whole `prepare_execution` call instead. This is intentional and expected
to be safe in practice: the frontend's session-write barrier
(`useManagedChat.ts`'s `flushSessionWrites`) is fixed in the same change to
block `send()` until the session row is confirmed created, so by the time
`prepare_execution` is called with a `session_id`, that session should
already exist.

---

## 35. Contract Notes — CTRLP-12, conversation erasure & team-governed retention (2026-07-24)

Deleting a conversation provably erases it across every store. A team may set a
retention window during which a deleted conversation survives — hidden from
users but available to the team for agent evaluation — after which it is
automatically and provably erased by an authenticated background worker.

**Erasure fan-out (`ConversationErasureService.erase_session`).** Store order
is fixed by dependency: attachments/Knowledge-Flow and KPI first
(independent), then the runtime checkpoint, runtime conversation filesystem,
and runtime transcript in that order (the runtime proves checkpoint and
filesystem ownership via the transcript), then the `session_metadata` row
**last** — so a retry can always re-resolve and finish. The filesystem step
idempotently purges both `scratchpad` and `.deep`. Before transcript deletion,
Knowledge Flow also removes the owner's `outputs/<session>/` and
`spreadsheets/<session>/` trees, including previews. Control Plane calls the
internal Office deletion route with its service identity for ordinary managed
sessions. The runtime already calls it for forks. Knowledge Flow requires
`trace_erasing=true` and derives the workspace from the locked session's
persisted team, agent and owner. A failure skips transcript
deletion and preserves metadata for retry. Returns an
`ErasureReceipt` (per store: count, ok, error); `receipt.ok` is true only when
every touched store erased cleanly. Idempotent and retry-safe: re-running
after a partial failure converges to full erasure, no store left orphaned, no
queue entry stuck.

**Two delete modes, one path.** The delete button and the lifecycle worker
both call `erase_session`. Immediate (default): the button runs full erasure
now, using the caller's identity. Deferred (when the conversation's space has
a window): the button hides the conversation (`session_metadata.deleted_at`)
and enqueues a `USER_DELETED` purge-queue entry due at `now + window`; the
lifecycle worker erases at expiry and marks the entry done only on
`receipt.ok` — a partial receipt leaves it queued for a later, convergent
retry.

**Retention is team-governed and bounded.** `team_delete_grace` and
`max_idle` are nullable columns on `team_metadata` (plus
`retention_updated_by` for audit) — no separate table — read/written through
the existing `GET`/`PATCH /teams/{id}`. Each value is clamped to a platform
cap (`> cap` → 422); the cap is a ceiling, not a default window — a team that
sets nothing deletes immediately. Personal-space conversations use a
platform-set `personal_delete_grace` (security/post-incident, not
user-shortenable). Retention round-trips through platform export/import
(`team_metadata` is bundled); conversation/runtime delete state
(`session_metadata.deleted_at`, checkpoint-owner rows) is explicitly excluded
— conversations are never platform-migrated.

**Server-initiated erasure is authenticated, never unauthenticated.** The
expiry worker has no user token, so the control-plane mints a
client-credentials service token for its own `control-plane` Keycloak service
account. The runtime checkpoint-delete, conversation-filesystem-delete,
runtime history-delete, and Knowledge-Flow delete endpoints recognize the org-level
`can_manage_platform` permission and waive the per-user **ownership** check
for that principal — authentication itself is never waived. This reuses the
existing platform-admin permission; it forks no second bypass.

**Runtime resolution survives agent-instance deletion (fixed 2026-07-24,
issue #2089).** `session_metadata` carries an internal-only
`source_runtime_id`, captured once at `create_session` time from the
(then-certainly-live) agent instance. `_resolve_runtime_base_url` resolves the
runtime from this stored column first, falling back to the live
agent-instance lookup only for pre-migration rows. Before this fix, deleting
an agent instance permanently orphaned erasure for every session that had
used it — resolution went exclusively through the instance row, which
`unenroll_agent_instance` (a local metadata delete) does not preserve and
never tears down the corresponding runtime checkpoint/history data itself.

**Member-removal erasure is observable (CTRLP-13, shipped).**
`remove_team_member` enqueues each removed user's conversations
(`LifecycleTrigger.MEMBER_REMOVED`) **and** calls `schedule_erasure_task`, so
the erasure surfaces on the admin task/activity surface exactly like a
user-initiated delete — no invisible scheduled work.

**Open (tracked as GitHub issue #2151, P0):** `max_idle` is validated,
clamped, stored, and displayed, but no sweeper enforces it yet — there is no
`IDLE_EXPIRED` `LifecycleTrigger`, no enqueue pass, and no production writer
for `last_activity_at`. The team-settings control for idle expiry does not
yet do anything.

**Evaluation authorization:** the evaluation endpoints enforce ReBAC —
`CAN_READ` to view, `CAN_UPDATE_AGENTS` to create/cancel,
`CAN_READ_CONVERSATIONS` to evaluate real conversations.

**Identity stays pseudonymized:** stored `user_id` is the Keycloak `sub`; no
email lands in any conversation store.

## 36. Contract Notes — KPI preset endpoints & authorization (OBSERV-02) (2026-07-26)

**2026-10-28 - superseded by §74** for parameters, authorization and the preset list;
the paragraphs below describe the earlier contract where they differ.

Product/business analytics (active users, sessions, agent usage, tokens,
storage) live entirely in `fred-control-plane`, backed by the shared
OpenSearch KPI store every user-facing backend writes to via a request
middleware (`api.request_latency_ms`, dims `user_id`/`route`/`method`/
`http_status`/`latency_ms`; no `team_id` or `groups` — team context is added
only at domain-level `KPIWriter` call sites that already have a stable
`team_id`, never parsed from the request body, which would break streaming
endpoints). Infrastructure/ops metrics (CPU, memory, cluster health) stay in
Grafana — explicitly out of scope here.

**Endpoint:** `GET /control-plane/v1/kpi-presets/<name>` — each preset is a
`PresetDef` auto-mounted by a registry (`control_plane_backend/kpi/`). The
client sends only a preset name + safe typed parameters (date range,
granularity, optional `team_id`); the backend owns all query logic and
returns shaped data, never raw OpenSearch response objects. Presets are an
explicit allow-list — an unknown name is 400.

**Authorization scope is injected server-side, never client-controlled:**

```
Platform-wide preset, no team_id:      Check(user, can_observe_platform, organization)
Platform-wide, admin-only widgets:     Check(user, can_manage_platform, organization)
Team-scoped preset, team_id given:     Check(user, can_read_members, team:<team_id>)
                                        → filter WHERE dims.team_id = team_id
Personal preset:                       inject WHERE dims.user_id = requesting_user.uid
                                        (no OpenFGA call needed)
```

`can_read_members` is already satisfied by `team_admin`/`team_editor`/
`team_analyst`; a plain `team_member` is not — the team dashboard is not part
of the plain-member experience (which still gets its own personal dashboard,
`user_id`-scoped). Existing platform-wide presets gained an optional
`team_id` parameter with this second authorization branch rather than being
forked into parallel `team_*` handlers — one query shape, two scopes.

**Green/cost metrics** ride the same token-usage presets, computed
server-side from a static, hand-maintained `model_impact_factors.yaml`
(`libs/fred-core`, keyed by `model_name`, `default` fallback row) alongside
the raw token count in one query: CO₂e and kWh are shown everywhere token
usage is shown (required columns); a $ estimate is optional/collapsible.
Both are labeled "estimated" — not billing- or measurement-grade.

**No new settings surface.** Storage quota
(`TeamMetadata.max_resources_storage_size`/`current_resources_storage_size`)
and retention (`team_delete_grace`/`max_idle`, §35) already existed before
this work — the `storage_by_team` preset reads `TeamMetadataStore` directly,
no new table or endpoint. The one narrow, non-blocking gap:
`max_resources_storage_size` is not yet in `TeamMetadataPatch`, so there is
no per-team UI override, only the platform-wide config default.

**No embedded Activités panel (reverted 2026-07-30).** An earlier iteration
embedded the `TaskActivity` organism inline in these dashboards
(`AnalyticsPage`'s admin section, `TeamUsagePage`'s editor/admin sections).
Live review found this duplicated the dedicated Activity surfaces one click
away (`/admin/tasks`, `/team/:teamId/settings/activity`) with no
acknowledgement affordance, so the embeds were removed — `TaskActivity`
itself and the two dedicated tabs are untouched; these dashboards link to
them rather than re-render them. See `TASK-EVENT-STREAM-RFC.md` §2.10 for the
task-acknowledgement mechanism the dedicated tabs use (`POST /tasks/{id}/ack`).
Models-as-capability (`kind="model"` catalog projection, model-routing
fail-closed enforcement) is specified above, not repeated here.

**`team_activity_summary` preset retired (2026-08-08).** Once the embedded
panel above was gone, this preset's only consumer (`TeamUsagePage`'s
Activités trend) had none left — endpoint, response model, and generated
client removed outright. The dedicated Activity surfaces (`/admin/tasks`,
`/team/:teamId/settings/activity`) remain the canonical, ack-capable place
for this data; no replacement preset was added.

**`top_agents_by_conversations` series carry their owning team (2026-09-03).**
Agent instance names are unique within a team but not across teams, and the chart's previous
tie-breaker was a truncated instance id - unreadable in a cross-team ranking.
Each series label is now `"<agent name> - <team name>"`, resolved through the
same `TeamMetadataStore` lookup `top_teams_by_sessions` uses (now shared as
`kpi.presets.team_names.resolve_team_names` - its own module, so `kpi/utils.py`
stays the stdlib-only leaf ten presets import for `resolve_interval`). A team
whose registry row is gone falls back to its raw id, logged so a store outage
is not mistaken for a deleted team. Personal spaces are never qualified: their
scope id embeds the owner's uid and has no registry row. A team-scoped request
keeps bare names. Response model and route are unchanged - only the string
values inside `series`/`rows`.

## 37. Contract Notes — TEAM-05, team routing policy (2026-07-30, issue #2118; simplified 2026-08, `llm-routing-simplify`)

**2026-10-09 — amended by §63.** Per-agent overrides removed, team disabled
models and reasoning defaults added, write gate narrowed to `team_admin`. The
data model, resolution, authorization and frontend paragraphs below describe
the pre-§63 policy where they mention `agent_profile_overrides` or
`team_editor` writes.

**2026-08-16 — chat profile typing (#2365).** The pod catalog now projects
`model_chat_profile_ids` explicitly alongside the complete
`model_profile_ids` inventory. Team picker, universal multi-pod intersection,
and write validation consume the chat subset only. This closes the case where
a known non-chat profile could be saved into `chat_default_profile_id` and
then ignored by the runtime; profile-id naming remains non-semantic.

A team (or personal space) chooses which of the models already available to
it (`can_use`-enabled, see above) is the default for managed execution, and
may override that default for specific agents. This feature never grants new
model access — it only lets the holder of existing access express a
preference among it. Runtime-side merge/fail-closed rules are
`RUNTIME-EXECUTION-CONTRACT.md` §8.32; this section is the product/data/API
contract.

**Data model** (`TeamRoutingPolicy`): `team_id`, `version`,
`chat_default_profile_id: str | None`, `agent_profile_overrides: dict[str,
str]` — a flat `agent_id -> profile_id` map, one profile per agent. `null`
`chat_default_profile_id` means "use the runtime catalog default." There is
no separate rule/operation/purpose concept: a `dict` key is structurally
unique, so there is nothing to disambiguate at write time and nothing that
can collide.

**Resolution (deterministic two-step fallback, no specificity scoring):**
`agent_profile_overrides.get(agent_id)` if the agent has an override, else
`chat_default_profile_id` if set, else the runtime catalog default for
capability `chat`. `resolve_team_override` (fred-runtime) is exactly this
lookup — there is no tie to break, since a dict key maps to exactly one
value.

**Write-time validation** (`PATCH /teams/{team_id}/routing-policy`) rejects
any referenced profile (from `chat_default_profile_id` or any
`agent_profile_overrides` value) whose derived capability id
(`model_capability_id(provider, name)` — coarser-grained than a profile id,
since two profiles can share one `(provider, name)`) is not currently
`can_use`-enabled for the team, or not present on **every pod the team's own
agent instances actually run on**
(`capabilities/catalog.py::universally_available_chat_model_profile_ids`,
intersection — not the union this section's admission catalog uses, since
whichever of the team's own pods serves a turn must resolve the chosen
profile). Each `AgentInstance` is pinned to one pod for its life, so a pod
this team has no instance on is out of scope; a team with no instances yet
falls back to every enabled pod. The check is best-effort per relevant pod —
an unreachable pod is skipped, not treated as failing every team's write —
since genuine drift is still caught at the moment it would matter by
`RoutedChatModelFactory.select` (fred-runtime) failing closed with
`TeamRoutingProfileDriftError`. The same profile id must also map to the same
model capability id (`provider`, `name`) on every pod in scope; equal names
with different concrete meanings are excluded. Only ids in each pod's
explicit `model_chat_profile_ids` subset are eligible; a known
language/embedding/image profile is invalid for this chat-only policy. The
`available-models` picker (§ below) applies the same intersection filter, so
it never offers what the write would reject.

**Authorization:** read — `team_admin`, `team_editor`, `team_analyst` (a
plain `team_member` is denied); write — `team_editor` only.
`team_admin`/`team_editor` are orthogonal, not hierarchical
(`platform/REBAC.md`) — `team_admin` has zero write authority here and can
only constrain indirectly via model enablement (a platform-admin lever). A
personal team's owner already holds `team_editor` unconditionally, so the
same endpoint serves personal spaces with no special-casing.

**API:** `GET`/`PATCH /control-plane/v1/teams/{team_id}/routing-policy`
(`PATCH` is a full typed replacement); `GET
/teams/{team_id}/routing-policy/available-models` (#2167) — a team-facing
read endpoint distinct from the platform-admin-only
`CapabilityTeamMatrixDrawer` data, sharing the same `team_admin`/`team_editor`
read gate and the same catalog-aggregation + `usable_capability_ids`
building blocks the write path validates against.

**Frontend:** `TeamSettingsRouting` — one panel (team settings "Routing"
entry, gated on `canUpdateResources`/`team_editor`, reused unconditionally
for personal spaces), a picker for `chat_default_profile_id` plus
zero-or-more per-agent override rows, both scoped to
enabled+universally-available profiles. A profile referenced by a stored
policy that has since become unavailable still renders as a selectable
option, flagged rather than silently dropped. `team_admin` sees the same
panel with every input disabled (read-only), not a second component.

**Explicit non-goals (V1):** per-user routing inside a shared multi-member
team (distinct from personal-space support, which is just a team routing
policy scoped to a one-member team), model temperature/timeout tuning, a
per-message composer picker (**reversed 2026-10-09, §63**), direct
`models_catalog.yaml` editing from the product. Per-agent routing
(`agent_profile_overrides`) was in scope until §63 replaced it with the
instance recommended model.

## 38. Contract Notes — team image renamed banner → avatar (2026-08-08, #2300)

The per-team uploaded image is now a **square avatar**, not a wide banner.
The rename is API-surface deep but stops short of the database:

- **Read field:** `Team.avatar_image_url` (was `banner_image_url`) — on the base
  `Team`, so it rides on `bootstrap.available_teams`, `GET /teams`,
  `GET /teams/{id}` alike. Presigned URL (or a stored absolute URL) to the
  team's avatar object, or `null`.
- **Write field:** `UpdateTeamRequest.avatar_image_url` (was `banner_image_url`).
- **Upload route:** `POST /control-plane/v1/teams/{team_id}/avatar` (was
  `/banner`) — multipart, max 5 MB, JPEG/PNG/WebP. Handler `upload_team_avatar`,
  error `AvatarUploadError`.
- **Storage layer unchanged (Option A):** the DB column and the `fred_core`
  `TeamMetadata`/`TeamMetadataPatch` fields keep their legacy
  `banner_object_storage_key` / `banner_image_url` names — no migration. The
  control-plane `update_team` bridges the public `avatar_image_url` write field
  to the storage layer's `banner_image_url` before persisting. New avatar
  objects are stored under `teams/{id}/avatar-<uuid>.<ext>`.

The frontend uploads the image through an in-app square crop editor that
exports a bounded 512×512 WebP, so avatars are small regardless of the source
image (a backend image-resize safety net remains a follow-up).

---

## 39. Contract Notes — PROMPT-06, prompts marketplace (2026-08-10, #2317)

The global prompts marketplace ("Prompts de la communauté") shipped as a **live
visibility flag**, not a published snapshot. This is a deliberate change from
the original PROMPT-06 sketch (which proposed a separate frozen snapshot); the
snapshot machinery was unnecessary because nothing persistently references a
published row. Durable design: `docs/swift/design/PROMPTS.md` §6.1.

**Model.** New `PromptRow.published: bool` (default `false`; migration
`0dd1e72106af`, `server_default false`), surfaced on `PromptSummary` /
`PromptDetail`. Publishing shows the team's own live row on the marketplace:
edits propagate immediately and `session_count` is shared between origin-team
and external usage (total, global usage). Import resets the counter (copy-by-value).

**New types.** `MarketplacePromptSummary` (= `PromptSummary` + `team_id` +
`team_name`; preview only, no full text), `MarketplacePromptDetail`
(= `PromptDetail` + `team_name`; full text), `MarketplaceImportRequest
{ target_team_ids }`, `MarketplaceImportResponse { results: [{ team_id,
prompt?, error? }] }`.

**Endpoints.**

- `POST /control-plane/v1/teams/{team_id}/prompts/{prompt_id}/publish` and
  `.../unpublish` — flip the flag; `can_update_resources` on the author team.
  Publishing a personal-space prompt is rejected (400).
- `GET /control-plane/v1/marketplace/prompts` — every published prompt across
  all teams, `session_count` DESC, each with `team_name`, **preview text only**
  (the listing payload stays small however many prompts are published). Any
  authenticated user; **not team-scoped** (the first prompt read that
  intentionally bypasses team membership, gated only on the `published` flag).
- `GET /control-plane/v1/marketplace/prompts/{prompt_id}` — one published
  prompt's full text (`MarketplacePromptDetail`), fetched on demand when a card
  is opened. Any authenticated user; published prompts only (else 404).
- `POST /control-plane/v1/marketplace/prompts/{prompt_id}/use` — increment the
  shared counter without team membership; published prompts only (else 404).
- `POST /control-plane/v1/marketplace/prompts/{prompt_id}/import` — copy-by-value
  into each `target_team_ids` the caller can edit. Targets are deduped and
  imported **concurrently**; each is authorized independently
  (`can_update_resources`), and an unauthorized/unknown target yields a
  per-target `error` rather than failing the whole request. Name collisions in a
  target team are avoided with an `_imported-N` suffix.

**Deferred:** no moderation surface in v1. Unpublish is available to editors of
the author team, including directly from the marketplace (UX convenience).

---

## 40. Contract Notes — runtime chat-input policy projection (2026-08-12, issue #2253)

`ExecutionPreparation.max_chat_input_chars: int | null` is an optional,
read-only projection of the selected runtime pod's deployment policy. Runtime
`/agents/templates` publishes the value per template because it is pod-scoped;
control-plane reads it from the same template response already used to resolve
capability metadata. One preparation therefore performs no additional runtime
request, stores no duplicate setting, and introduces no cache.

The field remains optional for rolling compatibility with older runtime pods.
When absent, control-plane omits it from the serialized preparation and managed
chat omits its counter; the runtime backend remains the enforcement boundary.
Control-plane does not interpret, override, or persist the value and does not
apply a second chat-message validator.

## 40. Contract Notes — platform-wide chat model binding (2026-08-15, issue #2365)

An org-admin can assert one authoritative `(provider, name, settings)`
binding for the `chat` capability that overrides whatever every runtime pod
would otherwise resolve locally — the concrete lever for a deployment where
the operator knows what's actually reachable/licensed and no pod's shipped
catalog does. Runtime-side precedence, ReBAC exemption, and the trusted
per-turn resolution channel are `RUNTIME-EXECUTION-CONTRACT.md` §8.55; this
section is the product/data/API/persistence contract.

**Chat-only in V1.** `PlatformModelBinding.model_capability` is a
route-local `Literal["chat"]` constant, not the global `ModelCapability`
enum — `language`/`embedding`/`image` have no production consumer and are
not representable through this API. At most one row ever exists, enforced
by a database `CHECK (model_capability = 'chat')` constraint (not just
application code), so the store/service path structurally cannot insert a
`language`/`embedding`/`image` row. An absent row means unset — there is no
natural "off" value for a `(provider, name)` pair, so "clear this binding"
is row deletion, not a stored `false`.

**Settings boundary** (`ModelBindingSettings`, `fred-sdk`). A strict, typed
allowlist (`extra="forbid"`) — every field is a named generation knob
evidenced by `fred_core.model.factory.get_model()`, never an open
`dict[str, Any]`. Guarantees, precisely: no credential-designated field
(`api_key`, `token`, ...) and no generic auth/header/cookie/client
passthrough container exist to receive one; any key outside the named
allowlist is rejected, and every URL-typed field rejects non-`http(s)`
schemes and userinfo (`user:pass@host`); numeric/boolean fields are strict
(no `"4096"` → `4096`, no `1` → `True`) and range-checked, never silently
coerced. What it does **not** do: inspect whether an arbitrary _value_
placed in an allowed field is itself a secret — operators must never place
a credential in an allowed value, this only closes the field-shape channel.
`provider` is restricted to `fred_core.model.models.ModelProvider` (closed
JSON Schema `enum`, published on the generated OpenAPI/TypeScript client —
never a hand-maintained duplicate list), and a provider with additional
required settings (`azure-openai`, `azure-apim`, `vertex-ai`,
`vertex-ai-model-garden`) is validated against those exact requirements
before persistence — a binding a provider could never actually construct
against is rejected at write time, not left to fail at runtime model
construction on every subsequent managed turn. `timeout`/`http_client_limits`
are deliberately absent (see §8.55); `request_timeout` is present and
applied fresh per model construction.

**Persistence** (`platform_model_binding` table,
`PlatformModelBindingStore`). Every read re-validates the row through
`ModelBinding` — a row that bypassed the store's own writer (or predates a
contract tightening) fails closed on `get()`, not just at write time. `set()`
retries once on the concurrent first-insert race (two admins, or a client
retry, both observing no row and both attempting an insert on the single-row
primary key) rather than surfacing a raw `IntegrityError` as a bare 500.

**Authorization:** `GET` uses `organization_authz.require_manage_capabilities`
(`organization#can_manage_capabilities`, §51). `PUT` and `DELETE` require
`can_manage_platform`, since advanced binding settings can redirect a pod's
provider credential to a new host. The binding has no team dimension.

**API:** `GET`/`PUT`/`DELETE /control-plane/v1/admin/platform/model-bindings`
— no `{model_capability}` path segment (chat-only, nothing to select
between). `GET`/`PUT`/`DELETE` all return `PlatformModelBinding`
(`binding: ModelBinding | None`, `updated_by`, `updated_at`);
`response_model_exclude_none=True` omits an unset `binding` rather than
serializing `null`. `PUT`'s body is `SetPlatformModelBindingRequest{binding:
ModelBinding}` — `ModelBinding`'s own validators (provider enum,
provider-required-settings, `ModelBindingSettings`) fire at request-parsing
time, before this route's authz even runs, so a 422 on a bad binding never
reaches the store.

**Frontend:** `PlatformModelBindingsPanel` — an `InlineDrawer` opened from
`FeaturesPage`'s Models tab, sibling to `CapabilityTeamMatrixDrawer`.
Renders exactly one row (chat), never a 4-capability list. Settings are
edited as raw JSON text (not a key/value rows editor, since
`ModelBindingSettings` is a strict typed shape a rows editor storing
`string` per row cannot represent without lossy coercion) — the editor
parses explicitly, reports invalid JSON inline, and only submits a parsed
JSON object; the server's strict settings contract remains the actual
security boundary, the editor does not re-implement a client-side
credential-key check. Component UX detail: `COMPONENT-UX.md`.

**Explicit non-goals (V1):** `language`/`embedding`/`image` capability
bindings, process-wide transport tuning through this binding (stays
pod-local in `models_catalog.yaml`), dynamic shared-client pool
replacement, a browser-forwarded or session-snapshot resolution channel —
the binding is trusted and resolved fresh per turn, server-to-server, by
design (§8.55), never forwarded through the client the way
`chat_default_profile_id`/`agent_profile_overrides` are.

## 41. Contract Notes — the composer's effective chat model (2026-08-17, issue #2387)

**Problem.** The composer named the model whose _reasoning_ was enabled
platform-wide (§40 / REASON-01 §7), not the one the turn routes to. With a
platform binding or any override in force, it displayed a model that was not
answering.

The justification recorded in `_platform_reasoning_control`'s docstring rested
on two premises, both of which had become false: that routing "resolves per
_operation_ at runtime" (operations were removed by #2365) and that "chat
controls are computed once per session" (prepare-execution returns a fresh
`chat_controls` on every send).

**New endpoint.**

    GET /control-plane/v1/teams/{team_id}/routing-policy/effective-chat-model
        ?agent_instance_id={id}
    → EffectiveChatModel

| Field               | Meaning                                                                                                                                       |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`              | The concrete model name. All model fields are `None` together, meaning nothing resolved.                                                      |
| `display_name`      | Ops-authored label; `None` leaves the frontend on its name/id prettifying fallback.                                                           |
| `capability_id`     | The `kind="model"` capability id, for joining against team enablement.                                                                        |
| `enabled_for_team`  | `false` when the resolved model is not `can_use`-enabled for this team, so the turn will fail with `ModelNotUsableError` before the LLM call. |
| `reasoning_enabled` | Whether reasoning actually runs on **this** model. The composer must not offer the reasoning toggle when `false`.                             |

**Scoped to what the composer renders.** It deliberately does not report which
precedence level won, or the winning profile id. That is POLICY detail, readable
only by an elevated team role (§37 / #2167), and no surface displays it —
returning it would mean either leaking the policy to a plain member or gating a
field nobody reads. `[V2][MODEL_ROUTING]` in the pod log remains where the
deciding level is visible.

**Authorization — plain membership (`can_read_members`), deliberately NOT the
elevated-role gate** §37's policy reads use. Anyone entitled to hold a
conversation with an agent is entitled to know which model answers them, and
that is safe precisely because the response carries no policy detail (above).
Editing the policy is `team_admin`-only since §63.

**`reasoning_enabled` and the reasoning toggle.** The `reasoning_toggle` control
on `ExecutionPreparation` answers "the platform enabled reasoning on _some_
model and this agent offers it" — it cannot answer "the model this turn routes
to is one of them", because that needs the pod catalog and the send path must
stay free of catalog fetches. So the composer combines the two: the control
decides whether a toggle could exist, `reasoning_enabled` decides whether it
would do anything. `RoutedChatModelFactory` STRIPS reasoning settings for a model
absent from `reasoning_enabled_model_ids` (§8.55 / REASON-01 §5.6.2), so
offering the toggle without this check meant offering an inert control — observed
in production with reasoning on `mistral-small-latest` and a team override
routing to `mistral-medium-latest`.

**Why its own read, not an `ExecutionPreparation` field.** Resolving the two
pod-owned precedence levels requires the pod's `/agents/models-catalog`
(`RUNTIME-EXECUTION-CONTRACT.md` §8.56). Prepare-execution runs on **every
send** and is contractually free of pod-catalog fetches, and
`aggregate_capability_catalog` is uncached — putting this there would fan out to
every pod per message. This endpoint is called per chat-page open instead, the
same cost profile as `available-models` beside it, and it is tagged under the
same `ControlPlaneRoutingPolicy`/`teamId` RTK entity as the policy read/write so
saving a policy refetches the label instead of leaving a stale model on screen.

**One deliberate widening, recorded.** When a platform binding is in force, this
endpoint reveals the bound model's `name` (and its derived `capability_id`) to
any team member, where §40's admin CRUD surface is org-admin only. No contract
made that identity confidential, and naming the model that answers is the whole
point of the feature — but it is a real change in who can observe it, so it is
written down rather than left implicit. `ModelBinding.settings` (base URLs,
Azure endpoints) is never returned; only the two identity scalars are.

Symmetrically, the read is scoped to a pod, not to the deployment-wide
intersection §37's picker uses. That is not a contradiction: the intersection
governs what a team may _select_ (and is enforced at write time so a saved
choice means the same thing everywhere), while this answers what one pinned
instance will actually _run_. If a pod's catalog drifts after a write, the
per-pod answer is the truthful one.

**Pod scoping.** The pod consulted is the instance's own `source_runtime_id`,
never an aggregate: an `AgentInstance` is pinned to one pod for its whole life
and a turn is always prepared against that same pod, so another pod's catalog
has no say in what this agent will run.

**Degradation.** An unreachable pod, an unknown instance, a pod source that is
missing from the platform catalog **or disabled in it**, or team-policy drift (a stored profile the pod does
not advertise — the condition `TeamRoutingProfileDriftError` raises at turn time)
all return an all-`None` result rather than raising. A pod being down must not
break the chat page, and inventing a model would be worse than showing none.

**`enabled_for_team` is reported, not hidden.** The composer names the model and
flags it, so a user learns _why_ a turn will fail instead of meeting an opaque
error — the same diagnosability rule REASON-01 §8 applies to the reasoning
control. Always `true` when a platform binding decided, which bypasses team
enablement by design (§40's ReBAC exemption).

**Explicit non-goals:** making the chip a model _picker_ (**reversed
2026-10-09, §63**: the chip lists `selectable_models`),
surfacing the deciding precedence level in the UI, per-turn re-resolution, and
any non-chat capability — `embedding` has no
production consumer.

## 42. Contract Notes — global info banner (2026-08-19, removed 2026-09-25)

**Superseded by §55.** `FrontendConfig` carried an optional `info_banner`
field, sourced from the deployment config `platform.frontend.info_banner`,
that rendered one full-width non-dismissable banner above the app on every
page — pre-auth screens included. Runtime, admin-authored announcements
replaced it: the field, the Pydantic models, the Helm values block and the
configuration samples are all gone. A deployment that set it recreates the
banner from the announcements admin page. See §55 for the current contract,
including the deliberate loss of pre-auth reach.

## 43. Contract Notes — platform-role management, root-protected (2026-08-21, issue #2405)

Three routes give the product its first surface to grant/revoke the two
org-level platform roles (until now written only by root bootstrap, the
kea→swift migration, and the bundle importer):

- `GET /users/platform-roles` — every `platform_admin` / `platform_observer`
  holder, as `PlatformRolesResponse`: per-holder `UserSummary` + `relations`
  - `is_bootstrap_root`, plus a top-level `caller_is_bootstrap_root` display
    flag for the admin UI (the backend guards never rely on it).
- `POST /users/{user_id}/platform-roles` — body
  `{relation: platform_admin | platform_observer}`; 204, idempotent
  (`add_relation` ignores duplicates); 404 when Keycloak affirmatively does
  not know the target uid (a typo'd uid must not become a live tuple for
  whoever ever authenticates with that sub — skipped when Keycloak M2M is
  disabled, where existence cannot be verified).
- `DELETE /users/{user_id}/platform-roles/{relation}` — 204; 404 if the
  target does not hold the relation **as a direct tuple**.

Direct tuples only: `schema.fga` defines `platform_observer: [user] or
platform_admin`, so this surface reads via the direct-tuple primitives
(`list_direct_relations` / `has_direct_relation`), never expanded reads
(ListUsers) — an admin's computed observer membership is neither listed as a
holder entry nor revocable (no tuple exists to delete; the expanded read
would have 204'd a silent no-op). Revocations emit `authz.relation.revoked`
to the audit stream with `actor_uid`, symmetric to `add_relation`'s
`authz.relation.granted`.

All three gate on `can_administer_users`. The `platform_admin` relation
carries two additional service-layer rules (PLATFORM-ADMIN-DELEGATION-RFC.md
§3 — "root-managed admins, delegated observers"): granting **and** revoking
it require the caller to be the bootstrap root (the uid in
`platformbootstrap.completed_by`, the anchor §27's teardown already
preserves) — 403 otherwise; and a DELETE may never target that uid — 403
for every caller, the root itself included, because bootstrap never reopens.
If bootstrap never ran (row absent), both `platform_admin` routes return 409
— run `POST /bootstrap/platform-admin` first, which is still open in that
state by definition. `platform_observer` carries none of these
restrictions. No new ReBAC relation, no schema change, no DB migration.

Same-invariant guard on an existing route: `DELETE /users/{user_id}` now
403s when the target uid is `platformbootstrap.completed_by` — deleting the
root's Keycloak account would freeze the `platform_admin` population the
same irreversible way (the uid could never authenticate again while
bootstrap stays permanently closed).

## 44. Contract Notes — new teams are private by default (2026-08-26, issue #2433)

**Supersedes §30's "Default and migration" paragraph.** `Team.visibility`
now defaults to **`private`**: a brand-new team starts invisible to
non-members (no marketplace listing, `GET /teams/{id}` 403s for them) until
a team admin deliberately flips it to public in the team settings. §30's
mechanism is unchanged — only the starting value flipped.

**Where the default lives.** `TeamMetadataStore.create` inserts only
`(id, name)`, so the governing default is the ORM column default
(`TeamMetadataRow.visibility`, fred-core), mirrored by the `TeamMetadata`
and `Team` Pydantic defaults so the OpenAPI spec agrees. Migration
`0c70cb820802` aligns the DB `server_default` for raw-SQL inserts only.

**`create_team` grants nothing.** The immediate TEAM-09 `public`-relation
grant at creation is now conditional on the created metadata's visibility —
for a default (private) team no ReBAC `public` tuple is ever written, not
even transiently (a grant-then-lazy-revoke would leave the team readable by
anyone until the next `_list_teams` pass). The idempotent
grant/revoke backfill in `_list_teams` (§30) is unchanged and remains the
backstop. Corollary for the creator: a platform_admin who creates a team
without naming themselves in `initial_team_admin_ids` holds no `can_read`
on it once `create_team` returns (previously the unconditional `public`
grant kept it readable) — by design (RFC §24.2, the creator is not
necessarily a member), and the registry/admin surfaces they operate are not
`can_read`-gated.

**Existing rows are untouched — no data migration.** Migration
`0c70cb820802` moves the `server_default` only; every stored `visibility`
keeps its value, so no team already in the registry changes state. Hiding
one remains a per-team admin action.

**Where a row is _materialized_ for a team that pre-dates it, the platform
default applies — nothing guesses a visibility.** Two paths can create a
registry row for a team that already exists in the wild: `create_team`
called by the bundle importer for a team referenced only from `users.json`,
and the knowledge-flow storage backfill (`backfill_storage_usage.py`).
Neither knows what discoverability that team's admin intended, so neither
states one: both take the platform default and land the team private.
Consequence to know before running the backfill on a legacy platform: a
team it materializes that _was_ marketplace-listed loses that listing on
the next `GET /teams` (`_list_teams` revokes the ReBAC `public` relation
for any private team), and a team admin re-publishes it deliberately.
Publishing a team on a guess is the outcome this default exists to
prevent. The one place that still forces `public` is `importer.py`'s
`row.get("visibility", "public")` for a bundle exported _before the field
existed_ — there the value is not a guess but the exporting platform's
actual behavior, since every team was unconditionally public then.

**Personal spaces now say so.** `build_personal_team` states
`visibility: "private"` explicitly (previously it inherited the schema
default and reported `"public"`) — truthful for a space that was never
marketplace-listed and never readable by non-members. Joining-mode UI
consequence (already shipped in #2398): a new team's settings show the
locked "manual only" joining state until it is made public.

---

## 45. Contract Notes — `AgentTemplateSummary.default_capability_ids` (2026-08-28, issue #2458)

**What changed.** `GET /teams/{team_id}/agent-templates` now returns
`default_capability_ids: list[str]` on every `AgentTemplateSummary`. Additive
and optional — an older client ignoring it is unaffected.

**Why.** The agent-creation form always submits an EXPLICIT `capability_ids`
whenever the template advertises any capability, and an explicit `[]` means
"select nothing" in `_apply_capability_selection` (§ capability selection;
RFC AGENT-CAPABILITY §8.1). The template-default path there only runs for a
`None` selection, so it was unreachable from the UI: a template's declared
defaults were silently dropped on every new instance, and the user had to
tick them by hand. Found on `platform_ops`, whose sole default is
`platform_postgres` (#2458); it affected every template with defaults,
including `general_assistant`'s `document_access`.

**The filtering asymmetry — deliberate.** `available_capabilities` on the same
payload IS narrowed to what the team `can_use` (CAPAB-01 / #1980);
`default_capability_ids` is NOT. The field describes what the _template_
declares, which is a static, non-secret property of a template the team was
already granted in order to see the summary at all. The client intersects the
two, so an admin-gated default a team is not enabled for is neither pre-ticked
nor rendered — the intersection, not the raw list, is the authorization
boundary. Filtering both would make the field misreport the template; filtering
neither would pre-tick a box whose save 403s.

**Applies to new instances only.** An instance enrolled before this field
existed persisted a genuine `selected_capability_ids: []`, which is
indistinguishable from a deliberate "no capabilities" — so
`materialize_default_capability_selections` skips it by design (it backfills
`None` rows only). Existing agents do not gain their template's defaults
retroactively and must be re-ticked by hand.

## 46. Contract Notes — team applications are runtime-registered, frame-hosted UIs (2026-08-31)

Fred has one generic V1 host for trusted applications a deployment registers.
Registration is deployment configuration, expressed like
`platform.runtime_catalog_sources`: a flat `platform.application_sources` list
whose entries carry `app_id`, browser-facing `ui_prefix`, `version`, `icon`,
localized `display_name` and `description`, and `enabled`. It registers no
proxy upstream: routing belongs to the frontend gateway, so `app_id` is the
only key the two registrations share. Duplicate `app_id` values are rejected
at config load, as is an own-origin `ui_prefix` that is not exactly
`/apps/<app_id>` — the gateway routes on that segment, so any other own-origin
path is a silent 404 the browser cannot distinguish from a cold service.
In the current implementation, `enabled: false` deactivates an entry without deleting
it, but withdraws it only from the catalog; its gateway routes keep serving until that half is removed
too. Its existing team grants keep living as well: revoking one stays
available for a deactivated entry, while granting a new one does not. An entry
withdrawn from the catalog must still be unwindable, or the grants an operator
deactivated it to retire are stranded. Removing an entry makes the application
unavailable on the next config load, not on the next rebuild.

The typed deployment-wide `enableApplications` feature gate defaults to
`false`. It is an availability boundary, not an authorization relation. While
off, the team application endpoint returns a generic not-found response,
application entries are absent from the administration catalog, application
mutations cannot write relations, the frontend does not mount application
pages or navigation, and both `/apps` and `/app-services` paths return 404.
Registered entries and existing grants remain configured but dormant.
Effective access is therefore:

```text
enableApplications
AND user can_use_team_applications on team:<team_id>
AND team:<team_id> can_use app:<app_id>
AND the frame answers the protocol handshake with an accepted version
```

Applications reuse the existing capability administration workflow for coarse
admission, but they are first-class `app` resources in OpenFGA. A registered
`app_id` derives the flat catalog and administration id `app__<app_id>` and the
authorization object `app:<app_id>`. The `app__` prefix is reserved for catalog
`kind="app"`; it prevents collisions in the shared catalog and is not part of
the OpenFGA object id. The discriminator exists only on the JSON-safe
`CapabilityCatalogEntry` and admin wire model: runtime `CapabilityManifest`
continues to accept `tool | agent | model` only. Every registered application
is `admin_gated`; registration alone grants no team access. The admin catalog
entry carries single-string labels, so the mandatory `"en"` display strings are
the ones projected there.

Existing platform-admin capability routes remain the entitlement writers,
and establish the typed organization anchor during authorized mutations.
Configuration registration is catalog-only; startup seeding skips admin-gated apps.
No app lifecycle registry, global active marker or reconciliation command is
required. The routes continue to accept and return `app__<app_id>` for application rows, then
map that validated catalog entry to `app:<app_id>` for relation reads and
writes. Application rows support default-on and collaborative-team controls,
but have no personal-space control or generic team-settings JSON. App changes
do not enter agent dependency, impact, health, suspension, revival, reasoning,
or model-binding paths. Attempts to grant an app to a personal team are
rejected; revocation remains available to clean up a stale personal tuple.

The team discovery contract is:

```text
GET /control-plane/v1/teams/{team_id}/applications
  -> ApplicationList { schema_version: "1", items: ApplicationSummary[] }
```

`ApplicationSummary` carries `id`, `version`, `name` and `description` as
locale maps, validated `icon`, and `ui_prefix` — and nothing that would tie an
application to a Fred build. There is no catalog revision, no host API version
and no contract digest, because no application code is compiled into Fred for
them to describe. `name`/`description` are locale maps rather than translation
keys for the same reason: an independently deployed application has no entry in
Fred's translation bundle. `"en"` is always present and is the fallback.
`service_upstream` is deliberately absent from the wire: the browser reaches an
application API only through the proxy. The service canonicalizes the team id
and checks the user's `can_use_team_applications` permission before team or
application metadata. A collaborative team then sees only registered items for
which that team has `app#can_use`. Personal teams return an empty list.
With ReBAC disabled, all registered items are returned for collaborative teams.

The frontend keeps two generic routes, `/team/:teamId/apps` and
`/team/:teamId/apps/:appId/*`. It resolves the authorized response before
anything else, so an unknown or unentitled id learns only `unavailable` and no
frame is created. A resolved application is rendered in an iframe whose `src`
comes from `ui_prefix` — validated to be `http(s)` before it can become a
`src`, with the frame's target origin derived from the same value. Host states
are `catalog-loading`, `unavailable`, `connecting`, `protocol-mismatch`,
`unreachable`, and `render`, and render failures are contained per app.

Parent and frame communicate only over `postMessage`, from the first message:

```text
frame -> host : fred:ready { protocolVersion }
host  -> frame: fred:context { protocolVersion, applicationId, context, capabilities? }
                fred:route { subPath }
                fred:response | fred:response-error { requestId, ... }
frame -> host : fred:navigate { path, replace }
                fred:open-chat { sessionId? }
                fred:request { requestId, path, method, headers, body, responseType? }
```

The transport-neutral source of these protocol-`"1"` shapes, limits, pure parsers,
protected-header predicate, and relative-path validation is
`apps/frontend/src/rework/features/applications/applicationProtocol.ts`. The
`@fred-oss/iframe-sdk` archive is generated from that canonical file and exposes the wire
surface separately at `@fred-oss/iframe-sdk/protocol`; no second maintained protocol copy
exists in the package producer. Its child client validates its configured HTTP(S)
origin, captured parent window, application identity, and all received shapes before
admission. It delivers every accepted route event to current subscribers—even when a
sub-path repeats—while request replies are settled only once by live request id.

The SDK adds client-side connection and request deadlines, a 16-request pending bound,
local abort, and lifecycle disposal. These are local resource controls, not transferred
cancellation or authorization. Its request API reconstructs buffered `Response` objects,
including inspectable HTTP errors and bodyless HEAD/204/205/304 responses. Bodies are
text, or `Blob` both ways when the host announces `binary-bodies` in `capabilities`: the
SDK then sends `Blob` and `FormData` (as a multipart `Blob`) bodies and sets
`responseType: "blob"`, and the host answers that request with a `Blob`; it never sends
one to a frame that did not ask. Upload size stays bounded by the gateway's
`FRONTEND_APPLICATION_CLIENT_MAX_BODY_SIZE`. The SDK does not promise streams, transfer
progress, remote cancellation, or automatic mutation retries. Host validation and all authority described below remain
mandatory for legacy and SDK clients alike.

The host accepts a _set_ of protocol versions (currently `"1"`) because fork
teams release their UI images on their own cadence; a version outside that set
renders `protocol-mismatch` rather than a broken screen. Frame messages are
admitted only from a closed parser — unknown types, oversized header maps,
non-allowlisted methods, and malformed request ids are dropped before reaching
Fred state, the router, or diagnostics. A request id already in flight is
refused with `fred:response-error` rather than dropped: the id is the channel's
only correlation token, so admitting it twice would leave one frame request
answered twice and one call outside the concurrency bound. The context handed
over is plain cloneable data: team identity, base and sub path, locale, and an
optional resolved `"light"` or `"dark"` theme. The host derives the theme from
its existing theme owner, including the system preference, and resends
`fred:context` to the same ready frame when the resolved theme or locale
changes. The source-tree SDK's `onContext` delivers each accepted later context
to current subscribers, including identical repeats; `connect()` still owns
the initial snapshot. An older host omits theme, leaving fallback to the
consumer. Applications own their translation state and catalogs. The
deployment-owned `hostOrigin` must match the parent origin exactly; iframe
`?theme=&locale=` query values are not authoritative or live. This extension
is not in the published `0.1.0-alpha.1` SDK archive and requires a new release
coordinate.

`fred:navigate` moves the user only inside the application's own subtree: its
path is resolved against `basePath` and an absolute, traversing, or schemed
path throws, which the host swallows rather than reporting, so a frame cannot
probe the boundary.

`fred:open-chat` is the single exception, and it is deliberately narrow. It
names **no route** — the parser discards any path or team a frame attaches —
and the host builds the target from the team it is already rendering. Where an
application can send the user is therefore bounded by the host rather than
chosen by the frame. That bound is a runtime one, not a fixed set settled in
review, and the next paragraph is what establishes it.

Its one field, `sessionId`, is a **candidate rather than a destination**. The
host matches it against `GET /teams/{team_id}/sessions`, which is scoped to the
caller (`user_id=user.uid`), and takes the agent instance from the matched
record — never from the frame. So the most a compromised application can do is
reopen a conversation its own viewer already owns and can reach from the
sidebar. Anything else — an unknown id, a teammate's, one aged past the
listing's newest-50 window, or a listing that fails — falls back to a new
conversation with the team's only enabled agent, or to the agents surface when
that choice is ambiguous.

Nothing about the conversation travels on this message. An application that
wants a conversation to be about one of its records records that intent through
its own service, and the receiving agent capability resolves it from the
runtime identity — so the record never passes through a channel the model or
the frame could redirect.

The authenticated request adapter stays on the host side of that channel. It
derives `/app-services/<app_id>/teams/<team_id>/...`, owns token refresh and
one 401 retry, and rejects absolute, traversing, or protected-header inputs;
the frame supplies only a relative path and an ordinary payload over
`fred:request`. A 401 from an application service is that service's own
entitlement decision and never ends the Fred session; only a token refresh that
fails does, so one misconfigured application cannot log the user out. **No
application frame receives Fred's store, Keycloak object, or raw token**; the
backend service receives the caller's bearer only on the proxied request leg.
Keeping the credential out of frame code is the property that makes moving the
frame to a separate origin a configuration change rather than a redesign.

Two browser-facing prefixes exist, and only these:

```text
/apps/<app_id>/          -> the application's own UI service
/app-services/<app_id>/  -> the application's own API
```

Both are served by the frontend gateway from `FRONTEND_APPLICATIONS_JSON`,
which pairs each `app_id` with a server-side `ui_upstream` and optional
`service_upstream`. The gateway forwards the entire `/apps/<app_id>` prefix so
the bundle's own absolute asset URLs resolve, and strips `/app-services/<app_id>`
because the application constructs those paths itself. The three-state service
discipline is unchanged and now also covers the UI prefix: an unregistered
`app_id` is 404 in both namespaces, a registered application with no
`service_upstream` is 503 under `/app-services/`, and `service_required: true`
with no `service_upstream` fails container startup rather than serving a
permanent 503. The gateway applies a deployment-owned client body budget to
both namespaces (10 MiB by default) and disables intermediary request buffering
on the service leg. Application services remain responsible for equal or
smaller per-request limits, aggregate concurrency bounds, and authorization
before consuming a request body.

The gateway never authorizes. In the arm's-length tier the control plane is the
entitlement authority; in the first-party tier the application backend checks
entitlement locally through the narrow SDK described below. A gateway
registration with no matching `application_sources` entry still proxies both
prefixes, so the gateway list must stay a subset of the catalog.

The catalog and administration id `app__<app_id>` is derived by
`application_catalog_id` (fred-core), which unlike `model_capability_id`
does **not** normalize characters outside the id charset. A registered `app_id`
is already constrained to a subset of `CAPABILITY_ID_PATTERN` at config load,
so an id needing repair is one no catalog accepted; normalizing it while
mapping to `app:<app_id>` could resolve it onto a neighbouring application's id
instead of failing closed.

### Two application trust tiers (2026-09-04)

An application backend authorizes each request in one of two ways, and the
tier is a deployment decision, not something the application selects:

| Boundary                  | Arm's-length                                                                                              | First-party                                                                                                                        |
| ------------------------- | --------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Who                       | Independently deployed code, any language, with no Fred service or OpenFGA credential                     | A backend built and run inside the Fred perimeter; admission is an explicit devops act                                             |
| Entitlement               | Forward the caller's bearer to `GET /teams/{team_id}/applications` and require its own id in the response | Ask the named checks on a process-lifetime `RebacSdk` created by `rebac_sdk_factory`                                               |
| Keycloak service identity | None required for entitlement                                                                             | Its own enabled `security.m2m` client; this is for outbound service calls, not caller validation or OpenFGA                        |
| OpenFGA identity          | None                                                                                                      | Its own secret named by `security.rebac.token_env_var`, provisioned and revocable independently; never shared with another backend |

Both tiers verify the caller's bearer locally before entitlement. A first-party
backend runs with `security.profile: c3`, so the incoming JWT must carry the
exact audience in that backend's `security.user.client_id`. That resource-server
client is distinct from both the backend's outbound `security.m2m` identity and
its OpenFGA token.

`await rebac_sdk_factory(security_config, *, kpi_writer, platform_engine)` is the supported
first-party construction path. It fails startup unless the `c3` profile, user
and M2M authentication, and OpenFGA ReBAC are enabled, and unless
`create_store_if_needed` and `sync_schema_on_init` are both `false`, and the
OpenFGA timeout is between 1 ms and 30 seconds. The control plane remains the
store and authorization-model owner. The async factory also initializes
fred-core's process-local user JWT verifier from `security.user`, requires the
backend's process-level KPI writer, creates one private OpenFGA engine, and
resolves the configured store before startup completes. The factory installs the account-status engine in either directory mode,
including without delegation, and initializes a reader on the shared platform
PostgreSQL authority. Missing or incompatible admission state fails startup;
unavailable request authority returns 503. Account-status failures return
503 `account_status_unavailable`. A backend reuses that
facade for requests and awaits `close()` during shutdown (or uses its async
context manager); it never constructs a client per request.

The facade exposes only `check_user_team_permission`,
`check_team_capability`, and `check_application_access`. These are
authorization gates: they return no data and raise on denial. The combined
application check asks team membership first, then the team's grant on
`app:<app_id>`. `check_team_capability` remains capability-specific and must not
be called with the `app__<app_id>` catalog id. Every facade check rejects
personal spaces before contacting OpenFGA, so composing the two component
checks cannot bypass the collaborative-team-only application boundary or
trigger personal-team self-healing writes. It exposes no engine, tuple writer,
general query, or raw OpenFGA client.

In the current implementation, the SDK deliberately reads neither catalog state
nor the application feature gate. `enableApplications: false` still withdraws the normal browser path for
**both** tiers because the gateway returns 404 for `/apps` and
`/app-services`. Deactivating one catalog entry (`enabled: false`) is narrower: the
arm's-length endpoint stops returning it while the gateway route and team grant
remain, so a directly reachable first-party backend would still accept the
grant. Deactivation is catalog state, **not a security kill switch**. Revoke the
application through its `app__<app_id>` administration entry to remove the
team's `app:<app_id>` grant and withdraw entitlement from both tiers; for an
incident, also block or remove the gateway route. Remove both registration
halves to retire the application.

The planned first-party example intentionally carries no agent capability. It
demonstrates one boundary only — browser to host to application service, local
JWT verification, then the SDK check. Agent-pod writes are a separate delegated
downstream-auth problem; adding them would either retain the existing shared-key
side door or silently expand this work to solve that problem. Any future agent
integration needs its own design and may reuse the runtime's pod-to-pod JWT and
OpenFGA pattern.

Finally, trust does not confer datastore ownership. A first-party application
may own a dedicated store for its own data. Data owned by another Fred backend
must still be reached through that backend's API, bearer-forwarded for
user-scoped operations: the owning backend may enforce object-level ReBAC in
addition to team entitlement, and its schema is an internal detail rather than
a contract. `GET /teams/{team_id}/applications` remains unchanged; Fred's own
catalog and navigation depend on it regardless of tier.

`ui_prefix` is a path today and the frame is therefore same-origin with Fred.
A same-origin iframe is a rendering and lifecycle boundary, not a security
boundary: applications are trusted code a fork builds and deploys, on the same
footing as its agent pods, and the frame is not a sandbox for untrusted code.
The `postMessage` handshake is what keeps the eventual separate-origin move a
configuration edit — `ui_prefix` becomes an absolute `https` URL and nothing
else changes. Anything that would only work same-origin is a defect against
this contract. Administrator lifecycle status/actions and tombstone presentation remain
outside this change.

### Application authorization scope and deferred lifecycle (2026-09-09)

This change delivers the dedicated app resource and configuration-based
registration/activation under existing team entitlements. App admission is
`(enabled or inherited) but not disabled`; it has no additional global active
marker. Registration alone grants nothing. Higher-consistency app checks and
typed local administration-cache invalidation are retained.

Global Deactivate/Activate/Delete is a future cross-resource design for all or
most applicable ReBAC types, not an application-only lifecycle subsystem.
It must establish ownership, desired-state authority, retained settings,
safe cleanup, interrupted-write recovery, stale-writer exclusion, cache
coherence, re-registration and rollout semantics. No storage design is selected
for that future work.

Setting `enabled: false` or removing an app entry affects catalog availability,
not guaranteed global first-party authorization revocation or deletion of
stored permissions. Re-adding an identifier can reuse surviving permissions.
Existing team disable/reset/default-off controls remain; default-off alone
does not revoke explicit grants. No new frontend lifecycle presentation,
lifecycle API, migration or recovery command is introduced.

Deployment requires compatible database revisions and authorization models.
Incompatible state requires a separately approved state-preserving migration
plan. No automatic database downgrade or authorization-state migration is provided.

---

## 47. Contract Notes — a team_admin may rename their own team (2026-09-03, issue #2516)

**`UpdateTeamRequest.name` (`PATCH /teams/{team_id}`), 1-180 chars.** A team's
name was set once by `POST /teams` (platform-admin only) and immutable
afterwards; a team_admin who mistyped it, or whose team was renamed in the real
world, had no way to fix it. It now rides the existing team PATCH surface, which
is gated on `can_update_info` — defined as exactly `team_admin` in `schema.fga`.
No new endpoint, no new permission, no governance capability: renaming is team
self-service, unlike creating or deleting a team. Deleting a team from the team
settings stays out of scope.

**`null` is a client error for this field, not "clear the value".** Every other
field on `UpdateTeamRequest` uses `exclude_unset` partial semantics where an
explicit `null` clears the stored value. A team always has a name, so `null` and
a whitespace-only string are both 422; the accepted value is stored trimmed.
`CreateTeamRequest.name` now trims the same way — uniqueness only means
something if both write paths agree, otherwise a team created as `"Ops "` and a
rename to `"Ops"` each clear the pre-check and the unique index and leave two
teams a reader cannot tell apart.

**A rename can 409.** `teammetadata.name` is globally unique (migration
`a8b9c0d1e2f3`), so `update_team` reuses `TeamAlreadyExistsError` exactly like
`create_team`: a `get_by_name` pre-check for the common case, and an
`IntegrityError` catch around the upsert for the concurrent-rename race the
pre-check cannot close. An `IntegrityError` on a patch that renames nothing is
re-raised untouched — `name` is the only unique-constrained column, and a
database failure must not be reported as a taken name. Renaming a team to the
name it already holds is a no-op, not a conflict.

**Personal spaces are not renameable, and need no guard to stay that way.** They
have no `teammetadata` row, so `update_team` already 404s for them through its
normal existence check.

**Consequence for bundle import.** `importer.py` reconciles teams by name, not
id. A bundle exported before a rename no longer matches the renamed team and
creates a new one on import. Accepted for now; the import surface is unchanged
by this issue.

## 48. Contract Notes — platform prompt and platform instructions (2026-08-28, renamed and extended 2026-08-31)

**What it is.** One org-admin-editable text that becomes the **first block** of
every agent's system prompt on the deployment, ahead of each agent's own
template. Runtime side, block ordering and trust boundary:
`RUNTIME-EXECUTION-CONTRACT.md` §8.70.

**Endpoints.**

| Method | Path                                      | Permission                                                  |
| ------ | ----------------------------------------- | ----------------------------------------------------------- |
| GET    | `/control-plane/v1/admin/platform/prompt` | `can_edit_platform_prompt` (`require_edit_platform_prompt`) |
| PUT    | `/control-plane/v1/admin/platform/prompt` | `can_edit_platform_prompt` (`require_edit_platform_prompt`) |

Both are registered in `authz-endpoint-matrix.yaml`. The gate was
`can_manage_platform` until §51 carved this surface out of that catch-all so a
`prompt_editor` could hold it without import/export, tasks and platform reset.

**No DELETE, on purpose.** Unlike a `(provider, name)` model binding, a text
field has a natural "off" value, and `""` is it. Keeping `DELETE` would give
two ways to say "nothing" with two different meanings:

- **row absent** → `is_default: true` → the pod's `config/platform_prompt.json`
  applies;
- **row present, `text: ""`** → `is_default: false` → **no block at all**, and
  the pod default is deliberately _not_ restored.

`PlatformPrompt.is_default` exists so the admin UI can tell the two apart, and
conflating them would silently reinstate the default for an admin who meant to
switch the block off.

**Write shape.** `SetPlatformPromptRequest` replaces the text wholesale,
`extra="forbid"`, capped at 20 000 characters at request parsing — the text is
re-sent on every model call of every agent, so an unbounded field would be
permanent context for the whole platform. `updated_by`/`updated_at` are echoed
back; updates overwrite rather than version (same as §40).

**Delivery to the runtime.** `resolve_platform_prompt_text` is called on the
per-turn `ManagedAgentRuntimeBinding` path and takes **no** `user` argument:
this is a platform assertion resolved server-side, exactly like
`resolve_platform_chat_model_binding`. It reaches the pod on
`ManagedAgentRuntimeBinding.platform_prompt` → `BoundRuntimeContext.platform_prompt`
and is readable from no client-forwarded field.

**Amendment (2026-08-31) — GET fetches the pod default, resolve does not.**
`GET /admin/platform/prompt` on a deployment with no row returns the pod's own
default with `is_default: true`, not `""`. It previously returned an empty
string, which made the admin page show a blank editor on a fresh deployment and
imply no platform prompt was in force when one was.

Both this route and `/admin/platform/instructions` now read the agent pod's
`config/platform_prompt.json` over `GET /agents/platform-prompt`
(`fetch_pod_platform_prompt_file`), because that file lives with the pod that
composes it and control-plane runs in a different container — the same fetch
shape `/agents/models-catalog` already uses. First reachable source wins; the
editor therefore opens on exactly what agents receive.

Both responses carry **`source_unavailable`**, true when no pod answered. `text`
is then empty for lack of an answer rather than because the block is empty, and
the UI must say so: it shows a warning instead of the text and disables Save,
since persisting the empty editor would suppress the platform prompt as though
an admin had chosen to. `source_unavailable` is always false when a row exists —
a stored value needs no pod.

`resolve_platform_prompt_text` keeps returning `None` for an absent row. The
asymmetry is deliberate: GET _describes the deployment to a human_, resolve
_carries an admin decision to the runtime_. Substituting the default there would
send the pod a value it already has on disk and would erase the `None` vs `""`
distinction that lets an admin suppress the block. `is_default: true` also keeps
Save enabled on an untouched default, since adopting it verbatim writes a row
and is a real state change.

**Amendment (2026-08-31).** Renamed from "master prompt", and paired with a
read-only sibling.

| Method | Path                                            | Permission            |
| ------ | ----------------------------------------------- | --------------------- |
| GET    | `/control-plane/v1/admin/platform/prompt`       | `can_manage_platform` |
| PUT    | `/control-plane/v1/admin/platform/prompt`       | `can_manage_platform` |
| GET    | `/control-plane/v1/admin/platform/instructions` | `can_manage_platform` |

`/admin/platform/instructions` returns `PlatformInstructions` — the markdown
shipped in the `platform_instructions` field of the pod's
`config/platform_prompt.json`, the same file whose `platform_prompt` field seeds
the editable block, which
the runtime renders as the block immediately under the platform prompt for
every agent. **Read-only on purpose**: an admin can rewrite the platform prompt
wholesale, and the tool-usage discipline every agent depends on must not be
rewritable with it. There is no row, no `updated_by`, no PUT and no DELETE; it
changes only with a deployment. It is gated like its editable sibling — it
reveals nothing secret, but one permission for the whole `/admin/platform/`
surface is easier to reason about than two.

Both are read by the same admin page, which renders the instructions verbatim
under the editor with no input control, in the same order the runtime composes
them.

---

## 49. Contract Notes — team wiki (2026-09-06, issue #2571)

A per-team tree of Markdown pages, owned by control-plane. Design and rationale:
[`../rfc/TEAM-WIKI-RFC.md`](../rfc/TEAM-WIKI-RFC.md); this section records the
wire surface only.

**Why control-plane owns it and not the capability that will read it.** A
capability-owned table would live in the agent pod's own database, and there is
more than one agent pod: the same capability installed in two of them would give
one team two silent wikis. A capability's route base URL is also published only
on `ExecutionPreparation`, i.e. during a chat, while the Wiki page lives in the
team navigation and has no chat to be prepared. And a pod being down must not
take a team's written memory with it. The capability (slice 3) reaches this API
through a typed port, the way `platform_postgres` and `document_access` already
reach theirs.

| Method | Path                                                                    | Permission             |
| ------ | ----------------------------------------------------------------------- | ---------------------- |
| GET    | `/teams/{team_id}/wiki/availability`                                    | `can_read_members`     |
| GET    | `/teams/{team_id}/wiki/pages`                                           | `can_read_members`     |
| POST   | `/teams/{team_id}/wiki/pages`                                           | `can_update_resources` |
| GET    | `/teams/{team_id}/wiki/pages/{slug}`                                    | `can_read_members`     |
| PATCH  | `/teams/{team_id}/wiki/pages/{page_id}`                                 | `can_update_resources` |
| DELETE | `/teams/{team_id}/wiki/pages/{page_id}`                                 | `can_update_resources` |
| PUT    | `/teams/{team_id}/wiki/pages/{page_id}/content`                         | `can_update_resources` |
| POST   | `/teams/{team_id}/wiki/pages/{page_id}/review`                          | `can_update_resources` |
| GET    | `/teams/{team_id}/wiki/pages/{page_id}/revisions`                       | `can_read_members`     |
| POST   | `/teams/{team_id}/wiki/pages/{page_id}/revisions/{revision_id}/restore` | `can_update_resources` |
| GET    | `/teams/{team_id}/wiki/rules`                                           | `can_read_members`     |
| PUT    | `/teams/{team_id}/wiki/rules`                                           | `can_update_resources` |
| POST   | `/teams/{team_id}/wiki/proposals/page`                                  | `can_read_members`     |
| POST   | `/teams/{team_id}/wiki/proposals/edit`                                  | `can_read_members`     |
| GET    | `/teams/{team_id}/wiki/proposals/{proposal_id}`                         | `can_read_members`     |
| POST   | `/teams/{team_id}/wiki/proposals/{proposal_id}/publish`                 | `can_read_members`     |

**Reads are `can_read_members`, deliberately not `can_read`.** `can_read` is
`team_member or public`, so on a team flagged public it would hand a team's
internal knowledge to non-members. Writes are `can_update_resources`
(`team_editor`), like every other team content surface — `team_admin` has no
write authority here, the roles being orthogonal rather than hierarchical.

**A team has a wiki only where the `team_wiki` capability is enabled**
(2026-09-07, issue #2573). Every route in the table above is refused with 404
when an admin has not enabled that agent capability for the team — one gate in
`_require_wiki_access`, so a route added later cannot forget it. 404 rather than
403 for the same reason a hidden agent template answers 404: to a team without
the capability, this wiki does not exist.

One switch covers the team's agents and its people on purpose. A wiki nothing
can read into a conversation is a document store, which the team space already
is; the point of the wiki is that agents work from it. `/wiki/availability` is
the one route NOT behind that gate — answering "no" is its whole purpose, and
the team navigation panel asks it to decide whether to offer the entry.

**Disabling never deletes anything.** The tables are untouched, and re-enabling
brings the wiki back exactly as it was, revisions and all. Revoking access is
not a destructive operation and must never become one.

**Agent writes are two steps, and member-level** (2026-09-07, issue #2574).
`propose_*` stores a revision at `status = "proposed"` — invisible in the tree,
absent from the page's history, changing nothing — and `publish` is what makes
it the page's current revision. The split exists because the platform's HITL
gate pauses a tool _before_ it runs and carries only a truncated argument
preview: too little to diff a page, but ample for a proposal id, which is what
the approval card resolves to render the change.

The proposal routes are `can_read_members`, not `can_update_resources`. This is
deliberate (RFC §5.4, §9) and it has a consequence worth stating plainly: a plain
member can propose and publish, so the editor role does not gate wiki content the
way it gates the direct `PUT` routes. What makes that defensible is not a check
but two properties — every published proposal is stamped `author_kind = "agent"`
and leaves the page `needs_review`, and any editor can restore an earlier
revision. Contribution is open; the audit trail and reversibility are the
mitigation.

Three things no configuration reaches: the rules page (refused by its `kind` on
both propose paths), deletion, and renaming or moving — no tool and no endpoint
exists for an agent to do any of them. A `proposed` or `rejected` revision also
cannot be restored: doing so would publish an agent's draft as a human edit and
clear the review mark, undoing the very decision the statuses record.

Declining an approval leaves the proposal pending rather than marking it
refused — the runtime never runs the tool, so nothing reports the decision back.
A queue of pending proposals for editors stays deferred (RFC §12.2).

**A proposal's base is caller-supplied and checked twice (2026-09-08).**
`POST .../proposals/edit` requires `base_revision_id` — the `revision_id` a
prior read of the page returned — rather than assuming "whatever is current
now". It is refused with the same 409 shape as publishing (`current_revision_id`

- `current_content_md`) unless it matches the page's current revision at that
  instant, catching a stale read before a proposal is even stored. The store's
  existing compare-and-swap at publish time is the atomic guarantee for a write
  landing after the proposal is created; this is the earlier, best-effort half —
  neither replaces the other. Before this, the server derived the base from
  `current_revision_id` itself, so a write racing between an agent's read and its
  propose call went undetected and could be silently overwritten.

**Content is append-only.** An edit inserts a revision and moves the page's
`current_revision_id`; it never updates content in place. History, restore and
conflict detection are consequences of that shape, not features layered on it —
which is why there is no content field on a page, and why `restore` publishes a
new revision rather than deleting the ones after it.

**A stale write is refused, and the refusal carries the current state.**
`UpdateWikiPageContentRequest.base_revision_id` is the revision the author
started from. If the page has moved on, the response is `409` with
`current_revision_id` and `current_content_md` in the body, because whoever
retries — a human in the editor or, from slice 4, an agent redoing its edit —
needs something to rebase onto, and a bare error costs a second round trip to
get it. That payload is read AFTER the failed write's transaction rolls back:
reading it inside would report the revision that transaction opened on — already
superseded under a real interleaving — sending a rebase-and-retry client round
the same loop forever.

**There is no unconditional overwrite.** Omitting `base_revision_id` on a page
that already has a revision is refused exactly like a stale one: a caller cannot
opt out of the check by leaving the field off. It is absent only when creating
the rules page for the first time.

**A proposal identical to the page it targets is refused** (2026-09-07,
WIKI-05, 409). Field evidence: asked to MOVE two pages, an agent used the only
write tool it has and re-proposed each page's existing text byte-for-byte. Both
published, both changed nothing, and the agent read "published" as "moved" —
then told the user a hierarchy that did not exist. A write that cannot change
anything is now a dead end rather than a silent success, and the refusal says
that content is the only thing an agent can change.

**Two pages under one parent cannot share a title** (2026-09-07, WIKI-05).
An agent addresses a page by its path — its titles from the root — so two
namesakes under one parent would give two pages the same address. Refused with
409 on create, rename, move, propose and publish; enforced under concurrent
writes by `uq_team_wiki_pages_sibling_title`, case-folded and
whitespace-collapsed, `NULLS NOT DISTINCT` so the rule reaches root pages too.
The migration renames existing collisions rather than failing. It is the one
part of this change a user can see: a refusal when they pick a title a sibling
already has.

**Every structural writer serializes per team** (2026-09-08, WIKI-05). Create,
move, delete, and proposal publication each run inside
`TeamWikiStore._structural_lock`: a Postgres transaction-scoped
`pg_advisory_xact_lock` keyed on the team, held for the writer's whole
transaction — same primitive as `TeamMetadataStore.advisory_lock`. Parent
existence, the rules-page restriction, the depth cap and the cycle check all
re-run inside that lock against a fresh read, not a snapshot taken before the
write. Without it, two writers touching different rows (an opposing move on
each side, or a child insert racing its parent's delete) could each pass
validation and commit, since neither a bare transaction nor a lock on the
moved row alone serializes across rows with no foreign key between them
(`parent_page_id` deliberately carries none — §5.3). Content-only writes
(`publish_revision`) do not take this lock: they cannot change the tree's
shape, and are already serialized by their own conditional `UPDATE` on
`current_revision_id`. No-op on SQLite, so the guarantee is proven only
against a real PostgreSQL — see the `integration_postgres`-marked tests in
`test_team_wiki_store_postgres_integration.py`.

**A page's slug is an opaque identifier** (2026-09-07), eight random hex
characters minted at creation. It never reaches an agent: the injected index
carries titles only, and the capability resolves a path to a slug itself, so
the HTTP API is unchanged. It is the page's URL and a rename never changes
it — nothing maps an old slug to a page — so deriving it from the title would
guarantee it goes stale on the first rename. Existing rows keep their slugs.

**The rules page is an ordinary page at a reserved slug**, `kind="rules"`. That
is what makes it unique per team: `(team_id, slug)` is already constrained, so
no partial index is needed, and the page inherits history, attribution and
restore for free. Its **content** is reachable only through `/wiki/rules`: the
ordinary page routes refuse a `rules` page for content edit, rename, move and
delete, so it cannot be rewritten by addressing it as a normal page.

`restore` and the review mark are deliberately NOT refused on it. Both are
`can_update_resources`, both are things an editor legitimately wants on the
rules page, and neither is reachable by an agent — the capability (slice 4)
ships no tool for either. Blocking them would cost an editor the ability to roll
back a bad rules edit while buying no isolation, since that same editor can
rewrite the page through `/wiki/rules` anyway.

`GET /wiki/rules` **never creates the row.** It is gated on the member-only read
permission, so materialising the page there would let any team member create the
page that steers every agent's system prompt, and be recorded as its author. A
team that has never written rules gets an empty representation with no
`revision_id`; the row appears on the first `PUT`, which is editor-only.

**One table holds every team's pages.** `team_id` is therefore the tenant
boundary, and it is always derived server-side from the authenticated request —
never read from a body parameter, never assembled by a client. A table per team
was rejected: it would mean DDL at team creation, outside Alembic and invisible
to the migration history.

**`needs_review`** is set when an agent-authored revision is published and
cleared when a human edits the page or an editor clears it explicitly. It is
what gives editors a review queue without building one, and it is the
counterpart of the wiki being open to every member's contributions through an
agent (RFC §5.4).

**2026-09-07 (WIKI-05) — clearing the review mark is recorded, and is not an
edit.** `POST .../review` now stamps `reviewed_at`/`reviewed_by` on the page's
currently published revision, and `WikiRevisionSummary` exposes both. Setting
`needs_review` back to true clears them: the same text is under review again,
so an earlier approval must not still stand against it.

Two bugs closed by that. The endpoint used to overwrite the page's
`updated_by`/`updated_at`, so validating an agent's page relabelled it as
edited by whoever read it — those columns are now left alone, since reviewing
is not editing. And the validation itself was recorded nowhere, which mattered
because the person who approves an agent's text need not be the one it was
written for. The frontend renders the stamp as its own entry in the page
history, at its own time, next to the edit it approves.

**The review mark is anchored to the revision the reviewer displayed**
(2026-09-08, WIKI-05). `SetNeedsReviewRequest` gained `base_revision_id`
(same field, same semantics as the content/rules writes above), and
`TeamWikiStore.set_needs_review`'s page-mark `UPDATE` carries the same
`current_revision_id == base_revision_id` compare-and-swap `publish_revision`
already uses — not a preceding `SELECT`, so a write racing between the
reviewer's read and this call cannot slip through a check that already
passed. Before this, the endpoint took no revision at all: a validation could
land on whatever text happened to be current at UPDATE time, certifying a
revision the reviewer never actually saw if one was published in between.
The refusal reuses the existing 409 shape (`current_revision_id`,
`current_content_md`) rather than inventing a second one, and `updated_at`/
`updated_by` stay untouched either way — the paragraph above's "reviewing is
not editing" holds for the refused path too.

**History is paginated by keyset, not offset, and bounded in SQL** (2026-09-08,
WIKI-05). `GET .../revisions` used to load every revision of a page — content
included — before slicing to `MAX_REVISION_PAGE_SIZE` (50) in Python; a page
edited a thousand times pulled a thousand Markdown bodies out of the database
to return 50. `TeamWikiStore.list_revisions` now takes `limit` and an optional
`before: RevisionCursor` and applies both as a real `WHERE`/`LIMIT`, still
ordered `(created_at DESC, revision_id DESC)`. The endpoint accepts an optional
`cursor` query parameter and `WikiRevisionList` gained `next_cursor`
(`str | None`); the service fetches `limit + 1` rows to learn whether more
remain without a second `COUNT` query, and builds `next_cursor` from the last
row actually **returned**, never the extra one.

The cursor is `base64(isoformat(created_at) + "|" + revision_id)` — opaque to
the client, validated on decode (well-formed base64, both parts present, the
timestamp timezone-aware, the id matching `_new_id()`'s 32-lowercase-hex
shape) and refused with `400`, never left to reach the store or fail as a
`500`. It is a keyset, not an offset: offset pagination on `ORDER BY created_at
DESC` breaks the moment a new revision is inserted while a reader is mid-walk,
since every row after it shifts by one position, producing exactly the
duplicate/gap this fix exists to prevent — a keyset anchored on an
already-seen `(created_at, revision_id)` is unaffected by inserts elsewhere,
because it names a value, not a position. The same tuple that breaks ties in
the `ORDER BY` is what the keyset condition compares on
(`created_at < cursor.created_at OR (created_at = cursor.created_at AND
revision_id < cursor.revision_id)`), so several revisions sharing one
timestamp — an edit then a restore inside the same second, which `_utcnow()`'s
own docstring already calls ordinary — do not destabilize a walk.

**Not a frozen snapshot, and that is closed rather than merely documented for
the one case that mattered.** A pending proposal's `created_at` is
proposal-creation time, not approval time, so in principle an approved
proposal could surface behind a cursor a reader had already established.
`publish_proposal`'s existing base-revision guard (above) closes this for
edit-proposals: a proposal can only be approved while its base is still the
page's current revision, i.e. nothing else was published since it was
proposed — which means the approved revision is always the newest thing on
the page, never older than anything a reader has already paged past. A
new-page proposal cannot exhibit this at all: the page does not exist, and so
has no pre-existing history to page past, until the proposal is approved.

**Restore is unaffected by pagination.** `restore` addresses a revision by id,
returned from any page a reader has fetched — never by its position within
one. `list_revisions` bounding the query changes what one response returns,
never what a caller can act on.

**A proposal a human never acts on resolves after 30 days, not never**
(2026-09-08, WIKI-05). Declining a HITL approval card is invisible to
control-plane: the runtime jumps back to `model` on cancel and
`wiki_publish_proposal`'s body never runs, so nothing reports the decision
back — a decline and simple abandonment are indistinguishable today, and both
left the proposal at `status="proposed"` forever, publishable by any later
retry that reused its id.

The platform HITL epic (issue #1080) confirms this is not settled anywhere
else either — "maximum age of an unanswered prompt" is explicitly listed as
an unresolved, platform-wide gap. `PolicyConfig.wiki_policies.proposal.
retention` (`conversation_policy_catalog.yaml`, default `P30D`, an ISO-8601
duration parsed the same way as every other retention value in that file) is
the platform-wide answer for wiki proposals specifically — not a team
override, since nothing asked for one.

**The lifecycle sweep reuses the existing Temporal `LifecycleManagerWorkflow`
tick — no second scheduled entrypoint.** The same 10-minute `Schedule`, the
same worker, the same `POST /lifecycle/run-once` manual trigger now also list
`status="proposed"` rows older than the retention cutoff
(`scheduler/wiki_proposal_actions.py`) and reject each with a single
conditional `UPDATE ... WHERE status = 'proposed'` — the identical
compare-and-swap idiom `store.py` already uses for every other proposal
transition. `LifecycleManagerResult.wiki_proposals` carries that sweep's own
`scanned`/`rejected`/`dry_run_actions` counts alongside the conversation
sweep's.

**Correction (2026-09-08).** The paragraph above originally claimed the
initial `WHERE status == "proposed"` lookup closed the retry hole with no
change to the publish path, "proven under real concurrency" by an
`asyncio.gather` test. Both halves were wrong: `publish_proposal` read the row
once at the top of its transaction and then wrote `status="published"` back
from that in-memory copy, unconditionally, as an ORM attribute flush keyed
only on `revision_id` — a reject that committed after the read but before
that write was silently overwritten. `asyncio.gather` never forced that
window open (nothing pins two independent DB round trips' relative order), so
the test could pass without the interleaving ever occurring. Fixed by making
that final write a second CAS — `WHERE ... AND status = 'proposed'` — in the
same transaction as every other write `publish_proposal` makes; a miss raises
`WikiProposalNoLongerPendingError`, mapped to the same 404 as the top-of-
function lookup, and rolls back the page create/update alongside it, so a
losing publish leaves no partial write. Proven with a genuinely forced
interleaving (an `AsyncSession.execute` pause keyed to the exact statement,
not `asyncio.gather` timing) in `test_team_wiki_store_postgres_integration.py`:
`test_publish_loses_to_a_reject_committed_between_its_read_and_write` (edit),
`test_publish_loses_to_a_reject_of_a_new_page_proposal_creates_no_page`
(new page), and `test_publish_loses_to_a_session_erasure_reject_committed_mid_transaction`
(session erasure). The same guard is what makes the sweep safe against a
concurrent approval in the other direction too: whichever of {reject,
publish} commits first is the only one that changes anything.

**Erasing a session rejects its still-pending proposals immediately**, rather
than waiting out the retention window: `team_wiki_revisions.session_id`
already existed but `ConversationErasureService.erase_session` never looked
at it. A proposal from a conversation that no longer exists is unambiguously
abandoned. This runs as its own isolated store step (`wiki_proposals` in the
erase receipt), matching every other store there — a failure there alone
makes the whole erase retryable, never destructive.

**Not built here, and why.** A synchronous decline→reject callback would mean
teaching `HitlSpec` an on-cancel hook that reaches back into a specific
capability's owning service — a new cross-stack contract surface belonging to
the HITL epic (#1080), not this fix. An editor review inbox for pending
proposals (RFC §12.2) stays deferred; retention does not need it, and building
one only to solve retention would be solving a smaller problem with a bigger
one.

---

## 50. Contract Notes — reserved system-prompt tags are refused at save time (2026-09-09, issue #2595)

The runtime wraps the system prompt's four blocks in XML tags
(`RUNTIME-EXECUTION-CONTRACT.md` §8.76): `platform_instructions`,
`platform_prompt`, `tools`, `agent_instructions`. An authored text that
contains one of those tags — opening, closing or self-closing, any case,
whitespace tolerated inside the brackets — could close a block and open
another, so control-plane refuses it where the text is written:

| Surface                                                                   | Field                                                                                                                                                         | Response                                                                                                                   |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `PUT /control-plane/v1/admin/platform/prompt`                             | `text`                                                                                                                                                        | 422, Pydantic validation error naming the tag (`reserved system-prompt tag <tools> is not allowed in the platform prompt`) |
| `POST /teams/{team_id}/agent-instances` and `PATCH …/{agent_instance_id}` | every string-valued tuning field (`string`, `text`, `text-multiline`, `prompt`) — the runtime substitutes each one into the agent template as a `{key}` token | 422 `EnrollmentError` naming the field and the tag                                                                         |

The check is `find_reserved_prompt_tag` from fred-sdk
`contracts/prompt_utils.py`, next to `PROMPT_SAFE_TOKENS`; the list of names
there is the single definition of what is reserved. Every other XML or HTML
tag is accepted — authors structure prompts with `<example>` or `<rules>` and
the prompt editor colours tags on purpose. Token validation is unchanged
(none, `PROMPTS.md` §2).

Not validated, by decision: the prompt library (`/teams/{team_id}/prompts`),
whose text reaches the model either as the user's own message or by copy
into a validated agent field; and code-owned content (the pod's
`platform_prompt.json`, `mcp_catalog.yaml` `agent_instructions`).

The generated client was regenerated for this change; the schema itself does
not move (a validator adds no field), so `controlPlaneOpenApi.ts` is
byte-identical. The frontend mirrors the check
(`rework/utils/promptValidation.ts`) to show the refusal while typing; the
backend remains the reference.

---

## 51. Contract Notes — the admin tier splits into delegated roles (2026-09-09, issue #2592)

**Extends §43.** `organization:fred` gains three role relations, each
`[user] or platform_admin` in `schema.fga` — `team_manager`,
`feature_manager`, `prompt_editor` — plus two computed relations carved out
of the `can_manage_platform` catch-all: `can_manage_capabilities` and
`can_edit_platform_prompt`. `can_create_team` now reads `platform_admin or
team_manager` and `can_list_all_teams` `platform_admin or team_manager or
feature_manager` (see the capability paragraph below); `can_delete_team` and
`can_rescue_team_admin` stay `platform_admin`-only, so registry governance is
deliberately split from team creation. `can_manage_platform` is unchanged and
still gates import/export, tasks and platform reset.

**Re-gated endpoints — feature governance.** The whole `/admin/features`
surface moves off `can_manage_platform` onto `can_manage_capabilities`: the
seven `/control-plane/v1/admin/capabilities*` routes (aggregate list,
revoke-impact preview, per-team enable/disable, default-on, personal-scope,
model reasoning) and `GET /control-plane/v1/admin/platform/model-bindings`.
The binding's `PUT` and `DELETE` require `can_manage_platform` because its
advanced URL settings can redirect a provider credential. Paths are unchanged.
`capability#can_manage` — the per-object
gate every enablement mutation resolves through — is redefined from
`platform_admin from organization` to `can_manage_capabilities from
organization`; without that, a `feature_manager` would pass the org gate and
fail the object gate on the very next line. `app#can_manage` follows the same
redefinition: `app__` rows are listed and toggled on the same page, behind the
same org gate. `can_list_all_teams` joins the
role for the same reason: the per-team enablement matrix is a team picker, and
it renders empty without the roster. That listing is read-only and carries no
authority over any team's data, but it is the full `Team` DTO rather than bare
names and ids — see `REBAC.md` for exactly what a holder sees. Nothing else moves — import/export,
platform reset, tasks, platform stats and corpus audit stay on
`can_manage_platform`, which is what makes this delegation safe.

**New endpoint — `GET /teams/candidate-admins?query=<string>`** →
`list[UserSummary]`, gated on `can_create_team`. `POST /teams` requires at
least one `initial_team_admin_ids` entry, and the only org-wide directory
(`GET /users`) is gated on `can_administer_users`, which stays
`platform_admin`-only — so `/admin/teams` rendered for a `team_manager` with a
permanently empty admin picker and a submit button that could never enable.
The search is bounded exactly like `GET /teams/{team_id}/candidate-members`
(§ above): minimum 2 non-whitespace characters, at most 20 Keycloak matches,
never a full directory listing. Registered before `/teams/{team_id}` so the
literal segment is not captured as a team id.

**Re-gated endpoints — platform prompt.** All three routes of the
platform-prompt surface move off `can_manage_platform` onto
`can_edit_platform_prompt`: `GET` and `PUT
/control-plane/v1/admin/platform/prompt`, and the read-only `GET
/control-plane/v1/admin/platform/instructions`. The read moves with the write
deliberately — an editor who cannot see what they are overwriting is useless,
and the instructions pane is the reference they write against; neither was
readable below the admin tier before, so this widens rather than narrows. The
runtime path is untouched: `resolve_platform_prompt_text` is a server-side
platform assertion resolved per turn and has never been gated on the caller.
Team-scoped prompts (`/teams/{id}/prompts`) are unaffected — they are governed
by team relations, and `prompt_editor` grants nothing there.

`PlatformRoleRelation` grows the three values, so §43's three routes accept
them with no other change. The service layer iterates the enum instead of
naming roles, and the root guards remain scoped to `platform_admin` alone:
**any `platform_admin` grants and revokes the three new roles**, exactly as
for `platform_observer`. §43's direct-tuple rule now carries five relations'
worth of weight — every non-admin role unions in `platform_admin`, so an
expanded read would list every admin as a holder of all five and offer four
revokes that delete nothing.

**Breaking (frontend bootstrap):** `PermissionSummary` replaces
`is_platform_admin` / `is_platform_observer` with
`platform_roles: PlatformRoleRelation[]` — the roles the caller
_effectively_ holds, union-resolved, so a `platform_admin` carries all five.
That is deliberately unlike `GET /users/platform-roles`, which reports
directly-granted tuples only because those are what a revoke can delete.
Five parallel `is_*` booleans over one closed enum is a list, and each future
role would otherwise have cost a field, a codegen run and an edit in every
consumer. The generated client, the frontend capability hook and the CLI
bootstrap summary move with it.

**Frontend surface renamed:** the admin page `feature_manager` owns moves from
`/admin/capabilities` to `/admin/features` (`FeaturesPage`, i18n key
`rework.sidebar.admin.menu.features`). "Capabilities" already means the ReBAC
computed relations and the agent-capability packages; the page governs
platform features — capabilities, agent templates and models — so it takes the
name of the role that governs it. The backend endpoints keep their
`/admin/capabilities` prefix: there the word is accurate.

## Versioned terms acceptance (2026-10-06)

CGU acceptance uses opaque, case-sensitive configured strings. `POST /gcu`
replaces the accepted version and timestamp in `users`; no acceptance history
is kept. First acceptance alone enrolls default teams (section 52).

`GET /user` keeps the `cguValidated` name and returns the stored `string | null`.
It remains reachable before acceptance. Protected human requests require that
the stored version matches the active configuration, including when returning
to an older version; existing service/asserted-user exemptions remain in effect.
The charter retains its independent per-version history. Deployment steps live
in the [CGU migration note](../ops/migrations/2972-configurable-gcu-versions.md).

## 52. Contract Notes - default teams for new users (2026-09-14, issue #2649)

**What it is.** A platform admin picks any number of registry teams that every
new user joins as `team_member` when they accept the GCU for the first time.

**Endpoints.**

| Method | Path                                             | Permission            |
| ------ | ------------------------------------------------ | --------------------- |
| GET    | `/control-plane/v1/admin/platform/default-teams` | `can_manage_platform` |
| PUT    | `/control-plane/v1/admin/platform/default-teams` | `can_manage_platform` |

`GET` returns `list[DefaultTeamForNewUsers]` `{team_id, name}`, sorted by name;
`[]` when none is set. `PUT` takes `SetDefaultTeamsForNewUsersRequest`
`{team_ids: string[]}`, `extra="forbid"`, and replaces the whole list: `[]`
clears it, duplicates are ignored. 204 on success; 404 naming the first team
without a registry row - personal spaces included, they never have one - and
nothing is written. Gated on `can_manage_platform` rather than a new narrow
relation: it decides where every future account lands, and no delegated role
owns that decision today.

**Storage.** A `platform_default_teams` table, one row per team keyed by
`team_id`; a `PUT` deletes and re-inserts the list in one transaction. `team_id`
has no foreign key, since `teammetadata` belongs to the fred-core metadata: a
deleted team is skipped on every read, so deleting a team needs no cleanup
here. The setting stays out of `teammetadata` on purpose - a per-team flag would
ship a field on every `Team` for a platform-wide choice.

**Trigger.** `POST /gcu`, only while the user's stored `gcuVersionAccepted` is
still empty:

- membership on every default team is written, concurrently, before the
  acceptance is persisted, so a ReBAC failure on any of them fails the call and
  the retry is still a first acceptance;
- a user already holding any role on one of the teams is left untouched there;
  a concurrent second call is harmless, OpenFGA writes ignore duplicates;
- re-accepting a newer GCU version does not re-add someone who left a team;
- users who already accepted are not backfilled, but an account that never
  accepted joins at its first acceptance, even if it predates the setting.

**Limits.** A deployment without `app.gcu_version` never calls `POST /gcu`, so
the setting is inert there and the admin page says so. Two admins saving
overlapping lists at the same instant can collide on the primary key (500 for
one of them). The setting is not part of the platform export bundle.

---

## 53. Contract Notes - registry listing without membership (2026-09-15, issue #2631)

**Extends §51.** `GET /control-plane/v1/teams/all` takes an optional
`include_membership` query parameter, default `true`: the response is unchanged
when it is omitted.

With `include_membership=false` the route returns the same `list[Team]` built
from the registry rows alone, with no per-team OpenFGA `Read`, so its cost no
longer grows with the number of teams. `member_count` is omitted, `admins` and
`my_relations` are `[]` and `is_member` is `false`: read them as unknown, not as
empty. Name, description, visibility, joining mode, avatar and storage fields
are unchanged, and the `can_list_all_teams` gate still runs first.

`/admin/features` uses it for the per-team enablement picker, which only needs
ids and names. `/admin/teams` keeps the full listing for its admins column.

## 54. Contract Notes - team administrator charter (2026-09-14, reworked 2026-09-15, issue #2658)

**What it is.** A deployment can require every team administrator to accept a
charter of responsibilities before they hold `team_admin`. The text is frontend
markdown (`team-admin-charter.md`, `team-admin-charter.fr.md`), replaced from
the theme archive like `gcu.md`; the stock file is a template.

**Configuration.** `app.team_admin_charter_version: str | None`. `None`, the
default, turns the charter off. Changing the value asks every admin to accept
again (see Reconciliation). Authenticated `FrontendBootstrap.team_admin_charter_enabled`
is true exactly when the version is not `None`; it is derived from this setting,
not configured separately.

**Model.** `schema.fga` adds `team.pending_team_admin: [user]`, part of the
`team_member` union and of nothing else. A pending admin is a member with no
admin authority, in every service that asks OpenFGA, by construction.

**Nomination.** Every write of `team_admin` (add member, grant role, rescue,
team creation, import) writes `pending_team_admin` instead while a version is
set and the user has not accepted it. `pending_team_admin` cannot be requested
directly (422). Revoking it cancels the nomination and needs
`can_administer_admins`; removing the member deletes it with the other roles.
`my_relations` and the member list expose it. Charter acceptance and startup
reconciliation take the same per-member lock as nomination cancellation and
recheck the pending tuple with higher consistency before promotion; a
completed cancellation cannot be promoted from a stale lookup.

**Display contacts (2026-10-05).** Membership-enriched team listings include
both `team_admin` and `pending_team_admin` in `Team.admins`, so marketplace
cards keep showing whom to contact before charter acceptance. The per-team
`TeamWithPermissions.admins` projection keeps accepted `team_admin` users only,
as required by the charter gate. While only bootstrap contacts are available,
a pending administrator sees the charter until the detail confirms an accepted
administrator exists. Contact avatars confer no permissions.

**Endpoint.**

| Method | Path                                   | Permission    |
| ------ | -------------------------------------- | ------------- |
| GET    | `/control-plane/v1/team-admin-charter` | authenticated |
| POST   | `/control-plane/v1/team-admin-charter` | authenticated |

`GET` returns the caller's `TeamAdminCharterAcceptance {accepted_at}` for the
configured version, or `null` when they have not accepted it or the charter is
off.

`POST` records the caller's acceptance of the configured version, then turns every
`pending_team_admin` they hold into `team_admin`, writing the new tuple before
deleting the old one. Idempotent: a repeat also promotes a nomination that raced
the first call. Returns `TeamAdminCharterAcceptance {accepted_at}`. The first
acceptance of a version emits the audit event `team_admin.charter.accepted`
`{actor_uid, charter_version}`. With no version set: 409
`team_admin_charter_disabled`.

**Storage.** `team_admin_charter_acceptances`, primary key `(user_id, version)`
plus `accepted_at`, where `user_id` is the Keycloak uid used as the OpenFGA
subject and rows are never updated; `team_admin_charter_state`, one row holding
the last `applied_version` ("" when off).

**Reconciliation.** At startup, under an advisory lock, and only when the
configured version differs from `applied_version`:

- a `team_admin` who has not accepted the version becomes `pending_team_admin`;
- a pending admin who has accepted it, or every one when the charter is off, is
  promoted;
- `applied_version` is stored last, so a failed pass is retried.

It costs one ReBAC read per team, once per version change, and is fail-closed:
an error stops the startup.

**Unchanged invariants.** The last-admin guard and the rescue "orphaned team"
check count `team_admin` only, so a team whose nominated admin never accepts can
still be rescued.

**Frontend.** When `team_admin_charter_enabled` is false or bootstrap has
not loaded, the charter page and notice stay hidden, as does the Responsibilities
entry in team settings. A direct Responsibilities URL redirects to Members once
bootstrap has loaded and reported the charter disabled. When enabled, on the
pages of a team where `my_relations` holds `pending_team_admin`, the charter
page replaces the team content until Accept while the team has no `team_admin`.
Once the team has one, the pages stay
available to the user's other roles under a notice leading to the charter. The
home page, the personal space and other teams stay usable. Team settings show
the Responsibilities section to `team_admin`s, with the time they accepted it,
and to pending admins, with Accept. The member list marks a pending admin's
admin chip in light orange with a clock icon ("Admin (pending)" on hover).

**Rollout.** Publish the theme archive with the charter first, then set the
version: existing admins become pending at the next startup and see the charter
when they open their team. Unsetting the version promotes every pending admin
at the next startup.

## 55. Contract Notes - platform announcements (2026-09-25, issue #2805)

**What it is.** A platform admin authors announcements at runtime; every
enabled one renders as a banner at the top of the app for every authenticated
user. This replaces `platform.frontend.info_banner`, which was deploy-time
configuration and is **removed** — see "Removal" below.

**Model.** One `platform_announcement` row per announcement.

| Field                                            | Meaning                                                                                                                                                                                                                         |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `severity`                                       | `info \| warning \| error \| success`, the same `Literal` as `platform.frontend.upload_warning`. Fixes the banner's colour and icon; neither is separately authorable.                                                          |
| `title`, `description_short`, `description_long` | Locale → text maps (`fr`, `en`), resolved against the viewer's locale with an `en` fallback. The two descriptions are markdown. `description_long` empty for every locale is what removes the more-info action from the banner. |
| `enabled`                                        | Whether it is delivered. Created disabled.                                                                                                                                                                                      |
| `dismissible`                                    | Whether a user may close the banner.                                                                                                                                                                                            |
| `content_version`                                | Bumped when a reader-visible field changes — severity, any text, or `dismissible` — and when a disabled announcement is enabled again. **Never** when one is disabled.                                                          |

**`content_version` is the dismissal key.** The frontend records a dismissal in
`localStorage` as `<id>@<content_version>`, so bumping the version is the only
lever the server has to bring a closed banner back — it cannot reach a
browser's storage. It bumps on an edit, and on the off → on transition, because
putting an announcement back on air is a relaunch and is meant to reach the
users who closed the previous run. It does not bump when an announcement is
switched off, nor when `enabled=true` is re-sent for one already live: neither
changes what is on screen. The content `PUT` never changes `enabled` at all —
the editor fills it from the announcement as it was when the dialog opened, so
honouring it would let a save land on top of a toggle made meanwhile. Delivery
is owned by the `/enabled` endpoint alone. Dismissals are per-browser:
there is no server-side per-user state, and losing the stored set only makes a
banner show again.

**Endpoints.**

| Method | Path                                         | Permission            |
| ------ | -------------------------------------------- | --------------------- |
| GET    | `/announcements/active`                      | authenticated         |
| GET    | `/admin/platform/announcements`              | `can_manage_platform` |
| POST   | `/admin/platform/announcements`              | `can_manage_platform` |
| PUT    | `/admin/platform/announcements/{id}`         | `can_manage_platform` |
| PUT    | `/admin/platform/announcements/{id}/enabled` | `can_manage_platform` |
| DELETE | `/admin/platform/announcements/{id}`         | `can_manage_platform` |

`/announcements/active` returns the enabled banners (patch notes excluded since
section 61) and is gated by authentication only — an announcement is content every user is meant to see. Every admin
mutation emits an audit record (`platform.announcement.created` / `.updated` /
`.toggled` / `.deleted`).

**Delivery.** The frontend polls the active set every 60 s and refetches on
window focus, through the shared `crossSessionRefresh` contract. Deliberately
no SSE channel: the control-plane has one today (tasks), and a second
always-on stream per tab to carry a payload that changes a few times a month is
the wrong trade.

**Removal — BREAKING.** `platform.frontend.info_banner` is gone: the Pydantic
models, the `info_banner` field on the public pre-auth
`GET /frontend/config`, the Helm values block and the configuration samples. A
deployment that set it loses its banner on upgrade and recreates it from the
admin page. Announcements are **post-authentication only**, so unlike the old
banner they do not render on the GCU-acceptance and root-bootstrap screens.

**Not in this slice.** Scheduling (start/end dates) — the planned follow-up; the
model does not preclude it. No per-team or per-role targeting.

## 56. Contract Notes — prompt commands (2026-09-28, PROMPT-CMD-01)

**What it is.** A prompt may carry an optional `command`: a lowercase unaccented
slug (`^[a-z0-9_-]+$`, ≤ 64 characters) that runs it from the chat composer by
typing `/` plus that slug. Full design: `PROMPTS.md` §3.2.

**Payload changes, all additive.** `PromptSummary` and `PromptDetail` gain
`command: str | None`; `CreatePromptRequest` and `UpdatePromptRequest` accept it,
with blank or whitespace-only input stored as no command. Uniqueness is per
team, guaranteed by a partial unique index rather than an application check.

**New endpoint — `GET /control-plane/v1/teams/{team_id}/prompt-commands`**,
`CAN_USE_TEAM_AGENTS`, returning `list[PromptCommandSummary]`
(`prompt_id`, `command`, `name`, `description?`, `emoji?`).

Its own surface rather than a filter over the prompt listing, because that
listing is **capped at 100 rows**: the composer resolves a typed command against
every command the team holds, and a command past the cap would resolve to
nothing — silently, since an unmatched token is sent to the agent as ordinary
text. Carrying neither the prompt text nor its counters is what lets this one be
uncapped.

**Error shape — one new code.** A prompt write that collides on the command
returns 409 with an **object** detail, `{"code": "prompt_command_conflict",
"message": ...}`, so a form can mark the command field rather than the name.
Reserved `skill` assignment also returns an object detail with
`prompt_command_reserved`; legacy and batch-import rules are in `PROMPTS.md`
§3.2. Other prompt errors keep plain-string detail. Name and command conflicts are
told apart by asking the database which constraint fired, not by parsing the
driver's message; a name collision wins when both apply.

**Copy semantics.** `promote` copies the command and returns 409 on a collision,
matching how it already treats the name. A marketplace import copies it and, on
a collision in the destination team, appends the first free `-N` suffix from
`-2` — again matching the name.

**Execution.** `RuntimeContext` gains an optional `command` descriptor
(`RUNTIME-EXECUTION-CONTRACT.md` §8.98) that the composer sets on a command
turn; the turn's content is the prompt's text, and the runtime knows nothing
about prompts.

## 57. Contract Notes — platform UI theme settings (2026-10-02, #2933)

**What it is.** A platform admin sets the UI theme users get by default and the
themes withdrawn from their choice. Theme ids are opaque to the control plane:
the frontend owns the theme catalog (shipped themes plus valid deployment ZIP entries) and ignores ids outside it.

**Model.** One `platform_ui_settings` row at most (`id = 'default'`, CHECK
constraint): `default_theme` (nullable), `hidden_themes` (JSON list),
`updated_by`, `updated_at`. No row means "never set".

**Endpoints.**

- `GET /control-plane/v1/admin/platform/ui-settings` → `PlatformUiSettings`
  (`default_theme`, `hidden_themes`, `updated_by`, `updated_at`; defaults and
  `updated_at: null` when never saved).
- `PUT /control-plane/v1/admin/platform/ui-settings` with
  `SetPlatformUiSettingsRequest` (`default_theme`, `hidden_themes`) replaces both.
  Ids match `^[a-z][a-z0-9-]{0,31}$`, at most 32 distinct hidden ids, and the
  default must not be hidden; violations are 422 at parsing. Emits the audit
  event `platform.ui_settings.updated`.
- Both require `organization#can_manage_platform`, like announcements.

**Public exposure.** `FrontendConfig.ui_themes` (`default_theme`,
`hidden_themes`) on the unauthenticated `GET /frontend/config`, omitted while
no row exists, `default_theme` omitted when null (`exclude_none`). Ids only, no
admin-authored content. The frontend caches it so its boot script can apply the
theme before the next load's config arrives. A running client refreshes the
public config after its own admin save, on window focus and every 60 seconds,
keeping the last good settings on failure.

## 58. Contract Notes — copy an agent to other teams (2026-10-04, #2949)

**What it is.** An editor copies an agent's configuration into the personal
space or other teams they edit, or duplicates it in its own team. Each
destination gets a new, independent agent; nothing records its origin except
the audit event.

**Endpoints.** Both require `team.can_update_agents` on the source team.

- `GET …/agent-instances/{id}/copy-targets` → `AgentCopyTargetsResponse`: for
  the personal space and every team the caller edits (the source included),
  `template_enabled` and `missing_capabilities` (`id`, `name` i18n key).
  Advisory; the copy re-checks everything.
- `POST …/agent-instances/{id}/copy` with `AgentCopyRequest`
  (`target_team_ids`, optional `display_name` and `locale`) → `AgentCopyResponse`, one
  `AgentCopyResult` per distinct target (`agent` or `error`, plus
  `dropped_capabilities` and `notices`, each naming the capability by `id` and
  `name` i18n key; a notice says what an editor must redo there). Each target needs `team.can_update_agents` and is
  stored under its canonical id (`personal` → `personal-<uid>`). A target where
  the template is not enabled fails; a failed target never stops the others.
  `display_name` is only accepted for a single target equal to the source
  (Duplicate), otherwise 422. A Duplicate under a taken name fails with
  `error_code: "agent_name_conflict"` on its result (§60).

**What a copy carries.** Name (kept when free in the destination, else the
first free `<name> (copy <n>)`, n from 1, see §65 Names), description, template, tuning values and
reasoning settings. Each selected capability the destination can use goes
through the pod's `copy-config` (`RUNTIME-EXECUTION-CONTRACT.md` §8.102):
scope-private settings are reset when the team changes, configuration files
are recreated. A capability the destination cannot use, or that the pod
answers with 404/422, is left out and listed. Not carried: conversations, the
agent file space, prompt references, team-level settings. Emits the KPI
`agent.created_total` and the audit event `agent.copied` (source agent and
team, target team, new agent, user, dropped capabilities).

## 59. Contract Notes — user profile pictures (2026-10-06, #2977)

**What it is.** A person sets or removes their own profile picture; it replaces
their initials wherever their avatar is shown.

**Endpoints.** Both are `authenticated_user`, self only: the target is always
the caller and no parameter can name someone else.

- `POST /control-plane/v1/users/me/avatar` (multipart, field `file`) → 204.
  Same validation as team avatars (5 MB, JPEG/PNG/WebP, declared type must match
  the content), 400 otherwise with the picture unchanged. Accounts whose id is
  not a UUID (service accounts) get 400.
- `DELETE /control-plane/v1/users/me/avatar` → 204, idempotent.

**Model.** Nullable `users.avatar_object_storage_key`; objects live at
`users/{uid}/avatar-{uuid}{ext}` in the content bucket. The previous object is
deleted (best effort, warning on failure) on replace, delete and
identity-provider account deletion (the local directory only suspends, so the
picture stays); `ContentStore.delete_object` is idempotent on every backend.

**Exposure.** `UserSummary.avatar_image_url` (optional, presigned 1 h) only
where a picture renders. Bootstrap `current_user` and team admin summaries
(team list and single team) carry it. The operator's trace detail response
includes the owner's signed profile picture URL for the conversation card.
Member lists, platform-role holders,
`GET /users/by-ids` and `GET /user` never carry it. Attached after the 5-minute
display-name cache, so a change shows on the next call; presigns of one batch
run concurrently, at most 8 at a time. Never exported or logged.

## 60. Contract Notes — agent names unique per team (2026-10-11, #3042)

**Rule.** Two agents of one team or personal space cannot share a name. Names
are compared after trimming and ignoring case; the same name stays free in
another team. The request schemas trim `display_name`, and the database holds
the unique index `uq_agent_instance_team_name` on
`(team_id, lower(display_name))` (names are stored trimmed).

**Refusals.** Create (`POST …/agent-instances`, JSON or with assets) and rename
(`PATCH …/agent-instances/{id}`) under a taken name answer **409** with
`detail = {"code": "agent_name_conflict", "message": …}`; a rename to the
agent's own name in another case is accepted. A Duplicate reports the same
code as `AgentCopyResult.error_code`. Create checks before any pod call.

**Resolutions.** A copy to another team takes the first free `<name> (copy <n>)`
(n from 1, word per §65 Names; `<name>_imported-<n>` before #3044), compared the same way, and
retries once with the next free name if a concurrent copy took it. A platform
import renames a conflicting agent the same way.

**Upgrade.** Migration `a4d85307ea0e` trims every name and renames later
duplicates `<name> (2)`, `<name> (3)`… in creation order (the oldest keeps its
name) before creating the index.

## 61. Contract Notes - patch-note announcements and activation history (2026-10-09)

Extends section 55.

**Kind.** `platform_announcement.kind` is `banner` (default, every pre-existing
row) or `patch_note`, fixed at creation (an update changing it is refused,
`422`). `Announcement.kind` is always present; `AnnouncementWriteRequest.kind`
defaults to `banner`. A patch note keeps one markdown body per locale in
`description_long` (same 20,000-character cap); the server stores it with
`severity="info"`, `dismissible=true` and an empty `description_short`. Its
`title` is a plain-text locale map validated like a banner's (200 characters),
and must cover exactly the locales that have a body.

**One active patch note; dismissal and re-show.** Superseded by 61.1
(2026-10-13): any number of patch notes can be enabled, and the per-note
dismissals, the unique index, its `409` and `dismissal_count` are gone. Toggle,
content update and delete still read the row `FOR UPDATE`.

**Activation history.** Superseded by 61.1: one line per exposure
(`platform_announcement_exposure`) instead of one event per change.

### 61.1 Patch-note packages, order and exposure history (2026-10-13)

Replaces "one active patch note,
shown when enabled, dismissible for good" and the event history.

**Working area.** The `patch_note` rows of `platform_announcement` are what
administrators edit; users never read them. `enabled` means "included in the
next announcement": any number can be enabled, a patch note is created
disabled, and toggling writes no history. Its `content_version` keys nothing.

**Order.** `Announcement.position` (`platform_announcement.position`, nullable
integer): 1 at the top for a patch note, `null` for a banner. A new patch note
takes position 1 and the others move down. `GET /admin/platform/announcements`
returns `Announcement[]`: banners newest first, then patch notes by position.

**Announcement = frozen package.** Announcing snapshots the enabled patch
notes, in position order, as `PatchNoteSnapshot { id, title, description_long }`
with every locale they hold. Users read that package, and only that, until the
next announcement or a withdrawal; later edits, reorders, toggles and deletions
do not reach it. Every announcement is a new package, pending again for every
user. Withdrawing leaves no package in effect: the user read is empty and
nothing is pending.

The announce request carries the ids the administrator confirmed, in order;
the package is frozen only when the enabled patch notes are exactly that list,
so a change made meanwhile by someone else is refused, not announced. A
package holds at most 10 patch notes (`MAX_PATCH_NOTES_PER_ANNOUNCEMENT`).
Announce, withdraw, create and reorder take one transaction-scoped advisory
lock on PostgreSQL, so at most one package is ever in effect.

**Exposures.** `platform_announcement_exposure` holds one row per exposure, no
foreign key so it outlives the announcement: `id`, `kind`, `announcement_id`
(the banner; for a package, its first patch note), `label` and `severity` as
they were at the start, `actor_uid`, `activated_at`, `deactivated_at` (null
while it lasts), and for a package `note_count` and `package`. A banner's row
starts when it is enabled (toggle, or created enabled) and ends when it is
disabled or deleted. A package's row starts at the announcement and ends when
the next one replaces it or when it is withdrawn. The announcement *in effect*
is the open `patch_note` row with a non-null `note_count`. Rows are written in
the same transaction as the change.

**Seen.** `platform_announcement_seen`, one row per user (`user_id`,
`announcement_id`, `seen_at`), replaces `platform_announcement_dismissal`. An
announcement is pending for a user when one is in effect, it opens the dialog
(every package does, except the one the upgrade creates, see below) and the
user's row does not name it. A record never moves a user back to an older
announcement (one guarded upsert). Rows are removed with the user
(`DELETE /users/{id}`).

| Method | Path                                                         | Permission            | Request / response |
| ------ | ------------------------------------------------------------ | --------------------- | ------------------ |
| GET    | `/announcements/patch-notes`                                 | authenticated         | `PatchNoteHistory { patch_notes: PatchNoteSnapshot[], pending_announcement_id: str \| null }`: the package in effect, empty when none |
| PUT    | `/announcements/patch-note-announcements/{id}/seen`          | authenticated         | `204`, idempotent; `404` when the id is not an announced package. Identity from the token only |
| PUT    | `/admin/platform/announcements/patch-notes/order`            | `can_manage_platform` | `PatchNoteOrderRequest { ids: str[] }` (at most 1000) → `204`; `409`, changing nothing, unless the list names each patch note exactly once |
| GET    | `/admin/platform/announcements/patch-notes/announcement`     | `can_manage_platform` | `PatchNoteAnnouncement { id, announced_at, announced_by } \| null`: the announcement in effect |
| POST   | `/admin/platform/announcements/patch-notes/announcement`     | `can_manage_platform` | `PatchNoteAnnounceRequest { ids: str[] }` (1 to 1000) → `201` `PatchNoteAnnouncement`; `409`, announcing nothing, when no patch note is included, when more than 10 are, or when the included ones are not exactly `ids` in order |
| DELETE | `/admin/platform/announcements/patch-notes/announcement`     | `can_manage_platform` | withdraw, `204`; `404` when none is in effect |
| GET    | `/admin/platform/announcements/patch-notes/announcements/{id}` | `can_manage_platform` | `PatchNoteSnapshot[]`: the package of a history line; `404` for an unknown line or one without package |
| GET    | `/admin/platform/announcements/activation-history`           | `can_manage_platform` | `AnnouncementExposure[]`, 100 newest first |

`AnnouncementExposure` is `{ id, kind, announcement_id, label, severity,
note_count, activated_at, deactivated_at, actor_uid }`; there is no `action`.
For a patch-note line `label` is the first note's title and `note_count` the
size of the package; `note_count` is null for a banner and for a line that
kept no package, which cannot be opened. `GET /announcements/patch-notes` is
read once per application load (no polling). Audit records:
`platform.announcement.patch_notes_reordered`, `.patch_notes_announced`,
`.patch_notes_withdrawn`.

**Removed.** `GET /announcements/patch-note` and `ActivePatchNote`;
`PUT /announcements/{id}/dismissal`; `AdminAnnouncement` and its
`dismissal_count`; the `409` on concurrent activation; `auto_disabled_ids` in
the `.created` and `.toggled` audit records; `AnnouncementActivationEvent` and
its `action`; `platform_announcement_activation_event`.

**Upgrade.** Migration `e5ff6d80cc9f` drops the unique index and the dismissal
table and numbers existing patch notes newest first. Migration `a6c1d94e27b3`
converts the events to exposure rows (each activation paired with the
deactivation that followed; earlier patch-note activations become ended rows
without package) and makes the enabled patch note the first package, with
`opens_dialog = false`: readable from "What's new", pending for nobody. No
user gets a dialog until an administrator announces.

## 62. Contract Notes — agent creation assistant (2026-10-08)

**What it is.** In the agent form header, a user describes in plain words what
the agent should do; the platform drafts a short name, role and description, a
system prompt and a capability selection. Nothing is saved: the form applies
the items the user ticks. Templates without free capability selection offer
no capability recommendations; their included capabilities and saved
configuration remain unchanged.

**Endpoint.** `POST …/teams/{team_id}/agent-templates/{template_id}/draft-agent`,
body `AgentDraftRequest` (`description` 1-4000 chars, `language`,
optional `agent_name` / `agent_role`, `capabilities`: `{id, name, description}`
already translated by the client) → `AgentDraftResult` (`name` ≤ 60,
`role` ≤ 120, `description` ≤ 300 chars, each nullable; `system_prompt`,
`capability_ids`). At most 500 candidate
capabilities. Requires `team.can_update_agents`; the
template is resolved exactly as for agent creation (404 when missing or not
usable by the team). Only candidate ids the template advertises and the team
`can_use` reach the pod, and only those can come back. Forwarded with the
caller's token to the pod's `/agents/creation-assistant/draft`
(`RUNTIME-EXECUTION-CONTRACT.md` §8.111); the pod reads the admin settings
below itself. The 404 also covers edit mode when the agent's template is no
longer usable; the frontend shows its "not available" copy for 404 and 501.
Errors: 422 invalid body or pod 422; 403/503/504 passed through; 504 when the
pod does not answer within 55 s; 503 unreachable pod, or no free connection
to it within 5 s (shared runtime client pool); 501 pod without the
operation; 502 otherwise, including a pod 401.

**Admin settings.** `GET`/`PUT`/`DELETE
/control-plane/v1/admin/platform/creation-assistant`, gated like the platform
prompt (`can_edit_platform_prompt`). Stored in the single-row
`creation_assistant_settings` table (Alembic `93427a5fe874`): `text` and
`model_profile_id`, both nullable (`NULL` = pod default), and
`reasoning_effort` (text not null, default `off`, check constraint
`off`/`low`/`medium`/`high`). All three return
`CreationAssistantSettings`: `text` (override or pod default), `default_text`
(from the pod's `/agents/platform-prompt`), `default_revised_at`,
`default_changed_since_override` (an override exists and the pod's revision
date is later than the row's `updated_at` date; `updated_at`/`updated_by` date
the meta-prompt, so a model-only or reasoning-only save leaves them unchanged),
`is_default`, `source_unavailable`, `missing_language_placeholder`,
`model_profile_id`, `reasoning_effort`, `default_model_profile_id` (the pods'
default chat profile when every reachable pod names the same one, else
`null`), `model_options` (`{profile_id, name, supports_reasoning,
reasoning_efforts}`: the chat profiles every enabled pod advertises whose
model is activated platform-wide (`default_on`); team-only and personal-space
grants do not qualify,
`supports_reasoning` when the profile is among the catalog's
`model_thinking_profile_ids` and `model_reasoning_efforts` does not map it to
`[]` (nothing the pod can send), `reasoning_efforts` its selectable levels from
`model_reasoning_efforts`, empty for on/off), `updated_by`, `updated_at`. PUT
`{text, model_profile_id, reasoning_effort}` (`reasoning_effort` defaults to
`off`) replaces all three: `text` is `null` (keep the built-in text) or non-blank, at most
20,000 characters and free of reserved tags (422); a missing `{language}`
placeholder is accepted and flagged; a new `model_profile_id` outside
`model_options` is refused (422); the stored one is accepted without
re-checking the catalog; a `reasoning_effort` outside the four values is
refused (422), but it is never checked against the model: the pod clamps it
(any non-`off` value is "on" for an on/off profile, the nearest declared level
otherwise), so a catalog change cannot block a save. DELETE clears `text`
only, keeping model and effort. The pod reads both from
`GET /teams/{team_id}/creation-assistant/settings` (`can_update_agents`,
returns `CreationAssistantRuntimeSettings`: `creation_assistant_prompt`,
`model_profile_id`, `reasoning_effort`) with the caller's bearer while drafting; no request body,
to the control plane or to the pod, can set them. The model only selects
what the assistant calls; the drafted agent keeps its routed model.

**Token usage.** The six token-usage KPI presets (`user_token_usage_*`,
`token_usage_*`: over time, by model, by agent) sum `agent.turn_completed` and
the pod's `agent.creation_assistant_completed` events that carry tokens (a
timeout or provider error is emitted without them), so a draft counts for the
calling user and the team in the path even if the agent is never saved.
By-agent rows put these calls under `__creation_assistant__`, translated by the
frontend. Turn, conversation and activity presets are unchanged. The platform
preset `creation_assistant_usage` (`can_observe_platform`, no `team_id`)
returns `CreationAssistantUsageResponse`: `total_tokens`, `input_tokens`,
`output_tokens` and `drafts` (calls the provider answered, usable or not) for
the period, read from `agent.creation_assistant_completed` only.

## 63. Contract Notes — team model settings, recommended model and composer model choice (2026-10-09, #3029)

Amends §33 (per-agent reasoning), §37 (team routing policy) and §41 (effective
chat model). Runtime side: `RUNTIME-EXECUTION-CONTRACT.md` §8.114.

### §37 amended — the team policy becomes the team's Models section

**Policy shape** (`TeamRoutingPolicy`, `PATCH` still a full typed replacement):

| Field                             | Meaning                                                                    |
| --------------------------------- | -------------------------------------------------------------------------- |
| `chat_default_profile_id`         | Unchanged: the team default, `null` = pod default                          |
| `disabled_model_ids`              | Model capability ids the team disabled for its members (exceptions)        |
| `reasoning_default_off_model_ids` | Model capability ids whose composer reasoning row starts OFF (exceptions)  |

Both lists are stored as **exceptions**, keyed by model capability id (as
`can_use` and the reasoning store are), in the new
`disabled_model_ids_json` / `reasoning_default_off_model_ids_json` columns. So a
model the platform newly allows arrives enabled, with reasoning on by default,
with no team write.

**`agent_profile_overrides` is removed** from the policy, its schemas,
`ExecutionPreparation` and the runtime. Alembic revision `e9026d8e4db6` copies
each override into `recommended_chat_profile_id` of the team's instances of that
template that have none, then drops the column (lossy downgrade). An imported
old bundle is mapped the same way; `legacy_overrides_mapped` counts it in the
import report.

**Write validation.** The default's model must be usable and not disabled
(`ModelDisabledForTeamError`, 422). The default model, explicit or effective,
cannot be disabled (`DefaultModelNotDisableableError`, 422). Exception ids the
team can no longer use are pruned silently. Newly disabled models clear the
team's agent recommendations naming them in the same transaction. A write that
disables models is refused with 503 (`ModelCatalogUnavailableError`) when one
of the team's pod catalogs cannot be read and either no default is stored (the
pod defaults it must protect are unknown) or a model is newly disabled (the
recommendations to clear are unknown): it never fails open.

**Optimistic concurrency.** The request takes an optional `expected_version`
(the `version` last read, 0 before any write). When set and the stored
version differs, the write is refused with 409
(`RoutingPolicyVersionConflictError`); the Models section reloads and warns.
Omitted, the write is unconditional as before.

**Write gate narrowed: `team_editor` → `team_admin`** (`can_update_info`,
owner decision 2026-10-09). Every remaining field belongs to the Models section.
A personal space's owner keeps the write through the system-team bypass. Team
editors and analysts get a read-only view and keep steering models per agent
through the recommended model. Reads (`GET …/routing-policy`,
`…/available-models`) keep their elevated-role gate.

**New read.** `GET /teams/{team_id}/routing-policy/disable-impact?capability_id=`
(`team_admin`, it exposes agent names) → `DisableImpact { agents:
[{agent_instance_id, display_name}] }`: the instances whose recommendation maps
to that model. One instance query plus the shared catalog aggregation.

**`available-models`** gains `display_name` and `reasoning_available` per
profile, and `effective_default_profile_id`: the stored default, else the pod
default of the team's pods when they agree. It now carries the routing-policy
cache tag, invalidated by an agent `PATCH`.

**Platform revocation.** When a model loses `can_use` for a team (grant removal,
personal-space scope revoke) or platform-wide (default-on switched off, for
teams without an explicit grant), `capabilities/service.py` clears the matching
recommendations and prunes the team exception lists. A stored team default on
that model is cleared too, so the pod default takes over and turns keep
working; the Models section then shows the pod default as the default. No team
dialog.

**Disable fallback.** Agents recommending a disabled model follow the team
default. A conversation whose member chose that model goes back to the agent's
recommended model (itself the team default when the agent has none) on its
next refresh.

**Agent save vs disable.** An agent create or update re-checks its
recommendation against the team policy inside its own write transaction, under
a shared lock on the policy row, and an update that does not set
`recommended_chat_profile_id` keeps the stored value rather than the one loaded
before the write, so a recommendation a concurrent disable cleared is never
written back.

**Non-goal reversed.** "A per-message composer picker" (§37 V1 non-goals) is
now in scope: see §41 below. Per-user routing *policy* stays out: the user's
choice is per conversation and never stored server-side.

### Agent instance — `recommended_chat_profile_id`

On `ManagedAgentTuning` (inside `tuning_json`, no schema change),
`CreateAgentInstanceRequest`, `UpdateAgentInstanceRequest` (absent = unchanged,
`null` = follow the team) and `ManagedAgentInstanceSummary`. Validated on write
against `can_use` ∩ team-enabled ∩ the instance pod's chat profiles (422). It
reaches the pod on the trusted runtime binding, never on request content.

### §33 amended — per-agent reasoning retired

`reasoning_enabled` / `reasoning_default_on` leave `ManagedAgentTuning`, the
create/update requests, `ManagedAgentInstanceSummary`, `AgentTemplateSummary`
and the agent form. Stored rows and old bundles still load, with the keys
ignored. The two Amendment B and #2473 addenda above no longer apply.

`_platform_reasoning_control` keeps one gate: the descriptor is emitted whenever
at least one model has reasoning enabled platform-wide, for every agent, without
`params.default`. The composer seeds the row from the chosen model's team
default. `ManagedAgentRuntimeBinding` gains `team_disabled_model_ids`, read
with the policy row. The call's short reads run on two concurrent sessions
(instance, team settings, policy / reasoning, platform binding, platform
prompt): at most 2 pooled connections per turn instead of 5.

`ExecutionPreparation.chat_profile_id` replaces `agent_profile_overrides`. It
is set only from the evaluator's `agent_model_override` (service identity
only, validated like a recommendation) and forwarded as
`RuntimeContext.chat_profile_id`. The chat UI does not forward it.

### §41 amended — the composer reads the selectable models

`EffectiveChatModel` gains:

| Field               | Meaning                                                                                                                                                                         |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `selectable_models` | `SelectableChatModel { profile_id, capability_id, name, display_name, reasoning_enabled, reasoning_default_on }`: chat models served by the instance's pod, `can_use`, not team-disabled. One row per model; the resolved model's row is keyed by the resolved profile |
| `choice_locked`     | `true` when a platform binding or a pod per-agent override fixes the model; `selectable_models` is then empty                                                                    |

The resolution now includes the instance recommendation (validated like the
pod does) and no user level, so `name` names what a new conversation starts on.
No I/O is added. Unreachable pod: empty, as before. Still members-readable;
still no precedence level revealed.

**Non-goal reversed.** "Making the chip a model picker" is now in scope: the
composer's model control lists `selectable_models` and keeps the choice per
conversation in browser session storage (`chat.composer.{sessionId}`), sent as
`runtime_context.chat_profile_id` on each turn. The page re-reads this route on
mount, window focus (both at most once per 30 s) and conversation switch; a
choice missing from a refetch is dropped with a notice. Component: `docs/swift/ux/COMPONENT-UX.md`
`ReasoningChip`.

## 64. Contract Notes — agents marketplace publication settings (2026-10-12, #3044)

**Settings.** Whether the team's editors may publish ("publication enabled") and how many agents it may publish. A default every collaborative team follows, `platform_marketplace_settings`
(one row at most, `id = 'default'`; absent = switch off, quota 5), and two
nullable overrides on `teammetadata`, `agents_publishing_enabled` and
`agents_publish_quota` (null = Default; quota `>= 1` by CHECK). Effective value =
override, else default, per setting; a team created later follows the default.

**Endpoints** (all `organization#can_manage_platform`; team admins get 403):

- `GET /control-plane/v1/admin/marketplace-settings` → `MarketplaceSettings`:
  `default` (switch, quota, `updated_by`, `updated_at`) and per team its
  overrides, effective values and `published_count`.
- `PUT /control-plane/v1/admin/marketplace-settings/default` and
  `PUT /control-plane/v1/admin/teams/{team_id}/marketplace-settings` (both
  fields replaced, null = back to Default) → `MarketplaceSettingsUpdateResult`
  (`settings` + `impact`). Quota below 1 or missing: 422.
- `GET …/marketplace-settings/default/impact?agents_publishing_enabled=` and
  `GET /control-plane/v1/admin/teams/{team_id}/marketplace-settings/impact?agents_publishing_enabled=`
  (omitted = Default) → `MarketplaceSettingsImpact` (`affected_team_ids`,
  `removed_published_agents`), read-only.
- Any change turning a team's effective switch from on to off removes the
  team's published agents in the same request (§65, reason `switch_off`); the
  write response reports the count. Audit events
  `marketplace.settings.default_updated` and `marketplace.settings.team_updated`.
  `published_count` and `removed_published_agents` count marketplace entries in
  state `published`.
- A switch-off always wins over a concurrent publication: the publish write
  re-reads the switch and the team's visibility under share locks on the
  `platform_marketplace_settings` row then the `teammetadata` row, which the
  Default, override and visibility writes lock (Postgres only).

**Permissions.** No dedicated role: `TeamPermission` gains
`can_publish_marketplace_agents` (`team_editor`) and
`can_unpublish_marketplace_agents` (`team_editor or team_admin`).
`TeamWithPermissions.marketplace` (null for personal spaces) carries the
effective switch and quota and `published_count`. ReBAC detail: `REBAC.md`
§Team editor.

## 65. Contract Notes — agents marketplace (2026-10-12, #3044)

**Storage** (revision `24c2f88374fe`). `agent_marketplace_entry`: one row per
agent (unique `agent_instance_id`, FK cascade), `state` `published | removed |
dismissed`, removal reason, optional platform admin message and date, the
snapshot (template, name, description, `tuning_json`, captured capabilities
with their i18n name, description and icon), `version`, `first_published_at`
(listing order), `published_at`, `snapshot_source_updated_at`.
`agent_marketplace_entry_file` holds the snapshot's configuration files keyed by
`(entry_id, capability_id, asset_key)`. `agent_marketplace_like` (soft unlike
`removed_at`, one active like per user and entry by partial unique index) and
`agent_marketplace_import` (destination, importer, resulting agent `SET NULL`)
are dated rows kept across removal and republication; everything cascades with
the agent, and team deletion now deletes the team's agents, first keeping each
agent's name on its sessions (`agent_display_name`) as a single deletion does,
then emitting one `agent.deleted_total` KPI per agent (same dims as a single
deletion) and one audit `agent.unpublished` with reason `team_deleted` per
published entry.

**Version.** `version` grows on every publication and every removal; publish,
republish and unpublish send `expected_version` (absent for a first
publication) and get **409** `marketplace_version_conflict` on a mismatch. A
team's publications are serialized (row lock plus a per-team advisory lock).

**Team endpoints** (`/control-plane/v1/teams/{team_id}/agent-instances/{id}/…`):

- `POST …/publish` `{expected_version}` → `AgentMarketplaceState`. Requires
  `can_publish_marketplace_agents` (403), not a personal space (403), an
  enabled and unsuspended agent, a public team, the effective switch on, a
  public agent type and, for a new publication (first one or after a
  removal), a published count below the quota (409 with codes
  `marketplace_agent_inactive`, `marketplace_team_private`,
  `marketplace_switch_off`, `marketplace_template_not_public`,
  `marketplace_quota_reached`). For a template without free selection the
  selection is its included defaults usable by the team, whatever is stored
  (older saves kept `[]`); Copy to… resolves it the same way. Each
  selected capability goes through the pod's `export-config` (runtime §8.113)
  with the caller's token; any failure keeps the previous snapshot: 422
  `marketplace_capability_not_exportable` (with `capability_id`) or 503
  `marketplace_runtime_unavailable`. Audit `agent.published`. Values of a
  field typed `secret` (by the agent's stored fields or its template's) are
  left out of the snapshot, so the detail never shows them and an import
  leaves them unset.
- `POST …/unpublish` `{expected_version, reason?}` → 204. Editors and the
  team admin (`can_unpublish_marketplace_agents`) set `dismissed`; a platform
  admin (`can_manage_platform`) sets `removed` with reason
  `removed_by_platform_admin` and the optional message, which only they may
  send (403 otherwise). Audit `agent.unpublished`.
- `POST …/marketplace-dismiss` → 204: hides a `removed` state for the team
  (editors and team admin).

**Automatic removal** (state `removed`, files deleted, likes and imports kept,
audit `agent.unpublished`): suspension (`AgentInstanceStore.set_suspension`,
reason `suspended`), deactivation (status update to disabled, `deactivated`),
team made private (`team_private`), effective switch turned off
(`switch_off`). Team deletion audits `team_deleted` and a single agent deletion `deleted` before the entries cascade.
Reactivation never republishes.

**Team card.** `ManagedAgentInstanceSummary.marketplace` (`state`, `version`,
`published_at`, `modified`, removal reason, message and date, `like_count`,
`import_count`) on `GET /teams/{team_id}/agent-instances`. `modified` compares
the agent's `updated_at` with `snapshot_source_updated_at`; a save that changes
nothing no longer moves `updated_at`, a real save stamps it to the
microsecond. Members without `can_unpublish_marketplace_agents` only get
`published` (never `modified`);
other states are omitted for them. `CapabilityImpactPreview.published_instances`
counts the published agents a revoke would suspend.

**Marketplace endpoints** (`/control-plane/v1/marketplace/agents`, any
authenticated user, published entries only, else 404):

- `GET /marketplace/agents?q=&team_id=` → `MarketplaceAgentSummary[]`, newest
  first publication first (a republication keeps its place), with the team's
  current name, `like_count`, `import_count`, `liked_by_me`, `published_at`.
- `GET /marketplace/agents/{entry_id}` → `MarketplaceAgentDetail`: adds
  `agent_instance_id` (the published agent, which a platform admin's removal
  addresses through the team-scoped `…/unpublish`), `likes_since_update`
  (likes on the current version), tuning values, capabilities and files as
  capability, name and size. No endpoint returns a file's content.
- `PUT | DELETE /marketplace/agents/{entry_id}/like` → summary; idempotent,
  own team included.
- `GET /marketplace/agents/{entry_id}/import-targets` → the copy readiness
  (§58) for the personal space and teams where the caller updates agents,
  publishing team excluded.
- `POST /marketplace/agents/{entry_id}/import` `{target_team_ids, locale?}` →
  `AgentCopyResult[]`: the agent copy (§58) from the snapshot, files passed
  inline as `asset_files` so the publishing team is never read; the publishing
  team is refused per destination (`error_code` `marketplace_publishing_team`);
  one import row per success. Both import routes answer 409
  `marketplace_template_not_public` to a caller other than a platform admin
  when the agent type is no longer public, as Copy to… refuses it.

**Names.** A free name is kept. On a conflict, Copy to… and marketplace import
take the first free `<name> (<word> <n>)`, n from 1, `<word>` from a fixed
server map of the optional `locale` field of the copy and import bodies
(`fr` → `copie`, `en` → `copy`; absent → `copy`). A platform import keeps `<name> (2)`, n from 2.
The frontend sends its UI language.

## 66. Contract Notes — required team description (2026-10-12, #3067)

**Rule.** A team's description states its objectives regarding its use of AI
and is required: 20 to 500 characters once trimmed, stored trimmed. Personal
spaces keep no description. The bounds, the placeholder and the pydantic type
`TeamDescription` live in `fred_core.teams.metadata_store`.

| Schema              | Field                        | Type                               | Notes                                                                                           |
| ------------------- | ---------------------------- | ---------------------------------- | ----------------------------------------------------------------------------------------------- |
| `CreateTeamRequest` | `description`                | `string`, 20-500, **required**     | `POST /teams` answers 422 when missing or out of bounds; no team is created                      |
| `UpdateTeamRequest` | `description`                | `string`, 20-500, optional         | Unset keeps the stored value; explicit `null`, blank or out of bounds is 422 (never cleared)     |
| `Team`              | `description`                | `string \| null`                   | Unchanged; `null` only for personal spaces                                                      |
| `Team`              | `description_is_placeholder` | `boolean`, default `false`         | `true` while the stored description is the placeholder; inherited by `TeamWithPermissions`      |

**Breaking.** `CreateTeamRequest.description` is required and
`UpdateTeamRequest.description` no longer clears the value. Only the Fred
frontend and the platform importer call these routes.

**Database.** `teammetadata.description` is `VARCHAR(500) NOT NULL` with the
check `ck_teammetadata_description_min_length` (`length(trim(description)) >=
20`). Migration `c9acb7dd3ad0` first gives every missing, blank or too-short
description the placeholder « Description à compléter par l'administrateur de
l'équipe. ».

**Placeholder.** One frozen constant (`TEAM_DESCRIPTION_PLACEHOLDER`): changing
its text needs a data migration. A platform import and the Knowledge Flow
storage backfill use it instead of failing; the import report carries one
warning, "N teams received a default description.". The frontend shows the
placeholder translated and reminds team admins (`can_update_info`) on the
team home and in team settings.

## 67. Contract Notes — platform admin team editing (2026-10-16, #3145)

**Route.** `PATCH /teams/{team_id}/registry`, gated on
`organization#can_edit_team_registry` (`platform_admin` only; `team_manager`
keeps `POST /teams` but not this). Body `EditTeamRegistryRequest`; response
`TeamWithPermissions`, built without the caller's `can_read` (they need not be
a member).

| Field              | Type                         | Notes                                                                       |
| ------------------ | ---------------------------- | --------------------------------------------------------------------------- |
| `name`             | `string`, 1-180, optional    | Trimmed; its own name is a no-op; another team's name is 409                 |
| `description`      | `string`, 20-500, optional   | Rules of §66; `null` is 422                                                 |
| `add_admin_ids`    | `string[]`, default `[]`     | `team_admin`, or `pending_team_admin` until the charter is accepted (§54)    |
| `remove_admin_ids` | `string[]`, default `[]`     | Drops `team_admin` and `pending_team_admin`; the user stays a team member    |

A user in both lists is 422. Unknown team or personal space: 404. Admins move
as a diff so pending nominations and concurrent team-admin changes survive.

**Order.** Under the team role lock, every refusal comes before any write: the
name pre-check, then a 409 when no active `team_admin` would remain (a sole
replacement still owing the charter counts as none, with its own message).
Relations are written, then the name and description; the residual rename
race after the pre-check answers 409 with the admins already changed, as for
`PATCH /teams/{team_id}`. Both routes share the rename helpers.

**Audit.** One `team.registry.edited` event per edit that changed something:
`actor_uid`, `team_id`, `changed_fields`, `admins_added`, `admins_removed`
(ids only, as requested). An edit that fails after its admin changes were
written still emits it, with empty `changed_fields`. See the [team registry
governance rules](../platform/REBAC.md#team-registry-governance--existence-only).

**Refusal codes.** The 409 bodies of `TeamAlreadyExistsError` and
`TeamAdminConstraintError`, on every route that raises them, carry a stable
`code` next to the English `detail`: `team_name_taken`, `team_last_admin`,
`team_admin_pending_charter` (sole replacement still owing the charter). The
admin Teams dialog maps them to its own localized messages.

**Pending admins.** `Team.pending_admin_ids` (`string[]`, default `[]`) lists
the ids in `admins` that still hold `pending_team_admin` only. Filled by the
team listings that resolve membership (their `admins` include nominees);
empty on the single-team projection, whose `admins` are accepted admins only.

## Knowledge Flow ingestion cancellation — 2026-09-23

`POST /knowledge-flow/v1/tasks/{task_id}/cancel` retains its existing task-mutation
authorization, then returns HTTP 409 for `kind=ingestion`, without requesting
Temporal cancellation. Other task kinds retain their existing behavior. The
resource document menu no longer offers Stop ingestion. This delivery exposes
success/failure completion; user cancellation and its cleanup semantics are
deferred. See [INGESTION.md](INGESTION.md).

## Workload identity and person authorization (2026-09-18)

The control plane authenticates the workload and authorizes the asserted
person's current account status, whitelist and resource permissions. Caller trust is
specified in runtime contract §8.90. Caller-only publication APIs retain their
workload and ownership checks. Managed delegated runs resolve bindings through
a read-only GET carrying the grant; direct runs need no binding request.

See [delegated execution](../platform/DELEGATED-EXECUTION.md) for the platform model
and implementation history.

## Team access under delegation is decided on the person a grant names (2026-09-19)

The shared team gate grants its read-only service shortcut only to
`service_agent` identities without the caller role. All other team checks use
the acting subject's permissions; write access never receives this shortcut.
Asserted people carry no bearer roles.

For delegated `prepare-execution`, the one-shot model override is authorized
against the workload caller's delegation role. Otherwise it requires an ordinary
service identity. Routes that present the caller's bearer to another service
(agent-instance enrollment and update, with or without asset uploads, session,
bulk session and attachment deletion, knowledge-base instance creation and
deletion) refuse an asserted person with 403 `requires_own_credential`, and
managed `prepare-execution` for that person returns no capability chat controls
and presents no bearer to the agent pod.

## Definitive browser renewal refusal clears the Fred session (2026-10-05)

The common Keycloak/OIDC browser lifecycle classifies structured renewal error
codes. `invalid_grant`, `login_required`, `interaction_required`,
`consent_required` and `account_selection_required` immediately invalidate live
credentials and clear the persisted OIDC user before coalesced refresh callers
receive `false`. Failed storage cleanup cannot expose credentials in the current
session. Network failures, timeouts and transient provider errors retain an
otherwise unexpired bearer and allow retry. Late results cannot restore an
invalidated generation or erase a newer accepted session. The boolean facade
and existing provider sign-out flow remain compatible.

## Local username ambiguity aborts import preflight (2026-10-05)

In local-directory mode, username resolution rejects distinct IDs sharing the
same exact username with `ambiguous_username`; it never picks an ID by row order.
The importer prefetches its referenced names before opening the business-data
transaction, so an ambiguity prevents all bundle SQL and OpenFGA writes. Names
outside the bundle do not block it. Unique/missing-name behavior, case-sensitive
resolution, identity snapshots and the Keycloak path remain unchanged. Failure
is reported through the existing migration task error. No database uniqueness
constraint or current IdP ownership lookup is introduced.

## Local-directory suspension is independent of delegation (2026-10-05)

With `security.user_directory: local`, an enforced OpenFGA engine validates
account-status support at startup and refuses suspended authenticated subjects
regardless of the delegation switches. `DELETE /users/{user_id}` retains root
and wildcard protection, writes the suspension and leaves memberships, local
identity snapshots and provider accounts unchanged. Disabled enforcement returns
403 with `reason: account_suspension_disabled` before any write; unavailable
account-status checks retain 503 `account_status_unavailable`.

## Deleting a person suspends their account first (2026-09-23)

User deletion retains administrator permission and protected-account checks,
and rejects wildcard or userset identifiers. It resolves identity administration
before mutation, then writes suspension before deleting the account whenever
account status is enforced. Failed account deletion leaves suspension effective;
other authorization relations remain and retries are safe.

Suspension applies at the next request, before the route runs, not to work
already authorized. That includes personal-team routes such as the runtime-binding
lookup and execution preparation, which refuse a suspended subject with 403
`account_suspended`, or 503 `account_status_unavailable` when account status cannot
be read. Direct identity-provider changes do not update platform account status.
With the Keycloak directory and account status disabled, deletion writes no suspension.
See [delegated execution](../platform/DELEGATED-EXECUTION.md) for the account status model.

## Knowledge Flow ingestion admission and relaunch — 2026-09-26

`POST /process-documents` returns `task_ids` keyed by document UID as well as the
batch workflow ID. Uploads and relaunches create the document tasks, execution
binding and immutable pending submission in one database transaction. Internal
source synchronization can supply its existing task, which admission binds once.
A partial unique index on active document-ingestion tasks rejects concurrent
admission (HTTP 409). Push-document authorization uses its persisted document and
folder memberships, not replacement tags supplied by the caller.

Temporal delivery reuses the persisted workflow ID with `REJECT_DUPLICATE`, even
if the first execution already completed. A timeout leaves the task pending;
the existing reconciliation loop retries pending deliveries with bounded
concurrency before reconciling execution outcomes. Only acknowledged deliveries
are removed. The submission keeps the existing per-profile batch admission and
common/extraction queue routing. Local memory execution retains its pending
request until completion, serializes delivery within the process, and holds no
SQL connection while running the pipeline; it is not a multi-replica scheduler.

With `relaunch: true`, ready or processing documents are refused. The server
preserves `processing.profile` when known; otherwise the request must explicitly
choose fast, medium or rich (HTTP 422 if omitted). Queue wait and worker retries
remain active; absence from a browser's task cache never proves abandonment.
Raw-file preparation is outside the admission transaction: this does not make
external content writes atomic with SQL, or recover historical unbound tasks.
The source synchronization preparation contract is unchanged.

## Agent-question composer control

Managed execution preparation appends a platform-owned `ask_user_toggle`
`ChatControlDescriptor` with `params.default=true` for a person with an own
credential. It is independent of capability chat controls and model reasoning.
The frontend stores the choice per conversation and sends `RuntimeContext.ask_user`
only when the turn's preparation offers the descriptor. It retains the choice
before eager controls load, so the first turn uses the fresh preparation and the
enabled default. `false` disables questions on new turns; an absent descriptor
sends no field. A question already pending remains
answerable when the control is switched off during its pause. Asserted-person
preparation does not offer the control.

## Task progress read by id — 2026-10-03

`GET /tasks?scope=user` on Knowledge Flow and Control Plane accepts a repeated
`task_id` query parameter of 1 to 50 values. With it, the response holds the
caller's own tasks among those ids, terminal ones included; ids the caller did
not create are absent, which reveals nothing about them. More than 50 values, or
the parameter with another scope, is rejected with HTTP 422. Without it, the
listing is unchanged. The single owner is `fred_core.tasks.authz.list_tasks_scoped`.

The frontend follows the tasks a user started with this read, in rounds five
seconds apart (batches of 50, one read at a time) while any is active, instead of one SSE connection per task: held-open connections
filled the browser's six per HTTP/1.1 origin during an import. A task absent from
the answer is shown as untracked, never as an outcome. `GET /tasks/{id}/events`
remains for its other consumers.

### Platform admission control (2026-10-05)

Public `/frontend/config` includes `platform_access_enabled`, indicating admission administration availability in authenticated deployments with enforced ReBAC, independently of the SQL filtering switch. Support destinations reuse static frontend `contactSupportLink` before protected bootstrap; there is no admission-specific support override. Platform admission remains independent of resource permissions and starts with filtering inactive. Administrators save and activate the shared SQL policy in the UI without deployment settings.

`/admin/platform/access` exposes persisted filtering and versioned all/any rules with allow/block mode under `CAN_MANAGE_PLATFORM`. `policy-preview` tests the actor's own verified human token without saving or observing draft-only values; `policy` saves with an expected revision, conflict detection and the active-filter actor safeguard. Its `users`, `teams`, `t0-preview` and `t0-import` subresources manage individual exceptions, team flags and an explicit existing-user import that administrators can refresh with filtering on or off. Independent enrollment links support optional notes/expiration and per-link revocation. Creation and explicit reveal require the acting administrator's own human credential and return uncached plaintext tokens; ordinary paginated history excludes tokens. Tokens are recoverable in SQL for copying the original URL later. Removing Free suspends links; restoring Free resumes unrevoked, unexpired links. An authenticated caller-only opening POST increments the link's aggregate count and last-opening time without persisting visits or visitor identity. Preview and enrollment do not increment counts.

Disabling filtering admits every authenticated, active person while retaining the saved rule, revision, user/team exceptions, Free flags and links for later reactivation. Current `CAN_MANAGE_PLATFORM` authority is an independent admission source while filtering is active, including delegated human requests; role removal withdraws it on the next request. Account suspension, terms acceptance and resource authorization still apply. An unavailable role authority produces an availability error. The activation preview and user list identify the administrator source.

`GET /admin/platform/access/teams/{team_id}/enrollment-links/{link_id}/joiners` returns bounded, paginated successful joiners for a link to platform administrators. Entries use the user's current first name, last name and username while active, or the last recorded values and a deleted flag after account deletion, plus the original join time. The record is written only when enrollment grants a new team membership, not on opening, preview, terms acceptance or an already-member retry. It survives team departure, account deletion, and link suspension, revocation or expiration. Explicit link-history cleanup removes those records. Existing historical joins are not backfilled.

Successful Platform access mutations emit structured `fred.security.audit` events with the actor and relevant state or target identifiers, independently of ordinary application log verbosity. Filtering changes include the resulting revision, and link creation identifies the new link without exposing its token. Bulk manual grants and each committed T0 import or refresh emit one bounded summary with counts; they do not create one log event per user. The T0 event includes the number of exceptions actually added and, for a refresh, its explicit mode; an ordinary completed initial-import retry emits no import event. Each successful new Free-link team join emits one event with user, team and link IDs. Openings and already-member retries do not emit a join event. Failed requests emit no success event. Link tokens and rule claim values are not written to audit events. Audit-log retention is controlled by the deployment's downstream log pipeline, as described in `docs/swift/platform/OBSERVABILITY-AND-AUDIT.md`.

Invitation history supports an optional `status` query (`active`, `revoked`, `expired`, `suspended`) and returns filtered `total` plus team-wide `inactive_count` (2026-10-09). Revoked takes precedence over expired; one server timestamp determines each listing. `DELETE /admin/platform/access/teams/{team_id}/enrollment-links/inactive` requires platform administration and atomically deletes only that team's revoked or expired records under the existing mutation lock. It returns the actual `deleted_count` and audits actor, team and count after commit. Usable suspended links, membership and access settings are preserved; notes and aggregate counters of deleted links are permanently removed. No additional schema migration is required.

`GET /admin/platform/access/own-claims` (2026-10-07) returns a bounded JSON projection and exact selectable paths from the acting administrator's freshly verified own human access token. It rejects workload/delegated credentials and disables HTTP caching. The payload is transient: it is not added to principal serialization, SQL evidence or audit logs. The former observed `claims` route and catalog collection are retired (2026-10-08); the pending admission migration creates no catalog table. Claim selection reads only this own-token projection.

The own-credential `/platform-access/status` endpoint exposes only admission and legal status. `/platform-access/free/{token}` provides a bounded preview, legal acceptance and caller-only member enrollment, without `/user` personal-team provisioning or normal `/gcu` default-team side effects. Normal pre-CGU endpoints stay admission-gated. Deployment ordering and rollback: [initial migration note](../ops/migrations/2965-platform-access-planning.md); configured-directory upgrade: [directory migration note](../ops/migrations/3122-platform-access-directory.md).

#### Explicit whitelist refresh (2026-10-16)

`GET /admin/platform/access/t0-preview` accepts optional `refresh_mode` (`preserve_removals` or `include_removed`). Without it, a completed import is read without a directory scan. Refresh previews return missing candidate counts excluding current grants, recorded removals skipped, `revision`, `completed_at` and `removal_history_complete`; these counts are estimates because confirmation recomputes the configured directory. `POST .../t0-import` without a body keeps the initial-import behavior. Its optional refresh body is `{mode, expected_revision, expected_completed_at}`; it requires a completed import and current confirmation preconditions, with filtering on or off. A stale confirmation returns 409 `platform_access_t0_snapshot_changed`. Refresh leaves the filtering switch unchanged. Only the first import requires inactive filtering (`t0_requires_inactive_filtering`). Success advances completion even with no additions and returns `imported_count`.

Individual revocation records the latest actor and removal time in `platform_access_removals`, atomically with deleting the grant. Preservation skips recorded removals; inclusion can re-add them. Existing grants keep their original source, actor and date. Migration `d4e8b2a6f091` adds that table and `platform_access_settings.t0_removal_history_complete`, initially false for a pre-upgrade completed import. False requires inclusion mode (preservation returns 409 `platform_access_t0_full_refresh_required`) and an explicit UI warning/confirmation about full recalculation and possible return of removed people. A successful full refresh establishes the baseline and sets the flag true. Startup and upgrade never run an import. No history is reconstructed from missing grants or external audit logs. Apply the control-plane migration before upgrading readers. See [migration note](../ops/migrations/3140-t0-refresh.md).

#### Team join links (2026-10-15, #3116)

`platform_access_links` gains `kind` (`free` for the enrollment links above, unchanged, or `team`) and `paused`. A team has at most one `team` link. `GET /teams/{team_id}/join-link` returns `{enabled, token}` (`token` null before the first enabling); `PUT` with `{enabled}` creates the link on first enabling and otherwise pauses or resumes the same token; `POST .../regenerate` deletes the team's link and returns a new enabled one, so the old URL stops working for good. All three require `TeamPermission.CAN_ADMINISTER_MEMBERS` (higher consistency) and the caller's own human credential, return `Cache-Control: no-store`, and emit `team.join_link.enabled|paused|regenerated` without the token. The admin `enrollment-link(s)` routes, history, cleanup and joiners cover `free` links only; a team link id answers 404 there. A team link does not depend on the Free flag, joining mode or visibility.

On the `/platform-access/free/{token}` endpoints a paused or replaced team link answers `404 free_enrollment_link_invalid`, like any invalid link. A valid team link answers `403 team_link_requires_platform_access`, without the team name, to a caller who is not admitted; the check runs before preview, opening count, terms acceptance and membership (only the caller's ordinary user-row observation precedes it), and the frontend then shows `/platform-access-denied`. An admitted caller is granted `team_member` only, emits `team.join_link.joined`, and no joiner row is written. `POST /platform-access/free/{token}/enroll` now returns `EnrollmentResult` (`PlatformAccessStatus` plus `team_id`) for both link kinds: `team_id` is set when the caller is a member and admitted after the call, including an already-member retry, and is absent otherwise; previews and refusals never carry it. The join page opens `team/{team_id}/agents`, or `/` without it.

Free admission source (2026-10-15, #3116): a Free team admits only members recorded in `platform_access_link_joiners` for one of its `free` links (account not deleted), while they remain members and Free stays on; authorized teams still admit every member. This applies to request admission on every backend (`PlatformAccess.team_sources`, which now returns team, `allowed` and `free` per source), the activation preview and the whitelist `sources`. Members added by hand or through a team invite link get no Free source. Every successful Free enrollment records a joiner if that person has none on that link, including an existing member (it then emits `platform.access.free.enrolled`). Deleting revoked or expired Free-link history removes its joiners and the Free source they provided. Existing Free-team members without a joiner row lose that source on upgrade. Platform-access readers now require `platform_access_links` and `platform_access_link_joiners` at startup and read them (columns `id`, `team_id`, `kind`; `link_id`, `user_id`, `deleted_at`) on filtered requests. Removing a member from a team, including leaving it, deletes their joiner rows on that team's Free links before and again after the ReBAC removal, so only a new Free enrollment restores the source; a team with no Free link skips this (no policy lock), and so does a deployment without platform access. A Free team without joiners does not count in `has_admission_sources`. A 503 `platform_access_unavailable` is logged at WARNING with the error type and SQLSTATE only, at most once a minute per kind. Migration: `c3a7e5d9f1b2`.

Platform admission administration also accepts an atomic manual grant of any positive number of existing configured-directory user UUIDs through `POST /admin/platform/access/users`. In Keycloak mode, an identity created manually or known from federation can be granted before it has a Fred `users` row; Fred creates an ID-only reference row needed by the exception without treating it as a local identity or rule evidence. In local mode, the directory is Fred `users`.
Unknown identities reject the whole request; duplicate IDs do not duplicate
exceptions and existing manual/T0 provenance is preserved. Every admission administrator check uses
higher-consistency OpenFGA authorization so revoking administrator authority
withdraws these mutations on subsequent requests.

User listing includes `first_name` and `last_name` alongside username/email. Keycloak mode resolves current directory profiles by stable ID for exceptions, searches the Keycloak directory for additions, and reports an availability error rather than silently using Fred profiles when Keycloak fails. An exception whose identity has disappeared remains visible by ID and removable. Manual grants validate against the configured directory and insert in bounded SQL batches within one transaction, without an arbitrary 100-user cap.

`GET /admin/platform/access/users` accepts the optional boolean query parameter `exceptions_only` (default `false`). When `true`, the page and `total` cover only users holding an individual exception (manual or T0); it combines with `query`, `offset` and `limit`. The exception page remains ordered by grant date descending, then by the stored username and user ID, while current profile fields come from the configured directory. Without the parameter, the configured directory supplies searched and paged identities, including Keycloak users without a Fred row. The response shape is unchanged: each row's `sources` still carries origin and grant date. Local SQL search ignores accents and case; Keycloak add search uses the provider's server search semantics, while Keycloak exception search folds accents and case in the current profiles of exception holders. The whitelist Users tab requests `exceptions_only=true`; its add dialog and the rule tester's own-row lookup do not. Keycloak add searches count only selectable human identities. A query matching more than 1000 raw Keycloak records tries an exact username or email match before returning `platform_access_search_too_broad` (422); the dialog then asks the administrator to refine it. A UUID query resolves the specific identity in either directory mode, which the rule editor uses for the connected administrator.

Pending emails and whitelist cleanup (2026-11-13, #3543): `GET` and `POST /admin/platform/access/pending-emails`, and `POST /admin/platform/access/pending-emails/remove` (`emails`, returns `removed_count`), whitelist an email address no known identity holds (`409 platform_access_email_known` otherwise). The address is stored trimmed and lowercased in `platform_access_pending_emails`. On a request admission would refuse, a token whose email claim matches, and whose `email_verified` claim is `true`, turns the entry into a `manual` exception (original granter and date) and is admitted; admitted requests never read the table. `GET /admin/platform/access/users` with `exceptions_only=true` accepts `overlap=rule|whitelist_only|unknown`: exceptions of people the saved rule admits from their last stored evidence (expiry ignored), of people with no rule, team, Free or administrator source, or of people whose stored evidence lacks a claim path the rule uses (classified at their next sign-in, never listed under the other two). Filtering happens before pagination. `GET /admin/platform/access/users/overlap-counts?query=` returns how many exceptions each of the three filters lists for that search, so the UI counts once per search rather than per page. Team and administrator sources are read with one `lookup_subjects` per eligible team plus one for the organization, with a per-person check only after a lookup reaches the ListUsers cap. `POST /admin/platform/access/users/revoke` removes, atomically and under the actor safeguard, either `user_ids` or every exception matching `query` and `overlap` (`all_matching`) minus `excluded_ids`, and returns `removed_count`; an `all_matching` removal is refused with 409 if the saved policy changes during classification.

`PlatformAccessState.has_admission_sources` identifies a saved rule, individual exception or eligible authorized/Free team. Filtering can activate with independent sources alone. `PATCH /admin/platform/access` accepts `expected_revision`, rejecting stale confirmations with 409 while preserving legacy-gate and actor-lockout safeguards. `GET /admin/platform/access/activation-preview` returns human identities from the configured directory with identity metadata and allowed/blocked/unknown outcomes, counts, `revision` and `checked_at`. It evaluates saved policy, fresh selected evidence, suspension, individual exceptions and live higher-consistency team membership without mutating admission or exposing claim values. Missing/stale/conflicting rule evidence produces unknown unless another authoritative source suffices; unavailable account status remains unknown. A membership-authority error fails the preview instead of claiming a complete classification. Bounded concurrent checks and a 120-second total deadline protect this explicit administrative read; unavailable or changed policy snapshots return errors. The preview is an observation, not a frozen authorization decision. The UI requires explicit confirmation, uses the returned revision and never implicitly saves a draft.

Authorizing a team or marking it Free derives admission from current
higher-consistency membership without copying members into permanent user
exceptions. Full member removal or leaving the team removes that global source
on the next direct or delegated request, including with a cached human JWT and
on another reader. Other valid sources remain independent. Deleting a team
through registry administration refuses the acting administrator's last-source
lockout before deleting relationships or metadata.

### 2026-10-07 — Account deletion and web research activity (#2980)

Account deletion does not touch restricted web research activity: it stays a
security trace until its retention expires, and account deletion never depends on
a runtime being reachable. Erasure is an explicit runtime administrator call, see
the [activity contract](../platform/OBSERVABILITY-AND-AUDIT.md#restricted-web-research-activity).

### 2026-10-07 — Web research self-test template (#2980)

`fred.github.self_test_web` joins `fred.github.self_test` on the capability-gate
exemption allowlist (`_CAPABILITY_GATE_EXEMPT_TEMPLATE_AGENT_IDS`): it is a
non-public harness template that no admin can grant, provisioned only by the
platform-admin Self-test page through `include_non_public`.

### 2026-10-07 — Web research analytics preset (#2980)

`GET /kpi/presets/web_research_summary` (platform admin, team-scopable) returns
web research tool calls split into searches (`web_search`, billed by the
provider) and page reads (`fetch_url`, not billed), estimated provider cost, blocked/saturated/failed counts,
reason breakdown, p95 latency and distinct users for a time range. It reads the
content-free `web_research.request` KPI event emitted by Fred Agents; the cost
is `cost.usd` = `web_research.cost_per_1000_searches` / 1000 per successful
search. Queries, URLs and per-user details stay in the restricted runtime
activity API.

### Structured request and journey diagnostics (2026-10-01)

Conversation creation and execution preparation bind resolved team/session/instance
references to the request's diagnostic context. Attachment persistence additionally
binds attachment/document references after ownership validation. Generic completion
uses a shared ASGI lifecycle event and never treats logging metadata as authority.
See [observability §6/§7](../platform/OBSERVABILITY-AND-AUDIT.md).

### 2026-10-10 — Included capabilities of agents without free selection

`AgentTemplateSummary.available_capabilities` of a template with
`supports_capabilities=False` lists the capabilities included with the agent
(its defaults, filtered by the team's `can_use`). Agent create and update ignore
a submitted `capability_ids` for such a template and take the template-default
path of `_apply_capability_selection`: `selected_capability_ids` is the usable
defaults, and each one's submitted or stored config is validated through the pod
and persisted in `capability_config`, as for any capability (a 422 when no
default is usable by the team, as for any template declaring defaults). Chat controls such
as `document_scope.bound_library_ids` then follow from it. An instance saved
earlier keeps `selected_capability_ids: []` until it is edited and saved.

## 68. Contract Notes - delegated Platform Access (2026-10-22)

`platform_access_manager` holds `organization#can_manage_platform_access`.
All `/admin/platform/access` routes use this permission, including filtering,
rules, individual and team exceptions, T0, Free settings and Free-link creation,
history, joiners, token recovery, revocation and cleanup. Link creation and
recovery still require the caller's own human credential. The role also holds
`can_list_all_teams` so the Admin Teams page can show its Free controls, but
it cannot create or edit team registry entries or administer users or roles.

The role is a current admission source while filtering is active; revocation
removes that source on the next request. Suspension, terms and resource checks
remain independent. `team_manager` has no Platform Access authority, including
Free links. `platform_admin` inherits both delegated surfaces through the
OpenFGA role unions. Deploy the OpenFGA model before the backend and frontend.

## 69. Contract Notes - personal display preferences (2026-10-24)

`users_preferences` has one row per authenticated subject ID. It stores the
selected UI theme ID, light/dark/system mode, language (`en` or `fr`), navigation
sidebar collapsed state, team and agent sort modes, and Resources file-browser
visibility (closed by default). Only visibility is database-backed; the browser
keeps the tree width and expanded folders locally.
Resizable pane widths and trace expansion remain in browser localStorage and are not sent to the
preferences API. An absent row uses the frontend's
existing defaults. The table is separate from `platform_ui_settings`, which
continues to hold the administrator's platform-wide default and hidden themes.

`GET /control-plane/v1/users/me/preferences` returns these typed values and an
`initialized` flag. `PATCH` at the same path changes only submitted fields;
the authenticated subject is the sole row key, with no target-user parameter.
The backend validates theme ID shape, not catalog membership. A saved ID can
remain when its theme is hidden or absent; the frontend resolves the visible
theme by the existing platform fallback rules. Account deletion removes the
preference row.

The frontend reads the database record after login and before painting signed-in
content. An absent row or failed read applies documented defaults. A failed
preference write keeps the chosen value active in memory without a user-facing
error or browser-storage fallback. A later load uses the database value or
default. Older personal localStorage values do not seed the row or serve as a
fallback. Before login, theme boot uses only public
platform settings and the OS color mode. Resizable pane widths and trace expansion remain local.

### Conversation title model (2026-10-30)

`GET`/`PUT /admin/platform/creation-assistant` carry an optional
`title_model_profile_id`, stored on `creation_assistant_settings` and validated
against `model_options`. `ManagedAgentRuntimeBinding.title_model_profile_id`
delivers it on the per-turn runtime binding, because the team settings endpoint
requires `CAN_UPDATE_AGENTS` and a plain member must get the same title model.
`None` follows the platform chat binding, then the pod default; a profile unknown
to the pod falls back to the pod default.

## 70. Contract Notes — capability readiness and vision flags (2026-10-05)

**Readiness suspension.** `SuspensionReason` gains `capability_pending`: a selected
capability reports, through its pod's `POST /agents/capabilities/readiness`
(`RUNTIME-EXECUTION-CONTRACT.md` §8.121), that its saved configuration is still
being prepared, or that preparing it failed. `ManagedAgentInstanceSummary` gains
`suspension_detail` (nullable; Alembic `b8e1f4a2c6d9` adds the column), set only
with `capability_pending` to carry the failure message. The existing suspension
guards apply unchanged (prepare-execution 409, locked toggle, hidden from chat
pickers, recents and search).

Control-plane asks the pod after an enrol, after a copy and after a save touching
capabilities, on
`POST /teams/{team_id}/agent-instances/{agent_instance_id}/readiness-check`
(`CAN_UPDATE_AGENTS`, returns the summary), which the agent form polls, and on
`GET /teams/{team_id}/agent-instances` for up to 10 `capability_pending` instances
without a failure detail (a random subset over the cap; a failure only changes on a
save, a re-run or a re-check), concurrently on the shared runtime HTTP client, with
the caller's token and a 2 s bound (the sweep has no production host). Readiness verdicts alone set and clear `capability_pending`; every other
reason outranks it. An older pod without the route (404) reads as ready.

After an enrol, a copy or a capability save, the instance gets one suspension write: none
when the pod answers ready (the save resolves any earlier reason), else
`capability_pending`. No answer (timeout, unreachable pod, error) fails closed to
`capability_pending` without detail, lifted by the next listing, re-check or sweep
that gets an answer. An availability reason that clears (capability back, access
re-granted) also leaves `capability_pending` without detail, since it may have
overwritten one. Elsewhere, no answer changes nothing. Readiness writes are
compare-and-set on the reason read before the pod call, so they never overwrite a
suspension written meanwhile.

**Save-time routing.** The pod `validate-config` call carries query parameters
`template_agent_id`, `chat_default_profile_id` (the team default) and
`recommended_chat_profile_id` (the instance recommendation, when set): the levels a
new conversation of this agent starts from, so a capability can call the agent's
model during its save. No platform binding is sent. The pod
`copy-config` call carries the same parameters for the destination team.

**Vision flags.** Removed by the reusable preparation cutover (§72). Routing
profiles no longer advertise image-reading support. PPT template vision uses
Knowledge Flow's configured model.

## 71. Contract Notes — capability platform settings fields (2026-10-22)

`CapabilityEnablementItem` (`GET /admin/capabilities`, `can_manage_capabilities`)
gains `route_base_url` (nullable): the ingress-relative base URL of the capability's
own routes (`CapabilityCatalogEntry.route_base_url`), so Admin > Features can open a
capability's platform settings panel against its pod, as the agent form does.

`GET /routing-policy/available-models` (`can_manage_capabilities`) returns the
`AvailableModelProfileList` of `GET /teams/{team_id}/routing-policy/available-models`
for a platform-wide choice, from the same service function called without a team:
no `can_use` check, but the model must hold the org `default_on` marker, the
profile must be a chat profile available on every enabled pod, and
`effective_default_profile_id` is the pods' common default. A capability's platform
panel no longer filters by vision support; PPT vision uses Knowledge Flow.

The capability routes those panels call (ppt_builder `/platform*`) live on the pod
and are gated by the pod's capability-manager check
(`RUNTIME-EXECUTION-CONTRACT.md` §8.122).

## Home agent launchers (2026-11-09)

`GET /control-plane/v1/me/home-agents` accepts optional `limit` (default 5,
integer 1-20; invalid values return 422) and returns `HomeAgentsResponse`: at
most that many existing `ManagedAgentInstanceSummary` items in `agents`, plus
`history_unavailable` (normally false). The home UI explicitly requests six
agents. Current `CAN_USE_TEAM_AGENTS` access,
enabled state, suspension and current readiness-gating preparations are checked
before the limit. Known activity in
the caller's non-deleted conversations ranks first, descending; case-insensitive
name and instance id break ties. Remaining places use accessible platform-default
teams and the caller's personal space, alphabetically. The endpoint needs SQL
and authorization, not OpenSearch or live runtime catalogs.

An explicit `updated_at` session PATCH also stamps a separate, monotonic
server-side `session_metadata.last_activity_at`. The existing browser calls
this at send time and after persistence; it indicates reported conversation
activity, not a server-verified successful turn. Title/context edits alone do
not establish activity. Legacy dates remain unknown until new activity.
History-query SQL failure retries suggestions only and marks history unavailable;
failed suggestions or authorization remain request errors.

## Home page mode and featured agents (2026-11-16)

`GET/PUT /control-plane/v1/admin/platform/home` (`CAN_MANAGE_PLATFORM`) read
and replace the platform home: `layout` (`classic` | `advanced`, default
`classic`) and an ordered `featured` list of at most 10 distinct agent
instances, each with an optional `badge` (20 characters) and up to four
`highlights` (80 characters each), plus an optional `ask_agent_instance_id`
for the question field, independent of the carousel. An unknown agent returns 422; a disabled,
suspended or no longer default-team agent may stay saved and reads back
`available: false`. The GET also lists `candidates`: enabled, unsuspended
agents of the platform default teams, the only ones the admin page offers.
Each PUT emits audit event `platform.home.updated`.
The optional `show_trends` setting defaults to true, controls prompt rankings
on both home layouts, and is preserved when omitted by an older PUT client.
It is returned to administrators and in `/me/home`, and stored in the shared
`platform_ui_settings.home_show_trends` column. It does not affect the marketplace.
The optional `show_responsible_ai` setting follows the same rules (default
true, preserved when omitted, returned to administrators and in `/me/home`,
stored in `platform_ui_settings.home_show_responsible_ai`) and hides the
responsible AI section on both home layouts.
`GET /marketplace/prompts` accepts an optional `limit` from 1 to 500 (default
500); the home ranking requests eight entries so database work is bounded.

`GET /control-plane/v1/me/home` returns `HomeShowcaseResponse`: the layout and,
in order, the featured agents the caller can chat with (enabled, unsuspended,
in a default team where the caller has `CAN_USE_TEAM_AGENTS`) and `ask_agent`
under the same rule (absent hides the question field), with
`ask_max_chat_input_chars`: the `app.max_chat_input_chars` the agent's runtime
pod publishes, read like an execution preparation (one runtime template request
per advanced home load with a question agent, bounded at 2 s, best-effort: null
when unpublished, slow or unreachable; the chat still enforces the limit). `classic` skips
the agent lookups. A stored layout unknown to the running code reads as
`classic`. Storage: `platform_ui_settings.home_layout`,
`platform_ui_settings.home_ask_agent_instance_id` (set null on agent deletion)
and the `platform_home_featured_agent` table (cascade on agent deletion). The
advanced home sends its question to `ask_agent` through router state, never
the URL; the chat sends it once (`useInitialPrompt`).

## 72. Contract Notes - reusable capability preparation (2026-11-06)

A capability may advertise `preparation` with asset slots, rules version, input
limit, retry count, timeout and readiness policy. For a declared preparation,
agent saves keep bounded originals under immutable object keys and commit a
current `capability_preparation` intention with the agent tuning transaction.
Each capability has its own current preparation; an unchanged save keeps its
existing intention. A new upload replaces only the uploaded slots. A multi-slot
preparation that declares `asset_sha256_field` selects its originals with a
slot-to-ordered-hashes object. Omitted slots are removed. A null value retains
the current originals in a legacy slot until their source hashes are recorded.
Superseded intentions remain historical and cannot publish a result.

The following team routes require `CAN_UPDATE_AGENTS` and an own credential.
Both first check that the agent belongs to the target team:

| Route | Response or effect |
| --- | --- |
| `GET /teams/{team_id}/agent-instances/{agent_instance_id}/preparations?limit=32&offset=0` | Current status per capability, ordered by capability ID. `limit` is 1-100; `has_more` indicates another page. No binary, configuration or object key is returned. |
| `POST /teams/{team_id}/agent-instances/{agent_instance_id}/preparations/{capability_id}/retry` | A failed current intention becomes historical and a new pending intention reuses its config and immutable assets. A non-failed or policy-blocked intention returns 409. |

For a confirmed policy block the worker reports `content_policy_blocked`.
Control Plane validates each distinct asset ID against the current preparation
and stores the decisions in upload order in the existing bounded error detail.
For an eight-file Word library, optional categories may be omitted to stay
within 2,000 characters. Every ID, notice kind and reason is retained.
Editor status exposes `blocked_assets` and the first decision in `blocked_asset`
for earlier clients. Historical single-file failures remain readable.
The agent summary carries only `word_template_policy_blocked` as its suspension
detail. The failed library gates readiness until all blocked files are removed.
A changed library retaining any blocked original is rejected. Revised uploads
undergo normal preparation.

Platform capability managers use the platform preparation selection routes. A
Word library candidate `PUT /platform/capability-preparations/{runtime_id}/word_template/word_template_library/candidate`
accepts multipart `file` entries and optional `retained_asset_ids_json` (ordered
IDs from the active preparation). Retained files precede new uploads. The
optional `expected_active_preparation_id` form value fences stale edits (empty
string means no active preparation); a mismatch returns 409. Count and byte
limits apply to the combined library. The `DELETE` selection route accepts the
same optional fence as a query parameter. `DELETE .../revisions/{preparation_id}`
removes the specified candidate with `candidate=true`. With `candidate=false`,
it removes the active library only if there is no candidate. Either mode
returns 409 if the visible revision is no longer current. Only assets of the current active
preparation may be retained; the candidate reuses their immutable originals.
Only platform capability managers can read a policy-blocked candidate. A
replacement must exclude all blocked originals.

The following internal routes require a verified workload whose client ID is
configured as `preparation_client_id` for the preparation's runtime source.
Wrong-runtime callers receive 404. Temporal history records coordination
identifiers and references. For policy failures it also records the blocked
asset IDs and normalized decisions. Document bytes, model input and raw
provider responses stay out of the failure payload.


| Route | Response or effect |
| --- | --- |
| `GET /internal/capability-preparations/{id}/work` | Bounded `PreparationWork` for a current running attempt. |
| `POST /internal/capability-preparations/{id}/attempts/{attempt}` | Fences a Temporal activity attempt and returns its current bounded work, or `work=null` for a terminal or superseded intention. Attempts cannot exceed the declaration's limit. |
| `GET /internal/capability-preparations/{id}/assets/{asset_id}` | Bounded asset bytes when that asset belongs to the current running attempt. |
| `POST /internal/capability-preparations/{id}/result` | Accepts the input revision, attempt, state and a result reference or safe error. A failed result can reference a diagnostics artifact without replacing the active platform selection. Publication succeeds only for the current running attempt; stale or duplicate completions return `accepted=false`. Result references must stay under `capability-results/{id}/{attempt}/`. |

During the additive rollout, legacy capabilities still use pod-side
`validate-config` and their existing readiness path. The current PPT Builder
is migrated to these routes in the capability cutover.

## 74. Contract Notes - admin analytics redesign (2026-10-28)

**Parameters.** `GET /control-plane/v1/kpi/presets/{name}` takes repeated
`team_ids` (empty = whole platform, at most 200) instead of `team_id`, plus
`bucket` (`auto|hour|day|week|month`) and `tz` (IANA, default
`Europe/Paris`; 400 when unknown). A preset whose data has no team answers
400 to a team scope; platform-only fields of section presets are `null` there.

**Authorization** (`kpi/scope.py::resolve_kpi_scope`). No team:
`organization#can_observe_platform`. Teams: an observer may pass any
non-personal team; anyone else needs `team#can_read_analytics` (`team_admin`
only) on every listed team. `self_scoped` presets stay open to any user for
their own data. `PresetDef.platform_admin_only` is removed.

**Presets.** Section presets return `PeriodValue {current, previous}`
(`null` = no data) and `previous_since`: `analytics_overview`,
`analytics_activity_over_time` (`{bucket, series, points: [{start,
values}]}`, `start` in `tz`; values include `co2e_grams` and `kwh` for the
trend dialog), `analytics_adoption`, `analytics_usage`,
`analytics_teams`, `analytics_agents` (including `capabilities`, from
`dims.capability_id` on tool KPIs, RUNTIME §8.126), `analytics_quality_cost`,
and `analytics_teams_catalog` (`{rows: [{team_id, name, member_count}]}`).
Costs are `cost_eur`, from `usd_per_eur` in `model_impact_factors.yaml`.
`web_research_summary` returns `available` and `estimated_cost_eur`
(`estimated_cost_usd` removed); `user_token_usage_*` report `cost_eur`.

**Removed presets:** `active_users_over_time`, `unique_users_total`,
`messages_over_time`, `sessions_by_scope`, `conversations_per_user`,
`conversation_depth`, `agents_per_user`, the three `*_trend` presets,
`top_teams_by_sessions`, `documents_total`, `token_usage_over_time`,
`token_usage_by_agent`, `token_usage_by_model`, `top_agents_by_conversations`.

**Export.** `GET /control-plane/v1/kpi/analytics/export` takes the preset
parameters plus `lang` (`fr|en`) and returns an `.xlsx` attachment named
`analytics_<scope>_<start>_<end>.xlsx`, built from the same section
functions. Its texts (`kpi/export_texts.py`) are checked against the
frontend i18n files by a test.

**User filter** (platform page). User-filterable presets
(`PresetDef.user_filterable`) and the export take `user_filter`: JSON
`{combination: all|any, conditions: [{claim, operator, value,
case_sensitive}]}`, 1 to 8 conditions, at most 2 000 characters; requires
`can_observe_platform`; more than 50 000 matching users is 400. `GET
/control-plane/v1/kpi/user-filter` (observers) returns `{fields: [{claim,
users, in_rule}], known_users, matched, no_data}`. Not filtered:
configuration figures (agents existing, agents equipped, team members,
storage, prompt length).

**Team usage page.** `team/:teamId/usage` shows a team admin the analytics
tabs without Technical, fixed to that team; everyone else sees only their
own usage.

**Counted days (2026-10-28).** Day-filterable presets
(`PresetDef.day_filterable`) and the export take `exclude_weekends` and
`exclude_holidays` (default `false`). Holidays are the eleven French public
holidays (`kpi/counted_days.py`), days are local days in `tz`; excluded days
leave every search as merged `must_not` ranges and per-day figures divide by
counted days. State presets ignore them; more than four years with
exclusions is 400. The export's About sheet states the counted days.

## 75. Contract Notes - conversation trace catalog (2026-11-19)

Platform admins and holders of the `trace_reader` platform role can list
captures, inspect masked turns, and change capture settings under
`/control-plane/v1/admin/conversation-traces`. The dedicated
`can_manage_conversation_traces` permission requires the caller's own
credential. Granting the role does not grant access to ordinary team or
conversation APIs. Settings updates emit a content-free audit event.

Capture starts disabled. Control Plane records admissions from the enrolled
runtime workload against an existing managed conversation and accepts
finalization of an admitted exchange after capture is switched off. The
catalog keeps operational identifiers and timestamps. It omits transcript
text and tool payloads. Catalog rows are paged in SQL and follow the ordinary
conversation erasure transaction.

Trace turns are one-to-many with different read and retention rules from
`session_metadata`. The trace tables reuse the existing conversation key,
owner, agent instance, and runtime binding through a foreign key and scoped
admission, without copying conversation content.

New captures can include bounded OTLP JSON span records on the existing turn
row. The inspector uses span parent IDs to group model and tool executions,
including calls within a Deep `task`. HTTP attempts and other evidence retain
their existing references and access checks. Captures with no span records
remain readable with their original call ordering. Current consent and evidence
availability come from Control Plane's catalog and runtime access checks.

### Catalog search, title authorization, and ordering

The catalog UI defaults to shared conversations and all recorded outcomes.
The catalog returns all distinct recorded terminal failure categories in
`outcomes`, with the representative failure first. Filters and text search
match every recorded failure. When no turn failed, `outcomes` contains the
latest recorded state. An admitted first turn with no final outcome is
`in_progress` if it is the only recorded turn. The original `outcome` and
`failure_category` fields still represent a single turn. Time bounds apply
to the latest recorded turn. The trace operator team picker lists teams with
visible diagnostics. A single text search matches user names and identifiers,
agent instance names and identifiers, authorized conversation titles and IDs,
and recorded outcome categories. Clients can provide matching localized
outcome categories via `query_outcomes`. An exact support error reference can
match any recorded failed turn. `user_display_name` includes the first and last
name when available, with the username or ID as a fallback. Existing exact
owner, team, consent, and time filters remain supported. The personal-spaces
filter matches the personal team ID prefix and can be combined with named team
IDs. The technical-failures filter excludes content policy blocks. Keyset pages use the
selected sort and conversation ID. A cursor records the anchor's revision without including a title. A
missing or changed anchor returns `409 stale_trace_cursor`, and the catalog
restarts from the first page with the current filter and selection.
Catalog rows expose `has_active_consent` independently of effective `access`.
The consent sort groups rows by active grants, including in the loopback
profile where effective access can be local.

The catalog accepts up to 200 rows per page. When requested, the catalog
returns the total and the page's zero-based position in the same SQL snapshot
for current keyset cursors. The legacy timestamp cursor omits the position.
Each row counts distinct recorded exchanges visible in Control Plane. The count
depends on capture and retained diagnostic history. A selection-only read uses
the same filters and returns conversation IDs and effective access for up to
50,000 matches. A larger selection asks the operator to refine the filters.
The operator-only failures endpoint projects recorded error categories, content
blocks, turn numbers and confirmed HTTP statuses for one conversation. It
includes technical HTTP and tool errors from captured evidence and omits
message and tool payloads. The catalog's optional `last_error_at` is the
recorded start of the latest failed, interrupted, or blocked turn. Reports
without a capture use the start recorded in the report. The `last_error` sort
orders the filtered catalog by this field before pagination and puts nulls
last in both directions. The row's `has_diagnostics` flag includes recovered
HTTP and tool errors on completed turns so those details can open from the
result badge.

The trace detail response includes the conversation's team name and signed
uploaded image URL, agent instance ID, source template key, role and
description, and owner ID, display name, given name, email and signed profile
picture URL when available. These fields use trace operator access. Owner
email is resolved from the directory row at read time and is excluded from
the catalog and trace exports.
Opening the owner chat link still requires ordinary team and conversation
ownership checks.

The current title is available to search, sort, and display only when its
server-owned revision matches the active grant. To authorize a new title
revision, the verified consent boundary must reach the latest saved turn,
and the revision must still match at grant commit. Renaming and revocation
hide the title until consent covers it again. Older grants without title
provenance remain masked. The detail response signals when an operator can
renew title consent at the existing cutoff using `can_renew_title_consent`.
The explicit loopback development profile can
inspect active conversation titles without a grant.

### Owner consent for saved history

The owner can read, grant, extend, or withdraw support consent at
`/teams/{team_id}/sessions/{session_id}/trace-consent` using their own
credential. Control Plane verifies session ownership and asks the bound
runtime for the exact saved exchange and rank approved by the owner. An
extension creates a new immutable grant. A resumed exchange can extend
an existing cutoff when the owner explicitly confirms the new saved end
rank. A stale sharing decision is rejected after revocation. Grants,
extensions, and revocations emit
content-free audit events. The consent table follows session erasure.

An explicit Debug share appears under All while its grant is active.
Previously captured conversations remain visible with masked content
after revocation. The inspector merges captured and retained safe turn
metadata. Requests for a saved transcript are reauthorized at the
runtime boundary and the response is served without caching.

The explicit local development profile defaults capture on and permits
local content reads when both services receive loopback requests.
Shared deployments default capture off and enforce role and turn consent.

### Terminal incident sharing and manually recorded consent

The conversation owner reviews the scope in the failed turn's card and
shares directly at `/teams/{team_id}/sessions/{session_id}/trace-incident/{error_ref}`.
Control Plane resolves the reference against the bound runtime's recorded terminal
error and verifies its exact cutoff and consent version on submission.
Runtime records the support reference and cutoff independently of the chat
messages. If the messages from the failed turn are missing, the inspector
shows its transcript as unavailable and can still read earlier shared history
and independently captured evidence covered by the verified terminal cutoff.
An active report contributes a failed catalog entry even without a capture. Each
explicit report keeps its own support reference and category across extensions
of the active grant. The catalog shows the most recent failure and can find
any reported reference or category. The inspector lists the reports for the
corresponding turns and serves retained evidence through the active cutoff.
Withdrawal removes the reports, removes a standalone history-only entry
from the catalog, and revokes its content access.

Trace readers and platform admins can `PUT` to
`/admin/conversation-traces/{session_id}/consent` for a retained turn in a
visible conversation. Control Plane verifies the cutoff against the runtime
and the current grant version. Manual grants record the caller and a required
source note. Only the restricted grant holds the note. The audit event carries
the actor, grant reference, cutoff, and source type.

### Per-attempt HTTP evidence

`GET /admin/conversation-traces/{session_id}/http/{exchange_id}` returns
the selected turn's bounded safe model HTTP attempt index independently of
its content consent. The endpoint with a trailing opaque attempt reference checks the
caller's trace permission, immutable turn cutoff, and registered runtime
before and after proxying the single artifact. The attempt is bound to the
saved end rank observed by its runtime execution, so resuming an exchange
does not expand an earlier grant. Ordinary session erasure
fences new trace writes at the session anchor and purges the private runtime
prefix before clearing history and the anchor.

Captured bodies are read in bounded pages using request and
response offsets. Pages report their actual start and next offset, so missing
bytes are visible as gaps. A decoded provider body keeps the original response
headers and labels its stored representation explicitly. Older, uncompressed
payloads become unavailable and follow normal diagnostic retention.

The per-attempt response reports the captured replay authentication scheme
when it is known: bearer or Azure APIM subscription key. For Azure APIM it
identifies the recognized subscription header and whether the request also
carried a bearer token. Credentials are excluded from the evidence.
Older artifacts can use their legacy bearer replay indicator; other older
artifacts need manual configuration. When capture omits URL credentials, a
query string, or part of the target, the script requires a complete replay URL.

The masked provider HTTP response can include `http_endpoint` with the
captured method and provider origin. The response retains known provider paths
and omits user information, query strings, fragments, and custom paths. It
includes the same replay authentication metadata. The projected
request preserves the model when it matches the recorded model identifier.
Tool endpoints, headers, and arbitrary payload values remain protected by the
existing projection.

The turn summary and ZIP manifest expose the bounded root checkpoint status
observed during the exchange. Existing captures and history-only evidence
use unknown. The status is safe to serve while content is masked.

### SSE timeline and original frames

`GET /admin/conversation-traces/{session_id}/sse/{exchange_id}` returns bounded
timing, header availability, and event categories for the selected turn.
Each segment can include an outgoing lane for a streamed client response and
provider lanes keyed by HTTP attempt reference. Frame and header reads at
`/sse/{exchange_id}/{ref}/{index}` and `/sse-headers/{exchange_id}/{ref}`
require the registered runtime and current consent through the segment's saved
end rank. Both services recheck access after reading the evidence. Authorized
content exports include header JSON separately from raw frames.

New provider lanes can include a bounded histogram of confirmed SSE relay
intervals (`relay.counts_ms`) and a total count of confirmed pairs
(`relay.pair_count`). A capture segment retains at most 2048 samples across
its provider lanes. The metadata describes timing only and uses the existing
operator access. The inspector merges the histogram counts for the requested
lanes before taking the nearest-rank P95.

Captured timelines keep page starts on the lane summary. The
`/sse-index/{exchange_id}/{ref}/{page}` operator route returns a bounded page
of timestamps and event types for retained frames, including masked traces.
Both services check that the exact lane belongs to the visible conversation
and its registered runtime. The index omits payloads, offsets, sizes, and
headers. The protected `/sse-frames/{exchange_id}/{ref}/{page}` route reads
frame offsets and sizes using the same consent cutoff as individual frame
payloads. Provider frame offsets refer to the shared HTTP response body.
The inspector distinguishes pending publication, capture loss, and a
complete recording of a failed stream.

### LangChain model evidence

`GET /admin/conversation-traces/{session_id}/model/{exchange_id}` returns a
bounded model-call index with opaque evidence references. A snapshot read at
`/model/{exchange_id}/{ref}` requires the reader's own credential, the
registered runtime, and current consent through the segment's saved rank.
Both services recheck access before returning content. The request can
include links to an earlier retained invocation that first recorded a
matching malformed tool call or wire rewrite. The lookup seeks the first
eligible occurrence for each opaque fingerprint in the conversation's
invalid-tool index. It stops at the selected invocation and checks both the
consent and execution ranks. The index is maintained with retained model
calls and cleared with their captures. Where a legacy observation lacks
its own rank, it is eligible only in local content mode. If a match cannot be
identified, the snapshot remains available with no earlier-turn link.

### Tool execution evidence

`GET /admin/conversation-traces/{session_id}/tool/{exchange_id}` lists safe
metadata for executed tools with linked model invocations and any observed
HTTP attempts. A read at `/tool/{exchange_id}/{ref}` requires the reader's
own credential, the registered runtime, and current consent through the
execution segment's saved end rank. Both services repeat the checks before
returning the artifact. The exposed HTTP references use the same gated
`/http/{exchange_id}/{ref}` read as model HTTP evidence.


### Conversation trace limits and expiry (2026-11-19)

The trace catalog and turn detail use `content_policy_blocked` when the runtime
has reported a confirmed content stop. The tag takes precedence over the
technical failure category for the same support reference and can be filtered
in the catalog.

As of 2026-12-03, the catalog lists optional `content_policy_http_statuses`
for the blocked outcomes in each conversation. `null` represents a block whose
status cannot be resolved as 400 or 422. Turn and reported failure details expose
the corresponding `content_policy_http_status`. HTTP 400 comes from the stored
transport failure category. For an otherwise grouped 4xx failure, the catalog
requires complete captured model evidence with 422 as its only other 4xx status.
Reported failures only use captured HTTP evidence for the same support reference.
The existing outcome filter still groups confirmed policy blocks together.

Trace operators can update the global activation, conversation sample percentage,
retention days, and storage cap. Admission reads shared settings and hashes the
conversation ID, so replicas make the same decision under a given threshold.
`GET /teams/{team_id}/agent-instances/{agent_instance_id}/runtime` can return
an optional `trace_eligible` decision to a verified workload registered for that
agent's runtime, or to the explicit loopback development profile. A runtime
forwarding a person's bearer can present its existing service bearer for this
hint on the same binding request. Control Plane verifies that optional proof
against cached signing keys and checks the registered workload. The primary
bearer still supplies team and session-owner authority. The binding hint
comes from a fresh, bounded read on the team snapshot connection. A
savepoint isolates the optional read. If the read times out, the existing
workload-only admission route can make the authoritative decision within its
own budget. Other policy read failures skip capture for the current turn. The
ordinary binding stays available.
Settings report committed artifact bytes, outstanding reserved bytes, and recent
or ongoing degradation.

The Control Plane serializes reservation and settlement on the deployment
settings row. A separate storage ledger records each publication's opaque refs,
exact committed byte count, and retry lease because cleanup must outlive the
session and turn rows. The retention tick fences whole captured conversations
from their last captured turn and expires standalone reports from their most
recent shared incident. To reclaim space, it queues old unshared captures
first, then old shared ones. Metadata and consent are fenced before the owning
runtime erases artifacts. Bytes remain charged until the runtime acknowledges
physical removal. Ordinary session history stays available to its owner.

Each admitted managed execution segment under a captured exchange has its own
receipt and byte reservation. A resumed segment can commit terminal facts
while a paused segment is queued or writing. Earlier admitted evidence can then
append at its saved history rank. The terminal outcome, completion time, and
failure metadata remain authoritative. The existing consent and deletion fences
apply to both early and late publications.

An admitted segment can also reserve and settle compressed blocks independently
of the final evidence index. The ledger charges stored blocks to the same
deployment quota and cleanup owner. Metadata references become visible at the
saved rank. Space reclamation prefers older whole conversations and protects
recent active captures.

Admission and facts-only reconciliation share a 750 ms transaction budget
including permit and pool acquisition, with up to 120 ms for PostgreSQL
locks. These operations use at most half the configured finite pool capacity,
bounded to 1 through 12 concurrent operations per Control Plane replica.
The workload-only reconciliation route updates only an existing segment
receipt. It accepts terminal facts without evidence and returns 409 for a
missing or fenced receipt. Ordinary facts finalization also returns 409 when
Control Plane rejects the write.

### Conversation trace deletion and retention after owner removal

Trace operators can delete selected diagnostics with
`POST /admin/conversation-traces/delete` or flush the current deployment's
captures with `DELETE /admin/conversation-traces/captures`. The selected action
also accepts standalone history-only entries. Flush takes an exclusive
deployment settings lock, removes the captured set with set-based SQL, and
preserves standalone shares. An eligible PostgreSQL admission skips capture
when the flush holds the fence and can resume capturing as soon as it releases
the lock. Obsolete capture IDs cannot reserve or finalize after the fence.
Storage cleanup works through the durable runtime leases, and retained
reservations stay charged while a PUT may still complete. The audit events
record the actor and affected conversation count.

The owner delete dialog supplies `expected_trace_grant_id` on the team
session DELETE with either the reviewed active grant ID or `unshared`. Control
Plane checks it under the conversation lifecycle lock when accepting either
choice, and returns 409 if consent has changed. The dialog then refreshes the
options and leaves any running reply intact. On accepted full erasure, the
same SQL transaction hides the conversation, fences new execution, and
enqueues its existing purge. A surviving lifecycle worker can finish the
purge if the accepting request stops during fan-out.
`keep_shared_diagnostics=true` requires an active grant ID and hides
the chat while freezing the grant in the same transaction. Programmatic callers
can omit the guard for ordinary erasure.
The owner-facing details, history and execution paths reject the removed chat.
Support can read through the existing grant, and manual consent cannot extend
it. The existing governed delete deadlines still apply. Otherwise, removal
or expiry of the last diagnostic enqueues the existing full session erasure
in the same transaction. The worker treats an already-erased session as a
successful retry.

### Conversation trace ZIP export

Trace operators post selected conversation IDs and a mode to
`/admin/conversation-traces/export`. A ZIP contains a versioned
`manifest.json` with safe conversation and per-turn metadata. History,
HTTP, SSE, model, and tool evidence report availability and list their
files when included. Conversation-level `history_status` reports whether the
runtime could enumerate its history. The operator dialog offers Masked export
and Full export as direct actions. Full export is disabled for a single
conversation without access to shared content. The metadata-only API mode omits
titles and all payloads. All modes exclude restricted consent source notes.
The download filename includes a UTC export timestamp and includes the
conversation identifier for a single-conversation archive.

Archives that include paged capture evidence use manifest version 2. An HTTP
body can list parts with their logical byte offsets and decoded representation.
A provider SSE lane points to the HTTP response artifact for original bytes.
Its frame pages contain the corresponding offsets and arrival timestamps.

Masked export includes projected evidence where available. Full export uses the
shared-content mode, which follows each conversation's current grant and each
artifact's observed rank. It includes masked evidence outside that coverage.
Both use the authenticated Runtime read paths.
Control Plane rechecks the credential, operator permission, active grants,
and indexed capture identities at delivery. If access or the selected
captures change during assembly, the endpoint returns 409. The archive is
request-scoped, so deletion and flush have no stored copy to remove.

Each request accepts up to 100 conversations, 1,000 turns, 4,096 entries
including the manifest, and 64 MiB of uncompressed content. A limit returns
413 without a partial download. Two exports per Control Plane pod can
assemble or deliver concurrently. Assembly uses batched index reads, at most
four concurrent Runtime reads per archive, and a 90-second deadline. Delivery
uses bounded chunks with a 60-second deadline. A disconnected or stalled
download releases its slot when transmission stops.

## 76. Contract Notes - guided tutorial switch (2026-12-01)

`platform_ui_settings.onboarding_tour_enabled` controls automatic tutorial
offers. It defaults to false in storage, admin settings and public
`/frontend/config`. The browser uses the value from its initial config load.
The profile menu always offers the manual tours.

The standard and invitation terms acceptance requests accept an optional
`onboarding_enabled` snapshot, which defaults to false. An eligible account
can enter the starter flow only on its first acceptance and before any prior
recorded platform visit. For older accounts without terms acceptance, a
conversation or an acknowledged patch note also establishes prior use.
Repeat acceptance preserves the existing onboarding state.

`POST /control-plane/v1/users/me/onboarding` records an admitted browser visit
and resolves the caller's automatic offer for the document's setting. It
returns a pending `starter` for eligible users. The optional
`discover_tour_ids` contains newly published, available Discover tours.
An automatic request with `tutorial_menu_hint: true` grants `tutorial-menu`
when the one-time guidance is pending for an existing account that did not enter
Getting started. The offer records the supplied tours as part of the account's
initial Discover catalogue. On later automatic requests, the API grants
`discover` for newly supplied, incomplete tours and records each ID at most
once per account. The frontend shows the profile menu guidance with a new-tours
message for this startup offer. Menu guidance and Discover announcements are
stored separately from completion progress so replay does not restore them.
`POST /control-plane/v1/users/me/onboarding/complete` atomically closes the
pending starter. A `discover` response from completion opens the catalogue.
Skipping closes the offer. Submitted `completed_tours` merge into the same
preference row in that transaction, keeping the highest version per tour.
A non-empty `completed_tours` preferences patch also merges by highest version
to retain completions across tabs. An empty map or null resets progress.

## 77. Contract Notes - managed conversation fork preparation (2026-12-02)

For an owned, available managed conversation, `GET .../sessions/{id}/fork-anchors`
returns eligible completed exchange IDs. `POST .../sessions/{id}/fork` accepts
one exchange and a client-generated UUID creation key. It returns the same
target for repeated requests with the same scope and key. The server reserves
the target ID and copies the source title at creation.

The owned session list and details expose `fork_status` as `preparing`,
`ready`, or `failed`. Details also report source availability and expose the
source ID only while it can be opened by the caller. A preparing or failed
target cannot execute. Ready details contain the terminal copied rank and
the historical composer settings. A selection is only a candidate: the chat
uses the current team's visible corpus to restore library and document picks.
Knowledge Flow still checks document-level access when the branch uses them.

The reservation also records a pending workflow delivery. The Control Plane
worker uses the due-fork index to submit it to a dedicated Temporal task queue
with an idempotent workflow ID. Temporal retries the Runtime copy up to three
times. The queue is the configured lifecycle task queue with `-forks` appended
and has two concurrent activity slots per worker replica. Temporal receives
the target ID and retry generation, with copy settings stored in PostgreSQL.
Temporal delivery requires Control Plane workload credentials.

Control Plane selects the backend just like Knowledge Flow ingestion
(2026-12-12). With `scheduler.enabled: true` and `scheduler.backend: memory`,
FastAPI runs a background task after the create or retry response. It claims
the pending generation once in SQL, then calls the same Runtime copy and
completion code. There is no polling worker or automatic redelivery after
shutdown in this mode. The [single-user SQLite configuration](../ops/migrations/local-conversation-forks.md)
uses private loopback credentials. In this mode, listing anchors, creating
a fork and retrying preparation also require a loopback peer and host
(403 otherwise). Disabling the scheduler hides fork anchors.

A reservation expires after five minutes, including when all workers are
unavailable. The owner can retry a retryable failed target using
`POST .../sessions/{id}/fork/retry`. A manual retry advances its generation so
the previous workflow cannot publish readiness or overwrite the error.
Deleting a fork closes its Runtime write fence before erasing the copied
state. Runtime copy receipts support recovery after a commit with a lost
response, including when the source has since been erased.

## 78. Contract Notes - selectable KPI event store (2026-12-07)

The KPI event store is OpenSearch (default) or PostgreSQL
(`observability.kpi.postgres`), at most one per service. Presets read it through
the engine-neutral `KPIQuery` (`fred_core/kpi/kpi_reader_structures.py`), so
every `/kpi` preset and the KPI export answer on either store with unchanged
request and response shapes. PostgreSQL rows live in the Control Plane's
`kpi_events` table, migrated by its Alembic tree. Distinct counts and latency
percentiles can differ between engines because OpenSearch uses estimates.
The KPI backfill command writes to OpenSearch only. Keep both connections
configured across a cutover or rollback while both retain identifiable events.
Session erasure covers the retained history as well as the active store.

## 79. Contract Notes - compliance inventory export (2026-12-15)

`GET /control-plane/v1/admin/compliance/export` requires
`organization.can_export_compliance` and the caller's own credential.
OpenFGA grants that permission to `compliance_officer` and `platform_admin`.
Platform administrators can grant and revoke the delegated role through the
existing platform-role endpoints (see Section 43).

The route returns a non-cacheable ZIP with three XLSX workbooks. The agent
workbook takes its filename from `agents_nickname_plural` in lowercase.
The default filename `agents.xlsx` is used when the label yields an unusable
name or collides with another archive entry. The authenticated bootstrap
projects `compliance_officer` in `platform_roles`
and reports `compliance_export_available` when ReBAC is enforced. The
administration page uses both signals. Each replica admits two concurrent
exports from assembly through delivery. Further requests receive 429 until
a slot frees up. A successful assembly emits `compliance.inventory.exported`
with the actor and aggregate counts.

- Teams use the collaborative team registry. The member count is the union
  of effective membership roles. Accepted administrators and editors are
  listed independently, so a person with both roles appears in both columns.
  Other members are the people who hold neither role. Details come from the
  configured directory. The teams workbook contains one filterable row per
  team with the team name first and one column for each roster or agent list.
  Lists use pipe-delimited CSV when they exceed Excel's line break limit.
  If a list exceeds the cell text limit or administrator contacts cannot be
  displayed in aligned lines, the cell refers to **List details**, which
  contains the complete list with a filter by team and list. Both
  inventories place administrator names beside their email addresses. The
  agent workbook uses paired continuation columns for overflowing contacts.
  [Excel specifications and limits](https://support.microsoft.com/en-us/excel/excel-specifications-and-limits).
  Agent creators and editors use the same directory for `Creator name` and
  `Last editor name`.
- Agents use the registered managed instances. `Agent enabled` reflects the
  stored enablement flag. `Agent status` gives precedence to suspension. A
  deleted instance leaves the inventory. One filterable row per instance starts
  with the agent name and includes creation and modification timestamps and
  usage totals for the selected period. Assigned capabilities come from the
  saved selection or the template defaults. Active tools are the advertised
  catalog tools activated by that selection or inherited platform defaults,
  subject to the team's capability grants and the agent's current status.
  The export reads one catalog per used runtime and checks each distinct
  team and tool pair with bounded concurrency. A missing catalog or failed
  check marks the affected tool data as unavailable. All workbooks omit
  internal inventory and account IDs.
- `usage.xlsx` has filterable **Period** and **By month** sheets. Each lists
  one row per managed instance with its name and owning team. The active KPI
  store aggregates `agent.turn_completed` for the exported instances, by
  instance for the full period and separately by instance and month. Each
  month contributes five columns to
  **By month**, for example `2026-10 Tokens used`. Use `months` for
  1 through 12 completed calendar months, or pass `since` and `until` together
  for a custom period. With no parameters the period has 12 completed months.
  Custom dates follow Europe/Paris and include both selected days. Use `until=now`
  for the server time at export. A custom period ending today also stops at
  the export time. The usage workbook's **About** worksheet records the
  generation time, the exact inclusive start and exclusive end, and the
  availability of both aggregations. An export above 100,000 agent-month
  combinations or Excel's column limit
  returns 413.
  `Conversations` counts distinct observed sessions at the worksheet's grain.
  `Unique users` counts an account once per agent and month. On **Period**,
  `Unique users over the period` counts each account once per agent across all
  selected dates. `Conversation turns` counts recorded KPI
  events, including the segments of a resumed exchange. `Tokens used` sums
  input and output tokens. `Compute time (minutes)` sums the recorded duration
  of the KPI events. All workbooks use English data headers. Missing coverage remains
  blank. OpenSearch estimates distinct counts and PostgreSQL counts known IDs
  exactly. Period and monthly usage use independent reads of the same bounds,
  so recently ingested events can appear in one view first. If one aggregation
  fails, its cells stay blank and the other aggregation remains available.
