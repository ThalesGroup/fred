# Reference: roles and responsibility boundaries

This is the role reference for architecture and security reviews (SSI). It separates
**agreed responsibilities** from **current Control Plane permissions**. A responsibility
is not proof of an implemented control. Current permissions below come from source
inspection. Focused integration-test evidence for owner-only management is recorded
in [A8](A8-organizations.md#owner-only-team-management); deployed browser validation
remains a separate functional validation exercise.

Read each row as what **that role adds to membership**: every space role implies
`member` of its space, platform roles imply none. Current roles are cumulative;
the ability to grant another role is listed separately. Authentication, admission,
organization matching and resource-specific checks still apply. For individual
actions, endpoints and exact permission answers, use [A7](A7-action-role-matrix.md).

## Reference roles

**Admin** denotes technical administration and exists only for the platform and
organizations. **Owner** denotes business management. Owner, analyst, editor and
member have the same meaning in an organization, team or project, apply only to the
space where they are granted, and never reach a child space. There is no team-admin
or project-admin role.

Technical administration covers limited platform and organization duties, such
as organization creation, capacity quotas and security policies. Business
configuration of applications, agents, models, capabilities and templates belongs
to the Owner/Responsable of the relevant space, within those technical constraints.
The word "configuration" alone does not make an action an Admin responsibility.
This defines responsibility, not a claim that every quota or policy action has an
implemented API. It also does not grant Owner implicit content write: current
agent-authoring routes require Editor, as recorded in the permission table.

| Identifier | English label | French label | Nature |
| --- | --- | --- | --- |
| `platform_admin`, `organization_admin` | Admin | Admin | Technical |
| `owner` | Owner | Responsable | Business management |
| `editor` | Editor | Éditeur | Content read and write |
| `analyst` | Analyst | Analyste | Content read and evaluation |
| `member` | Member | Membre | Content read |

The [example people](02-journeys.md#example-people-and-spaces) combine these roles
so a small demo does not need a different account for each responsibility.
The [Nova owner-only management path](A8-organizations.md#owner-only-team-management)
exercises owner management: organization owner, team owner, each a member through
the role. Adding editor to that team would be an explicit cumulative grant,
not a prerequisite for managing its members. Role separation does not prevent an
authorized owner from explicitly granting themselves editor or analyst.

| Role | Scope of grant | Agreed responsibility | Current permissions and limits, role alone | Permission scope |
| --- | --- | --- | --- | --- |
| **Platform admin** (`platform_admin`) | Platform | Bootstrap platform administration and create organizations, selecting their admin and initial owner; no business role or right to know their contents. | Organization creation, platform-role and organization-admin assignment, platform announcements, provisioning and space retirement. Does not imply observer, feature-manager or prompt-editor roles. No direct space-content access. Platform-role assignment and standalone team/project retirement remain broader than organization-only governance. | Platform only; no space role or content inheritance. |
| **Organization admin** (`organization_admin`) | Organization only | Name and replace organization owners, manage the organization access allowlist (not yet implemented), and read supervision aggregates. No business-structure management. | Assign/revoke organization owners, manage organization announcements and read organization supervision aggregates; organization content read through the implied membership. No content write, model management or evaluation permissions. Access-allowlist changes are **not implemented**. No team creation. | Organization only. |
| **Owner** (`owner`) | Organization, team or project | Manage the business workspace and its community; create teams under an organization or projects under a team, naming their initial owner. Own business configuration of applications, agents, models, capabilities and templates within the space, working with analysts, editors and members. | Space management and role assignment; creation of teams/projects under an authorized parent. Organization owner manages announcements, model inventory/policy and template governance. Evaluation run/corpus permissions and `ReadUsage` for team/project consumption aggregates; content read through the implied membership, no content write or evaluation-conversation read. | Granted space only. |
| **Analyst** (`analyst`) | Organization, team or project | Consult content and evaluate the space's agents and their use. | Content read; evaluation run, corpus management, evaluation-conversation-read and `ReadUsage` for team/project consumption aggregates. No ordinary content write, space management or organization model management. | Granted space only. |
| **Editor** (`editor`) | Organization, team or project; personal space at creation | Contribute to the space's content. | Content read/write, including agent-instance authoring where supported and template-authorized. No role management, evaluation permissions or organization model management. | Granted space only. |
| **Member** (`member`) | Organization, team or project; personal space at creation | Consult the space's content and use its authorized assistants. | Content read and assistant access subject to template-use and execution checks. No content write, role management, evaluation permissions or organization model management. | Granted space only. |

Organization announcements deliberately allow either its direct Owner or its direct
Admin. This narrow composition of existing decisions does not extend `Manage`, model
management or ordinary content write to Admin. Platform announcements remain a separate
platform-admin responsibility; see [announcement actions](A7-action-role-matrix.md#announcements).

Content read also lets an editor or analyst use an authorized assistant under the
same checks. Managing organization model choices does not authorize reading
another person's conversation. The evaluation permissions above are the model's
`run_evaluations`, `manage_evaluation_corpus` and, for analysts only,
`read_conversations_for_evaluation`: a positive permission answer does not prove
that an evaluation or conversation-reading journey is wired and validated.

`ReadUsage` (`read_usage` in the API) requires a direct role on the requested
team or project. Team aggregates include its projects and their agent names,
including retired projects, without granting any project role or content access.
They contain no per-user breakdown. Own-consumption reads require authentication
only and remain available after roles are removed; see [A7](A7-action-role-matrix.md#consumption-reads).

A person is an **organization participant** when they are a direct `member` of an
active collective space in that organization; its organization and parent must also
be active. This same predicate admits access to their personal space and the
organization's published-snapshot marketplace. Every space role implies that
membership, `organization_admin` included; a platform role such as `platform_admin`
alone does not. Personal content
still belongs only to its own member/editor, never to other business owners.

## Complementary roles in the current implementation

These roles complete the current inventory. Their implementation is recorded here
without implying that their long-term place in the agreed governance model has
been settled. The responsibility column describes their current purpose.

| Role | Scope of grant | Current purpose | Current permissions and limits, role alone | Permission scope |
| --- | --- | --- | --- | --- |
| **Platform observer** (`platform_observer`) | Platform | Hold platform observation authority. | `observe_platform`; no space membership or content access. A permission declaration does not establish an observation UI or unrestricted access to logs. | Platform only; requires its own grant. |
| **Feature manager** (`feature_manager`) | Platform | Hold capability-management and global team-registry authority. | `manage_capabilities` and `list_all_teams`; registry access exposes team metadata, not content. No organization model-management permission. | Platform only; requires its own grant. |
| **Prompt editor** (`prompt_editor`) | Platform | Hold platform-prompt editing authority. | `edit_platform_prompt`; no right to edit a space's resources or read its content. This permission alone does not establish a wired prompt-editing journey. | Platform only; requires its own grant. |

Business roles apply only to the space where they are granted; none reaches a
child space. Roles held at several levels are independent. A personal space has
**no parent link** and inherits no role from its organization. Its initial grants are `member` and `editor`, not owner or
organization admin. Folders and documents use their owning space's permissions;
they introduce no additional role scope.

## Attribution, accumulation and removal

This table describes **current ordinary role-management authority**, not the
agreed institutional mandate.

| Role being assigned or removed | Current authority | Conditions and limits |
| --- | --- | --- |
| Platform admin, observer, feature manager, prompt editor | Platform admin | First admin established by bootstrap; subsequent grants through platform-role management. The last platform admin cannot be removed. |
| Organization admin | Platform admin | Appointed at organization creation or through role management; the last organization admin cannot be removed. The actor need not belong to that organization. |
| Organization owner | Organization admin or organization owner | Initial owner selected by platform admin at organization creation. The organization must retain an owner. |
| Team/project owner | Direct owner of the target space | Initial owner selected by the creator, who needs a direct owner role on the parent. Every non-personal space retains a direct owner. |
| Member, editor, analyst in a collective space | Direct owner of the target space | Child-space grants require direct parent membership. Membership is revoked only by removing the person from the space, with all their roles there (409 `membership_removal_required` otherwise). |
| Personal-space member/editor | System at creation; organization owner for removal | No role additions afterwards, including by the person themselves or an organization owner. Reopening restores no removed role. |

A person may hold roles in several organizations, admin and owner roles
included; each organization is reached only through the roles held there. Every space
role implies `member` of that space: Control Plane writes and audits it with the role,
and the `space_role_membership` trigger refuses a role without it at commit. Every
direct team/project role requires direct parent membership. Removing a membership is
refused while dependent child roles or personal roles remain. Grant recipients must exist in the configured user
directory; [A6](A6-security.md#roles-permissions-and-rebac) details identity checks.

**Role accumulation is not separation of duties.** Current organization creation
accepts the same identity as admin and owner. Ordinary role routes do not forbid
self-assignment: an organization admin can grant themselves owner, and an owner
can grant themselves editor under the normal scope and parent-membership rules.
Revoking one role leaves the permissions of other directly held roles unchanged.

**Provisioning is a separate, broader path.** A platform admin can import business
and platform grants without local space-management authority. Lack of direct
content read therefore does not mean inability to grant content access. See the
[provisioning contract](A8-organizations.md#provisioning-people-and-spaces) and
[current platform operations](A7-action-role-matrix.md#platform-operations).

## Responsibility boundaries and current enforcement

The following comparison is the single record of the admin/owner discrepancies
identified for SSI review. It distinguishes missing controls, broader powers and
organizational decisions; it does not change the permission model.

| Boundary | Current implementation | Assessment against the agreed responsibilities |
| --- | --- | --- |
| Model choices | Model inventory, policy changes and source refresh require organization `Manage`, supplied by `owner`, not `organization_admin`. | Aligned: Alice manages Acme's models through her Owner grant; her Organization Admin grant alone would not permit it. |
| Team creation | `create_space` requires `Manage` on the parent organization. An organization admin alone cannot create a team. | Aligned: the direct organization owner creates teams and the direct team owner creates projects, naming their initial members with at least one owner. The organization admin does not create teams. |
| Organization access allowlist | Membership derives from committed roles; any person known to the directory can receive a role in any organization from an authorized grantor. The inspected contracts have no admin-operated allowlist. | Gap: the agreed access-allowlist action is not available. |
| Steering committee mandate | The inspected mutation paths check the caller's roles and lifecycle constraints; they do not require a committee decision or approval reference. | Process boundary: the mandate is an organizational rule. No application approval workflow is implemented or implied by this vocabulary. |
| Platform-admin remit | Platform roles require separate grants. Platform-admin role management, provisioning of business and platform grants, and space retirement remain broader than organization creation; global team metadata requires feature-manager authority. | Gap: the implementation is broader than the agreed limited remit. No direct content read does not mean no ability to grant it. |
| Admin/business separation | Organization creation permits the same identity as admin and owner. An organization admin can grant themselves owner, then an owner can grant themselves editor under the normal conditions. | Every space role, admin included, implies organization membership; only platform roles govern without it. There is no exclusive separation of duties. The intended limits on cumulative roles and self-assignment require explicit resolution. |
| Organization supervision | `can_administer_organization` exposes document/processing/role counts, team names and scoped aggregates, without document content or named users. | Aligned: technical supervision aggregates are within the organization admin mandate. |

## Responsibilities that are not additional roles

- **Steering committee:** decides institutional changes; the organization admin
  executes its express decisions. The committee is not an permission role.
- **Deployment configuration:** connections, secrets and infrastructure access
  are technical prerequisites, not an additional Fred role or business persona.
  A Fred Admin grant alone does not establish deployment credentials.
- **Bootstrap:** the procedure establishing the first platform admin, not another
  role or a permanent super-admin identity.
- **Personal-space owner:** the identity associated with a personal space in SQL,
  not `organization_admin`; access requires current membership of an active collective space and
  the personal space's own grants.
- **Service identity:** authenticates a workload. It does not replace the person's
  authority when acting on their behalf; see [service authentication](A6-security.md).

## Evidence and terminology

Role definitions and implication rules are recorded in the
[typed permission evaluator](../../apps/control-plane/src/authorization.rs),
[space roles](../../apps/control-plane/src/domain.rs) and
[typed permissions](../../apps/control-plane/src/roles.rs).
The comparison above is grounded in [`model_catalog/http.rs`](../../apps/control-plane/src/model_catalog/http.rs)
(organization model handlers);
[`spaces.rs`](../../apps/control-plane/src/spaces.rs) (`create_space`,
`may_change`, `grant`, `create_managed_organization`);
[`typed permission evaluator`](../../apps/control-plane/src/authorization.rs);
[`platform.rs`](../../apps/control-plane/src/platform.rs);
[`provisioning.rs`](../../apps/control-plane/src/provisioning.rs);
[`lifecycle/store.rs`](../../apps/control-plane/src/lifecycle/store.rs) (platform deletion checks);
[`supervision/mod.rs`](../../apps/control-plane/src/supervision/mod.rs) (organization supervision handlers);
and the [organization creation contract](A5-user-journeys.md#a-platform-admin-creates-an-organization).

The canonical role identifiers are `platform_admin`, `organization_admin` and
`owner`. English labels use **Admin** for technical governance and **Owner** for
business responsibility; French labels use **Admin** and **Responsable** respectively.
In journeys, name the exact role and scope for each application action. Describe
deployment prerequisites without inventing an "operator" persona. If the authority
is unknown, record that gap rather than using "admin" as a generic synonym.
`/bootstrap/platform-admin` establishes the first platform admin. Personal-space
and conversation ownership are identities, not either governance role.
