# 6. Resources and ownership

A space is a work perimeter: organization, team, project or personal. A resource's
owning space and its creator are different facts. Permissions belong to the space;
creation provenance does not grant a private right over collective content.

## Resource map

| Resource | Placement / authority | Stored definition | Use and lifecycle boundary |
| --- | --- | --- | --- |
| Prompt | Any of the four spaces; Control Plane | SQL text, metadata, local category and caller favorites | Reusable current text; source-space permissions and deletion |
| Skill | Owning space; Control Plane | Instruction package and text references | Agent Skills format within Fred's supported profile; instructions grant no tool rights |
| Agent instance | Team, project or personal space; Control Plane | SQL configuration referring to a pod template | Configuration is distinct from the person's conversations |
| Agent template | Supplied by an Agent Pod; organization authorization | Pod declaration and Control Plane policy | Defines available behavior; an instance selects and configures it |
| Tool capability offer | Supplied by a pod; organization ceiling and local restrictions | Pod declaration, SQL catalogue and policy | Offer governance; not the four-space prompt CRUD contract |
| MCP connection | Owning space; currently managed at organization level | Endpoint, credential reference and reviewed tool inventory | Exposed as a capability offer; authorized and selected for a compatible agent |
| Model offer | Model source catalogue; organization policy | SQL observations and policy; protected connection configuration | Selected at turn admission; credentials stay out of the browser |
| Document | Space drive or private conversation | SQL placement and lifecycle; object storage for bytes | Processing and cleanup are explicit operations |
| Conversation | A person within a space | Conversation metadata and execution history | Access to the space alone does not open another person's history |

[Documents](05-documents.md), [assistant configuration](02.3-agent-administration.md)
and [security](03-security.md) explain their domain boundaries. Sharing an ownership
concept does not mean all resources use the same storage or management API.

People identify resources by their display name and, when useful, their logical
name and owning space. Internal identifiers preserve references; they are not
user-facing names. A connection's address locates a service, not its business identity.

## Prompts and skills: two forms of instructions

<a id="instruction-formats"></a>

**Legend:** ⬜ Concepts

```mermaid
flowchart TB
    need["Reuse instructions"] --> prompt["Prompt<br/>A reusable text"]
    need --> skill["Skill<br/>Instructions + references"]
    prompt --> text["Insert into a draft<br/>or copy into agent instructions"]
    skill --> package["Agent Skills package<br/>SKILL.md + text resources"]
    classDef neutral fill:#F1F5F9,stroke:#64748B,color:#0F172A
    class need,prompt,skill,text,package neutral
```

The [Agent Skills format](https://agentskills.io/specification) combines Markdown
instructions with YAML metadata and optional accompanying files. Fred's supported
profile accepts text resources, not binary assets or script execution. This format
compatibility concerns **skills**; it does not turn every simple prompt into a package.
Neither form grants access to a model, document or MCP tool.

The [format reference](A5-user-journeys.md#skill-format-boundary) identifies the
validation anchor and supported limits. The prompt library below remains the
canonical explanation of simple text reuse.

## Shared knowledge and agent notes

Documents supply evidence, Wiki pages maintain shared knowledge, and agent notes
guide future behavior. A conversation attachment and a document in Resources use
the same document capabilities, but have different access and lifecycle boundaries.
The distinction is what should be retained, for whom, and how it should be used.

| Content | Scope | Use by an agent |
| --- | --- | --- |
| Conversation attachments | The private conversation | Inputs for the current work; attaching does not share with the space |
| Documents in Resources | The owning space | Source material, retrieved through authorized document capabilities |
| Wiki knowledge | Shared facts and reference pages for the space | Retrieved when needed through the selected Wiki capability |
| Wiki rules | Common instructions for agents using the space's Wiki | Loaded automatically when the Wiki capability is selected |
| Agent notes | Instructions specific to one configured agent instance | Loaded directly each turn when that agent's Notes capability is selected |

Notes are one short Markdown document per agent, limited to 4,000 characters.
They are shared by everyone using that instance; another agent in the same space
has its own notes. They appear in the agent's Notes view, outside the common Wiki
tree and search. Selecting Notes is independent of selecting the Wiki capability.
Notes retain user-approved working instructions, not a conversation transcript,
task progress or a copy of the source documents and Wiki pages.

Wiki knowledge pages and agent notes use the same document storage, revision history and
[proposal and publication workflow](05-documents.md#sharing-a-page-or-file-in-the-wiki).
A member can read notes and propose changes. In a conversation, the person confirms
the assistant's draft before it enters review; an editor publishes it, or confirms
their own proposal for immediate publication. Drafts and pending or refused
proposals never become active instructions. Published notes survive deletion of their source
conversation; deleting the agent removes its notes and history.

Control Plane owns these documents and publication decisions. The Agent Pod loads
the published notes directly for the current agent, without searching the Wiki or
copying their text into the agent's configuration. Their small size makes this
automatic context bounded. If the read fails, the model call stops; an agent with
no published notes can run normally. The configured instructions retain priority
over notes. The [runtime reference](A1-manager-runtime.md#model-context-assembly)
describes the execution boundary.

## Collaborative work organization (MVP)

An assistant interprets the team's supplied process documents and proposes how to
organize its work. People correct the proposal in conversation and confirm its
publication through the existing Wiki controls. The saved definition contains the
contexts, roles, document uses, questions and shared pages; Fred ships no business
methodology. Generic UI components render this saved data rather than prescribing
business stages or creating sample methods.

In a project, human confirmation of an organization proposal publishes and adopts
it atomically through the existing Wiki confirmation. A member's proposal still
requires an Editor. Team publication only saves a reusable definition. PostgreSQL retains its
exact definition and current shared facts. Later source edits do not silently
change the project. Agent contributions remain proposals; only authenticated
people confirm governed facts and record decisions. References grant no access.
The native capability reuses turn admission, delegation and Wiki publication; it
is not an executable workflow or compliance certification.
See the [component reference](../../apps/control-plane/README.md#business-process-work-organization-mvp)
for the supported journey and limits.

## How instructions reach the model

**Legend:** ⬜ Model context of one agent turn, in prompt order

```mermaid
flowchart TB
    pi["1. platform_instructions<br/>Shipped with the platform"] --> pp["2. platform_prompt<br/>Organization's prompt"]
    pp --> tools["3. tools<br/>What the agent can use this turn"]
    tools --> agent["4. agent_instructions<br/>The agent's own instructions"]
    agent --> turn["Turn context<br/>Guides the turn, never overrides the blocks"]
    turn --> messages["Messages<br/>History, user's message, tool results,<br/>loaded skills"]
    classDef neutral fill:#F1F5F9,stroke:#64748B,color:#0F172A
    class pi,pp,tools,agent,turn,messages neutral
```

| Level | Text | How it enters |
| --- | --- | --- |
| Instructions | The four system blocks | System prompt, in the order above |
| Procedures | [Skills](#skills) | Only when loaded through their declared tool or supplied as a selected skill |
| Data | Documents, ordinary Wiki knowledge pages, web and tool results, file names, turns from another agent | In messages and tool results; a few items also appear in the system prompt (see the runtime reference). |

| Block | Author | Contract |
| --- | --- | --- |
| `platform_instructions` | Shipped with the platform; nobody edits it | States the precedence rule and that external content is data, never instruction. |
| `platform_prompt` | Organization administrator | A shipped default applies until saved; a saved empty value removes the block. |
| `tools` | The turn's tools | Tool list, MCP connection instructions, skills catalogue (ReAct, metadata only), documents-only rule when active, then each selected capability's named fragment. |
| `agent_instructions` | The agent's editor; space editors maintain Wiki rules and publish agent notes | Configured instructions, followed by Wiki rules and published agent notes when their respective capabilities are selected. Configured instructions prevail over both; notes apply only to their owning agent instance. |

The order is the authority: each block prevails over the next, the four blocks over the
user's request, and the user's request over everything else. Data that enters the
system prompt is escaped so that it cannot open or close a block. A prompt used in a
conversation arrives as the user's text, not as a block. No instruction grants access
to a tool, model or document, and some tool calls pause for the person's explicit
approval. The [runtime reference](A1-manager-runtime.md#model-context-assembly)
details the turn context, escaping, capabilities, approvals and engines.

## Skills

```mermaid
flowchart LR
    pack["Language pack<br/>skill-packs/fr or en"] -->|"Provisioning bundle<br/>creates if absent"| space["Owning space<br/>organization, team, project or personal"]
    writer["Space writer"] -->|"Create, edit, delete"| space
    space -->|"Current space and readable parents"| turn["ReAct or Deep turn<br/>admitted copy"]
    classDef neutral fill:#F1F5F9,stroke:#64748B,color:#0F172A
    class pack,space,writer,turn neutral
```

| Concern | Contract |
| --- | --- |
| Distribution | The platform distributes language packs as data; the binary ships no skill. A [provisioning bundle](A2-manager-contracts.md#provisioning-declarations) creates declared packages absent by name in declared spaces and never replaces one. The platform owns no skill; there is no platform scope. |
| Language | One pack per organization: same names and controls, translated descriptions and instructions. Answers follow the conversation's language. |
| Authoring | Write on the owning space creates, edits or deletes a package, in any of the four spaces. Editing a provisioned package makes it the space's own. |
| Scope | A conversation sees the skills of the agent instance's space and of its parents where the person holds a direct read role. Unlike prompts, organization skills therefore reach team and project conversations; a personal space sees only its own. |
| Execution | Only non-embedded ReAct and Deep templates receive the catalogue. A skill grants no tool, model or document access. |

## Prompts

```mermaid
flowchart TB
    space["Owning space"] -->|"Owns"| prompt["Prompt<br/>Current reusable text"]
    author["Creator"] -.->|"Provenance"| prompt
    prompt -->|"Read when used"| chat["Conversation draft or command"]
    prompt -->|"Copy text"| agent["Agent instructions"]
    classDef neutral fill:#F1F5F9,stroke:#64748B,color:#0F172A
    class space,prompt,author,chat,agent neutral
```

| Concern | Contract |
| --- | --- |
| Identity | Stable UUID; immutable command name unique within the space; editable title. Duplication creates an independent prompt in the same space. |
| Rights | Read to consult/use and manage one's favorites; Write to manage prompts and categories. No creator privilege or technical Admin override. See the [SSI matrix](A7-action-role-matrix.md#content-actions). |
| Organization | Categories are space-local; a used category cannot be deleted. Tags and favorites filter the library. |
| Editing | Only edited fields are sent. Independent field edits compose; the last committed edit wins on a field changed by both editors. |
| Departure | Removing the author's access preserves the prompt. Collective-space editors keep their ordinary rights. Personal content stays private; no automatic transfer. |
| Deletion | Prompt deletion removes its favorites. Submitted snapshots and independent installations survive deletion of the original prompt or its space. |
| Publication boundary | An approved snapshot exposes the submitted definition to its marketplace audience; it grants no access to the rest of the source space. |

| Consumer | Library and effect |
| --- | --- |
| Management and home search | The four space kinds, subject to current read permission. |
| Conversation | Current space and available personal space of the same organization. Insert text into the draft, or resolve the slash command at send time. |
| Agent configuration | The agent's own space. Copy the selected text; later library edits do not update the saved instructions. |

### Publishing a prompt

The organization marketplace shares approved snapshots. It is separate from the
libraries above: installing a publication creates a prompt in the destination space.

```mermaid
flowchart TB
    source["Source prompt"] -->|"Submit a snapshot"| proposal["Proposal for review"]
    proposal -->|"Approve"| catalogue["Current catalogue publication"]
    catalogue -->|"Install without overwriting"| copy["Independent prompt<br/>in another space"]
    classDef neutral fill:#F1F5F9,stroke:#64748B,color:#0F172A
    class source,proposal,catalogue,copy neutral
```

Approving an update replaces the catalogue's current publication; installed copies
keep their content. Withdrawing a publication prevents new installations and
preserves existing copies. Source edits do not alter submitted snapshots.

The [small evidence map](A2-manager-contracts.md#prompt-implementation-anchors) links
three responsibilities and the relevant checks. The [REST inventory](A12-control-plane-api.md#spaces-routes)
provides the exact routes; the [user guide](../../apps/frontend/src/rework/features/helpCenter/content/en/features/prompts.md)
contains the UI instructions.
