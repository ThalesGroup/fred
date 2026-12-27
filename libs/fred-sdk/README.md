# fred-sdk

`fred-sdk` is the authoring library for what you add to Fred: **agents** (ReAct,
Graph, Team, Deep), their tools, and **Knowledge Bases** that keep a team's
library in sync with an outside source. It depends on no running platform
service and stays importable on a bare laptop.

---

## Where `fred-sdk` fits

```
fred-pod                    configuration, identity, naming
└── fred-sdk                authoring contracts            ← this package
    ├── [knowledge-base]    + the workflow engine          → a Knowledge Base pod
    └── [agents]            + fred-core, langchain, langgraph
        └── fred-runtime    execution, MCP, model routing  → an agent pod
```

Agent and Knowledge Base logic belongs here. Infrastructure wiring (database,
MCP connections, Keycloak, object storage) belongs in `fred-runtime`. What a
pod is, and which package each kind installs:
[fred-pod](https://github.com/ThalesGroup/fred/tree/swift/libs/fred-pod).

---

## Installation

```bash
pip install fred-sdk[agents]          # agent authoring
pip install fred-sdk[knowledge-base]  # a Knowledge Base pod
```

The base install carries only configuration, identity and the plain contract
models, so a Knowledge Base pod never pulls in the agents platform; `[agents]`
adds `fred-core`, langchain and langgraph on top.

Requires Python 3.12.

---

## Capability default activation

A native capability may declare `supports_default_activation=True` when empty
agent and stored configuration are usable without uploads, save-time enrichment
or preparation. The registry rejects required fields, required assets and models
that do not accept `{}`. Optional configuration remains editable. The owner must
also guarantee that default execution needs no preparation; for example, the
PowerPoint builder uses its bundled template until an uploaded template is selected.
A capability needing the optional web research service declares
`default_activation_services=("web_research",)`; the pod advertises aptitude only
when that service is configured. This flag grants no permission: Control Plane
owns authorization and selection. MCP capabilities cannot opt in.

Capabilities that stage edits can prepare immutable objects with
`prepare_turn_publication`, then publish their final references through
`publish_turn` in the runtime's fenced history transaction. Publication performs
SQL work only; model calls and object transfers stay outside that transaction.
`persist_turn_options=True` retains typed composer targets on the exchange opening
for interrupted-turn continuation. These saved choices grant no authority; each
request still passes native admission. Both contracts are optional for capabilities
that do not need them.

## Agent types

### Native local chat tools

Fred ships a small set of native rendering tools in
`fred_sdk.support.builtins.catalog`. Each `BuiltinToolSpec` has one stable
tool ref, argument model, description, `LOCAL` handler, and optional output
part model. `geo_render_points` and `chart_render` use this declaration;
ReAct, Deep, and Graph discover them without agent-specific registration or
an application tool invoker. A Graph node can call them with
`context.invoke_tool(tool_ref, payload)`, and a Python-authored tool can call
them with `ctx.invoke_tool(tool_ref, **payload)`.

Add a new pure rendering tool by defining its Pydantic arguments and part,
returning a `ToolInvocationResult` from its handler, and adding one catalog
entry. The runtime registers its part in the `UiPart` union at boot and
rejects duplicate part kinds. Do not edit the frozen union literal in
`contracts/context.py`; the frontend still needs a renderer for the new
part kind. Tools that call platform services keep the `TOOL_INVOKER` backend.

### ReAct agent

Tool-calling assistant backed by a ReAct loop. The most common agent type.

```python
from fred_sdk import ReActAgent, ToolContext, ToolOutput, tool

@tool("acme.weather.current", description="Get the current weather for a city.")
async def get_weather(context: ToolContext, city: str) -> ToolOutput:
    # call an external API here
    return context.text(f"It is sunny in {city}.")

class WeatherAgent(ReActAgent):
    agent_id: str = "acme.weather.assistant"
    role: str = "Weather assistant"
    description: str = "Answers weather questions with the get_weather tool."
    system_prompt_template: str = "You are a helpful weather assistant."
    tools = (get_weather,)

WEATHER_AGENT = WeatherAgent()  # what a pod's registry holds
```

`agent_id` is a contributed name: a dotted name under a prefix you own.

---

### Graph agent

Deterministic workflow with typed state. Nodes are Python functions; edges and
conditional routes are declared in `GraphWorkflow`.

```python
from pydantic import BaseModel
from fred_sdk import GraphAgent, GraphNodeContext, GraphWorkflow, StepResult, typed_node

class EchoInput(BaseModel):
    message: str

class EchoState(BaseModel):
    latest_user_text: str = ""
    final_text: str | None = None      # the answer the user sees

@typed_node(EchoState)
async def echo(state: EchoState, context: GraphNodeContext) -> StepResult:
    return StepResult(state_update={"final_text": f"You said: {state.latest_user_text}"})

class EchoAgent(GraphAgent):
    agent_id: str = "acme.samples.echo"
    role: str = "Echo"
    description: str = "Repeats the message back, in one graph step."
    input_schema = EchoInput
    state_schema = EchoState
    input_to_state = {"message": "latest_user_text"}
    workflow = GraphWorkflow(entry="echo", nodes={"echo": echo})
```

A node returns a `StepResult`; `route_key` picks the next node among the
`routes` declared in `GraphWorkflow`, and `edges` chain nodes unconditionally.

Graph workflow primitives available from `fred_sdk`:

| Primitive               | What it does                                                        |
| ----------------------- | ------------------------------------------------------------------- |
| `typed_node`            | Decorator — turns a function into a typed graph node                |
| `GraphWorkflow`         | Declares nodes, edges, and conditional routes                       |
| `StepResult`            | What a node returns: a state update and an optional `route_key`     |

The `*_step` functions are helpers you call **inside** a node, with its
`context`:

| Helper                  | What it does                                                        |
| ----------------------- | ------------------------------------------------------------------- |
| `model_text_step`       | Calls the model and returns its text                                |
| `structured_model_step` | Calls the model and returns a parsed Pydantic object                |
| `intent_router_step`    | Classifies the request and returns a `StepResult` routed on it      |
| `choice_step`           | Pauses for a human choice and returns the chosen id (HITL)          |
| `finalize_step`         | Builds the node result that ends the graph with its final text      |

`context.invoke_model` and `context.invoke_structured_model` accept
`image_document_uids=(...)` for explicit image selection, or
`include_turn_images=True` to include images submitted with the current turn.
Both default to no images. The managed runtime checks the admitted document
scope and model's vision support, reads bounded published previews, and keeps
pixels out of graph state. Pass document identities, never image bytes or URLs.

---

### Team agent

Multi-agent composition. A coordinator routes or sequences work across members.

```python
from fred_sdk import TeamAgent, AgentSpec

class SupportRouter(TeamAgent):
    agent_id: str = "acme.support.router"
    role: str = "Support request router"
    description: str = "Routes support requests to the right specialist."
    mode = "route"
    coordinator_instructions = "Pick the right specialist based on user intent."
    members = (
        AgentSpec(name="Billing", role="Billing questions", agent_ref="acme.billing.agent"),
        AgentSpec(name="Technical", role="Technical issues", agent_ref="acme.technical.agent"),
    )
```

Three modes:

| Mode         | Behaviour                                                                           |
| ------------ | ----------------------------------------------------------------------------------- |
| `sequential` | Members run in order; each is an inline LLM call                                    |
| `dynamic`    | A coordinator LLM decides who runs next after each member                           |
| `route`      | A coordinator LLM picks exactly one registered agent and delegates the full request |

Child agents used as `agent_ref` targets should set `public = False` so they are
not exposed as top-level models in Open WebUI or other OpenAI-compatible frontends.

---

### Deep agent

Extended ReAct variant with a built-in planning step. Inherits the full ReAct
authoring surface; the planning engine is wired by the runtime.

```python
from fred_sdk import DeepAgentDefinition, ReActPolicy

class ResearchAgent(DeepAgentDefinition):
    agent_id: str = "acme.research.deep"
    role: str = "Research assistant"
    description: str = "Plans multi-step research before answering."
    system_prompt_template: str = "Break the request into steps, then answer."

    def policy(self) -> ReActPolicy:
        return ReActPolicy(system_prompt_template=self.system_prompt_template)
```

---

## Tool authoring

A tool is a module-level `async` function decorated with `@tool` and listed in
the agent's `tools = (...)`. Its first parameter is always the `ToolContext`;
the others are its inputs, and their type annotations become the schema the
model sees.

Synchronous handlers are also supported: Fred runs them in LangChain's shared
executor with copied context variables, so blocking I/O does not stall the event
loop. Use `async def` for handlers that need the runtime event loop or async
clients. Cancellation stops awaiting a synchronous handler; it cannot terminate
its running thread or undo side effects, and Fred does not replay the call.

```python
from fred_sdk import ToolContext, ToolOutput, tool

@tool("acme.docs.search", description="Search the team's documents for a query.")
async def search_docs(context: ToolContext, query: str) -> ToolOutput:
    result = await context.invoke_tool("knowledge_search", query=query, top_k=5)
    if not result.sources:
        return context.error("No documents found.")
    return context.text(f"Found {len(result.sources)} passages.")
```

`ToolContext` is how a tool uses Fred without touching the runtime: call
other tools (`invoke_tool`), read the agent's settings (`config`), read and
write files (`read`, `write`, `ls`), and answer (`text`, `json`, `error`,
`link`). The user's identity and token stay inside the runtime.

---

## Human-in-the-loop (HITL)

A graph node pauses for the user with `choice_step`. The run is checkpointed,
and the node resumes with the chosen id once the user answers; route on it
with `route_key`.

```python
from fred_sdk import GraphNodeContext, HumanChoiceOption, StepResult, choice_step, typed_node

@typed_node(TransferState)
async def confirm_transfer(state: TransferState, context: GraphNodeContext) -> StepResult:
    choice = await choice_step(
        context,
        stage="confirm_transfer",
        title="Confirm transfer",
        question=f"Transfer {state.amount} EUR?",
        choices=[
            HumanChoiceOption(id="confirm", label="Yes, confirm"),
            HumanChoiceOption(id="cancel", label="No, cancel"),
        ],
    )
    return StepResult(route_key="confirmed" if choice == "confirm" else "cancelled")
```

The bank transfer sample in `fred-samples` has two such gates.

---

## MCP server references

Declare which capabilities or MCP servers an agent needs. The runtime wires them.

```python
from fred_sdk import MCPServerRef, ReActAgent

class DocumentAgent(ReActAgent):
    agent_id: str = "acme.docs.assistant"
    role: str = "Document assistant"
    description: str = "Answers from the team's documents."
    system_prompt_template: str = "Answer from the documents you find."
    default_mcp_servers: tuple[MCPServerRef, ...] = (MCPServerRef(id="document_access"),)
```

Built-in MCP server constants:

| Constant                                   | Connects to                   |
| ------------------------------------------ | ----------------------------- |
| `MCP_SERVER_KNOWLEDGE_FLOW_TABULAR`        | Tabular data / CSV            |

---

## Built-in tool references

Pre-built platform tools use underscore names without any implementation in the
agent. Import the published constants for declarations and direct SDK calls.
Older dotted built-in references are accepted as aliases. Prompt instructions
should describe the desired capability or name a tool from the available tools
for that request.

```python
from fred_sdk import TOOL_REF_KNOWLEDGE_SEARCH, ReActAgent, ToolRefRequirement

class SearchAgent(ReActAgent):
    agent_id: str = "acme.docs.search"
    role: str = "Search assistant"
    description: str = "Finds passages in the team's documents."
    system_prompt_template: str = "Search before you answer."
    declared_tool_refs: tuple[ToolRefRequirement, ...] = (
        ToolRefRequirement(tool_ref=TOOL_REF_KNOWLEDGE_SEARCH),
    )
```

| Constant                                 | What it does                                  |
| ---------------------------------------- | --------------------------------------------- |
| `TOOL_REF_KNOWLEDGE_SEARCH`              | Semantic/hybrid search over indexed documents |
| `TOOL_REF_READ_IMAGE`                    | Read an admitted conversation image           |
| `TOOL_REF_GEO_RENDER_POINTS`             | Render geographic points on a map             |
| `TOOL_REF_TRACES_SUMMARIZE_CONVERSATION` | Summarize conversation traces                 |

`read_image(document_uid=...)` selects an available image within the turn's
document scope. Its result carries an `image_reference` with document/content
identities, name and MIME type; pixels are transient model input, not tool output.
The managed runtime provides the reader and enforces the five-image bound.

`geo_render_points` is available to ReAct, Deep, and Graph agents without a
declaration or tool invoker. Call it with a non-empty `points` list containing
`latitude` and `longitude`; the result carries a typed `GeoPart` for the chat.
Points are shown individually by default. Set `connect_as_zone=true` only when
the user requests a zone, with at least three distinct, non-collinear GPS
coordinates in any order. The tool computes and closes a contour through every
distinct coordinate and keeps the named point markers.
Agents with corpus access can retrieve selected coordinates through
`knowledge_search`; this tool does not search documents or infer missing GPS data.

SDK-owned rendering tools use `BuiltinToolSpec` with `backend=LOCAL`, a
`local_handler` returning `ToolInvocationResult`, and an `output_part` model.
ReAct, Deep, and Graph discover local specs from the built-in catalog without
tool-specific runtime branches. At pod startup, the capability registry adds
their output part types to `UiPart`; each part kind still needs a chat renderer.

---

## Testing your nodes offline

Graph nodes reach the model and sub-agents through two calls: `context.invoke_agent(...)`
and `context.invoke_structured_model(...)` (used by `structured_model_step`).
`fred_sdk.testing` ships `FakeGraphNodeContext`, a double covering exactly
those two, so a node's business logic can be tested without a real model or a
real sub-agent.

`invoke_agent` addresses a code definition, not an instance UUID. Weaver's local
adapter keeps the current admission and allows only that same definition and
instance. For another managed instance, use the agent-delegation capability:
it sends a brief and obtains separate admission and history. The SDK invoker
port remains available for adapters with other deployment contracts.

```python
from typing import cast
from fred_sdk import AgentInvocationResult, GraphNodeContext
from fred_sdk.testing import FakeGraphNodeContext

context = FakeGraphNodeContext(
    agent_result=AgentInvocationResult(
        agent_id="my.specialist.agent", structured={"trust": "high"}
    ),
    structured_results={"intent": "question_cloud_general"},
)
result = await my_node(state, cast(GraphNodeContext, context))

assert context.agent_calls[0]["agent_id"] == "my.specialist.agent"
```

A call you did not configure raises `AssertionError` immediately, so an
under-specified test fails loudly instead of silently returning `None` into
your node's logic.

---

## Running an agent

`fred-sdk` defines agents; `fred-runtime` executes them. A pod serves a
registry of agent instances:

```python
# main.py
from fred_runtime.app import create_agent_app, load_agent_pod_config

REGISTRY = {WEATHER_AGENT.agent_id: WEATHER_AGENT}

app = create_agent_app(registry=REGISTRY, config=load_agent_pod_config())
```

The full pod setup is in the
[fred-runtime README](https://github.com/ThalesGroup/fred/tree/swift/libs/fred-runtime),
and [fred-samples](https://github.com/fred-agent/fred-samples/tree/swift/agents)
is a working pod with several agents.

---

## Knowledge Bases — beta

`fred_sdk.knowledge_base` tells Fred where a team's documents come from and how to
keep them current: declare an identity and configuration fields, write one async
handler, call `knowledge_base_main(kb)`. Fred supplies the destination library, a
workload identity and a cadence; the handler owns discovery, replay-safe writes and
explicit retractions — Fred never infers a deletion from absence.

```python
from fred_sdk.knowledge_base import (
    DocumentPublisher, FieldSpec, KnowledgeBase, KnowledgeBaseReconciliation,
    KnowledgeBaseRunContext, KnowledgeBaseRunOutcome, KnowledgeBaseSyncResult,
    knowledge_base_main,
)

kb = KnowledgeBase(
    id="acme.notes.hello",
    version="1.0.0",
    name="Hello notes",
    description="Keeps one note in the team's library.",
    configuration_fields=[
        FieldSpec(key="greeting", type="string", title="Greeting",
                  description="Text of the note.", default="Hello"),
    ],
)

@kb.synchronize
async def synchronize(context: KnowledgeBaseRunContext) -> KnowledgeBaseSyncResult:
    text = str(context.configuration.get("greeting") or "Hello")
    async with DocumentPublisher.for_run(context) as publisher:  # this run's library
        handle = await publisher.publish(
            relative_path="hello.md", content=f"# {text}".encode(), version=text
        )
        outcome = await publisher.wait(handle.task_id)
    return KnowledgeBaseSyncResult(
        outcome=KnowledgeBaseRunOutcome.succeeded if outcome.succeeded
        else KnowledgeBaseRunOutcome.failed,
        reconciliation=KnowledgeBaseReconciliation.complete,
        discovered=1,
        created=int(handle.created),
        updated=int(not handle.created),
    )

if __name__ == "__main__":
    raise SystemExit(knowledge_base_main(kb))  # the `publish` and `run` commands
```

`reconciliation` says what the run may conclude from an absence: `complete`
(it listed the whole source, so what is gone was removed), `partial` (a bounded
or incremental pass — act only on explicit deletions) or `up_to_date` (it proved
nothing changed and wrote nothing; refused next to any write).

`DocumentPublisher.for_run(context)` opens the run's library as the pod, with
the configuration the pod started with. Weaver requires an admitted run and
submits documents through Control Plane; Swift uses `knowledge_flow_url` and
raises `KnowledgeFlowNotConfigured` when it is absent.
A write is accepted at once and ingested by Fred afterwards, `wait` follows it
to its end, and `documents()`
reads back what the library holds so a run can reconcile against it. A source
that can say what changed since a version (a Git revision) keeps that version in
Fred with `record_source_version()` and reads it back with `source_version()`.
Install `fred-sdk[knowledge-base]`. Collector examples live in
[fred-samples](https://github.com/fred-agent/fred-samples/tree/swift/knowledge-bases).
Their Swift configuration needs adaptation for Weaver.

For Weaver, explicitly set `knowledge_base.protocol: weaver` in the existing
`configuration.yaml`; the SDK default remains `swift`. Provision a dedicated
collector identity and deployment per organization. Before deploying, the
organization Owner registers its `app.runtime_id` and workload identity in Fred.
The `publish` command declares definitions; it neither deploys the collector nor
authorizes their use. After authorization, a space Owner creates a collection.
The `run` command serves Temporal work: Control Plane admits each run and supplies
its collection configuration and document destination. The handler consumes that
context; workload authentication alone grants no arbitrary space access.
Approved source credential references resolve locally through
`knowledge_base.secret_bindings`, which names secret environment variables.
Use the existing [registration procedure](../../docs/architecture/08-operations.md#organization-owned-applications-and-knowledge-bases)
and [collector chart](../../deploy/charts/knowledge-base/README.md) for configuration
and deployment. These SDK contracts and examples do not establish end-to-end
acceptance of a collector in a target installation.

A Knowledge Base acts as a workload, so it needs a deployment that authenticates
and a confidential client of its own. A pod started without its client secret and
realm fails immediately, naming what it lacks. A stack running with authentication
off cannot host one — including for local development.

**Metrics and logs come with the SDK; you write no code for them.** Name the pod
with `app.runtime_id` in its `configuration.yaml` (a lowercase slug, chosen by
whoever deploys it — the pod refuses to start without one). Every run, every call
a run makes to Fred and every ingestion wait is then measured as `fred_kb_*` series labelled
`service=<runtime_id>`, served read-only on `observability.kpi.prometheus` (port
9000, loopback until bound outward), and every log line is JSON on standard
output carrying the same `service` (`observability.logs.format: text` for a
terminal). To count something of your own, use `prometheus_client` as usual: the
same endpoint serves it. Never label a series with a team, an instance or a
document. Issue totals are computed automatically before warning/error details
are limited to 50 per severity; `issue_counts` preserves these totals when a
result is serialized and reconstructed. Metric definitions are implemented in
[`fred_sdk/knowledge_base/telemetry.py`](fred_sdk/knowledge_base/telemetry.py).

**This surface is beta: pin your `fred-sdk` version, as it may change between beta
releases.** In Weaver, a collection's source configuration and placement are
immutable; schedule and pause remain editable. Control Plane exposes run history
and manual triggering. The SDK reports bounded results, excluding free-form
summaries, warning/error details and custom metrics from the completion payload.
A relative path is the document key, so a rename reads as a delete plus an add.
Collection deletion follows the managed folder retirement lifecycle described in
the registration procedure above.

The label applies to Knowledge Bases only, not to this SDK's agent APIs.

---

## Related packages

| Package        | PyPI                                           | Role                                                                     |
| -------------- | ---------------------------------------------- | ------------------------------------------------------------------------ |
| `fred-pod`     | [pypi](https://pypi.org/project/fred-pod/)     | What every pod shares — configuration, identity, naming                  |
| `fred-core`    | [pypi](https://pypi.org/project/fred-core/)    | The agents platform — stores, model providers, logging, observability    |
| `fred-sdk`     | [pypi](https://pypi.org/project/fred-sdk/)     | This package                                                             |
| `fred-runtime` | [pypi](https://pypi.org/project/fred-runtime/) | Agent execution, platform adapters and the pod factory                   |

---

## License

[Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0).


### Execution space

`RuntimeContext.space_id` is the requested Weaver space before admission. A
managed Agent Pod turn validates it against the Control Plane resolver and then
carries that same admitted ID in `RuntimeContext`, `PortableContext.space_id`
and `CapabilityIdentity.space_id`. A project's team ancestry never replaces the
project; personal spaces keep their real Weaver ID and have no team ancestry.
`team_id` remains optional ancestry metadata. These fields do not grant access.

Portable/save-time or local SDK contexts may omit `space_id`; a managed turn
cannot. `baggage` no longer transports the space and has no scope fallback.
`TeamContext`, `TeamType` and `RuntimeExecuteRequest.effective_team_id()` are
removed. `to_legacy_context()` still projects both explicit fields. History
ports now accept `space_id` instead of `team_id`; callers must supply an admitted
space, never rename their ancestry value.


### Managed title contracts

`WeaverRuntimeBinding.title` optionally carries a single `TitleAdmission` with an
attempt UUID and independent `InferenceAdmission`. Only execution admission may
supply it; a binding with a title must include its conversation ID. Organization
model policy exposes its nullable `title` offer. These contracts grant no local
model fallback or authoring-time title configuration.

`SessionTitleRuntimeEvent` (`kind: session_title`) carries the originating
`session_id` after canonical persistence. It is a metadata invalidation signal,
not an assistant message or a title string to apply. Runtime consumers must keep
its original session/identity association. See the
[owner contract](../../apps/control-plane/README.md#automatic-conversation-titles).

### Admitted skill contracts

`WeaverRuntimeResolution` is the public, person-authenticated metadata projection;
it has no inference admission. `WeaverRuntimeBinding` extends it with the required
private inference decision. Their optional `skills` catalog contains an admitted
pod subset and revision, not content or a browser-supplied grant. The runtime
verifies it against its immutable source. Missing admission permits no new loads.

`SkillSummary` carries `builtin`, `user_invocable` and `disable_model_invocation`;
`SkillCatalog` distinguishes availability and policy support. Selected names in
`RuntimeContext` remain untrusted. `BoundRuntimeContext.is_resuming` preserves
resume semantics; existing instructions need not be discarded when further
loads become forbidden. `SkillLoadMetadata` attributes actual partial/full reads
to the invocation and resource, including provenance for safe UI presentation.
