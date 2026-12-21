# Relationship-Based Access Control (ReBAC)

Fred supports relationship-aware authorization so users can keep resources private, share them with teams, or publish them broadly.

> **Current behavior versus proposed target:** this page describes the shipped
> model. The [team/project authorization proposal](https://github.com/ThalesGroup/fred/pull/2939)
> records the proposed corpus replacement and its governance decisions.
> The [organization RFC](../rfc/ORGANIZATIONS-AND-PROJECTS-RFC.md) covers the later
> multi-organization extension only.

> Frontend counterpart: [`FRONTEND-AUTHZ-PATTERN.md`](./FRONTEND-AUTHZ-PATTERN.md) —
> how the two hooks (`useUserCapabilities`, `useTeamCapabilities`) consume the
> model described below, and how that layer is tested.

> [!IMPORTANT]
> **Keycloak authenticates, Fred/OpenFGA authorizes — no exceptions.** Keycloak
> app roles (`admin`/`editor`/`viewer`) do not exist. Keycloak manages only user
> accounts (login, JWT, stable `sub`) — nothing about teams or platform roles.
> Every platform role (`platform_admin`/`platform_observer`/`team_manager`/`platform_access_manager`/
> `feature_manager`/`prompt_editor`/`trace_reader`/`compliance_officer`) and every team role
> (`team_admin`/`team_editor`/`team_analyst`/`team_member`) is a stored OpenFGA
> relation, granted through the root bootstrap endpoint (a one-time,
> secret-gated `POST /bootstrap/platform-admin` — AUTHZ-07, RFC Part 8) or an
> explicit in-product action — for platform roles, the platform-role
> management endpoints (`GET/POST/DELETE …/users/{user_id}/platform-roles`,
> CONTROL-PLANE-PRODUCT-CONTRACT.md §43 and §51): any `platform_admin` manages
> every other role, while `platform_admin` itself is granted and revoked
> by the bootstrap root only, and the root is unrevocable. Never derived from
> a Keycloak role, group, or claim. A `platform_admin`
> carries no team relation of any kind, ever, for any purpose — not even to
> create a team's first admin, which goes through the one-shot bootstrap
> endpoint below, not an implicit relation.

## Business View In 90 Seconds

Use this mental model first:

1. Every authenticated user can use the platform — there is no separate "global role" gating basic use.
2. Each person also has zero or more **team roles**, per team — a person may hold several roles on the same team at once (e.g. a small team's sole admin who is also its editor and evaluator).
3. To create, edit, or delete team content (for example a library), the **team role** is what matters — a platform role never substitutes for it.
4. A `platform_admin` can still be blocked in a team if they hold no team role there.
5. Every team's first `team_admin` is granted through the platform-admin-gated bootstrap endpoint at team creation; there is no automatic assignment after that, and no path to a team with zero admins.

Concrete examples:

1. Alice is `platform_admin` but only a team member in Thales: she can access the app, but cannot create a library in Thales.
2. Bob is team editor in Northbridge: he can create/update libraries in Northbridge.
3. Phil is team member in Swiftpost: he can consult shared content but cannot manage team content.
4. Sophia is both `team_admin` and `team_editor` of Fredlab (a small team, one person wearing both hats): she governs membership **and** edits content there — each role was granted to her independently.

## Technical Summary In 90 Seconds

1. **Identity source**: Keycloak manages user accounts (login, JWT, stable `sub`) — nothing about teams or platform roles.
2. **Platform roles (ReBAC)**: `platform_admin` / `platform_observer` / `team_manager` / `platform_access_manager` / `feature_manager` / `prompt_editor` / `trace_reader` / `compliance_officer` are relations on `organization:fred`, stored tuples only, granted via the root bootstrap endpoint (`POST /bootstrap/platform-admin`, AUTHZ-07) or the platform-role endpoints (contract §43 and §51): every role is managed by any `platform_admin`, `platform_admin` itself by the bootstrap root only.
3. **Team roles (ReBAC)**: `team_admin` / `team_editor` / `team_analyst` / `team_member` are relations on each `team:<id>`. A person may hold more than one simultaneously — each is granted/revoked as its own independent action, never a bulk replace.
4. **Team registry**: a team is a `team_metadata` row (id, name) plus its OpenFGA relations — nothing about a team lives in Keycloak.
5. **Bridge object**: Fred uses one organization object (`organization:fred`) for platform-wide context, without implicit team privilege escalation.
6. **Deployment rule**: a team's first `team_admin` comes from the bootstrap endpoint at team creation, never from Keycloak roles or a post-install script guessing at ownership.

Enabling it allows to;

- Enforce private libraries by default and explicitly share with collaborators.
- Express more than role checks (e.g., a user or group "owner"/"member"/"viewer" on a specific library).

Without ReBAC, all resources (like libraries and documents) are public (all users can view, edit, delete... them).

---

## Product authorization model

This section is the locked design authority for all team configuration work.
It states who can touch what at the product level. The technical enforcement
mechanism is described in the sections that follow.

### Team bootstrap — platform admin, one-shot only

Team creation is not a team relation at all — it is a distinct, one-shot,
platform-admin-gated action, `POST /teams { name, initial_team_admin_ids }`.
`platform_admin` does not become a team relation of any kind by performing this
action; it writes explicit `team_admin` tuples for exactly the subjects named
in the request. The endpoint 409s if the team already exists, so it cannot be
reused to change an existing team's admins — that path stays gated on the
team's own `team_admin`(s), never on `platform_admin`.

### Team roles are cumulative, not exclusive

A person may hold `team_admin`, `team_editor`, and `team_analyst` on the same
team at the same time — common on small teams where one person governs, edits
content, and evaluates. Nothing in the OpenFGA schema enforces exclusivity;
each role is an independent stored relation. Grants and revocations use
individually permission-checked actions (`POST
/teams/{team_id}/members/{user_id}/roles`, `DELETE
/teams/{team_id}/members/{user_id}/roles/{relation}`), with no bulk role-set
replacement. Revoking the only stored elevated role grants a direct
`team_member` relation before removing that role, so the person remains a simple
member. Revoking a sole direct `team_member` is refused; use
`DELETE /teams/{team_id}/members/{user_id}` to remove the person entirely.
Role revocation and explicit removal of the same person use a shared advisory
lock and read direct roles with higher consistency after acquiring it, so a
concurrent demotion cannot restore membership after removal.

### Team admin — team `team_admin`

Responsible for team governance.

Can:

- assign and revoke `team_admin`, `team_editor`, `team_analyst`,
  `team_member` on their team (after the team's first
  `team_admin` was set at bootstrap)
- take a published agent down from the agents marketplace
  (`can_unpublish_marketplace_agents`), but not publish one unless also
  `team_editor`
- define and update `TeamPlatformPolicy` (quotas, allowed model profiles,
  allowed MCP servers, storage and ingestion limits)
- read any team configuration surface for audit purposes
- read the team's usage analytics: KPI presets and the Excel export scoped
  to the team (`can_read_analytics`, `team_admin` only — members, editors and
  analysts keep their personal usage only); platform observers read every
  non-personal team through `can_observe_platform`

A nominated admin who has not accepted the configured team administrator
charter (`app.team_admin_charter_version`) holds `pending_team_admin` instead:
a `team_member` with no admin authority. Accepting the charter
(`POST /team-admin-charter`) turns it into `team_admin`, and a version change
moves admins back to pending at the next startup. The last-admin guard and the
rescue check count `team_admin` only. Charter acceptance and startup reconciliation recheck a pending nomination
under the same per-member lock as cancellation before promotion. Contract:
`CONTROL-PLANE-PRODUCT-CONTRACT.md` §54.

Cannot (unless also separately granted `team_editor`/`team_analyst` — see
above):

- create, edit, or delete agent instances
- create, edit, or delete shared or personal prompts
- set or update `TeamRoutingPolicy`

### Team editor — team `team_editor`

Responsible for what the team does with the platform within the bounds set by
the team admin.

Can:

- configure `TeamRoutingPolicy`
- manage shared team prompts (create, update, score, promote)
- manage team agent instances (enroll, tune, archive)
- publish them to the agents marketplace and take them down
  (`can_publish_marketplace_agents`, `can_unpublish_marketplace_agents`),
  while publication is enabled for the team. That switch and the agents quota
  are platform settings, not ReBAC: a default in `platform_marketplace_settings`
  plus nullable per-team overrides on `teammetadata`, edited only with
  `can_manage_platform` (`/admin/marketplace-settings`)
- add, update, move, and remove team corpus resources
- read `TeamPlatformPolicy` as a constraint — not editable

Cannot (unless also separately granted `team_admin`):

- modify `TeamPlatformPolicy`
- create teams or assign team roles

### Team analyst — team `team_analyst`

Responsible for evaluating agents using controlled, team-scoped evaluation
data.

Can:

- create and run evaluation campaigns; manage evaluation corpora
- access the limited conversation slices required for evaluation datasets

Cannot (unless also separately granted `team_admin`/`team_editor`):

- manage all corpus resources, change governance settings, or administer team
  membership

### Team member — team `team_member`

The implicit baseline: automatic for anyone holding any role above, or
granted directly to someone with no elevated role.

Can:

- use team-managed agents
- discover and use installed applications enabled for that collaborative team
- use prompts visible in their team context
- manage their own personal prompts
- leave the team (AUTHZ-09) — self-remove via
  `DELETE /teams/{team_id}/members/{user_id}` targeting their own id, no
  administer permission required; every other role above can leave the same
  way

Cannot:

- configure any team-wide setting, policy, or shared resource
- leave the team while they are its sole `team_admin` — the "at least one
  `team_admin`" invariant (`### Team admin` above) is evaluated on every
  removal, self-directed or not, and blocks this one case regardless of role

Application admission deliberately uses two independent checks:

1. the user has `team#can_use_team_applications`, computed from
   `team_member`; and
2. that team has `app#can_use` on `app:<application-id>`.

The first excludes public non-members and platform administrators who hold no
role on the selected team. The second is the platform-admin-managed coarse
enablement. V1 applications are unavailable in personal teams even when a
registered application is default-on; application services still own any
finer-grained object authorization.

The shared capability catalog and administration routes identify that same
application as `app__<application-id>`. This is a collision-free catalog id,
not an OpenFGA capability object: the control plane maps the validated entry to
`app:<application-id>` before reading or writing authorization relations.

This cutover has no dual-read fallback and requires absence of semantic legacy
capability-app grants; it does not prohibit existing first-class app grants.
Fence every application administration operation that can write a
relation before starting, including enable, disable, reset, default-on, and the
old revoke-impact preview, then wait for requests already admitted by every old
control-plane replica to finish. For each configured app id, use OpenFGA's read
API to verify that `capability:app__<app_id>` has no `enabled`, `disabled`,
`default_on`, `personal_on`, or `personal_disabled` relation. A bare
`organization` anchor is inert for `capability#can_use` and does not block the
cutover.

Keep the fence closed for the entire rollout. First deploy the authorization
model containing `type app` and confirm that it is available. Then update and
verify every service pinned to an `authorization_model_id`. Only then roll out
every control-plane writer and SDK reader that uses `app:*`. Fully drain the old
replicas and their in-flight requests, repeat the legacy-relation check, and
only then reopen application administration. Stop if either check finds
semantic legacy state: migrating it requires a separate mixed-version design.
Falling back after a denied app check could revive an old grant after a valid
revocation.

A first-party application backend — one deliberately admitted by devops and
provisioned with its own OpenFGA credential — creates one process-lifetime
`RebacSdk` with `rebac_sdk_factory`. The facade privately owns the engine and
exposes only `check_user_team_permission`, `check_team_capability`, and
`check_application_access`; callers receive no tuple writer, general query, or
raw OpenFGA client. All three calls are authorization gates that return no data
and raise on denial. An arm's-length backend instead keeps forwarding the
caller's bearer to `GET /teams/{team_id}/applications` and requires its own id
in the response. Every facade check rejects personal spaces locally before an
OpenFGA call, including when a backend composes the two component checks.
`check_application_access` checks the raw application id against the `app`
resource; `check_team_capability` remains for actual capability objects and
must not receive an `app__` catalog id.

**Current implementation:** the SDK answers membership and app entitlement
without reading catalog configuration or the deployment feature flag.
`enableApplications: false` withdraws the normal browser paths because the
gateway returns 404. A catalog entry set to `enabled: false` or removed from
configuration does not guarantee denial by a directly reachable first-party
backend and does not automatically erase authorization relations. Re-adding
an identifier may reuse surviving permissions. Catalog withdrawal is not a
security kill switch.

Applications use `can_use = (enabled or inherited) but not disabled`, with
`inherited = team from default_on`. There is no app-wide active marker or
lifecycle registry prerequisite. Configuration registration is catalog-only;
startup seeding skips admin-gated apps. Authorized entitlement mutations create
the typed organization anchor. Existing team disable/reset and default-on controls remain:
a team deny wins, default-on OFF leaves explicit grants intact, and reset may
restore inherited access. Supported revocation remains available for an entry
that is hidden but still configured.

Discovery and first-party app checks request higher consistency from the
authorization engine and never use administration caches as admission decisions.
Typed administration caches remain process-local, with mutation invalidation and
expiry rather than a database permission-revision protocol. They do not promise
immediate cross-replica display freshness. The admin capability health column
folds `can_use` from that 45-second cached per-capability tuple set rather than
issuing one `ListObjects` per team: same-replica writes invalidate it, so
another replica's write may show up to 45 seconds late. The revoke preview
folds the same way but from a fresh read of the one capability it is about,
because an admin confirms a mutation against that number. Neither is an
admission decision.

**Deferred shared lifecycle:** global Deactivate/Activate/Delete requires a
separate design across all or most applicable ReBAC types, including ownership,
config/UI authority, retained permissions, safe removal detection, interrupted
cleanup, stale writers, re-registration and rollout. No app-specific lifecycle
command, migration, global gate or UI action is shipped by this change.
Generic bounded reference cleanup for existing callers is retained; it does
not establish those lifecycle guarantees.

For incident response, revoke entitlement through existing administration and
restrict or remove routes as required. Verify deployed schema and authorization-model
compatibility before rollout. Incompatible state requires a separately approved
state-preserving migration plan; no automatic database downgrade or
authorization-state migration is provided.

The trust-tier and datastore boundaries remain in
[`CONTROL-PLANE-PRODUCT-CONTRACT.md` §46](../design/CONTROL-PLANE-PRODUCT-CONTRACT.md#46-contract-notes--team-applications-are-runtime-registered-frame-hosted-uis-2026-08-31).

### Personal teams — self-provisioned, never admin-writable (AUTHZ-08)

A personal team (`personal-<uid>`, format decided by CTRLP-10) is a real ReBAC
team object with no `team_metadata` row, but it does **not** follow the
"granted through bootstrap or explicit admin action" rule above — that rule is
about *collaborative* teams, where ownership must be assigned because it isn't
otherwise knowable. A personal team's owner is knowable by construction (the
uid is embedded in the team id), so it is provisioned automatically instead:

- `RebacEngine.check_user_permission_or_raise`/`has_user_permission`/
  `lookup_user_resources` (`fred-core`, shared by every backend — permission
  checks **and** "list my teams" enumeration alike) self-heal exactly one
  tuple — `user:<uid> team_editor team:personal-<uid>` — the first time its
  own owner touches anything about their personal team. `team_editor`
  reproduces control-plane's synthetic `build_personal_team` DTO permission
  set (`can_read`, `can_update_resources`, `can_update_agents`,
  `can_access_files`) exactly.
- `RebacEngine.add_relation` — the one audited chokepoint every relation write
  funnels through, collaborative or personal — refuses any tuple naming a
  personal team except that owner self-grant and the structural
  `organization -> team` edge every team gets. No admin API, import/export
  path, or future caller can write a tuple granting anyone else access to
  someone else's personal space; this invariant is what makes writing a real,
  persisted tuple safe for a resource type that otherwise has no assignable
  owner.

Never add a personal team to `initial_team_admin_ids`, a member-role grant
endpoint, or any bulk relation-writing tool — `add_relation` rejects it, by
design, regardless of caller.

**Why a real tuple, not an identity-only guard.** A cheaper-looking
alternative is a hardcoded check ("is `team_id` this caller's own
`personal_team_id`?") local to each call site, writing nothing to OpenFGA.
Rejected: it has to be reimplemented correctly at every place that checks a
team permission (one whack-a-mole guard per caller, easy to miss — this is
exactly what happened before AUTHZ-08), and it cannot support enumeration
("list every team I can read") at all, since that question has no single
`team_id` to compare against. A real, narrowly write-guarded tuple fixes every
call site — including enumeration — from one place in `fred-core`, with no
per-caller special-casing.

### Team registry governance — existence only

Five narrow capabilities govern the team *registry* (which teams exist and
who runs them) - none of them grant the caller a team relation. The read-only
listing and team-information edits are delegable:

- **`can_list_all_teams`** → `GET /teams/all`: every team in the registry,
  regardless of the caller's own membership. `team_manager`,
  `platform_access_manager` and `feature_manager` need the roster to render
  their own pages (see below). Read-only, and it reaches no team
  *content* — but it is not just names and ids: the route returns the full
  `Team` DTO, so a holder sees every private team's description, visibility,
  member count, storage usage and `admins` roster (`UserSummary`, email
  included). That is registry metadata, not the agents, prompts,
  conversations or files those relations still gate exclusively.
  `?include_membership=false` returns the same rows without member count,
  `admins` or membership, and reads no relation: pickers such as
  `/admin/features` use it.
- **`can_delete_team`** → `DELETE /teams/{team_id}`: deletes the registry row
  and every relation referencing that team.
- **`can_rescue_team_admin`** → `POST /teams/{team_id}/rescue-admin`: grants
  `team_admin` to a named user, **only if the team currently has zero
  `team_admin`** — mechanically inert against any team with an active admin.
  Kept as the break-glass path for a team with no admin at all.
- **`can_edit_team_registry`** → `PATCH /teams/{team_id}/registry`: renames,
  re-describes and adds or removes `team_admin`s of any team, at any time
  (decided with the team on 2026-10-16, reversing the former "never reassign
  an existing team's admins" rule). Bounded instead of forbidden:
  `platform_admin` only, never delegated; the caller gains no relation unless
  they name themselves; a team keeps at least one active `team_admin`; an
  added admin still waits for the charter (`pending_team_admin`); every edit
  writes one `team.registry.edited` audit event (actor, team, fields, ids
  added and removed).

### Delegated admin roles - `team_manager`, `platform_access_manager`, `feature_manager`, `prompt_editor`

The `platform_admin` tier is all-or-nothing, so appointing someone to create
teams also handed them import/export, platform reset and user administration.
Four narrower roles own one admin surface each, and every one of them is
`[user] or platform_admin` so an admin never loses a surface:

- **`team_manager`** → `can_create_team` and `can_list_all_teams`
  (`/admin/teams`). `can_delete_team`, `can_rescue_team_admin` and
  `can_edit_team_registry` stay `platform_admin`-only. It has no Platform
  Access authority, including Free settings and Free links.
  `can_list_all_teams` is included because without it the page renders empty
  for the very role that owns it. `can_create_team` also gates `GET
  /teams/candidate-admins`, the bounded user search that fills the new team's
  `initial_team_admin_ids`: the org-wide `GET /users` directory stays on
  `can_administer_users` (`platform_admin`-only), so without that search the
  page was reachable but its form could never be submitted.
- **`platform_access_manager`** → `can_manage_platform_access`: filtering,
  rules, individual and team exceptions, T0, Free settings and all Free-link
  administration. `can_list_all_teams` lets the role reach Free controls on
  `/admin/teams`; it cannot create or edit team registry entries. Its current
  role also supplies platform admission while filtering is active, subject to
  suspension and ordinary resource checks.
- **`feature_manager`** → `can_manage_capabilities` — enable/disable
  capabilities, agent templates and models, platform-wide or per team
  (`/admin/features`: the capability enablement endpoints and the platform
  chat model binding). `capability#can_manage`, the per-object gate on every
  enablement mutation, is defined as `can_manage_capabilities from
  organization`, so the object-level and org-level gates cannot drift apart.
  `can_list_all_teams` comes with the role: per-team enablement needs the team
  picker.
- **`prompt_editor`** → `can_edit_platform_prompt` — the platform prompt
  prepended to every agent, and the read-only instructions pane beside it
  (`/admin/platform/prompt`, `/admin/platform/instructions`). Nothing else:
  team-scoped prompts stay governed by team relations, and the runtime's own
  per-turn read of the platform prompt is a server-side assertion, never
  gated on the caller.

These narrow relations exist because `can_manage_platform` is a catch-all
shared with import/export, tasks and platform reset: a narrow surface cannot
be delegated through it without handing over all of them. `can_manage_platform`
itself is unchanged.

Because every one of these relations unions in `platform_admin`, any read that
wants *who was actually granted what* must use direct tuples — an expanded
read (ListUsers) reports every admin as a holder of all six. See contract §43.

### Platform observability — `can_observe_platform`

The one relation for cross-user / platform-wide KPI observation — granted to
`platform_observer` (which unions in `platform_admin`). Gates the
control-plane Analytics presets (`GET /control-plane/v1/kpi/presets/*`) and
the raw OpenSearch Ops surface (cluster health, indices, mappings, shards):
today `platform_admin` and `platform_observer` see the same platform-wide
recap. The raw Prometheus Ops surface (`/prometheus/*`) is not gated by this
relation — it requires authentication only (AUTHZ-05 review item 8a; the
org-level `CAN_READ_METRICS` capability was removed outright, not folded into
`can_observe_platform`). When the Analytics surface grows admin-only
technical panels, gate those specific widgets on a new, narrower capability
— don't split platform-wide observation into two relations again.

> Retired: the standalone `/monitoring/kpis` frontend page and its backing
> `POST /knowledge-flow/v1/kpi/query` endpoint were removed; `can_observe_platform`
> no longer gates them.

### Conversation trace reader (2026-11-19)

`trace_reader` is a delegated platform role with the
`can_manage_conversation_traces` permission. The role includes
`platform_admin` and authorizes the Admin trace surface only. The role
does not grant membership or access through ordinary conversation or team
APIs. Runtime ingestion uses the registered runtime workload identity
independently of these platform role grants. Reading saved trace content
also requires an active conversation grant through the selected exchange.
The owner manages that grant with their own credential. Both platform
admins and trace readers are subject to the same checks.

### Compliance officer

`compliance_officer` grants `can_export_compliance`, which admits the
Administration > Compliance page and its inventory download. It includes
`platform_admin` through the OpenFGA union. The export requires the caller's
own credential and enforced ReBAC. The role leaves Analytics and team access
under their existing permissions. A platform administrator can grant and
revoke it from Platform roles.

### Deployment admin

Out of scope for day-to-day product UI.

**Design rule:** no product contract may rely on implicit global-admin
escalation for team-scoped writes. A `platform_admin` who is not an explicit
team relation holder is blocked for team-scoped writes. Every team-scoped
write must pass explicit team-scoped authorization.

### Hard cross-write rule

`team_admin` and `team_editor` grant **orthogonal capabilities**, not
hierarchical ones — holding one does not imply the other's authority.

- The `team_admin` role's authority covers governance only: zero authority
  over agents, prompts, and routing policy unless `team_editor` is also
  separately held.
- The `team_editor` role's authority covers agents, prompts, routing policy,
  and corpus content only: zero authority over platform guardrails unless
  `team_admin` is also separately held.
- A person may hold both (see "Team roles are cumulative" above) — but each
  role's authority still only reaches its own surface. Holding both is two
  separate grants, not a merged super-role.

There is no exception for team creation or first-admin assignment: that is the
bootstrap endpoint above, not a relation any role holds.

This rule must be enforced at the API layer. It is not sufficient to rely on
UI-level restrictions.

---

## Engine choice

Fred uses **OpenFGA** as the ReBAC engine (compatible with the Zanzibar model).

- Deployment guidance for OpenFGA: https://openfga.dev/docs/getting-started/setup-openfga/overview

### Listing what a user can read

`ListObjects` is not a complete inventory. The plain API stops at
`listObjectsMaxResults` (1,000 by default) and every variant stops at
`listObjectsDeadline` (3 s by default), both without any signal.

- `lookup_resources` logs `outcome=possibly_truncated` when a response reaches
  1,000 objects or nears the default deadline. Each subfolder is a folder, so a
  user reading more than 1,000 folders in total is still truncated. The
  streamed API is not used: the SDK swallows its connection errors.
- Documents and resources are never globally enumerated. Readable folders (or
  the request's scope) select SQL candidates; stored membership can be stale and
  is not an authorization grant. Ordinary-user results require object READ
  checks, bounded to ten concurrent discovered-candidate checks per request.
  Authorization failures fail the request. The existing evaluation-worker team-scoped exception remains.
- Label pages authorize all matching candidates before sorting, counting and
  slicing, then hydrate only the selected page. Vocabulary comes from checked
  documents. Tabular resolution checks only documents with tabular artifacts,
  once per workbook. Disabled corpus ReBAC does not remove attachment ownership.
- Metadata, labels, resources and unscoped or library-only tabular inventory use
  one folder ListObjects, plus one Check per candidate (only tabular candidates
  for tabular operations). Ordinary team/personal tabular scopes use four folder
  ListObjects (READ, OWNER, EDITOR, VIEWER); evaluation-worker team scopes use
  three role lookups and their existing document-check exception.
  Label pages repeat matching-candidate checks each time;
  vocabulary reads and checks the folder corpus. These bounds are per request,
  not a global capacity guarantee. Existing tabular diagnostics for R missing
  requested UIDs can additionally issue R concurrent Checks. No SQL connection
  is held during checks.

## Prerequisites

- [Deploy OpenFGA](https://openfga.dev/docs/getting-started/setup-openfga/overview) (localy, with Docker, on Kubernetes...) and provide an API token to the ReBAC engine (see `token_env_var` below).

Keycloak options (see [KEYCLOAK.md](./KEYCLOAK.md) for more details):

- The `knowledge-flow` and `agentic` client needs `realm-management: query-users, view-users` to list users from Keycloak (directory/identity lookups only — team membership and roles are never derived from Keycloak).

**No group-derived authorization.** AUTHZ-05 removed every Keycloak-groups
consumer: the periodic Keycloak→ReBAC group reconciliation task, the
per-request JWT `groups`-claim-derived `team_member` contextual relation
(`groups_list_to_relations`/`_user_contextual_relations`, RFC §18/24.1, review
item 8b), the `groups` field on `KeycloakUser`, and the `groups` KPI
dimension. `decode_jwt` no longer reads a `groups` claim at all — a JWT that
still carries one is accepted (no unknown-claim error) but the claim is
silently ignored end to end. No JWT `groups` claim, no Keycloak group
membership, and no `realm-management: query-groups`/`view-groups`/
`manage-users`-for-groups/`groups-scope` client scope are required or read.
Every team membership, at every scope, must be a persisted OpenFGA tuple.

## Organization concept (`organization:fred`)

Fred uses a singleton organization node in ReBAC:

- Object id: `organization:fred`
- Purpose: hold platform role context (the five platform roles, stored OpenFGA tuples only) without automatically turning these roles into team `team_admin`/`team_editor` rights.

How it works:

1. Platform roles are explicit stored tuples on `organization:fred`, granted via the root bootstrap endpoint (`POST /bootstrap/platform-admin`, one-time and secret-gated — AUTHZ-07) or the platform-role management endpoints (CONTROL-PLANE-PRODUCT-CONTRACT.md §43 and §51 — `platform_admin` is root-managed, every other role delegated to any admin) — never derived from the Keycloak token, and never declared as a `sub` in deployment config.
2. Team checks rely on persistent tuples linking teams to the organization:
   - `organization:fred#organization@team:<team_id>`
3. Team permissions still require explicit team relations (`team_admin`/`team_editor`/`team_analyst`/`team_member`) for the target team.

Important consequence:

- A `platform_admin` user can still be denied team operations when they are not an explicit team relation holder for that team.
- A team's first `team_admin` is set once, at team creation, by the bootstrap endpoint — not by post-install scripts guessing at ownership.

### Suspended accounts — `suspended`

Fred records the people it has removed through one relation on `organization:fred`:
`suspended: [user]`. Every other authenticated person, service identities checked
as people included, has an active account; nothing is stored for them.

**Writers.** Nothing is written at startup. `DELETE /users/{user_id}` is the only
Fred operation that suspends an account: it writes `suspended` before deleting the
identity-provider account and leaves the person's other relations in place (see
[`CONTROL-PLANE-PRODUCT-CONTRACT.md`](../design/CONTROL-PLANE-PRODUCT-CONTRACT.md#deleting-a-person-suspends-their-account-first-2026-09-23)).
Authenticated deployments with enforced ReBAC write the ban in either directory
mode, including Keycloak without delegation. With the local directory, deletion
requires enforced account status even with delegation off, retains the provider
account and returns 403 `account_suspension_disabled` when enforcement is disabled.
Generic writes and deletes of `suspended` are refused, and user tokens and
delegation grants never write it, so a caller cannot lift its own suspension.

**Enforcement.** Authenticated user/workload deployments with enabled OpenFGA turn the check
on in both directory modes, with no separate switch. Under delegation, a service whose relationship engine
would not enforce - no OpenFGA, or either OIDC half disabled - does not start.
When account status is enforced, the shared user dependency
checks once per authenticated request, where the subject is set and before the
route runs, that the subject is not `suspended`: a signed-in person, a person
named by a grant or a service identity, with no exemption. A pure-workload tool mount only
authenticates; the route serving a tool call makes that call's check. Human
and delegated mounts check account status and admission before listing tools.
Checks, batch checks and lookups do not repeat it and keep their caller's
consistency. A delegated run also checks the person's account status before
every tool call, in every team.
A store that cannot answer, or a service with no engine installed for the check,
refuses the request with 503 `account_status_unavailable`. A ban applies from the
person's next request; a request that has passed its check completes, and
background work it admitted finishes.

**Identity provider.** Account status never follows identity-provider account state.
Disabling or deleting an account there ends interactive access when the token
expires; delegated agents continue until the person is deleted in Fred.

**Activation and rollback.** Account status needs OpenFGA 1.10 or later: a retried
delete rewrites the ban, relying on the server ignoring duplicate writes. Publish
and select a model carrying `suspended` on every participating reader and writer
before deploying authenticated admission readers. Every enforcing service
validates the selected model at startup, refuses an incompatible one and installs
its engine for the request check; services start in any order. Enforcement remains active with delegation off in either directory mode.
Changing directories or disabling delegation does not make an older model
compatible; retain the suspended-account model when rolling back filtering.

## Configuration

Here is the minimal configuration to enable ReBAC (Agentic/Knowledge Flow):

```yaml
security:
  # ...
  rebac:
    type: openfga
    api_url: "http://localhost:9080"
```

And set `OPENFGA_API_TOKEN` in the environment.

By default the backend will create the store (if missing) and push the Fred authorization model at startup. You can turn that off (with `create_store_if_needed` and `sync_schema_on_init`) if you manage OpenFGA yourself. In that case, we recommend you to pass a a static authorization model id with `authorization_model_id`.

A first-party application backend has a stricter configuration than the
general default:

```yaml
security:
  profile: c3
  user:
    enabled: true
    client_id: "my-application" # exact audience of incoming user JWTs
    # realm_url: ...
  m2m:
    enabled: true
    client_id: "my-application-service" # outbound service identity
    # realm_url: ...
    # secret_env_var: ...
  rebac:
    enabled: true
    type: openfga
    api_url: "http://openfga:8080"
    store_name: "fred"
    create_store_if_needed: false
    sync_schema_on_init: false
    authorization_model_id: null # or a deployment-pinned existing model
    token_env_var: "MY_APPLICATION_OPENFGA_API_TOKEN"
    timeout_millisec: 5000
```

These are three separate identities. `security.user.client_id` is the local
resource-server audience: under `c3`, a caller token issued for another backend
is rejected. With `security.delegation.accept_delegated_calls`, a workload token
addressed to `security.delegation.audience` is also accepted when it carries the
delegation caller role. `security.m2m` is this backend's Keycloak identity for outbound
service calls; it neither validates the incoming bearer nor authenticates to
OpenFGA. `security.rebac.token_env_var` names the backend's OpenFGA secret.
Devops provisions a different secret for every admitted backend so one can be
revoked without rotating every first-party service. No secret value belongs in
YAML or application registration.

Admission is an explicit operator sequence: generate a new key value, add it to
OpenFGA's accepted pre-shared-key list, mount only that value into the admitted
backend under its configured `token_env_var`, and remove that key from the
accepted list when withdrawing the backend. A distinct environment-variable
name alone does not prove that the underlying values differ. OpenFGA pre-shared
keys are equivalent, unscoped API credentials; using one value per backend
lets operators rotate or revoke one backend without changing every other
backend. It does not provide per-key authorization or reduce what a stolen
accepted key can access inside OpenFGA. The concrete deployment wiring belongs
with the first backend admitted to this tier.

The first-party factory fails startup unless `c3`, user authentication, M2M
authentication, and OpenFGA are enabled, both store/schema ownership flags are
`false`, a KPI writer is supplied, and `timeout_millisec` is between 1 and
30,000. This prevents the SDK from silently falling back to the permissive
no-op engine, prevents an application from creating a misspelled store or
publishing Fred's authorization model, and bounds dependency stalls. It also
initializes fred-core's process-local JWT verifier from `security.user`, so the
C3 issuer and audience checks guard the user dependency that supplies `user`.
The async factory resolves the configured store before startup completes;
invalid credentials, an absent store, or an unavailable OpenFGA endpoint do
not wait for the first request. The factory installs the account-status engine in either directory mode,
including without delegation, and initializes a reader on the shared platform
PostgreSQL authority. Missing or incompatible admission state fails startup;
unavailable request authority returns 503. Account-status failures return
503 `account_status_unavailable`. Build the facade once with the process-level
writer, reuse it across requests, and close it during shutdown:

```python
from fred_core.security.rebac.rebac_sdk import rebac_sdk_factory

# Application startup: initialize once and retain on process state.
sdk = await rebac_sdk_factory(configuration.security, kpi_writer=kpi_writer, platform_engine=platform_engine)

# Request handling: reuse the retained facade.
await sdk.check_application_access(user, team_id=team_id, app_id=app_id)

# Application shutdown.
await sdk.close()
```

An async context manager is equivalent. Do not build an SDK or OpenFGA client
per request; that discards connection pooling and lifecycle ownership. The KPI
writer records the existing OpenFGA call count, failure, and latency metrics.

### Full commented configuration

```yaml
security:
  # ...
  rebac:
    enabled: true # Set false to bypass ReBAC (warning: all private resources will become public)
    type: openfga
    api_url: "http://localhost:9080" # OpenFGA HTTP endpoint
    store_name: "fred" # OpenFGA store name. Reuse the same store across services
    create_store_if_needed: true # Automates store bootstrap (disable if pre-provisioned)
    sync_schema_on_init: true # Pushes the default Fred authorization model
    authorization_model_id: null # Authorization model id to use in case `sync_schema_on_init: false`
    token_env_var: "OPENFGA_API_TOKEN" # Env var holding the bearer token
    timeout_millisec: 2000 # Optional request timeout
    headers:
      # Optional static headers sent to OpenFGA
      X-Custom-Header: "value"
```

> **No config-seeded platform roles.** `platform_admin_subjects`/`platform_observer_subjects`
> (a Keycloak `sub` list granted platform roles at OpenFGA-engine startup) existed under
> AUTHZ-05 §24.3 and was removed by AUTHZ-07 (RFC Part 8 §40-41): it was a second,
> parallel authority alongside root bootstrap + declarative import, and an opaque
> per-realm UUID in versioned/secret config is fragile across realm re-imports. The first
> `platform_admin` is granted exclusively by `POST /control-plane/v1/bootstrap/platform-admin`
> (self-promotion only, see §3.1.2 of `CONTROL-PLANE-PRODUCT-CONTRACT.md`); every other
> platform or team role is granted exclusively by the declarative platform import
> (`CONTROL-PLANE-PRODUCT-CONTRACT.md §27`). No field in `security.rebac` configures a
> platform role anymore.
