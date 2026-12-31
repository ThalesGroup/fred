# 4. Organizations and spaces

An **organization** brings together people and their working spaces. **Teams**
support shared work; **projects** organize work within a team. A **personal space**
is dedicated to one person while remaining under the organization's governance.
It is a distinct kind of space, not a collective team.

## Who creates and names whom

The organization is both an institutional boundary and a shared business workspace.
Technical Admin roles exist at platform and organization level. Owners are
responsible for business choices within their space, including application,
model and capability configuration and how a team is divided into projects.

```mermaid
flowchart TB
    platform["Platform admin"] -->|"creates, naming its admin<br/>and initial owner"| organization["Organization<br/>admin and owner: Alice"]
    organization -->|"organization admin names<br/>and replaces owners"| organization
    organization -->|"organization owner creates,<br/>naming the team owner"| team["Team Bid<br/>owner: Léa"]
    team -->|"team owner creates,<br/>naming the project owner"| project["Project NOVA-DOC 2027<br/>owner: Léa"]

    classDef default fill:#F1F5F9,stroke:#64748B,color:#0F172A
```

NOVA-DOC 2027 illustrates a later manual project creation; the demo bundle
precreates no project.

The organization owner manages the community and common resources, such as an
organization corpus or assistant, with analysts, editors and members. A team or
project owner does the same for their space. The creator of a space receives no
role there: Alice created Bid but holds no role in it. The organization
admin names and replaces the organization's owners and reads supervision
aggregates, without business-structure authority. Like every space role, owner
and admin make their holder a member of that space. The
[roles annex](A11-roles.md) details each mandate and the organization access
allowlist that remains unimplemented.

For hosted applications and KB collectors, the organization Owner registers dedicated
services and authorizes their use through the existing capability policy.
Registrations start unauthorized and belong only to that organization; there is
no additional platform activation. Each deployment belongs to exactly one
organization. Reusing an image does not
share its service, credentials or data. Technical administrator roles grant no such
business authority. The
[operations procedure](08-operations.md#organization-owned-applications-and-knowledge-bases)
covers registration and deployment.
Team and project Owners can narrow that ceiling. Each person must also hold the
application's entry permission in the selected collective space; personal spaces
are excluded. Registration and governance confer no business-data access.

## Spaces and memberships

```mermaid
flowchart TB
    organization["Organization"] --> team["Team"]
    team --> project["Project"]
    organization -. "Governance only" .-> personal["Personal space"]

    classDef default fill:#F1F5F9,stroke:#64748B,color:#0F172A
```

Each team belongs to one organization, and each project to one team. People see
and use these spaces according to roles held directly on each space. The hierarchy
grants no child-space rights; see [Security](03-security.md).
Folders organize documents within a space; they do not create another access boundary.

## People in several organizations

One Fred installation can host several organizations. A person may hold roles in
several of them; governance decides. Each organization stays isolated: a person
sees and uses its spaces only through the roles held there. Signing in creates no
attachment, and platform administration roles are separate from organization
membership.

The profile menu selects the working organization when several are available.
Home and organization-scoped pages use that shared context to show accessible
spaces and the corresponding personal-space entry. Choosing an organization
changes navigation, not permissions.

The sidebar's compact dropdown lists Home first, then selectable personal, team,
project and organization spaces. Selecting the organization workspace requires
a direct Editor, Analyst, Owner or organization Admin role. A plain Member keeps
read access to its common resources through their teams and projects, without
opening the organization workspace. Platform roles grant no additional workspace.
Home is selected on `/home` and
its activity page; it is a dashboard destination, not a space. Team creation belongs
to the marketplace's Teams page for authorized users. The default login return
resumes the last accessible space in the working organization, or opens Home
without eligible history. Direct resource links keep their destination. Home and
Marketplace have fixed links at the bottom of the sidebar; opening Home explicitly
shows its summary without resuming a space.
Within an open space, Agents, Skills, Prompts,
Documents and Wiki form the primary navigation, subject to access and feature
availability. Knowledge bases and applications appear directly below when at
least one is accessible. Authorized space managers can create the first knowledge
base from settings. The profile opens personal activity; the marketplace contains
discovery and trends when configured. The same resource navigation applies to
every kind of space.

Collective resource views include the current space and its readable ancestors,
nearest first. Origin remains visible, and opening inherited content keeps the
current workspace. Content stays in its owning space; its management permissions
do not descend. Personal spaces have no inherited resource catalogue.

## Personal spaces

Any member of an active organization, team or project of the organization opens
Personal space to create it once; later openings reuse it. Every space role implies
that membership; a platform role alone does not qualify.
It has no projects, accepts no additional members and inherits no content rights
from the organization or teams. The organization can revoke the user's access.
Creating an account or organization does not automatically create a personal space.

When manual removal or SSO reconciliation ends organization membership, the
Control Plane records the departure for that person and organization. The
organization administrator sets the retention period (90 days by default)
or disables expiry. A return before retirement cancels the deadline.
The lifecycle worker rechecks membership and the deadline under the organization
lock before retiring that personal space. Cleanup covers its conversations,
attachments and documents. The account, other personal spaces and shared spaces
remain intact.

## Organization supervision

The organization admin opens **Organization supervision** from Administration.
These technical aggregates are part of the admin's mandate. The summary covers documents, processing, published results and direct role counts,
without exposing content or personal identities. Selecting a team opens its detail
in a side panel; Refresh reloads the summary and the open detail.

```mermaid
flowchart TB
    admin["Organization admin"] --> summary["Organization summary"]
    summary --> direct["Organization's<br/>own resources"]
    summary --> teams["Teams and<br/>their projects"]
    summary --> personal["Personal spaces<br/>combined"]

    classDef neutral fill:#F1F5F9,stroke:#64748B,color:#0F172A
    class admin,summary,direct,teams,personal neutral
```

Team details include their projects. Organization totals cover all teams,
regardless of the page consulted. Retired documents awaiting purge are counted
separately. Published counts describe recorded results, not live storage health.

## Platform administration

A platform admin creates an organization and names its admin and initial owner.
Those responsibilities do not automatically grant access to documents. Provisioning
can also import accounts, teams, projects and explicit roles together; the
[user journey](02.1-user-journeys.md) illustrates this setup.

The current API also lets a platform admin retire a space and its descendants,
beyond the agreed limited platform-admin remit: access closes first,
then cleanup follows. A scope containing documents cannot be retired through this
operation. User accounts are retained.

The [technical annex](A8-organizations.md) details membership rules, provisioning,
placement and cleanup contracts, with links to implementation references.
