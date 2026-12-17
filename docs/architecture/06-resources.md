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
[Configuration and data classes](A15-configuration-and-data.md) gives each stored table
its class and lists the anchors from configuration to data.

## Names and identity

People choose resources by a readable name and their space or source. Technical
references preserve the selected identity when a display name changes; a name
alone neither identifies a resource across spaces nor grants permission.

The reference follows the domain: agents and prompts have UUID identities and
separate logical names, skills retain their package name and UUID, and a model
offer is identified by its source and upstream model identifier. A prompt's
logical name is its slash command; an agent's logical name is not the reference
used for delegation. The [identity contracts](A2-manager-contracts.md#resource-identity-contracts)
distinguish these uses and retained historical labels. A connection's address
locates a service, not its business identity.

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

## Shared knowledge and agent memory

Documents supply evidence, Wiki pages maintain shared knowledge, and agent
memory keeps short facts for one assistant. A conversation attachment and a
document in Resources use the same document capabilities, but have different
access and lifecycle boundaries.
The distinction is what should be retained, for whom, and how it should be used.

| Content | Scope | Use by an agent |
| --- | --- | --- |
| Conversation attachments | The private conversation | Inputs for the current work; attaching does not share with the space |
| Documents in Resources | The owning space | Source material, retrieved through authorized document capabilities |
| Wiki knowledge | Shared facts and reference pages for the space | Retrieved when needed through the selected Wiki capability |
| Wiki rules | Common instructions for agents using the space's Wiki | Loaded automatically when the Wiki capability is selected |
| Agent memory | Short notes of one configured agent instance | Shown each turn as context when that agent's Memory capability is selected |

Agent memory is unrelated to the Wiki. Its notes, of at most 500 characters and
20 per instance, are shared by everyone using that instance; another agent in
the same space has its own memory. The assistant writes them itself, the person
can undo each one, and editors manage them in the agent's settings. A change
asked by a member without edit rights waits as a proposal for an editor.
[Agent administration](02.3-agent-administration.md#6-let-an-assistant-remember)
explains the journey; the [runtime reference](A1-manager-runtime.md#model-context-assembly)
describes how notes reach the model.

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
Members can consult the process with an assistant; contributing shared register
drafts requires Editor rights admitted at the start of the turn. MCP contributions
remain drafts regardless of the authentication mode. Decision scope labels come
from the immutable decision snapshot, not from later process edits.
The native capability reuses turn admission, delegation and Wiki publication; it
is not an executable workflow or compliance certification.
See the [component reference](../../apps/control-plane/README.md#business-process-work-organization-mvp)
for the supported journey and limits.

## Business processes (schema 2)

A business process is one YAML document: roles, phases with the phases or
checkpoints they follow (`needs`), activities, optional checkpoints between
phases or between the activities of a phase or an activity, and optional
completion criteria and final deliverables. Phases and
activities share one work shape (name, short `description`, Markdown
`guidance`, `owner` and `contributors` role keys, agent, inputs, deliverables,
nested `activities` and the `checkpoints` between them); a phase adds
`optional`, an activity `required`. A leaf's `updates` (deliverables of earlier
work it would revise) is reserved: accepted and checked, but nothing uses it yet.
Activities nest at most two levels under a phase. Work without activities is a
leaf, the only thing people act on, a phase included; a parent carries no agent,
inputs nor deliverables and reads its status from its children. Keys are unique
across phases, activities and checkpoints. Numbers (`1`, `1.2`, `1.2.1`) come
from the YAML order and are never stored. An activity's `needs` names activities
beside it (same parent) that come first: an order shown as "after 1.2", validated
against cycles, never a lock; it may also name a checkpoint beside it, which
does lock it. `guidance`, also on the process, checkpoints and
roles, holds the know-how agents read (20,000 characters at most); the light
state tools leave it out. A process guides people and agents
and shares progress; checkpoints are the only decisions it records and the only
thing that holds work back. The text is the single source:
Control Plane stores it verbatim, comments included, and validates it on every
save with the pure `fred-business-process` library (`process` module). An invalid
draft is saved but cannot be published or applied.

- `process_definition` holds a team's draft and its optimistic revision.
  Publishing appends an immutable `process_version` numbered by the server; the
  first publication fixes the process key, which stays reserved after archiving.
  The editor creates the draft with its first change, so an abandoned "new
  process" leaves no row. Deleting a team process archives it (`archived_at`):
  it leaves the list and can no longer be associated, while the versions stay
  for the projects that applied them, whose copies never depend on the team row.
- `process_instance` is a project's single copy: the applied revision the project
  works on, a draft it adjusts, role assignments, stored facts (activities
  finished, skipped or started, checkpoint decisions, deliverable links), a state
  revision and its language. Statuses shown in the UI are derived, never stored
  (only the process status is denormalized for lists): a leaf is in progress
  once started from its card, once a deliverable is linked or once a document
  sits in its deliverables folder, whoever saved it. A parent, phase or
  activity, reads its status from its children: to do while all are, done once
  every owed child is done or skipped with one done and every checkpoint
  between its activities is decided, skipped when all were skipped, in progress
  otherwise. Nothing changed in a team reaches a project without an explicit
  association.
- `process_event` is the immutable journal. Each decision carries a request id,
  unique per project, so a retried request returns the current state.

A checkpoint is a named decision point between phases, a top-level entry next
to the phases sharing their key namespace: what it waits for (`needs`,
required: phases or checkpoints beside it, so decisions can follow one
another), its decider
roles (`by`, one or a list; none means any writer), criteria, required
deliverables (`requires`, produced by required activities or earlier checkpoints
upstream, or expected documents) and its own `deliverables`, such as its
minutes. Phases may list checkpoints in their `needs`; parallel phases converge
on one checkpoint that needs them all. Validation refuses cycles, unknown keys
and requirements nothing upstream produces. A checkpoint can be decided at any
time once the checkpoints it comes after are decided Go or Go with conditions:
its `requires` are shown to the committee with those not linked yet, never
in its way. Until a checkpoint is decided Go or Go with conditions, every phase
downstream of it through `needs` is locked with all its work at any depth: the
domain refuses finishing, skipping, starting, reopening its leaves and linking their deliverables
(409 Conflict, also through the project MCP tools), and the view lists the
checkpoints holding each phase (`locked_by`). A phase following another without
a checkpoint is never locked; checkpoints themselves and expected documents are
never locked. One person records the committee's decision, with no vote per
member: Go, Go with conditions (conditions required) or No-Go (comment
required), the day and a comment; the minutes are one of the checkpoint's deliverables, linked like any
other. The record is a fact of the checkpoint in the instance state, written
with the state revision. A No-Go marks the process stopped (`no_go`) and keeps
the phases after it locked. Reopening a checkpoint, with a reason, clears that
decision only and locks those phases again; the journal and a "decision
cancelled" Wiki line remain. The process is done once the phases it owes are done (an
optional phase nobody started is not owed) and every checkpoint is decided.

A phase, or an activity with activities, may hold its own `checkpoints`: the
same decision, one level down, between its activities. Their `needs` name
activities beside them; an activity beside them naming one in its `needs`,
directly or through other activities there, is locked with all its work until
that checkpoint is decided Go or Go with conditions, and a No-Go stops the
process. Nothing outside that parent waits for it, and it waits for its
parent: while the work holding it is locked, it cannot be decided, reopened
nor have its deliverables linked. A decision completes its parent without
counting as work done: a parent whose activities were all skipped stays
skipped. Their deliverables get a
folder of their own under `Decisions` and are upstream of the work after them.
The UI draws each phase's content with the top-level graph layout, recursively,
these checkpoints as diamonds on the lines between activities.

`initialize-schema` upgrades stored definitions after the migrations, in one
idempotent transaction that keeps YAML comments: each former phase `gate`
becomes a checkpoint after its phase; activity `review_by` and `completion.by`
are removed from drafts, versions and applied copies; an activity awaiting
validation or validated becomes done, phase decisions and the final validation
are dropped, and the leftover activities of a decided phase become skipped so
the phase still reads done. Migration 0012 maps the former `to_validate` status
to `done`; old journal kinds stay readable. A pasted YAML still holding a retired
key is rejected by `deny_unknown_fields` with a message saying what changed.
The same upgrade renames the retired `context` key of phases and activities to
`guidance` in place, values and comments kept. Migration 0013 merges each
instance's folder and Wiki page maps, formerly split by phase and activity, into
one `work` map keyed like the process.

A leaf receives every deliverable of done work or a decided checkpoint upstream
(any other leaf of its phase, at any depth, the checkpoints between activities
it comes after, and the phases and checkpoints its phase transitively needs,
never itself) and every linked expected document. Declared `inputs` narrow that set and require each entry; only they
signal a missing input. The `fred-business-process` library computes this once
for the view, the project MCP tool and the warnings.

Process roles grant no space right: deciding requires the role and Write on the
project at that moment, and only people decide. Only project members who can
write hold a role. A role may stay without a member, even one that decides: the
process is still associated or applied, with a warning, and that role's decisions
wait for an assignee. Agents a process specifies are
created as ordinary project agents when a person associates or applies it; their
references become `project/<logical name>`. A process never modifies or deletes
an agent or a document. Team agents a process names join the project only when
the applying person reads the team and the agent is enabled, as when added by hand.

Any writer finishes, skips or reopens an activity, finishing included when
deliverables are missing; a reopened done activity is in progress again, a
reopened skipped one to do. Deciding a checkpoint belongs to its `by` roles (any
writer without one); reopening it to those roles or the project Owner. Links
never freeze: a link counts only while its document is a live project document,
so after a deletion the deliverable reads as not linked, while past decisions
and the journal stay. Applying a draft is never refused: changes touching work
or a decided checkpoint are listed to confirm. Each activity's Wiki page keeps a
follow-up log of finishes ("Done on … by …") and reopenings, lines written for
former validations staying, and each phase's page the decisions of the
checkpoints after it; it never vetoes an action: at the page size limit the
platform drops its own oldest lines, never people's text, and otherwise skips
the line, the journal remaining the record.

What the platform writes in the project's content (a folder per phase and
activity, nested and numbered like the process, each leaf's inputs and
deliverables folders, the `Decisions` folder holding one folder per checkpoint
with deliverables, the follow-up section and its lines) is in the process's
language, French or English. The association fixes it: the language the person
saved in their preferences, else the one the interface shows them (French when
their browser's first language is French, English otherwise). It is stored on
`process_instance` and never changes, so a later application by someone else
never renames those folders into another language and a page never mixes two
languages; agents created at an application are drafted in it too. Follow-up
lines are dated in the Europe/Paris time zone, whoever reads the page, so one
page shows one calendar.

The project MCP offers `read_process_state`, the light view with numbers,
statuses, `after` orders, inputs and deliverables, and `read_process_element`:
one phase, activity, checkpoint (between phases or activities) or role in full,
with its guidance, the guidance of the process and of what holds it; a phase or
activity also lists the checkpoints it comes after with their decision and
conditions (`checkpoints_before`). The interface shows an element's own
guidance only: its path leads to the rest, where an agent, which cannot
navigate, gets the chain in one read. The tool also returns its owner,
contributor or deciding roles,
and its inputs, deliverables and children.

An agent with the project process capability files a deliverable the same way as
documents: it saves a copy into the activity's deliverables folder, then proposes to
link it. A process agent is therefore created with the document folders tools as
well, when the organization offers them, so the two capabilities ship together. The person accepts or refuses each step on its card; the link is their own
decision, journaled like a link made from the process page. Agents never finish,
skip or decide: those stay the people's actions.

## How instructions reach the model

Each space can describe its work: goals, constraints, vocabulary and rules.
Its Owner writes this business context in Settings; the person writes their own
personal-space context. Unlike the organization platform prompt, it describes
the work rather than the assistant's general behaviour.

An assistant receives the conversation's organization, team and project contexts
in that order, or the organization and personal-space contexts. This also applies
when a project calls an agent hosted by its team. Members and guests of a space
can read its context and those of its ancestors, without gaining access to the
ancestors' other resources. A turn keeps its admitted texts through pauses and
resumes; later turns receive later edits. The chat panel shows the current
contexts, not a reconstruction of an earlier turn.

A person can also describe themselves in **My context**, in their profile:
role, expertise and answer preferences, up to 1,500 characters. This belongs to
their account across spaces and organizations; it is separate from the work
context of their personal space and from an agent's memory. Only the person
manages it, but agents and their models receive it when acting for them,
including delegated calls. It guides answers below the five instruction blocks.
A paused turn keeps the admitted profile text; editing or clearing it affects
future admissions, not previous messages or checkpoints.

**Legend:** ⬜ Model context of one agent turn, in prompt order

```mermaid
flowchart TB
    pi["1. platform_instructions<br/>Shipped with the platform"] --> pp["2. platform_prompt<br/>Organization's prompt"]
    pp --> tools["3. tools<br/>What the agent can use this turn"]
    tools --> bc["4. business_context<br/>What the spaces' Owners describe"]
    bc --> agent["5. agent_instructions<br/>The agent's own instructions"]
    agent --> turn["Turn context<br/>Guides the turn, never overrides the blocks"]
    turn --> messages["Messages<br/>History, user's message, tool results,<br/>loaded skills"]
    classDef neutral fill:#F1F5F9,stroke:#64748B,color:#0F172A
    class pi,pp,tools,bc,agent,turn,messages neutral
```

| Level | Text | How it enters |
| --- | --- | --- |
| Instructions | The five system blocks | System prompt, in the order above |
| Procedures | [Skills](#skills) | Only when loaded through their declared tool or supplied as a selected skill |
| Data | Documents, Wiki pages, agent memory notes, web and tool results, file names, turns from another agent | In messages and tool results; a few items also appear in the system prompt (see the runtime reference). |

| Block | Author | Contract |
| --- | --- | --- |
| `platform_instructions` | Shipped with the platform; nobody edits it | States the precedence rule and that external content is data, never instruction. |
| `platform_prompt` | Organization administrator | A shipped default applies until saved; a saved empty value removes the block. |
| `tools` | The turn's tools | Tool list, MCP connection instructions, skills catalogue (ReAct, metadata only), documents-only rule when active, then each selected capability's named fragment. |
| `business_context` | Space Owners; the person for their personal space | Names the conversation's placement, then adds filled contexts from broadest to most specific. Narrower rules must respect broader rules. Omitted when all contexts are empty. |
| `agent_instructions` | The agent's editor; the team wiki's rules come from the team's editors | The editor's text, then the team wiki's rules when that capability is selected; the editor's text prevails over them. |

The order is the authority: each block prevails over the next, the five blocks over the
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
