# Reference: action and role matrix

Companion to the [Security chapter](03-security.md).

This reference describes **Control Plane** permissions on the
organization/team/project model, HTTP entry points and command-line operations.
The [managed chat section](#model-administration-and-the-first-managed-chat)
connects these permissions to the Agent Pod admission boundary; other Python
surfaces are not inferred to share the same contract.

The [roles annex](A11-roles.md) defines responsibilities, local scope,
attribution and the differences between the agreed mandate and current permissions.
This annex is organized by action and retains the actual permission answers.

## How to read the matrices

Each role column describes what that role adds to membership. Every space role,
organization admin and observer included, implies `member` of its space, so the
`member` column also applies to every other space-role holder. Roles are cumulative.
`Yes` still requires the additional conditions in the row and below the table.
`No` means that the role does not grant this action; another held role can grant it.
The role is evaluated on the target space, except where the row explicitly names
the parent or organization. Platform roles apply to `platform:root` only.

Non-public business HTTP operations require an authenticated caller and current
personal CGU acceptance when configured, except the authentication-only personal
consumption read described below. Space business actions also require the
caller to hold a direct role in the target's organization. Roles do not bypass admission.
`GET /me/spaces` lists the spaces where the caller is a member. Organization context is derived from committed spaces and
SQL direct grants, never selected by a request URL or a token group.

The HTTP prefix below is `/control-plane/v1`. Route registration is generated in
[the REST inventory](A12-control-plane-api.md).

## Content actions

No platform role grants any row in this table; an
`organization_admin` holds the `member` column on its organization only. Rights apply uniformly to the owning space: folders and documents
have no separate ACL, sharing grant or role inheritance tree.

| Action and HTTP entry | member | editor | owner | analyst | Extra condition / effect |
| --- | --- | --- | --- | --- | --- |
| Browse mixed directory - `GET /spaces/{id}/entries` | Yes, local | Yes | Yes | Yes | Same-space parent; bounded page, total, ancestors and current write decision |
| Read storage summary - `GET /spaces/{id}/storage` | Yes, local | Yes | Yes | Yes | Space statistics and shared quota usage; no other space's filenames |
| Preview/import native Wiki pages - `POST /spaces/{space_id}/wiki/import` | No | Yes | No | No | Person only; enabled Wiki; `preview` defaults to true. Confirmation atomically creates a new branch, without overwriting existing pages |
| Preflight original names/quota - `POST /folders/{id}/documents/preflight` | No | Yes | No | No | Advisory result, no reservation |
| Create original - `POST /folders/{id}/documents` | No | Yes | No | No | One file, request key, quota and unique name; current admission/write rechecked before publication |
| Read/acknowledge upload receipts - `GET /spaces/{id}/document-uploads`, `GET /document-uploads/{id}`, `PUT /document-uploads/{id}/acknowledgment` | Yes, local | Yes | Yes | Yes | Initiating actor only; acknowledgment requires terminal state |
| Download original - `GET /documents/{id}/content` | Yes, local | Yes | Yes | Yes | Current owning-space authority; private attachment |
| Create a folder - `POST /folders` | No | Yes | No | No | Same-space parent, valid name, depth <= 15, unique sibling name |
| Rename a folder - `PATCH /folders/{id}` | No | Yes | No | No | Name changes; space, parent and path stay immutable |
| Move a folder - `PUT /folders/{id}/parent` | No | Yes | No | No | Same space only, under another folder or to the top level, with its subtree; refused into itself, past 15 levels, onto a sibling name, for knowledge-base folders and while work runs on a document below |
| Copy a document into a folder - `POST /folders/{id}/documents/copies` | No | Yes | No | No | Write on the destination and Read on the source, same organization; conversation files only through their owner's conversation; new document, quota and processing like an upload; a taken name gets a number |
| Add a new version of a document - `POST /documents/{id}/versions`, `POST /documents/{id}/versions/copies` | No | Yes | No | No | Owning-space Write, and Read on a source document, same organization; same ID, name, folder and extension; refused for a knowledge-base-managed document, while processing or another version is under way, and when `replaces` is no longer current; quota and processing like an upload |
| List and download kept versions - `GET /documents/{id}/versions`, `GET /documents/{id}/versions/{version_id}/content` | Yes, local | Yes | Yes | Yes | Owning-space Read; previous versions until the space's deletion retention ends |
| Delete a document - `DELETE /documents/{id}` | No | Yes | No | No | Owning-space Write; accepted once, with a durable receipt, then purged in the background; refused while processing or a replacement is under way and for a knowledge-base-managed document; immediate purge needs the platform permission |
| Agent: browse folders - documents MCP `list_folder` | Yes, local | Yes | Yes | Yes | The person's Read on the conversation's space; no card |
| Agent: propose a folder, a copy, a new version, a rename, a move, a deletion or a deliverable link - documents MCP `create_folder`, `save_to_folder`, `add_version`, `rename_document`, `rename_folder`, `move_document`, `move_folder`, `delete_document`, `delete_folder`, process MCP `propose_deliverable_link` | No | Yes | No | No | Delegated: the person's Write is checked and a proposal is stored, no space content changes; a rename, move, deletion or version is tried with the person's rights under the shared content guard and rolled back; conversation's space only; refused in a run nobody can approve (Deep child, delegated callee) |
| Read or refuse an agent action - `GET /agent-actions/{id}`, `POST /agent-actions/{id}/refusal` | Yes, own | Yes, own | Yes, own | Yes, own | The conversation's owner, with their own token; anyone else gets `404` |
| Accept an agent action - `POST /agent-actions/{id}/acceptance` | No | Yes, own | No | No | The conversation's owner, with their own token; Write re-checked, the stored request runs with their rights; provenance records the agent; at most 20 attempts; accepting a done action answers it again |
| Rename a document - `PATCH /documents/{id}` | No | Yes | No | No | Same identity, folder and contents; extension kept; unique name in the folder; refused while processing |
| Move a document - `PUT /documents/{id}/folder` | No | Yes | No | No | Same identity, name and contents; another folder of the same space; unique name there; refused while processing or a search inclusion runs and for knowledge-base documents and folders |
| Delete a folder - `DELETE /folders/{id}` | No | Yes | No | No | Atomic subtree removal; any published document or pending upload refuses the whole subtree |
| Resolve search scope - `POST /authorize/scope` | Yes, local | Yes | Yes | Yes | Read on requested space; returns it and ancestors, never descendants; personal returns itself; optional levels only narrow |
| List/read prompts and categories - `GET /spaces/{id}/prompts`, `GET /spaces/{id}/prompts/{prompt_id}`, `GET /spaces/{id}/prompt-categories` | Yes, local | Yes | Yes | Yes | Owning-space Read; all four space kinds; no author privilege |
| Create/edit/delete prompts and categories - `POST`, `PATCH`, `DELETE` on the same collections/items | No | Yes | No | No | Owning-space Write; used categories cannot be deleted; an author's departure does not remove another editor's rights |
| Add/remove a prompt favorite - `PUT`, `DELETE /spaces/{id}/prompts/{prompt_id}/favorite` | Yes, local | Yes | Yes | Yes | Owning-space Read; changes only the caller's preference, without granting access |

The original Resources UI binds listing, navigation, creation, rename and subtree
deletion to manager. Its directory response supplies the current write decision;
each mutation rechecks it. Names are display metadata; paths use immutable UUIDs.
Original upload and individual download use manager; processing controls preserve
their presentation with processing unavailable in this view.

### Publication audience

| Action | Authority | Boundary |
| --- | --- | --- |
| Read published snapshots | Active organization participation through direct membership of an active collective space | Every space role implies that membership, organization admin included; a platform role alone does not qualify. |
| Submit | Write on the source space and catalogue audience | Source organization only; capture an independent snapshot. |
| Examine a proposal | Write on its proposing space or catalogue space | Current rights; attribution alone gives no access. |
| Cancel a pending proposal | Write on its proposing space | No publication change. |
| Approve / reject / withdraw | Write on the catalogue space | Decisions inspect only the snapshot; no source-library access is granted. |
| Install | Catalogue audience and Write on destination | Same organization; ordinary resource placement and offer restrictions. |

Personal-space eligibility uses the same participation predicate. Business roles stay
local; invitations currently have no persisted grants. [Common refusal ordering](A2-manager-contracts.md#control-plane-http-surface)
applies; an unsupported publication destination gives 400 after source authorization.
[Resource ownership](06-resources.md#prompts) defines departure and deletion separately.

## Consumption reads

| Action and HTTP entry | member | editor | owner | analyst | Extra condition / effect |
| --- | --- | --- | --- | --- | --- |
| Read space consumption - `POST /analytics/query`, scope `space` | No | No | Yes, direct | Yes, direct | `ReadUsage` on the requested team/project. Team includes active, retired and purged projects and their agent names, without project roles. No per-user detail or content access. Organization and personal kinds are unsupported (422). |
| Read own consumption - `POST /analytics/query`, scope `self` | Yes | Yes | Yes | Yes | Verified person AND explicit active organization, with a current non-personal role in that organization. Own facts from former team/project memberships remain readable within that scope. No global fallback or new CGU gate. |

Both scopes use the [consumption journal reader](../../apps/control-plane/src/sessions/usage/read.rs)
through the [analytics service](../../apps/control-plane/src/analytics/mod.rs)
and require an explicit bounded date range; [A12](A12-control-plane-api.md) describes the contract.
A live organization-admin grant also permits self reads; a platform role or a leftover
personal-space grant alone grants no organization context. Historical skill reads
use the same self authorization and the server-resolved spaces of that organization.

## Model administration and the first managed chat

Companion to [Alice and Elena's journey](02.3-agent-administration.md). Model-source
connections and credentials are deployment prerequisites, not an additional role.
The ordinary admission and organization-isolation conditions above still apply.

| Action | Required authority | Example / additional conditions |
| --- | --- | --- |
| Configure model connections and inference destinations | Deployment credentials, outside the Fred role API | Technical prerequisite; does not authorize business use or grant content rights. |
| Read model inventory/policy, refresh an approved source, change permitted models/default/fallback | `Manage` on the organization | Alice's Acme owner role qualifies. A team owner, editor or organization admin alone does not. |
| List, declare or edit MCP connections; discover and validate tools; activate a connection | `Manage` on the owning organization | Same business Owner boundary; a platform or organization Admin role alone does not qualify. Current management accepts organization spaces only. |
| Activate a resource for all/selected teams or personal spaces | `Manage` on the organization | Shared rule for models, agent templates, capabilities, MCP, applications and KB types. Owned resources stay in their organization; personal use is explicit and unsupported contexts remain forbidden. No content or OAuth account is shared. |
| Create or edit an agent instance | `Write` on its organization, team, project or personal space, plus template-use permission | The same Agents page and authoring flow serve every space kind. Owner or Admin alone does not grant Write. System agents remain outside ordinary agent management. |
| Manage the common PowerPoint template, including previews and downloads | `Manage` on the organization | The organization Owner governs the common template for its logical pod; this adds no content write. |
| Configure an agent's own PowerPoint template | Existing agent authoring permissions | Editor rights remain required; normal use of the common fallback is resolved through the authorized agent. |
| Prepare a chat and see its model offers | `Read` on its supported space, plus template-use permission | The instance must be executable; a supplied session must belong to the person and instance. Browser offers contain no inference credentials. |
| Resolve execution for an admitted turn | The person's `Read` and template-use permission, plus trusted delegation for a workload | A service token alone does not authorize Elena's turn; model policy and conversation binding remain enforced. |
| Search documents through an assistant | An admitted turn, hence the person's `Read` on the space | Results are limited to that space and, for an assistant of a parent space, its own space, narrowed by the folders chosen there (I30), and to live, published, retrievable documents. Léa qualifies in Bid through the membership her owner role implies; a platform role alone does not. |
| Read an assistant's memory notes - `GET .../agent-instances/{id}/memory` | `Read` on its space, or an admitted turn of that instance | A delegated call must name the person's live conversation with the instance. |
| Add, edit or forget memory notes - `POST`, `PATCH`, `DELETE` on `.../memory` | `Read` on its space, or an admitted turn of that instance | A turn may write only in the instance's owning space and without a parent conversation; inherited and child conversations cannot write or propose, even for an editor (`409 agent_memory_read_only`). Otherwise, without `Write`, the call records a pending proposal (`202`). By default, a delegated note change after external content waits for the person's approval. |
| Approve or reject a memory proposal - `POST .../memory/proposals/{id}` | `Write` on its space, as the person's own call | The proposer alone may withdraw it. Never delegated: the agent does not decide on its memory. |

Sources: [`model_catalog/http.rs`](../../apps/control-plane/src/model_catalog/http.rs),
[`mcp_connections/http.rs`](../../apps/control-plane/src/mcp_connections/http.rs),
[`agents/enablement.rs`](../../apps/control-plane/src/agents/enablement.rs),
[`resource_activation.rs`](../../apps/control-plane/src/resource_activation.rs),
[`agent_instances/http.rs`](../../apps/control-plane/src/agent_instances/http.rs),
[`documents/powerpoint.rs`](../../apps/control-plane/src/documents/powerpoint.rs),
[`preparation.rs`](../../apps/control-plane/src/agent_instances/preparation.rs),
[`runtime.rs`](../../apps/control-plane/src/agent_instances/runtime.rs) and
[`sessions.rs`](../../apps/control-plane/src/sessions.rs).
The [security annex](A6-security.md#managed-agent-turn-authority) explains the
boundary with the Python pod; this table does not grant access to another person's
conversation.

## Space governance and personal-space actions

| Action | member | editor | owner | analyst | admin (organization) | Platform role granting this action |
| --- | --- | --- | --- | --- | --- | --- |
| Create team - `POST /spaces` | No | No | Yes, on parent organization | No | No | None |
| Create project - `POST /spaces` | No | No | Yes, on parent non-personal team | No | No | None |
| Request project deletion under normal retention - `DELETE /spaces/{id}` | No | No | Yes, on project or direct parent team | No | No | platform_admin. Requires real authentication, CGU, enabled lifecycle and no remaining source documents or pending source uploads |
| Grant/revoke `member`, `editor`, `analyst` - `PUT/DELETE /spaces/{id}/roles/{role}/{user}` | No | No | Yes, on target | No | No | None; revoking `member` while other roles remain is 409 `membership_removal_required` |
| Remove a person and all their roles - `DELETE /spaces/{id}/members/{user}` | No | No | Yes, on target, plus the authority over each removed role | No | No | None; self-departure from a team or project needs no role authority. 409 while the person holds roles in dependent spaces or is the last owner/admin |
| Grant/revoke team/project `owner` - same role routes | No | No | Yes, on target | No | No | None |
| Grant/revoke organization `owner` - same role routes | No | No | Yes, on organization | No | Yes | None |
| Read organization/team supervision - `GET /organizations/{organization_id}/supervision` and `/teams/{team_id}` suffix | No | No | No | No | Yes, on target organization | None |
| Grant/revoke `organization_admin` - same role routes | No | No | No | No | No | `platform_admin` |
| First creation of own personal space - `POST /me/personal-space` | Yes | Yes | Yes | Yes | Yes, through membership | Organization participant |
| Reuse existing own personal space - `POST /me/personal-space` | Yes | Yes | Yes | Yes | Yes, through membership | Organization participant and personal Read; no removed grant is restored |
| Add roles in a personal space - `PUT /spaces/{id}/roles/{role}/{user}` | No | No | No | No | No | None |
| Remove a personal-space role or its owner - `DELETE /spaces/{id}/roles/{role}/{user}`, `DELETE /spaces/{id}/members/{user}` | No | No | Yes, on its organization | No | No | None |

Conditions are part of these rights:

- Supervision requires `can_administer_organization` after admission, unique matching
  organization context and lifecycle checks. It grants technical aggregates only,
  not content, downloads or named-user listings. Team detail accepts only a
  collective team in that organization. All required SQL reads must succeed; dependency
  failure returns 503 `dependency_unavailable`, never a partial result. Exact
  scopes, refusals and counters are in [the supervision contract](A8-organizations.md#organization-supervision).

- For team/project creation, each nominated initial member is a direct member of
  the parent. The creator gains no role. A project cannot be created under a personal space.
- Role attribution, parent-membership requirements, eligibility, accumulation and
  last-owner/admin safeguards are defined in the
  [roles annex](A11-roles.md#attribution-accumulation-and-removal).
- Personal-space creation requires current organization participation; reuse also
  needs personal read, without restoring removed roles. The same eligibility gates new Control Plane access to existing spaces.
- Organization-only operations reject a non-organization identifier with 404 before
  checking context, retirement or permission. Grant/revoke use the common
  404 (outside context), 409 `space_pending_deletion`, 403 (permission denied)
  precedence, while organization-admin assignment retains its explicit platform check.
- Every grant names a subject usable as an authorization subject and known to the configured
  user directory, checked after authorization; otherwise 422 (I27).
- Organization-admin changes are platform operations and do not require the actor to belong to
  the target organization. A new organization admin must exist in the configured Keycloak realm;
  removal can clean up a deleted identity. The other space-role routes require the
  actor's matching organization context.
- Mutation checks occur inside the transaction holding the organization lock, before the write. A previous UI permission response does not reserve a future right.


## Announcements

| Action | Required authority | Scope and limits |
| --- | --- | --- |
| List active announcements | Admitted person; organization `Read` when an organization is requested | Platform announcements plus that organization's announcements; a child role or selected navigation context alone grants no organization read. |
| Manage organization announcements | Direct organization `Manage` **or** `AdministerOrganization` | Owner and organization Admin can publish, edit the permitted fields and delete. This composition does not change either permission or grant general content write. |
| Manage platform announcements | `ManagePlatform` | Platform admin only; no implicit organization access. |
| Dismiss an announcement | Admitted person and the announcement's read authority | Only the caller's closure; platform closure follows the same identity across organizations. It is not consent. |

See the [implementation and lifecycle boundary](A2-manager-contracts.md#announcement-implementation).

## Platform operations

The project deletion exception in the governance table applies only to requests under normal retention.

| Action and HTTP entry | platform_admin | platform_observer | feature_manager | prompt_editor | Extra condition |
| --- | --- | --- | --- | --- | --- |
| List direct platform-role grants - `GET /users/platform-roles` | Yes | No | No | No | Real authentication required; lists stored direct grants, not computed implications |
| Grant platform role - `PUT /users/{user}/platform-roles/{role}` | Yes | No | No | No | Includes admin; real authentication, compatible Keycloak directory and existing target identity required |
| Revoke platform role - `DELETE /users/{user}/platform-roles/{role}` | Yes | No | No | No | Includes root's admin grant; preserve at least one admin; real authentication required |
| Grant/revoke organization admin - space role routes | Yes | No | No | No | Conditions above |
| Import identities, organizations, teams, projects and roles - `POST /import-export/import` | Yes | No | No | No | Real authentication, CGU, compatible directory, valid bundle and parent dependencies |
| Request project/team/organization deletion - `DELETE /spaces/{id}` | Yes | No | No | No | Real authentication and CGU; enabled lifecycle; no documents or pending uploads; complete subtree; no standalone personal deletion |
| Read deletion receipt - `GET /deletions/{operation_id}` | Yes | No | No | No | Real authentication and CGU; remains available after cleanup and when lifecycle is disabled |
| List global team registry - `GET /admin/teams` | No | No | Yes | No | Non-personal team metadata only; no content access |
| Read or write space content directly | No | No | No | No | Requires a space role; a platform admin becomes a member only by taking one |

Import is additive. Its broader role-assignment authority is described in
[A11](A11-roles.md#attribution-accumulation-and-removal).

## Entry points with no role prerequisite

| Action and HTTP entry | Any of the roles above | No role | Additional gate |
| --- | --- | --- | --- |
| Frontend configuration - `GET /frontend/config` | Yes | Yes | Public; no bootstrap secret returned |
| Health - `GET /healthz` | Yes | Yes | Public |
| Own onboarding - `GET /me/onboarding` | Yes | Yes | Authenticated human identity; read-only, no bootstrap or CGU prerequisite |
| Accept own CGU - `POST /gcu` | Yes | Yes | Completed platform bootstrap, authenticated human, current version; cannot act for another person |
| Claim initial platform administration - `POST /bootstrap/platform-admin` | Yes | Yes | Real human authentication, installation secret, unfinished bootstrap; atomic one-time grant before CGU |
| Own platform-role metadata - `GET /me` | Yes | Yes | Authenticated and CGU; returns own effective platform roles |
| Own spaces - `GET /me/spaces` | Yes | Yes | Authenticated and CGU; own direct roles on active spaces, across all the caller's organizations; empty allowed |
| Probe own platform permission - `POST /authorize/platform` | Yes | Yes | Authenticated and CGU; result may be false |
| Probe own space permission - `POST /authorize/space` | Yes | Yes | Authenticated and CGU; a missing, foreign or retired target, or a missing permission, gives false; contradictory context gives 409 |
| Probe own document permission - `POST /authorize/document` | Yes | Yes | Authenticated and CGU; a missing document, or the owning space's refusal, gives false; requested read/write/manage determines true/false |

Calling a probe is not performing the requested action. Probes never accept a
replacement user id. Missing targets give false; dependency failures are errors,
not positive authorization decisions.

## Permission answers beyond the content and governance actions

These rows describe the current authorization API's boolean answers. In particular,
an evaluation permission answer does not run an evaluation or read a conversation.

| Space permission queried | member | editor | owner | analyst | admin |
| --- | --- | --- | --- | --- | --- |
| `run_evaluations` | No | No | Yes | Yes | No |
| `manage_evaluation_corpus` | No | No | Yes | Yes | No |
| `read_conversations_for_evaluation` | No | No | No | Yes | No |
| `administer_organization` | No | No | No | No | Yes, organization |
| `create_personal_space` | Yes | Yes | Yes | Yes | Yes, through membership |


| Platform permission queried | platform_admin | platform_observer | feature_manager | prompt_editor |
| --- | --- | --- | --- | --- |
| `list_all_teams` | No | No | Yes | No |
| `delete_team` | Yes | No | No | No |
| `delete_space` | Yes | No | No | No |
| `rescue_team_owner` | Yes | No | No | No |
| `edit_agent_class_path` | Yes | No | No | No |
| `observe_platform` | No | Yes | No | No |
| `administer_users` | Yes | No | No | No |
| `manage_platform` | Yes | No | No | No |
| `manage_capabilities` | No | No | Yes | No |
| `edit_platform_prompt` | No | No | No | Yes |

`read`, `write` and `manage` answers follow the corresponding space matrices above.
`/authorize/document` also accepts `manage`: an owner receives true for `manage`
and, through membership, `read`, but `write` only with editor. The folder mutation handlers require write,
not manage. Platform roles require separate grants: platform admin does not imply
observer, feature-manager or prompt-editor authority. These are current permission
answers, not additional business personas for the journeys; see
[the role reference](A11-roles.md#complementary-roles-in-the-current-implementation).

## Command-line operations

| Entry point | Authority and effect |
| --- | --- |
| `import-provisioning ... --token-file ...` | Authenticated bearer, CGU, platform admin and compatible directory; same provisioning engine as HTTP. |
| `serve` | Verifies the SQL schema, then supervises HTTP and background tasks, including Temporal connections. |
| `initialize-schema` | Creates the complete schema using database credentials only; repeatable on a matching schema, refuses incompatible history. |
| `generate-openapi` | Offline schema generation, no service credentials needed. |
| `--help` / `-h` | Local command help. |

Document storage and folder operations make no Temporal call. Lifecycle background tasks inside `control-plane serve` own their Temporal connection.

## Evidence and maintenance

The matrices are checked against [the model](../../apps/control-plane/src/authorization.rs),
[typed permissions](../../apps/control-plane/src/roles.rs),
[HTTP handlers](../../apps/control-plane/src/api.rs),
[original storage](../../apps/control-plane/src/documents/http.rs),
[space governance](../../apps/control-plane/src/spaces.rs),
[organization supervision](../../apps/control-plane/src/supervision/mod.rs),
[platform governance](../../apps/control-plane/src/platform.rs), and
[command-line operations](../../apps/control-plane/src/main.rs).
Role truth tables, ancestor behavior, private isolation and revocation are exercised
by [manager integration tests](../../apps/control-plane/tests/integration.rs) and
[resource contract tests](../../apps/control-plane/tests/support/resource_browsing.rs).

Changes to an authority boundary update this matrix and its regression tests.
