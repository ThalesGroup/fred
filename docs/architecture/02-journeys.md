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

The demo uses four business accounts in `firstname.lastname` format. A person
may hold several roles: the demo keeps the people simple while the
[roles annex](A11-roles.md) keeps each permission and responsibility explicit.

```mermaid
flowchart TB
    acme["Acme<br/>Alice: admin and owner"]
    bid["Bid<br/>Léa: owner<br/>Elena and Marta: editors"]
    cyber["Cybersecurity<br/>Marta: owner and sole member"]
    acme --> bid
    acme --> cyber

    classDef default fill:#F1F5F9,stroke:#64748B,color:#0F172A
```

| Person and username | Acme | Bid | Cybersecurity |
| --- | --- | --- | --- |
| **Alice Watson** (`alice.watson`) | `organization_admin`, `owner`, `editor`, `analyst` | - | - |
| **Léa Morel** (`lea.morel`) | `member` | `owner`, `editor`, `analyst` | - |
| **Elena Rossi** (`elena.rossi`) | `member` | `editor` | - |
| **Marta Silva** (`marta.silva`) | `member` | `editor` | `owner`, `editor`, `analyst` |

**Alice configures Acme's models, agents, capabilities and MCP connections.** Her
Owner role governs the available means; Editor permits content and agent
authoring where supported, and Analyst supplies the evaluation permissions.
Deployment credentials and service availability remain prerequisites, not rights
created by these grants.

Léa is the main account for the Bid journey. Elena and Marta collaborate on its
technical and security work. Marta also manages Cybersecurity, with explicit
Editor and Analyst grants there. No additional person or permission role is needed.

Every space role includes membership of that space. Team roles require Acme
membership but grant nothing in a sibling team. Alice's organization roles do
not give her access to Bid or Cybersecurity. The role distinctions and denied
operations can be checked with isolated test data, without extra demo personas.

The existing `admin` account bootstraps the platform and imports `acme.zip`.
It is not included in the ZIP and has no implicit business-content access. None
of the four business accounts has a platform role. The bundle creates Acme, Bid
and Cybersecurity, with English starter prompts and skills, but no documents,
projects or personal spaces. NOVA-DOC 2027 is created explicitly under Bid when
the tender journey reaches that step; personal spaces are created on demand.
