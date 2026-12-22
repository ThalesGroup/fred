# 2. Journeys

Journeys follow concrete scenarios to explain how Fred's architectural rules
work together. Each journey has its own subchapter and links to the relevant
domain chapters for the underlying rules.

| Subchapter | Reader's question |
| --- | --- |
| [2.1. User journeys](02.1-user-journeys.md) | How does a user go from first login to creating a folder? |
| [2.2. Document journey](02.2-document-journey.md) | How does a user import a PDF, follow processing and read the result? |
| [2.3. An assistant in a space](02.3-agent-administration.md) | How do authorization, assistant configuration and user's own conversation fit together? |

Follow chapter 2.3 from authorized offers to an assistant configured in a space,
then to a result in a user's own conversation.
Each journey explains its own scope; a conversation does not imply document search
or use of external tools.

## Example people and spaces

These fictional people and spaces are the only cast used by the examples and by the
demo provisioning bundle. Each person illustrates one rule; their rights come only
from the roles listed here. The [roles annex](A11-roles.md) defines each role.

```mermaid
flowchart TB
    acme["Acme (organization)<br/>Oscar: admin · Alice: owner · Léa: editor<br/>Carl, Bob, Elena, Carol: member"]
    research["Research (team)<br/>Carl: owner · Bob: editor<br/>Elena: analyst · Carol: member"]
    atlas["Atlas (project)<br/>Bob: owner, editor · Carol: editor"]
    globex["Globex (organization)<br/>Olivia: admin · Grace: owner, member<br/>Zoe: member"]
    support["Support (team)<br/>Grace: owner · Zoe: editor"]
    acme --> research --> atlas
    globex --> support

    classDef default fill:#F1F5F9,stroke:#64748B,color:#0F172A
```

| Person | Acme | Research | Atlas | What the example shows | Spaces they see |
| --- | --- | --- | --- | --- | --- |
| **Oscar** (`oscar`) | `organization_admin` | - | - | Technical admin: names Acme's owners. A member of Acme through that role. | Acme |
| **Alice** (`alice`) | `owner` | - | - | Acme's owner: manages models and created Research, naming Carl its owner. Every role includes membership, so she reads Acme. | Acme |
| **Léa** (`lea`) | `editor` | - | - | Maintains Acme's common resources but does not see Research: a role stays on its space. | Acme |
| **Carl** (`carl`) | `member` | `owner` | - | Research's owner: manages its members and created Atlas, naming Bob its owner. A member of Research through that role. | Acme, Research |
| **Bob** (`bob`) | `member` | `editor` | `owner`, `editor` | Contributes to Research. Holds two roles on Atlas. | Acme, Research, Atlas |
| **Elena** (`elena`) | `member` | `analyst` | - | Evaluates Research and does not see Atlas: a team role does not reach its projects. | Acme, Research |
| **Carol** (`carol`) | `member` | `member` | `editor` | Reader in Research, editor in Atlas: roles at different levels are independent. | Acme, Research, Atlas |

| Person | Globex | Support | What the example shows | Spaces they see |
| --- | --- | --- | --- | --- |
| **Olivia** (`olivia`) | `organization_admin` | - | The same technical admin role in another organization. | Globex |
| **Grace** (`grace`) | `owner`, `member` | `owner` | One person holding roles at two levels. | Globex, Support |
| **Zoe** (`zoe`) | `member` | `editor` | Globex content, invisible from Acme and the reverse. | Globex, Support |

The bundle also prepares three identities for manual setup: **Léa Morel**
(`lea.morel`), **Elena Rossi** (`elena.rossi`) and **Marta Silva**
(`marta.silva`). They have no platform roles or space memberships. Creating an
identity alone does not grant access to an organization. No Asteria organization,
team or project is provisioned by this bundle.

Every role includes membership of its space. Every team or project role above
rests on membership of the parent: Carl, Bob, Elena and Carol are members of
Acme, Grace and Zoe of Globex. That prerequisite grants nothing on the child.
Everyone may open a personal space. None of these people
holds a platform role; the platform account is bootstrapped separately. Model
connections in chapter 2.3 are deployment prerequisites, not another persona or
Fred role. The demo bundle creates these accounts, spaces and roles, and no
personal space.
