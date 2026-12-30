# Reference: control-plane runtime

This is the component-level reference behind the domain chapters. Its sequences
and choices apply to manager; they are not a topology or execution contract for
all Fred components. Start with [User journeys](02.1-user-journeys.md) and
[Security](03-security.md).

## Dependencies

```mermaid
flowchart LR
    client["Client<br/>browser application"]
    platform_admin["Platform admin<br/>CLI or HTTP ZIP import"]
    caller["Service acting for a user<br/>with the user's token"]
    manager["control-plane<br/>CLI and REST /control-plane/v1"]
    keycloak["Keycloak<br/>realm app"]
    postgres[("Postgres<br/>database fred")]
    objects[("S3<br/>original document namespace")]
    temporal["Temporal<br/>lifecycle and KF ingestion queues"]
    worker["Background tasks inside control-plane serve"]
    kf["Existing Knowledge Flow workers"]
    derived[("Isolated derived objects and vectors")]

    platform_admin -- "ZIP + platform-admin bearer" --> manager
    client -- "bearer token" --> manager
    caller -- "authorize document,<br/>authorize scope" --> manager
    client -- "login" --> keycloak
    manager -- "signing keys,<br/>service-account directory lookup/create" --> keycloak
    manager -- "consent, spaces, folders, documents" --> postgres
    manager -- "immutable originals, bounded inventory" --> objects
    manager --> worker
    worker --> temporal
    worker --> postgres
    temporal --> kf
    kf -- "authenticated persistence callbacks" --> manager
    kf --> derived
    manager -- "verify and publish manifest" --> derived
```

| Partner | What control-plane uses | Contract |
| --- | --- | --- |
| Keycloak | Access tokens, signing keys (JWKS), user lookup/creation with its own service account | [security](03-security.md), Authentication |
| Postgres | Its tables in the `fred` database | [model and contracts](A2-manager-contracts.md), Schema |
| S3 | Conditional Put, verified Get, Delete and paginated List | [original storage](#original-storage) |
| Temporal | Manager-owned lifecycle and delivery of existing KF ProcessPush | [lifecycle](#space-deletion-lifecycle) |
| Clients | Public configuration and health; authenticated onboarding and business routes | [HTTP surface](A2-manager-contracts.md#control-plane-http-surface) and [authentication](A6-security.md#authentication) |
| Services acting for a user | `/authorize/document`, `/authorize/scope` | [runtime reference](A1-manager-runtime.md), Search scope |


## control-plane

A library crate (`src/lib.rs`) with a thin binary (`src/main.rs`): integration tests
drive the library against real Postgres.

Bearer verification and read-only platform-role evaluation are implemented in
[`libs/fred-rust-sdk`](../../libs/fred-rust-sdk/README.md), a local dependency in
the root Cargo workspace. Control Plane re-exports the shared authentication and
role types; it retains schema initialization, grant mutations and scoped business
authorization. The extraction does not change its HTTP security contract.

```mermaid
flowchart TB
    main["main.rs<br/>serve, initialize-schema<br/>import-provisioning"]
    config["config.rs<br/>configuration.yaml + secrets"]
    logging["logging.rs<br/>request ids, role audit"]
    api["api.rs<br/>routes, handlers"]
    auth["SDK authentication<br/>bearer verification"]
    error["error.rs<br/>error contract"]
    spaces["spaces.rs<br/>space and role mutations"]
    provisioning["provisioning.rs<br/>preflight and reconciliation"]
    blueprint["blueprint.rs<br/>bounded ZIP and declarations"]
    platform["platform.rs<br/>platform-role administration"]
    roles["roles.rs<br/>roles and capabilities"]
    directory["keycloak.rs<br/>service-account directory"]
    onboarding["onboarding.rs<br/>personal consent and admission"]
    bootstrap["bootstrap.rs<br/>root platform admin"]
    domain["domain.rs<br/>types, placement rules"]
    db["db.rs<br/>SQL"]
    documents["documents<br/>originals, receipts, cleanup"]
    authorization["authorization.rs<br/>Typed SQL permissions"]

    main --> config & logging & api & provisioning & blueprint
    api --> provisioning & blueprint
    provisioning --> blueprint
    provisioning --> auth & platform & directory & db & authorization & spaces
    api --> auth & error & spaces & bootstrap & db & authorization & logging
    api --> documents
    documents --> spaces & db & authorization
    spaces --> domain & db & authorization
    api --> platform & roles & directory & onboarding
    onboarding --> auth & db
    platform --> bootstrap & directory & authorization
    authorization --> roles
    bootstrap --> authorization
    db --> domain
    authorization --> domain
```

| Module | Owns | Rule it enforces |
| --- | --- | --- |
| `api` | HTTP surface, context validation and Control Plane permission checks | handlers stay thin; mutations live in `spaces` and `platform` |
| `auth` | `CurrentUser` extractor, JWKS cache | [security](03-security.md) |
| `spaces` | immutable SQL placement, space/role mutations, memberships, search scope, folder creation and local write authorization | platform/organization locks and SQL transactions (I4, I5, I23) |
| `onboarding` | versioned consent, admitted/own-human extractors | acceptance is independent of roles and memberships (I19) |
| `bootstrap` | the one-time root grant | two steps under the bootstrap lock (I9) |
| `domain` | `Space`, `Folder`, `Document`, roles, parent rules | pure functions, unit-tested (I1, I7) |
| `db` | content and space SQL | placement columns written by inserts only (I2) |
| `processing` | durable acceptance, dispatch, stage fences, manifests, previews and cleanup | current actor authority and isolated publication (I26) |
| `documents` | bounded transfers, upload journal, quotas, reads and autonomous object cleanup | verified publication and preserved originals (I25) |
| `authorization` | Direct grants and typed permissions | PostgreSQL is the sole role store; callers use Control Plane decisions |
| `logging` | output format, request span, completion event | [logging](A3-manager-operations.md#logging) (I11, I13) |
| `error` | status codes, `{"code": ..., "detail": ...}` bodies | [errors](A3-manager-operations.md#errors) |

`roles` defines typed platform roles and scoped capabilities. `platform` serializes
role mutations with bootstrap. `keycloak` owns one shared HTTP client and a synchronized
service-token cache. `api::routes` serves every HTTP route with the shared `AppState`,
without prefix or outer layers; `api::router` adds the base URL, CORS and request
logging. The HTTP API has no Temporal client.

The same `utoipa-axum` registrations build the runtime routers and OpenAPI paths.
`utoipa::ToSchema` derives request/response schemas from the Rust DTOs. The binary's
`generate-openapi` command runs before configuration and logging initialization;
it emits the canonical `/control-plane/v1` contract without constructing service state.
The frontend generates `controlPlaneOpenApi.ts` through its standard RTK codegen
tool and registers the slice in the shared Redux store. A handwritten enhancement
encodes provisioning and original-upload binary arguments as FormData; paths, methods and
response types remain generated.
The bootstrap, personal-space and import
endpoints disable automatic retry on 401 because expiry can follow committed
effects; the shared base query still refreshes before each explicit attempt.

`blueprint::Bundle` validates the bounded ZIP and normalizes declarations without exposing credentials
through Debug or serialization. HTTP and CLI parse on a blocking worker without
filesystem extraction. `Importer` performs read-only preflight, per-identity
mutations, then additive space/role reconciliation. The binary connects without SQL
schema migration, and does not initialize Temporal for import.

## Frontend provisioning

`ProvisioningPage` consumes the generated import mutation through its FormData
adapter. `useManagerPlatformAdmin` shares the manager `/me` RTK query between
the existing navigation and page guard. It does not infer manager authority from
control-plane roles. The page uses the shared `PageHeader`, `FileDropzone` and
`Button` components and the mutation's pending, error and completed-report state.
`App`, the existing router, `MainLayout` and `Sidebar` compose this journey.
`OnboardingGuard` reads manager onboarding and gates bootstrap, then CGU, then admitted routes;
the same layout keeps the account menu available before admission without protected
queries. `SpaceSwitcher` reuses the shared `Select` and `/me/spaces` query;
its first entry opens `/home`, followed by `selectable` spaces with explicit first
personal-space opening. `/home` and `/home/activity` select Home in the header.
`MarketplaceTeams` reuses `SpaceCreationDialog` for authorized team creation.
`SpaceLanding` handles only `/`, the default login return; it refreshes
memberships and workspace eligibility before resuming the most recently visited eligible
space in the working organization. Denied candidates are skipped; a service
error offers retry. With no eligible history, it opens `/home`. Explicit `/home`
navigation renders `HomePage` and its existing classic or advanced summary blocks,
without resumption. `Sidebar` owns the shared bottom Home/Marketplace links,
so local panels cannot change their position.
Both Home layouts keep the shared header search and Ctrl/Cmd+K shortcut. Classic
Home retains recent agents, process-project progress and activity/eco
summaries; advanced Home retains the configured question agent, featured agents,
detailed recent agents and responsible-AI section. An empty recent-agent
collection hides its classic block; layout selection still comes from administration.
Per-identity browser history grants no access. Without a tab's explicit organization
selection, a current membership's latest visit selects the initial organization.
The profile keeps explicit organization selection. Every `/team/<UUID>` space,
including an organization, uses `TeamContentNavbar` and `useSpaceContentItems`:
five primary resource entries, optional knowledge-base/application links and
contextual project navigation. The optional links use the existing space queries
and current results, refreshed across sessions; the knowledge-base endpoint
requires Manage. Settings reuse `TeamKnowledgeBasesPage` for the first creation,
so an empty list never removes the management entry. Personal activity opens from
the profile at `/home/activity`; configured discovery and trends open from the
marketplace navigation. Direct destinations bypass resumption. The selector stays
at the top of navigation, including global views; only Home selects a global
destination there, while other global views show no active space.
There is no synthetic Python team or permission mapping. The router and
administration menu expose the retained Weaver surfaces; the unsupported Swift
announcements, platform analytics, global teams, platform-access administration
and charter screens are removed. Theme presentation uses startup configuration.

## Frontend team membership management

Every role holder is a member, so `TeamLandingPage` resolves Read only: a team
opens on its projects, a project with a process on its progress, and other spaces
on their agents. `TeamSettingsPage` serves the
roster at `/team/:teamId/settings/members`, also for an organization's owners and
admins. `TeamContentNavbar` uses the same Weaver decisions for the settings entry and
content navigation. The page reuses `PageHeader`, `DataTable`, `RoleChips` and
`Button`, with generated membership queries, grant/revoke mutations and person removal.
It no longer depends on Swift bootstrap, charter or team-permission projections.
The [membership contract and validation boundary](A8-organizations.md#owner-only-team-management)
cover cumulative roles, directory scope, query invalidation and retained server
constraints. This does not port the retired settings subsections.

## Frontend organization administration

`ManagerArea`, after bootstrap and consent, resolves current `/me` authority.
Platform-only admins enter `/admin/organizations`; admins with memberships retain
their authorized business routes. The platform navigation groups organizations,
provisioning, monitoring, interface settings and platform roles; self-tests retain
their own access check. Organization administration and conversation traces keep
their separate authority. The boundary permits standalone profile/legal/release
routes. Ordinary users retain the business subtree. Normal background authority
refresh preserves mounted forms; a failed request remains blocked during retry,
until a successful response replaces it. Focus revalidates authority.

`OrganizationsPage` reuses `AdminTeamsPage` layout styles and the shared table,
header, input and button components. Its generated registry query distinguishes
loading, empty and failed responses without displaying stale rows. Cursor history
provides Previous/Next without a fabricated total. Creation accepts a name and exact
existing owner/admin usernames, prevents concurrent submissions, reports errors
without replay, ignores completion after unmount and refreshes the first page on success.

The `notices` feature reuses one management component in the organization and platform
administration areas. It uses the generated Control Plane client, session-bound cache
keys and the existing permission probes. Active banners load after admission, refresh
on focus and disappear at their known end through a bounded local timer. A continuously
focused tab does not receive new publications immediately. A dismissal is hidden only
after a successful server write. See [authority and persistence](A2-manager-contracts.md#announcement-implementation);
this wiring does not claim deployed reception.

## Frontend account pages

The admitted sidebar enables Profile in the existing `UserProfile` menu. The
router mounts `UserSettingsPage`, accepted `GcuPageContent`, `GdprPage` and
`ReleaseNotesPage` under `GcuGuard` and `BootstrapGuard`. These are the shared
pages and controls, outside the sidebar and with no second manager renderer. The profile reads identity
from the browser session and effective platform roles from the generated `/me`
query shared with navigation, and its organization from `/me/spaces`. It hides cached roles during refresh, on error or
when the response belongs to another authenticated subject. With authentication
disabled, it matches manager's fixed mock subject `admin`.

Display preferences use the application context and i18n after startup loads
`GET /users/me/preferences` through the generated Rust client.
`user_preferences.rs` serves GET/PATCH with `OwnUser` before consent, deriving
the subject from verified identity and refusing service accounts and asserted
query subjects. Reads are side-effect free; PATCH requires completed platform initialization. Table `users_preferences` stores one row per subject;
the optional UUID identity snapshot cannot own it. An atomic SQL upsert changes
only supplied columns; explicit null restores defaults. Theme IDs stay opaque
and syntax-validated. Missing rows/read failures use defaults; old personal
browser values never initialize or populate the database. Pane widths and trace
expansion remain browser-local. The focused integration cases live in
`tests/support/user_preferences.rs`.
Legal content and static release notes use their existing markdown loaders.
The consultation route mounts the accepted content without the acceptance
mutation wrapper. After admission, the profile reads the current avatar through
the generated Rust client, with initials as fallback. It mounts no Swift bootstrap
or patch-history subscription.

## Frontend resource browsing

The existing Resources components consume bounded manager directory pages and
current write decisions through the generated client. Their presentation remains
shared with the separate knowledge-base consumer, whose service contract is
unchanged. Manager folder identities never cross into knowledge-flow tag requests.
The actor-scoped import controller retains active files across navigation and
resolves durable receipts before retry. Account changes clear held files and
partition generated-client caches; same-account token refresh preserves identity.
The individual download helper handles the binary response with one bounded Blob.
The [content chapter](05-documents.md) defines this boundary and lifecycle.

## Content access

Control Plane checks that the caller holds a direct role in the target's organization,
then evaluates the typed permission against direct SQL grants. Unknown or foreign targets return 404, retired targets 409, and missing
rights 403. Folder, original-content and document-metadata routes share this rule.

## Search scope

`POST /authorize/scope` accepts a personal bearer or a trusted workload bearer with
verified `person`, `run`, `agent` assertions. It returns `{space_id, space_ids}`.
The anchor must be accessible. Each included ancestor must independently be readable;
children and siblings are excluded, and a personal space has no ancestors.
`levels` only narrows the corpus. The explicit anchor remains available for separate
conversation/attachment checks even when the corpus is empty.
The same readable path defines a managed turn's admitted corpus (I30), anchored
on the conversation's space independently of the agent's owning space. Explicit
document selections only narrow it. The pod relays this corpus to Knowledge Flow, which
checks actual publication, lifecycle, generation and attachment provenance
without refreshing admission rights; see
[document access within a turn](A6-security.md#document-search-within-a-turn).

## Agent delegation

The [assistant configuration journey](02.3-agent-administration.md#let-an-assistant-consult-another-agent)
introduces the beta's use and boundaries. The capability's
[`AgentDelegationConfig`](../../libs/capabilities/fred-capability-agent-delegation/fred_capability_agent_delegation/capability.py)
owns the scope (`all`, the default: every agent usable in the conversation's
space, the caller excluded; or `selected`) and, for `selected`, the editor's
picks and their invocation modes. The runtime reads the profiles once per turn
from Control Plane's `profiles` route with the conversation's space, where an
empty id list means every callable agent;
[`_run_delegated_callee`](../../libs/fred-runtime/fred_runtime/app/agent_app.py)
reuses the pod's admission and execution path. The
[`agent_delegation`](../../libs/fred-runtime/fred_runtime/app/agent_delegation.py)
adapter owns brief delivery and bounded progressive result reduction. The
[`TurnPublication`](../../libs/fred-runtime/fred_runtime/app/turn_execution.py)
cycle collects history once and releases the conversation lease before exposing
its committed terminal event; SSE only frames those events, while delegation
consumes them directly. A callee timeout or caller cancellation closes the same
cycle, preserving history, lease cleanup and separate captures. The
[`create_child_session`](../../apps/control-plane/src/sessions/children.rs)
enforces conversation ownership and depth. A repeated call ID reserves the same
child but executes a new turn: reservation idempotency is not exactly-once tool
execution. Usage delivery remains best-effort; neither a durable usage outbox nor
recovery of unknown filesystem writes is provided by this execution boundary.

A fork retains bounded read-only delegation snapshots in its own history through
[`plan_delegations`](../../libs/fred-runtime/fred_runtime/runtime_support/conversation_fork_delegations.py)
and [`ToolResultPart.delegation_snapshot`](../../libs/fred-core/fred_core/history/history_schema.py).
Their referenced files use the existing target-owned copy receipts. Copying a
copy or replaying confirmation does not require the original child sessions;
missing or partial details remain explicit. These archives create no executable
session, activity or usage record and are purged with their owning fork.

The SDK's [`AgentInvokerPort`](../../libs/fred-sdk/fred_sdk/contracts/runtime.py)
is a separate author-composition API addressed by code definition reference.
[`LocalRegistryAgentInvoker`](../../libs/fred-runtime/fred_runtime/app/agent_invocation.py)
retains the current authority and permits only its already admitted definition
and instance; it can receive explicit `prior_turns`. Managed delegation instead
addresses another instance UUID, re-admits it and passes only the brief. The SDK
port and remote adapter remain extension contracts, not an inter-runtime Weaver
transport.

A selected `@` mention carries the agent instance UUID. The model receives the
validated UUID alongside the current name in the explicit-consultation instruction,
so equal names across spaces do not collapse into one target. The
[`Mention`](../../libs/fred-core/fred_core/history/history_schema.py) history entry
keeps optional occurrence snapshots (name and UTF-16 draft offset), grouped by
identity; the 20-mention limit counts identities, not repeated occurrences.
[`agentMentions`](../../apps/frontend/src/rework/utils/agentMentions.ts) displays
these saved labels after rename or deletion. Recall reuses an ID only while it is
currently callable; a matching name never substitutes another agent. Older
messages without snapshots retain the current-name fallback; renamed mentions
cannot reliably be reconstructed. These presentation snapshots grant no permission.

An agent always runs in its conversation's space. That agent belongs to the space
or is an enabled agent of a readable ancestor (a project's team), never of a child
or sibling space: Control Plane resolves it from `Space.path`, like the search
scope, and checks Read on both spaces at each admission (an agent whose space
the person cannot read answers 404, like an unknown one); the session trigger
also bounds `agent_space_id` to the conversation's space, parent or organization. A person opens such a
conversation directly, or an agent opens it as a delegated call. The session
records the agent's owner as `agent_space_id`; the binding names it only when it
differs, for the agent's own resources such as its memory and documents.
Everything else is
the running space's: business context chain, attachments, skills,
capability policy, models, files, history, KPI dimensions and token consumption.
A project pays for the team agents it runs, and a team's consumption already
includes its projects'. Its Wiki capability works in the running space's Wiki by
default; each Wiki tool also takes `wiki="agent"` to read the agent's own space's
Wiki or, when the user explicitly asks, to propose a change there. Each call names
its Wiki, so concurrent calls and a turn resumed after the person's decision never
inherit another call's choice. Published reads also reach the conversation's
admitted ancestors. Proposals retain the conversation/agent boundary enforced by
Control Plane and the `wiki_revision` trigger; inherited reads do not extend it.

The corpus is the running space and readable ancestors (I30). A team agent
configured with its own folders or documents keeps that choice for its team only:
the runtime exempts other admitted spaces from that selection and binds it to
every document port; the document tools
add only the turn's own pick. Without space documents the agent reaches no corpus,
wherever it runs.

A delegated call (#3799) opens one child of the caller's conversation, in the
caller's space, where the callee runs. A child never delegates again. The
callee's turns, marked `delegated` in `agent.turn_completed`, count as its
activity, not as a conversation.

Children are hidden from conversation lists and retired with their parent.
Control Plane allows at most three delegated calls per user message (parent
exchange); identical retries of an opened call do not count again.

## Memberships

`GET /me/spaces` lists active spaces where the caller holds a direct role, with
`path`, managing `organization_id`, directly held `roles` and `selectable`, ordered by path.
It spans all the caller's organizations and preserves personal-space eligibility checks.
No child traversal grants membership. Display roles do not replace the permission
check for each operation (I20).

`SelectWorkspace` uses the ordinary Read decision outside organizations. In an
organization it requires a direct Editor, Analyst, Owner or organization Admin.
Session creation and new turn admissions enforce it; source-resource reads retain
Read. Frontend navigation consumes `selectable` without copying the role matrix.


## Role and space mutations

[`spaces.rs`](../../apps/control-plane/src/spaces.rs) and
[`platform.rs`](../../apps/control-plane/src/platform.rs) acquire SQL advisory locks
before evaluating authority and changing direct grants. The authorization check and
mutation use the same transaction. Platform locks precede organization locks where
both are needed. The hierarchy and initial grants commit together on creation.
Last-admin/owner and direct-parent-membership constraints are checked under these locks.
Personal-space reuse restores no grants.

## Platform admin bootstrap

The [independent platform initialization contract](A6-security.md#independent-platform-initialization)
owns the sequence and source map. `api.rs` verifies the caller's human bearer and
installation secret; `bootstrap.rs` atomically grants the platform role and records
completion under the platform lock. CGU gate subsequent protected operations.
Later attempts return 409; changing the deployment secret does not reopen bootstrap.

## Document metadata and folder mutations

The API reads published metadata, answers authorization probes and creates originals
through the folder upload route below. Metadata and binary reads check the owning
space's current authority. Document IDs are not Knowledge Flow identifiers.

Resources reads one mixed `/spaces/{id}/entries` directory. Upload conflict recovery
uses that same paginated endpoint and matches folder names exactly. Folder mutations,
uploads and processing starts invalidate its client cache; window focus refreshes it.
Only pages with pending/running processing refresh on a three-second cadence while
visible. The server bounds literal substring search to 255 characters and uses
separate root/child predicates for both count and page within one SQL snapshot.

Folder rename/delete locate the immutable owning space, acquire its organization
lock and authorize, then reread the folder through the held transaction (I22).
A deletion that commits while a caller waits causes 404 without a fabricated success.
The lock remains held through SQL commit; the authority remains transaction-local.

## Original storage

`documents::Storage` shares one configured S3 client and bounded transfer permits.
The SQL `document_upload` journal records attempts; `document` contains published
originals only. `document_storage` records one namespace binding and
`document_storage_inventory` its inventory cursor and maintenance lease,
independently of individual request retention.

Authority is evaluated from SQL grants at each admission/publication boundary,
using the transaction holding the relevant organization lock.

Publication failure leaves cleanup work in SQL. API reconciliation claims a bounded
batch, expires abandoned reservations under their organization locks and deletes
failed objects outside locks. A persisted prefix scan filters input keys, rechecks
SQL and requires the matching `fred-installation` metadata before deleting
unreferenced originals, including late writes after a previous cleanup. Outputs
and foreign objects are preserved; an inaccessible original defers its own cleanup.
Competing
replicas share the lease; a contended organization is deferred without starving
other candidates. The loop neither publishes documents nor calls processing services.

## Platform administration and self checks

`GET /me` returns the person's platform-role grants; platform admin does not imply
the other platform roles. `GET /users/platform-roles` lists direct grants for platform admins.
`PUT` and `DELETE /users/{user}/platform-roles/{role}` acquire the bootstrap/platform
lock and recheck the caller's platform-admin permission. Any platform admin grants or
revokes platform admins; revoking the last one is refused with 409. Granting requires
a Keycloak subject that exists in the configured directory; revoking a stale direct
grant does not require the identity to still exist (I15).

Platform roles use canonical names `platform_admin`, `platform_observer`,
`feature_manager` and `prompt_editor`; no other name is accepted.
Deleting an absent direct grant returns 404.

An organization's `organization_admin` is granted and revoked by platform admins,
under the platform and organization locks. Organization owners can be appointed
by that organization's owner or admin; team/project roles are managed by their
direct owner. See the canonical
[attribution rules](A11-roles.md#attribution-accumulation-and-removal) for initial
grants, last-holder safeguards and personal-space exceptions. Before granting,
Control Plane verifies the subject through its configured user directory;
revocation does not depend on the directory.

`POST /authorize/platform` accepts `{ "permission": "list_all_teams" }`;
`POST /authorize/space` accepts `{ "space_id": "<uuid>", "permission": "run_evaluations" }`.
Both return `{ "allowed": true|false }` for the verified person, including trusted delegation. The typed
capabilities are defined in `roles.rs` and the model in [model and contracts](A2-manager-contracts.md). Space probes return false for missing, foreign or retired spaces.

`GET /admin/teams` requires `can_list_all_teams` and returns at most 100 non-personal
team metadata records ordered by UUID, with placement from the same SQL query.
`?after=<uuid>` continues after the last id; it confers no content access.

`GET /admin/organizations` requires platform administration and selects active organization
rows with a UUID keyset and 101-row SQL lookahead. It returns at most 100 `items` and
an optional `next_cursor`, without directory enumeration.
`POST /admin/organizations` requires the same authority and personal admission. It
resolves exact existing owner/admin usernames in the configured matching Keycloak
realm before locking SQL. Under the platform lock it checks name availability,
rechecks caller authority and commits the space with its initial owner and
administrators. The required `admin_username` may be accompanied by
`additional_admin_usernames`. Duplicate subjects receive the role once.
`GET /admin/organizations/{id}` and `PATCH /admin/organizations/{id}` require the same
authority and answer the organization with its direct owners and admins as user
summaries. The registry does not read rosters. The form sends only explicit
administrator additions (`add_admin_usernames`) and removals (`remove_admin_ids`).
Stored IDs allow removal even if a directory entry has disappeared. Under the
organization lock, the server rechecks authority, reads the current roster and
applies these changes while retaining at least one administrator. Unrelated grants
and membership survive. A legacy `admin_username` replacement cannot be combined
with these changes and is rejected if the organization already has multiple admins.
An explicit `owner_username` still replaces the owner roster.

A rename, grants and revocations commit in one transaction. If the directory is
unavailable after commit, the response uses ID-only summaries. A missing or
non-organization ID returns 404. Platform authority grants no space-content
access. The distinction between the agreed technical remit and
current governance powers is recorded in
[the role comparison](A11-roles.md#responsibility-boundaries-and-current-enforcement).

Team creation requires a direct owner role on the parent organization, project
creation a direct owner role on the parent team. The nominated owner must hold a direct content
role on the parent, and no sibling may have the same name. The caller receives no
implicit role.


## Authenticated provisioning import

The importer validates the blueprint and directory identities before reconciliation.
Every write boundary checks current platform authority. Keycloak operations remain
external effects authorized at dispatch; each SQL reconciliation transaction commits
placement and roles together. Replay preserves committed identities, space IDs and
undeclared roles. No permission service or second role store participates.

## Design rationale

One SQL source owns placement, direct grants and template policy. A typed Rust
matrix evaluates the fixed organization/team/project hierarchy without a generic
graph interpreter. Personal spaces remain isolated. Python consumes authority
through Control Plane and retains identity, turn-lifetime and local data checks.
SQL advisory locks serialize decisions with role revocation and retirement.

## Folder mutations from Resources

Creation, rename and deletion use the same organization write boundary. Placement
lookup precedes the transaction; the organization lock, current context and
transaction-local Write permission check precede the mutation. `authorized_write` uses
`pg_try_advisory_xact_lock` in a fresh transaction per attempt. A busy attempt rolls
back before a 50 ms sleep without a connection; a five-second deadline bounds
acquisition, including connection checkout after placement lookup. Expiry returns
503 with `dependency_unavailable`, as SQL lock timeouts do. The successful
transaction retains its lock through commit. The same acquisition boundary applies
to upload reservation/publication, processing admission and final indexing
publication. Role and lifecycle lock acquisition remains blocking. Existing folders
are reread under that lock. Recursive deletion is one atomic operation and fails if a document
or pending upload references any included folder. No per-folder authorization or Temporal dispatch
occurs. The original dialogs prevent duplicate submission and discard completion
after navigation; pending deletions of the same UUID share one request.

## Space deletion lifecycle

`lifecycle::policy` validates configuration and resolves retention without effects.
`lifecycle::store` accepts authenticated requests and owns durable receipts.
`lifecycle::cleanup` executes one bounded SQL cleanup batch; `lifecycle::worker`
registers the deterministic `SpaceDeletionSweep` workflow and its activities.
Lifecycle tasks share the initialized application state of `control-plane serve`;
they do not apply SQL migrations.

Authority is evaluated from SQL grants at each admission/publication boundary,
using the transaction holding the relevant organization lock.

Acceptance reads the SQL hierarchy under platform then organization locks.
Cleanup removes rows in separate bounded transactions; role grants follow the
space foreign key.
Each candidate receives at most one batch per activity attempt, with three attempts
and 60-second start-to-close / 240-second schedule-to-close limits. A separate
activity records exhausted attempts; failure does not abort other candidates.
Each activity also observes cancellation and has a 50-second local deadline.
Worker PostgreSQL statements are bounded at 45 seconds and lock waits at 5 seconds;
cleanup sets those limits before taking its transaction locks. SIGTERM/SIGINT starts
a two-second graceful period, then cancels remaining activity futures. Server-side
SQL limits bound outstanding statements even when their Rust future is dropped.
Candidate selection advances its visit time so a failing candidate cannot monopolize
a limited sweep.

Python object erasure closes the conversation's durable write fence, then removes
all namespaces before the root SQL cascade. MinIO/GCS adapters in erasure mode
attest only known settled failures; their operation token can be acknowledged,
while the content manifest still requires purge. Transport, multipart/resumable
uncertainty and lost outcomes after a crash remain blocked without automatic
reconciliation. Neither lease expiry nor a later read proves a remote write has
stopped; known successes retry their SQL acknowledgement. Local filesystem storage
cannot provide this cross-replica guarantee and is refused in erasure mode.

Space identifiers and durable receipts survive failed cleanup transactions.
Role rows are removed with their owning SQL space; hierarchy foreign keys retain
parents until their children are gone. Workflow history carries operation IDs,
not credentials or canonical grants.

## Document processing

`processing::Processing` shares manager SQL and original storage, with its own
strict workload authenticator and derived S3 client. `document_processing` is both
the attempt journal and delivery outbox; it has a different lifetime from upload
receipts and retains generations, policy, result counts and dispatch leases.
`document_storage` binds the derived namespace to the installation.

```mermaid
sequenceDiagram
    participant UI as Resources
    participant M as Manager API
    participant DB as Manager SQL
    participant D as Manager dispatcher
    participant T as Temporal
    participant K as Existing KF workers
    participant S as Derived stores
    UI->>M: Upload with profile, or process stored original
    M->>DB: Guarded original and processing intent commit
    DB-->>D: Notify on commit
    M-->>UI: Original identity and processing summary
    D->>DB: Lease due intents and release locks
    D->>T: Describe or start existing ProcessPush
    T->>K: Existing preparation, extraction, indexing activities
    K->>M: Authenticated generation claim and original stream
    K->>S: Stage immutable artifacts and scoped vectors
    K->>M: Commit generation manifest
    M->>S: Verify artifact bytes outside SQL lock
    M->>DB: Recheck actor, fence and publish result
    UI->>M: Reload persisted state and authorized preview
```

The Python export supplies the existing workflow JSON schema and profile policy.
Rust validates and serializes that contract; workflow/activity names, argument
shapes and registrations remain unchanged. Activity adapters select separate
persistence only for manager sources. Queue routing and extraction supervision
remain in the existing worker. The supervised background tasks establish their Temporal connections independently of HTTP serving.

## Model context assembly

This section details [how instructions reach the model](06-resources.md#how-instructions-reach-the-model)
for one agent turn. Unlike the rest of this reference, it covers the agent runtimes
as well as Control Plane's embedded agent.

[`space_context`](../../apps/control-plane/src/space_context.rs) owns one optional
context per space UUID: at most 3,000 Unicode code points, removed by clearing it
or deleting its space. `Manage` writes it, except for a personal space's `Write`;
`Read` on the conversation space exposes the ordered chain, including ancestor
contexts without requiring ancestor membership. Names are display labels, never
lookup keys. The runtime binding reads that chain in its admission transaction,
using the checked conversation association for delegated calls. The chain always
lists every level, with a null text where none is written: the prompt renders
only written texts, and the turn also takes its space names from it (the labels
of the conversation's and the agent's own wiki).

[`user_context`](../../apps/control-plane/src/user_context.rs) owns one optional
profile text per verified person subject (`user_id`), the same account key as
`users_preferences`, not a display name, space UUID or agent identity. The
self-only `GET`/`PUT /users/me/context` routes accept no alternate subject;
workload identities are refused. Reads follow the preferences' pre-consent
policy; writes require an admitted person. Blank input removes the row. The
admission transaction reads the checked person's profile, including when a
workload acts for that person in a delegated call. No profile-management route
is exposed to agents. Future account erasure must delete this row with the
person's preferences.

[`compose_system_prompt`](../../libs/fred-runtime/fred_runtime/react/react_prompting.py)
places the chain between tool instructions and agent instructions for ReAct,
Deep and Graph model calls. The SQL checkpointer saves the effective
`platform_prompt`, `space_contexts` and nullable `user_context`; resume restores
these texts from the checked checkpoint while retaining freshly checked
admission authority, and refuses a missing or malformed snapshot. The chat's separate
context-chain query reads current settings, not checkpoint history.

Texts authored for `platform_prompt`, `business_context` and `agent_instructions` are refused at save
when they contain a reserved block tag. Attached file names, selected document
identifiers, the filesystem listing shown to ReAct agents, skill names, descriptions
and requested identifiers, and capability fragments are escaped so that they cannot
open or close a block.

Capabilities add their instructions, per model call, as named fragments at the end of
`tools`, through one SDK entry point:

| Capability | Fragment |
| --- | --- |
| Team wiki | Its instructions and the page index; its rules go in `agent_instructions` |
| Writable document | Its instructions and the list of open documents |
| HTML artifact, PowerPoint template | Their instructions |
| Word template | Its instructions, which also carry template and document data |

After the five blocks come, per turn: the person's own context (written in
their profile, private, fixed at admission, ranking with their request), the
documents the user selected, the
attached files and the skills the user requested. Each model call
then adds the filesystem state (ReAct), the current date and, when the turn
has a signed-in person, their name and email from the verified token.
With the Memory capability (ReAct only), each model call also appends the
instance's memory rules and active notes (never pending proposals), each with its author and date, to the
system prompt, marked as context that never overrides the blocks. Notes are
read once per turn and again after a memory tool call; a failed read is stated
to the model instead of stopping the turn. When the conversation runs outside
the instance's owning space, the notes remain readable but the runtime exposes
no memory tools and tells the model it cannot change or propose changes to them.
Reads still address the instance in its owning space.
Native sub-agents and managed delegated calls also get no memory tool; through
the capability's `subagent_middleware` hook they receive the active notes as
read-only context. Control Plane refuses mutations bound to either an inherited
or a child conversation (`409 agent_memory_read_only`), using the stored
conversation space and parent rather than caller-supplied ownership. See the
[package](../../libs/capabilities/fred-capability-memory/README.md)
and the assembly boundary in [`agent_app.py`](../../libs/fred-runtime/fred_runtime/app/agent_app.py).
In Deep agents, the native skills mechanism adds the skills catalogue (after the date)
and a loaded-skill notice after the blocks.

| Message after the system prompt | Level and form |
| --- | --- |
| Conversation history | Earlier turns, bounded |
| User's message | The user's request. |
| Tool results | Data, in the tool role, with no extra marker |
| Loaded skills | Procedures |
| Edited document | After the user edits a writable document by hand, its full current text is added as a user-role message labelled as context data, not a request |
| SDK composition context | Explicit `invoke_agent` prior turns are added as earlier conversation under the same admission. Managed UUID delegation passes only its brief, without parent history or attachments. |

| Engine | Model context |
| --- | --- |
| Python agent runtime, ReAct, Deep and Graph agents | The five blocks, then the turn context. In Deep agents, the skills catalogue comes from the native skills mechanism after the blocks rather than inside `tools`; Deep sub-agents use the same composition followed by a fixed sub-agent framing; the Deep library also appends its task-tool guidance. |
| Control Plane embedded Rust agent | Blocks 1 to 3 only, with its single document-search tool: no business context, no agent instructions, no capabilities. |

Each model call of the Python runtime records, in its completion log and on its trace,
the sizes in characters of its final input: the system prompt, the messages, the tool
definitions, each of the five blocks and the turn context, never their content;
capability fragments are counted within their block. The embedded Rust agent logs no
prompt size.

A tool call of the Python runtime pauses for the person's explicit approval when its
capability declares it (the team wiki's proposal submission, a structural edit, cleanup
or requested undo of a Word template document, a document summary or extraction while
its confirmation setting is on, the default) or when the agent's approval policy lists
the tool; no capability declares approval for the tools of external MCP connections.

A native Control Plane tool whose definition carries `_meta.fred/proposes_action`
pauses from inside the call instead: its result names a stored agent action, and the
run interrupts on the `agent_action` stage with the proposal's id as occurrence id,
one card per proposal. The call carries `fred/graph_task` (the LangGraph task
namespace, stable while the call is replayed) and `fred/tool_call_id` in its
`_meta`; when the run resumes, the same call is replayed with `fred/agent_action_id`
and Control Plane reads that proposal by id. A call of a tool declaring
`fred/reads_drafts` (`save_to_folder`, `add_version`) also carries `fred/drafts`: per draft
kind reported (a written document, the Word document from a template, a workspace
file), the drafts the conversation holds in the pod, from the agent's capabilities'
`conversation_drafts` hook and the workspace listing. A kind past 32 KiB, or any
failure, leaves it unreported. One rule of the approval gate covers
these tools: where a person can approve, no gate asks before them; where nobody can
(a Deep child or a delegated callee), the gate refuses the call, and the tool is
hidden from that run.
