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

The Acme demo has seven fictional people and two teams. Usernames follow
`lastname.firstname`. Their rights come only from the roles listed here; the
[roles annex](A11-roles.md) defines each role.

```mermaid
flowchart TB
    acme["Acme (organization)<br/>Oscar: admin · Alice: owner"]
    research["Research (team)<br/>Carl: owner · Bob: editor"]
    bid["Bid (team)<br/>Léa: owner, editor<br/>Elena, Marta: editor"]
    acme --> research
    acme --> bid

    classDef default fill:#F1F5F9,stroke:#64748B,color:#0F172A
```

| Person and username | Acme | Research | Bid | What the example shows |
| --- | --- | --- | --- | --- |
| **Oscar Reyes** (`reyes.oscar`) | `organization_admin` | - | - | Technical administration of Acme; no role in its teams. |
| **Alice Watson** (`watson.alice`) | `owner` | - | - | Manages Acme's models and teams; ownership does not grant content write access. |
| **Carl Weber** (`weber.carl`) | `member` | `owner` | - | Manages Research and its members. |
| **Bob Rigg** (`rigg.bob`) | `member` | `editor` | - | Contributes documents and assistants to Research. |
| **Léa Morel** (`morel.lea`) | `member` | - | `owner`, `editor` | Manages Bid and contributes to its content. |
| **Elena Rossi** (`rossi.elena`) | `member` | - | `editor` | Contributes to Bid. |
| **Marta Silva** (`silva.marta`) | `member` | - | `editor` | Contributes to Bid. |

Every role includes membership of its space. Team roles rest on membership of
Acme; that prerequisite grants nothing on another team. Research is the space
for the ArxivAI corpus; Bid is the space for the collaborative tender scenario.
The bundle creates neither documents nor projects. A project such as Atlas in
the architecture examples is created explicitly under Research, with Bob as
owner and editor; NOVA-DOC is created manually under Bid during its demo.

Everyone may open a personal space. None is created during import. None of these
people holds a platform role; the platform administrator is bootstrapped
separately. Model connections in chapter 2.3 are deployment prerequisites,
not another persona or Fred role.
