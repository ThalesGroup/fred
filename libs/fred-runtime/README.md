# fred-runtime

`fred-runtime` is the infrastructure and execution layer for Fred agent pods.  
It wires platform services (databases, LLM routing, MCP, observability, security) into
the execution engine defined by `fred-sdk`, and provides a ready-to-use FastAPI app
factory so any agent pod is just a registry and a YAML file away from running.

---

## Where `fred-runtime` fits

```
fred-pod                    configuration, identity, naming
└── fred-sdk                authoring contracts
    └── [agents]            + fred-core, langchain, langgraph
        └── fred-runtime    execution, MCP, model routing    ← this package
            └── [app]       + the FastAPI pod factory        → an agent pod
```

**Rule of thumb:**

- Write agent logic against `fred-sdk`.
- Write infrastructure adapters (DB, MCP server, Keycloak, object store) in `fred-runtime`.
- `fred-sdk` must stay importable on a bare laptop with no services running.

A Knowledge Base pod does not need this package. What a pod is, and which
package each kind installs:
[fred-pod](https://github.com/ThalesGroup/fred/tree/swift/libs/fred-pod).

---

## What's in the box

### `fred_runtime.app` — Agent pod factory

The main entry point for building a Fred agent pod.

```python
from fred_runtime.app import create_agent_app, load_agent_pod_config

config = load_agent_pod_config()          # reads ENV_FILE + CONFIG_FILE (configuration.yaml)
app    = create_agent_app(registry=REGISTRY, config=config)
```

`create_agent_app` mounts protected routes with the explicit admission dependency
`app.security.current_user`: common JWT/delegation verification, then the effective
person's configured terms acceptance in `cp_read.terms_acceptance`. Capability
routers inherit this guard at mounting; their handlers retain local resource
authorization. No historical OIDC admission override is installed. The shared
`get_config` override remains available to contributed routers and other helpers.

`create_agent_app` returns a FastAPI application that exposes:

| Method | Path                                       | Description                                                              |
| ------ | ------------------------------------------ | ------------------------------------------------------------------------ |
| `POST` | `{base_url}/agents/execute`                | Single-turn execution — returns final JSON                               |
| `POST` | `{base_url}/agents/execute/stream`         | Streaming SSE execution — yields `RuntimeEvent` objects                  |
| `GET`  | `{base_url}/agents`                        | List registered agent IDs                                                |
| `GET`  | `{base_url}/agents/sessions`               | List session IDs for a user                                              |
| `GET`  | `{base_url}/agents/sessions/{id}/messages` | Full conversation history for a session                                  |
| `GET`  | `/v1/models`                               | OpenAI model list (agent IDs as model names)                             |
| `POST` | `/v1/chat/completions`                     | OpenAI chat completions — works with Open WebUI, openai-python SDK, etc. |

The OpenAI-compatible `/v1` surface is **enabled by default**.  
Set `app.openai_compat: false` in `configuration.yaml` to disable it for internal pods.

Multi-turn continuity and HITL (human-in-the-loop) are handled transparently through
the SQL checkpointer. The session ID is the LangGraph `thread_id`.

---

### Private Weaver history reads

The HTTP readers for messages, session IDs and checkpoint details/index share
`app/history_access.py`. After the existing JWT/admission dependency, only a
person with their own bearer may read: anonymous/dev access, service accounts,
service roles and asserted delegation are refused. The actual
`PersonCredentialProvider` forwards that bearer only to the configured Control
Plane destination, with the shared bounded HTTP client, no inherited auth,
redirects or retry. No run or delegated credential is created for a read.

The pod reads M4's `checkpoint_thread_owner.binding_json` and its owner without
loading checkpoints or messages. That persisted space selects M5a's
`GET /spaces/{space}/sessions/{session}`. M5a checks current admission, space Read
and private ownership. Its response must match the pod's session key, space,
instance, template and runtime; the local owner must match the authenticated
person and the runtime must match this pod. Request query IDs confer no authority.
The metadata response omits the person ID: its owner-scoped query is the
Control Plane proof of that same bearer person's ownership.
When metadata identifies a fork, private reads require its state to be `ready`;
pending, failed or malformed fork metadata returns the same unavailable response.
Control Plane metadata remains readable for fork status and sidebar display.

No executable instance, template discovery, preparation or M4 resolver is involved.
An instance's removal/disablement or an unusable template therefore does not deny
otherwise authorized history. Success responses use `Cache-Control: no-store`;
every independent consultation makes fresh checks. One content read costs one
local provenance SELECT and one M5a GET before the content query. Indexes process
local owner-filtered candidates serially to bound pressure on the shared client;
cost grows with that person's stored sessions, with no cross-request decision cache.
No SQL connection is retained while waiting for Control Plane.

Unknown, foreign, revoked, mismatched and unbound conversations return the same
404 `Conversation unavailable`. Authorized conversations with persisted provenance
and zero messages return `[]`. Metadata-only registrations that have never acquired
M4 provenance are unavailable through these pod readers; reading never creates a
binding. Old history, including history retained after checkpoint/provenance erasure,
is not adopted or repaired. Indexes omit refused candidates; 401 and infrastructure
failures abort the request instead of returning partial success or empty history.
SQL failures propagate as technical errors; provenance storage/Control Plane
unavailability returns 503. No content is loaded before the shared guard.

Covered routes: GET `/agents/sessions`, `/agents/sessions/{id}/messages`,
`/agents/checkpoints` and `/agents/checkpoints/{id}`. Aggregate `_stats` contains no
session IDs or conversation content; erasure endpoints are outside this read lot.
The CLI already raises HTTP failures, and the existing frontend history hook treats
non-2xx as unavailable. Neither consumer is rewired here; frontend cache behavior
and full chat integration remain separate work. Turn admission, invocation, retry,
descendant, cancellation and terminal authority are unchanged.

---

### `fred_runtime.runtime_support` — Infrastructure adapters

| Module                    | What it provides                                                           |
| ------------------------- | -------------------------------------------------------------------------- |
| `sql_checkpointer`        | Durable LangGraph checkpointer backed by SQLite (dev) or PostgreSQL (prod) |
| `user_token_refresher`    | Transparent Keycloak token refresh for long-lived agent sessions           |
| `request_context_helpers` | FastAPI dependency helpers for extracting user/session context             |

---

### `fred_runtime.model_routing` — LLM routing

The Weaver chat factory consumes Control Plane's admitted `inference` decision.
Selection and reasoning are evaluated once by Control Plane; this runtime supplies
no independent fallback or model policy. `TurnAuthority` preserves provenance and
lifetime, and invocation/HTTP guards enforce the admitted model and options.
`InferenceAuthority` holds the shared model cache and scope lifetime; it carries no
instance, document or tool authority on its own.

The creation assistant's existing draft engine obtains a private Control Plane
admission for the requested destination space and template. It uses that admission's
organization meta-prompt and model through the same factory and guards, with one
50-second budget for admission and generation. The browser supplies no model settings.
Format retries preserve the admitted options; Swift settings lookup and the implicit
plain-model hedge have been removed. The result is only a draft, never a saved agent.

Each `inference_credentials` entry binds `credential_binding` and `api_root`, and
names the variables required by the admitted `auth`: `api_key_env`, `client_secret_env`,
`gateway_key_env`. Both values and that exact set must match before reading any variable.
Every connection takes one path: one `ChatOpenAI` on the shared bounded HTTP pools,
whose transport guard accepts one URL and sets the gateway key. No global-key or Swift
profile fallback is available. See the Control Plane README's inference connection and workload
provisioning and rotation contract; environment changes require a coordinated
workload restart, while already-admitted clients retain their context.

---

### Admitted image attachments

Execution requests identify newly submitted files with `attachment_ids`; Control
Plane's ready-file inventory also contains unsent drafts and is not a selection.
The runtime resolves names, MIME types and exact content identities from the
admitted binding and records them in user-message `metadata.extras.attachments`.
An explicit empty list means no files; HITL resume preserves the opening message's
references. These records grant no authority to later reads or turns.

ReAct and Deep's main agent may use up to five submitted or explicitly selected
images throughout the current turn. Older images require `read_image`; Deep
children read on demand, while Graph model calls opt in explicitly. The existing
document context and admitted model offer govern access and vision support.
Published previews are loaded within a five-second initial budget and held only
for the turn. Missing previews or unsupported vision retain descriptive fallback;
authentication and cancellation failures propagate. Injection does not mutate
history or checkpoints, and diagnostic captures omit pixel payloads before storage.

### Admitted space skills

Control Plane owns packages and resolves their space access at admission. Agent
Pods have no configured directory, embedded packages or catalog/preview routes.
ReAct and Deep receive one immutable copy of the authorized files with the
catalog. Skill selections carry their UUID and owning space; logical names are
display metadata. Reads and native Deep pins use the UUID, including when names
are identical. A digest covers instructions and references together; a replacement or
revocation affects later admissions, while the running turn keeps its copy.
Only compact metadata enters the initial model context. Instructions and textual
references are read as needed through the existing ReAct tools or native Deep
filesystem; neither path grants tools or executes scripts. Graph and Ralph do
not support skills. File and instruction traces remain based on actual reads.

The distribution packages and their format, invocation extensions and management
contract are documented in [Control Plane](../../apps/control-plane/README.md#space-skills).
The standalone directory loader is only a package-development/test utility;
managed execution accepts content exclusively from the authenticated admission.

Selections persist `(space_id, skill_id)` and each occurrence’s draft offset, as
for prompt commands. Recalling a message preserves homonymous selections; the
runtime preloads each resource once per turn. Names are presentation only.

---

### Deep conversation deliverables

Deep registers `list_conversation_files`, `read_conversation_file` and
`publish_conversation_file` through its existing middleware tool mechanism. They
reuse `RuntimeServices.workspace_fs`, the admitted CP delegation, the common writer
and its transport replay. Lists contain up to 100 entries per call. Read with the
listed `document_id` (the publication receipt calls it `document_uid`), never the
revision's `content_id`. Invalid or unavailable file identities (422/404) return
a tool error directing the model to relist and correct the identifier; transport
failures return a retry hint. Neither creates a workspace file or changes the
deliverable. An occupied workspace path also returns a tool error asking for
another path, before reading the deliverable; the existing workspace file stays
unchanged. These recoverable errors carry the same safe explanation in model text
and UI artifacts, so a successful retry does not erase the earlier failure from
the exchange history. Authority loss still stops the turn. Reading copies
UTF-8 bytes into an unused workspace path and returns the content identity selected
with those bytes. The model retains that identity in the conversation tool result
and submits it unchanged when replacing the original catalogue path on a later turn.
A concurrent update returns a conflict, requiring another read and edit.

Publication accepts saved `.md` and `.csv` workspace files up to 4 MiB. A null
expected identity means creation only. The tool returns the confirmed CP identity
and common download link; on transport uncertainty it returns an error with the
replay key, never a success link. Replay requires identical arguments and unchanged
workspace bytes. The existing conversation files drawer reloads after the turn.
Its owner can delete one listed public workspace file through `DELETE
/sessions/{session_id}/workspace/content?path=...`, using the same current
conversation authorization as reads. Directories and internal mounts are excluded;
published catalogue and Wiki copies remain independent.
Workspace, `.deep`, checkpoints, skills and editor access keep their existing
owners. Editor buffers are not synchronized back to workspace files and are never
used as publication input. This implementation still needs end-to-end k3d acceptance.

### Managed conversation titles

Managed execution now uses the workload-delegated **POST** runtime resolver. Its
optional `title` admission is the sole authority to generate a title; preparation,
skill catalog GETs and browser flags do not grant that permission. Resume admission
consumes eligibility without generating another title. Existing sessions remain
unchanged. Standalone/local SDK invocations without a managed admission do not
produce persistent titles.

`app/session_title.py` uses the existing routed factory, admitted credentials,
HTTP pools and inference tracing/KPI middleware. The title admission may name a
different permitted offer, or the answer offer with independent bounded options.
It does not change the answer model or inherit its reasoning parameters. Model
instances are cached per complete selection so these options cannot collide.

One child task lives inside the owner's `RunScope`: input is limited to 600
characters, the prompt targets 3–8 words, cleaned text is limited to 80 characters,
and the whole operation has a 10-second budget. Persistence has a 2-second bound;
the final answer waits at most 2 seconds for outstanding title work. Completion,
disconnection and cancellation cancel and await that child before authority closes.
Errors/invalid output preserve the initial title without failing the answer.

The workload-only conditional metadata write carries immutable admitted provenance
and the attempt ID. A manual rename or deletion supersedes it. On success the SSE
`session_title` event carries only the originating session ID: consumers reload
canonical metadata. Usage is aggregated by offer in the existing idempotent run
report (one aggregate when answer and title share the offer). It is not added to
the assistant's displayed answer usage or saved as a chat message. Received usage
is retained even if title cleanup/persistence fails; unavailable provider counters
on cancellation are not estimated. No title retries or background worker are added.

See the [Control Plane contract](../../apps/control-plane/README.md#automatic-conversation-titles)
and [rollout note](../../deploy/release-notes/changes/weaver-conversation-titles.md).

### `fred_runtime.common` — Knowledge Flow + MCP clients

HTTP clients that connect agent tools to the Fred platform services:

| Client                        | Connects to                                                             |
| ----------------------------- | ----------------------------------------------------------------------- |
| `kf_http_client`              | Knowledge Flow REST API (generic)                                       |
| `kf_vectorsearch_client`      | Vector search / retrieval                                               |
| `kf_markdown_media_client`    | Document content (Markdown + media)                                     |
| `kf_workspace_client`         | Workspace and library management                                        |
| `mcp_runtime` / `mcp_toolkit` | MCP server lifecycle and tool injection                                 |
| `context_aware_tool`          | Tool base class that propagates the runtime context (user, team, token) |

Managed external OAuth uses the private grant reference in the admitted turn.
Control Plane owns consent, token exchange and refresh; the pod obtains only an
expiring access token over its existing workload delegation. The transport caches
that token for the turn and retries one rejected token once. It checks the admitted
destination and run lifetime before sending credentials. A missing or refused
OAuth grant leaves the connection unavailable without removing other tools.
Published tools form a ceiling: OAuth discovery retains only the tools visible to
the person's external account whose contracts still match that publication.

During tool execution, an HTTP 403 is a refused tool result, not a loss of the
admitted turn. The operation remains blocked; another call can run with the same
credentials and its existing resource checks. REST, outer MCP transport and native
adapters use this rule regardless of denial headers, without exposing response
bodies or retrying the refused operation. Admission, MCP discovery, HTTP 401,
credential renewal and independent runtime stops retain their existing behavior.

---

### `fred_runtime.integrations` — v2 runtime adapters

Small adapters that bridge the platform-agnostic `fred-sdk` contracts to real
services available at runtime (chat model factory, checkpointer wiring, MCP discovery).

`DocumentSimilarityAdapter` uses `/documents/search` with the anchor as `question`.
It narrows model-named document IDs through the turn's selection and builds the
same `TurnAuthority` document context as document search, with corpus enabled
and attachments excluded. Knowledge Flow uses its default search policy and
optionally reranks before filtering original scores. Only similarity opts into
bounded transient retries and `timeouts.similarity_read`; ordinary search keeps
its existing transport settings.

---

### `fred_runtime.client` — Developer CLI (`fred-agents-cli`)

An interactive REPL and one-shot client for any Fred agent pod:

```bash
# Interactive mode — connects to http://127.0.0.1:8000/api/v1 by default
fred-agents-cli

# Set the current team scope inside the REPL
/team my-team

# Inspect runtime KPIs without Grafana
/kpi
/kpi tool_name=search

# One-shot
fred-agents-cli --agent my-agent "What is the status of cluster A?"

# Keycloak browser login
fred-agents-cli --login

# Start already scoped to one team
fred-agents-cli --team-id my-team

# Override the metrics endpoint used by /kpi
fred-agents-cli --metrics-url http://127.0.0.1:9115/metrics
```

The target pod URL is resolved from `configuration.yaml` automatically,
or overridden with `--base-url` / `FRED_AGENT_POD_URL`.

---

## Configuration

Every Fred pod uses the same two-file convention:

| File                                           | Purpose                                                            |
| ---------------------------------------------- | ------------------------------------------------------------------ |
| `.env` (path from `ENV_FILE`)                  | Secrets: API keys, DB URLs, Keycloak credentials                   |
| `configuration.yaml` (path from `CONFIG_FILE`) | App settings: port, base URL, LLM routing, observability, security |

Minimal `configuration.yaml` for a local pod:

```yaml
app:
  name: "My Agent Pod"
  base_url: "/myapp/v1"
  host: "0.0.0.0"
  port: 8010
  log_level: "info"
  limit_concurrency: 200
  metrics_address: "127.0.0.1"
  metrics_port: 9115
  kpi_process_metrics_interval_sec: 10

observability:
  tracer: logging
  metrics: prometheus

ai:
  knowledge_flow_url: "http://localhost:8111/knowledge-flow/v2"
```

Full schema: `fred_runtime.app.config.AgentPodConfig`.

On a **dedicated evaluation pod**, opt into `ai.wait_for_model_capacity: true`
(default `false`). It applies to every admitted async model call on that pod,
including `/evaluate`, evaluation clients using `/agents/execute/stream`, Deep
compaction and title generation. Buffered POST requests rejected with HTTP 429
wait until capacity returns or execution is cancelled/stopped; there is no attempt
or overall waiting deadline. Each network request retains its existing timeouts.
The wait honors `retry-after-ms` first, then `Retry-After` seconds or HTTP dates,
otherwise exponential backoff with jitter capped at 60 seconds. Concurrent calls
share cooldowns only for the same admitted source and provider origin within this
pod process; separate pods do not coordinate.

The original admission remains fixed. No browser option or remote authority
refresh participates in retry. Permanent quota/billing errors and
`x-should-retry: false` return to normal SDK handling. Accepted streams, partial
output and tools are never replayed by this wait. Task cancellation propagates;
local run stops interrupt a wait within 250 ms. A disconnected JSON `/evaluate`
client does not itself cancel the server execution. Synchronous model calls and
pods with the option disabled retain normal SDK behavior. Long waits retain at
most 64 HTTP attempts per captured model call and mark the trace incomplete.
Set the option only on a dedicated pod, then restart it; use the existing
`event=model_capacity_wait` logs to observe throttling without request content.

For experimental developer diagnostics, configure the existing selector in the
pod's YAML (also supported by Control Plane):

```yaml
observability:
  tracer: diagnostic
  diagnostic:
    collector_endpoint: http://collector:4318/v1/traces
```

This prepares tracing at startup; it does not record ordinary requests. The fixed
parent-based sampler records only sampled incoming W3C contexts. Bench diagnostic
mode requests every turn; performance mode requests none unless a sample fraction
is selected. Missing, invalid and unsampled parents produce no exported spans.
The context is not authorization and does not prove the caller is bench.

This mode exports only closed technical operation names, categories, outcomes and
numeric timings/statuses. No prompts, answers, tool payloads, user/session metadata
or Langfuse observation mapping are prepared. `LANGFUSE_CAPTURE_CONTENT` cannot
enable content in diagnostic mode. Existing standalone logging/null/Langfuse
backends keep their own behavior; they are not selected through a hidden OTel flag.

Fred creates one OTLP HTTP/protobuf exporter with the configured full trace URL,
service name `fred-agents`, a queue of 2048 spans, batches of 256, a one-second
export interval and a three-second HTTP timeout. Sampling and service identity
are fixed by this mode, independent of `OTEL_TRACES_SAMPLER` and `OTEL_SERVICE_NAME`.
Shutdown drains outside the event loop; its worker join is bounded at 30 seconds.
Queue saturation or an unavailable Collector can lose spans. These bounds do not
establish zero overhead or production suitability. See the
[local collector guide](../../developer_tools/benchmarks/README.md).

W3C `traceparent` links the incoming request, first-party calls and MCP HTTP.
Explicit parent spans take precedence over active context; diagnostics do not
create a sampled root from a business identifier.
The HTTP server span covers authentication, admission,
streaming and cleanup. Existing model/tool spans are reused. History writes and
checkpoint operations are measured as whole operations, without SQL statements.
Model spans are client invocations of the logical `llm` dependency, including
wrapper/retry work within that boundary, not pure network or provider CPU time.

Coverage is partial: cached JWTs do not run local signature verification; JWKS
fetches and actual M2M token requests are distinguished from local verification
and token acquisition waits. The M2M observer anchors its existing monotonic
duration at its completion timestamp. MCP spans cover HTTP response bodies,
including long-lived SSE transports; they are not per-tool server execution
times, and an already-open SSE connection can belong to an earlier trace.
The MCP client instruments HTTPX's `_send_single_request` seam below auth/retries,
preserving its normal proxy/NO_PROXY, TLS and pool selection. IAM measurements
are client-side only: JWKS and M2M calls do not inject `traceparent` into Keycloak.
External model/MCP server internals, individual SQL calls, pool waits and other
uninstrumented services remain unmeasured. Sampling, exporter queue loss, process
failure and Collector delivery can omit spans; trace presence is not proof of
complete coverage. Parent/child and concurrent intervals must not be summed.

When `observability.metrics: prometheus` is enabled, `create_agent_app(...)`
starts a dedicated Prometheus exporter on `app.metrics_address:app.metrics_port`
and restores the shared Fred KPI pipeline, including process and SQL pool KPIs.

Set `app.limit_concurrency: null` to disable Uvicorn connection limiting, or a
positive integer to reject excess concurrent HTTP and WebSocket connections
with `503` before application code runs.

---

## Installation

```bash
# Core library (runtime adapters, CLI, model routing)
pip install fred-runtime

# With FastAPI pod factory
pip install fred-runtime[app]
```

`fred-runtime` depends on `fred-sdk[agents]`, so an agent pod installs nothing
else to get the authoring surface. A Knowledge Base pod installs
`fred-sdk[knowledge-base]` instead and never needs `fred-runtime`.

Requires Python 3.12.

---

## Building an agent pod

A minimal pod is three files:

**`main.py`**

```python
from fred_runtime.app import create_agent_app, load_agent_pod_config
from myapp.registry import REGISTRY

config = load_agent_pod_config()
app = create_agent_app(registry=REGISTRY, config=config)
```

**`__main__.py`**

```python
import uvicorn
from fred_runtime.app import load_agent_pod_config

def main():
    config = load_agent_pod_config()
    uvicorn.run(
        "myapp.main:app",
        host=config.app.host,
        port=config.app.port,
        limit_concurrency=config.app.limit_concurrency,
        reload=True,
    )

if __name__ == "__main__":
    main()
```

**`registry.py`**

```python
from fred_sdk import ReActAgent

class MyAgent(ReActAgent):
    agent_id: str = "acme.my.assistant"
    role: str = "Assistant"
    description: str = "Answers general questions."
    system_prompt_template: str = "You are a concise assistant."

MY_AGENT = MyAgent()

REGISTRY = {MY_AGENT.agent_id: MY_AGENT}
```

How to write agents and their tools: the
[fred-sdk README](https://github.com/ThalesGroup/fred/tree/swift/libs/fred-sdk).
[fred-samples](https://github.com/fred-agent/fred-samples/tree/swift/agents) is a
working pod with several agents.

---

## Related packages

| Package        | PyPI                                           | Role                                                                          |
| -------------- | ---------------------------------------------- | ----------------------------------------------------------------------------- |
| `fred-pod`     | [pypi](https://pypi.org/project/fred-pod/)     | What every pod shares — configuration, identity, naming                       |
| `fred-core`    | [pypi](https://pypi.org/project/fred-core/)    | The agents platform — stores, model providers, logging, observability         |
| `fred-sdk`     | [pypi](https://pypi.org/project/fred-sdk/)     | Authoring — agents, tools, Knowledge Bases                                    |
| `fred-runtime` | [pypi](https://pypi.org/project/fred-runtime/) | This package                                                                  |

---

## License

[Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0).


### Managed execution scope

Managed turns use the `space_id` validated by Control Plane, including evaluation,
HITL resume, capabilities and checkpoint/history writes. `team_id` is optional
ancestry, not a substitute for that space. Control Plane owns skill catalog and
detail reads, using the same space access rules as the other space resources.
The runtime consumes only the identity-bound, admitted execution snapshot.

For an existing local database, read the [schema notes](fred_runtime/migrations/README)
before starting the pod: Alembic owns PostgreSQL history, pending chat updates and checkpoints. SQLite
initializes its standalone checkpoint tables separately. No data conversion
from team ancestry is provided. The unused history-to-owner backfill helper has
been removed; invocation writes supply retention metadata directly.

Native activity uses the same PostgreSQL turn fence. Typed turn, tool and skill
receipts increment collective UTC-day counters in the same short transaction;
normal turn completion also shares the history transaction. Conversation deletion
cascades to the receipts. Daily counters retain no user, conversation or execution
identifiers, and no private agent or skill dimensions. Organization deletion removes
its daily counters. Control Plane reads only the two analytics views and filters
collective resource dimensions by their admitted source placement.

A statistics-write failure preserves an executed tool's real result and marks the
affected tool or skill measures incomplete when the activity completion receipt can commit.
A savepoint rolls back both statistics writes without aborting history or staged
publication. The incomplete interval starts at the first failed statistics write;
after conversation purge its end is conservatively the end of the completion's UTC day.
A failed completion receipt, crash or lost lease cannot produce such a durable marker;
the operational log records statistics-write failures without recording content.
Personal statistics and population measures use retained conversations; collective
partial-day windows become unavailable only where purged facts prevent an exact
answer. Model consumption accounting and operational latency metrics are unchanged.

Successful final replies from managed SQL turns retain their exact committed root
checkpoint, selected composer settings, exact admitted attachment versions and
capability-owned editor manifests in private history columns when that checkpoint
is still available. The history transaction uses the existing active-turn fence, independently of
diagnostic collection. PostgreSQL enforces the checkpoint reference; deleting
that checkpoint clears the reference without deleting the transcript. These
columns prepare runtime continuation for conversation branching. Saved settings
describe prior choices and grant no authority to a later turn.

Capabilities with staged edits prepare their immutable objects before the history
transaction. The runtime publishes those edits, the completed checkpoint reference
and final reply together under the existing active-turn fence. An interrupted or failed turn
publishes no partial result. Opt-in typed composer targets are retained on the
exchange opening and restored for continuation, including after a pod restart;
current admission remains authoritative.

An internal SQL copy primitive preserves the selected checkpoint ancestry and
transcript prefix atomically, with a private commit receipt for retries after
source deletion. Its bounded resource plan reads only retained typed references;
explicit Control Plane copy results remap history and checkpoints in that same
transaction. Admitted attachments include uncited files. Retained writable-document
cards reconstruct independent Markdown records; arbitrary prose and tool arguments
remain unchanged. The receipt binds the complete mappings and retained cards.
Unversioned legacy references can be unavailable; shared Drive references retain
their current authorization. Word Template and PowerPoint Builder capture their
materialized editing state at reply finalization. Their immutable binary assets
use private conversation namespaces, deduplicated by digest within each namespace,
and the existing object write fence and purge. Object transfers precede the SQL
transaction; restoration uses the capability's own stores in that transaction.
All retained reply manifests travel with the prefix so earlier replies can be
forked again. Capture failure preserves the transcript but withholds its fork
anchor.

The existing preparation worker also runs `PrepareConversationFork`. It reads
canonical work from Control Plane, takes the existing target active-turn lease,
copies exact files and capability objects, then commits history, checkpoints and
editing state in one SQL transaction. No model or tool runs during preparation.
Its private receipt retains bounded warnings, so a restarted worker can verify
the target and reconfirm after source erasure without reconstructing the plan.
Control Plane's derived file readiness must also pass: copied attachments need a
published, retrievable generation before the conversation can become ready.
Missing sources produce warnings; quota refusal, invalid snapshots and failed
ingestion refuse completion. An explicit retry reuses file receipts and retries
failed ingestion. Retirement and superseded attempts never reopen the target.

This worker shares the existing Temporal queue, workload identity, HTTP transport,
heartbeat and two-activity concurrency bound with capability preparation. The
native `fred_agents --mode worker` entrypoint supplies the existing writable-document
restore function. The native API opts into fork support through application
composition; it advertises support only with the existing scheduler, Control Plane
connection, workload identity and durable SQL stores available. Extension pods do
not advertise this worker contract by default.

History projects `metadata.forkable` and typed `metadata.fork_settings` from the
private reply anchor. A final streaming event advertises eligibility only after
history commits. Capture or persistence failure leaves the reply non-forkable.
Private checkpoint IDs and editor manifests never enter these public fields.
The saved composer choices grant no authority: a new turn uses current Control
Plane admission, model offers and resource access. Local checks do not replace
deployed end-to-end reception.

Each private capability namespace is bounded to 128 MiB and 10,000 objects;
manifests are bounded to 8 MiB. Fork preparation also bounds the union of retained
objects across the copied prefix to 128 MiB. These limits can make a capture or
copy unavailable; they never authorize substituting a newer editor state.

## Control Plane managed MCP

Managed selections are admitted as `WeaverRuntimeResolution.mcp_bindings` and
use per-turn FastMCP clients. They never enter the process capability registry or
fall back to a local MCP catalogue. Native/KF MCP remains independently supported.
The local top-level `mcp_credentials` configuration binds a credential reference
to one exact destination and an environment variable name; it grants no business
permission. External tools do not inherit Fred document/session/workspace context.
See the [Control Plane operating and reception procedure](../../apps/control-plane/README.md#managed-mcp-connections-reception-pending)
for provisioning, limits and targeted checks that remain to be executed.

## Organization common prompt

Managed admission resolves the common prompt from the canonical space's organization,
without inheriting resource rights. An unset value uses this pod's shipped default;
an explicit empty string omits the block. The effective text is frozen for the turn,
its descendants and HITL checkpoint resumes. A new turn reads current settings;
a resume with no valid saved text is refused. Other admission checks remain unchanged.

ReAct, Deep (including its subagents), and Graph's `invoke_model` and
`invoke_structured_model` APIs use the same system-prompt composition. Extension
code calling a model directly outside these managed APIs owns its prompt composition.
