# Authoring a Fred capability

> **The code is the spec; this doc is the map.** Every field, model, and hook named
> here is defined in `fred-sdk` and worked end-to-end in one in-tree reference
> capability. This page tells you *which* file to read and *when* — it never restates
> a field. When the SDK surface changes, the SDK changes; this map does not need a
> rewrite.
>
> Authoring a capability with an assistant? Use the **`add-fred-capability` Skill**
> (`.claude/skills/add-fred-capability/`) — it is the executable form of this map.

Tier tags (`[T0]…[T4]`) mark which tier a mechanism lands in, so a reader at an early
tier is not misled by machinery that does not exist yet (RFC §6). Unmarked = live today.

---

## Mental model — a capability is manifest + tools

Platform-owned, pure chat rendering helpers such as `geo_render_points` and
`chart_render` use the SDK's native `LOCAL` built-in catalog instead of a
capability manifest. The catalog owns their argument model, handler, and
optional typed output part; ReAct, Deep, Graph, and Python-authored tools share
that declaration. See [the SDK authoring guide](../../../libs/fred-sdk/README.md#native-local-chat-tools)
for the registration path and frontend part requirement.

A capability is **one modular agent feature carried end to end by one object**, not a
feature scattered across the codebase (RFC §1, §2). It has two halves:

- **Declaration** — a `CapabilityManifest`: agent-creation fields, upload slots, chat
  parts, side panels, an optional router, owned tables, required env, team scope.
- **Runtime** — plain LangChain tools bound per turn to a typed `CapabilityContext`,
  returned from `tools()`. This runs unchanged under a ReAct agent (`create_agent`) and a
  Graph agent (`context.invoke_runtime_tool(...)`) — implement `tools()` and both work.

Both live on one `AgentCapability` subclass. **Installing the package that declares it
IS the registration** — no central list to edit (RFC §4).

`middleware()` exists as a ReAct-only escape hatch for the rare hook `tools()` cannot
express (a tool schema built dynamically per turn, a conversation-state edit, a
prompt-fragment injection) — see the hook table below. **Most capabilities never touch
it.** A capability that overrides `middleware()` without also implementing `tools()`
**must** declare `manifest.execution_models = ("react",)` exactly — it has zero
Graph-visible runtime contribution, so `"graph"` is always wrong for this shape, whether
left at the default (`("react", "graph")`) or written out explicitly. `ppt_filler`/
`writable_document` below are the worked example. **You cannot get this wrong and ship
it anyway**: pod boot itself refuses ANY `middleware()`-only capability whose
`execution_models` contains `"graph"` — never declared (kept the default) or explicitly
written that way, either fails startup (`InvalidExecutionModelError`). This is a
mechanical guarantee, not a rule that depends on the author reading this page.

Contract surface (import from here, never re-declare):
`libs/fred-sdk/fred_sdk/contracts/capability/` — `base.py` (`AgentCapability`),
`manifest.py` (`CapabilityManifest`, `FieldSpec` via `..models`, `AssetSlot`,
`ChatControlSpec`, `SidePanelSpec`, `TeamScopePolicy`, `UploadedFile`),
`context.py` (`CapabilityContext`, `CapabilityIdentity`, `SaveContext`, `EmptyModel`),
`hitl.py` (`HitlSpec`, `HitlGateRequest`),
`libs/fred-sdk/fred_sdk/contracts/models.py` (`FieldSpec`, `UIHints`, and the stock
chat-control params `DocumentScopeControlParams`, `SearchPolicyControlParams`,
`RagScopeControlParams`), and
`libs/fred-sdk/fred_sdk/contracts/runtime.py` (`RuntimeServices` + its typed ports).

---

## The worked examples (read these, not a sample)

| File | What it shows |
| --- | --- |
| `libs/capabilities/fred-capability-document-access/` (`DocumentAccessCapability`) | **Canonical real capability**: two live tools (vector search and `list_document_tree`) each reaching a platform service through its typed `RuntimeServices` port (`document_search` / `document_tree`), static config-field scoping, one computed chat-turn control, and transport failures rendered as `is_error` tool results via the SDK-typed `DocumentPortCallError`. The tutorial, and the single-capability package shape. Implements `tools()` — works on ReAct and Graph agents. |
| `libs/capabilities/fred-capability-data-manipulation/` (`DataManipulationCapability`) | Native team-gated tool for running short scripts on supplied JSON values. It sets fixed input and output limits and exposes the execution budget and per-process concurrency in the platform settings. |
| `libs/fred-sdk/fred_sdk/contracts/capability/mcp.py` (`McpCapability`) | SDK construction and composer controls for catalog-backed MCP capabilities. `libs/capabilities/fred-capability-mcp/` supplies the default catalog through `fred.mcp_catalogs`; loaders accept `ServiceEndpointsPort` from `fred_sdk.contracts.services` and pass it to SDK resource loaders as `services`. Internal HTTP entries use `service` + `path`; runtime configuration supplies the base URL, including its port and API prefix. SDK resource loaders also resolve `prompt_file` references. IDs remain the catalog server IDs. Live MCP tool loading stays in `FredMcpToolProvider`; prompt groups are rendered beside the server’s tools. |
| `libs/capabilities/fred-capability-ppt-filler/` (`PptFillerCapability`, #1903) | **First OUT-OF-TREE capability package** and the asset-bearing reference: its own pip package installed in the `fred-agents` pod (entry point in ITS `pyproject.toml`), an `AssetSlot` upload parsed and stored in `validate_config` (via `ctx.services.agent_assets` — keys only in the stored config), config-derived dynamic tools, a custom form widget (`FieldSpec.ui.widget` → plugin `configWidgets`), a contributed chat part + side panel, and a stateless `/analyze` route on `manifest.router`. Copy its shape for any capability that uploads a file or ships its own package. Implements only `middleware()` (its tool schema is built per turn from the parsed template — a genuine ReAct-specific need) and declares `execution_models=("react",)` — selecting it on a Graph agent fails loudly at assembly rather than silently contributing nothing. |
| `libs/capabilities/fred-capability-ppt-filler/` (`PptBuilderCapability`) | **Two capabilities in one package.** `ppt_builder` ships beside `ppt_filler` through a second `fred.capabilities` entry point: it reuses the package's heavy-job slots, image helper, PDF conversion and — since a chat-part kind has one owner — returns `ppt_filler`'s `ppt_preview` part stamped with its own `capability_id`, and declares the same pane widget, so the card opens the pane of whichever capability produced the deck. Its config holds no inventory: only the template asset key and hash, labelling settings, author overrides and build-time checks (never bytes). The analysis and its thumbnails PDF live in the capability's own table `cap_ppt_builder_analysis` (`patterns_pdf`), served by its team-authorised routes (`/analysis/{instance_id}/patterns.pdf`). Also `middleware()`-only and `execution_models=("react",)`: the build tool's `pattern` enum is built per turn from the stored analysis. |
| `libs/capabilities/fred-capability-platform-ops/` (`PlatformPostgresCapability`, #2458) | **First capability package of the admin-ops family** (same `libs/capabilities/fred-capability-*` packaging as `ppt-filler`): two tools (`postgres_list_tables`, `postgres_run_query`) reaching the platform database through the typed `RuntimeServices.platform_sql` port (`PlatformSqlPort`, fred-sdk) — Tier B credentials never enter the package; transport/server failures rendered as `is_error` tool results via the SDK-typed `PlatformSqlPortError`. Implements `tools()` only — works on ReAct and Graph agents. |
| `libs/capabilities/fred-capability-team-wiki/` (`TeamWikiCapability`, #2573) | **The `tools()` + `middleware()` combination, worked.** Two tools reaching control-plane through the typed `RuntimeServices.team_wiki` port (`TeamWikiPort`, fred-sdk), PLUS a `middleware()` override contributing a system-prompt fragment `tools()` cannot express. Read its `middleware()`: it returns ONLY the prompt middleware — the assembler already builds the tool carrier from `tools()` and calls this hook separately, so returning a carrier here too registers every tool twice. Declares `execution_models=("react",)` even though it implements `tools()`, because the fragment it injects is non-negotiable and Graph would silently skip it. |
| `libs/capabilities/fred-capability-documents/` (`document_summarize`, `document_similarity`, `document_label_search`, `document_extract`, `document_verbatim`) | **One package, several entry points.** Five sibling capabilities over the Knowledge Flow document ports, each its own `fred.capabilities` entry point and each admin-gated; four of them share one module (`document_read_common.py`: read config, pagination, error shaping). Extracted from `fred-runtime` so the runtime ships only the capability *framework* (`registry.py`, `assembly.py`). Copy its shape when several small capabilities share plumbing and would otherwise cost one package each. |
| `libs/capabilities/fred-capability-spreadsheet/` (`SpreadsheetCapability`, #3208) | **Binary file output from `tools()` alone.** One tool builds an `.xlsx` off the event loop (`asyncio.to_thread`), writes it and a JSON preview through `RuntimeServices.workspace_fs`, and returns a `spreadsheet_preview` chat part whose card opens a read-only side panel (falls back to the `LinkPart` download chip when the preview cannot be stored); invalid input comes back as an `is_error` result the model can fix. Owns one table (`cap_spreadsheet_workbook`, the last delivered request per conversation and agent, base of later `changes`) with its own Alembic tree, like writable_document. No config, router or middleware, so it runs on ReAct, Deep and Graph agents. |

---

## The four typed models — when each applies

Declared as ClassVars on the `AgentCapability` subclass; see `base.py` docstring for the
authoritative rules. In one line each:

- **`ConfigModel`** — what the user *sends* at agent creation (drives
  `manifest.config_fields`). A `FieldSpec` may set `ui=UIHints(widget=...)` to
  name a frontend stock **form** widget for the agent-creation form (#2023) —
  distinct from chat-turn controls. Known ids: `document_libraries` (the
  library/document tree picker for an array of library tag ids; see
  `document_access.library_tag_ids`). Unknown ids fall back to the
  type-derived default input, so older frontends degrade gracefully.
  `ui.visible_when="<sibling_key>"` hides the field while that sibling's
  effective value is falsy — display-only, the stored value is kept, so the
  capability must still handle the field's value when its gate is off.
  `FieldSpec.title`/`description`, like `manifest.name`/`description`, are
  **i18n keys** (`capability.<id>.fields.<field_key>.title`/`.description`),
  resolved by `TuningFieldRenderer` via `t()` — never plain text. Add the
  matching entries to both `apps/frontend/src/locales/{en,fr}/translation.json`
  in the same change (`document_access` is the worked example).
  A widget-owned field (`ui.widget` resolving in the plugin's `configWidgets`,
  e.g. `ppt_filler_template`) is the one exception — the generic renderer
  never displays its title/description, so the plugin owns that field's
  strings under its own key namespace instead.
- **`StoredConfigModel`** — what the platform *persists* after `validate_config`
  enrichment; defaults to `ConfigModel` (RFC §3.2, §3.8).
- **`TurnOptionsModel`** — typed chat-time values from a chat control; `EmptyModel` if
  none (RFC §3.5). `[T0]`
- **`TeamSettingsModel`** — typed per-team enablement settings; `EmptyModel` until
  Tier 3 (RFC §8.2). `[T3]`

The **hard split** (RFC §3.5): a tool's signature exposes *only* LLM arguments; identity,
config, turn options, and platform services reach the tool through the middleware closure
over `CapabilityContext` — **never** through the tool schema the model sees. The per-turn
binding and the raw access token **never** enter `CapabilityContext`; platform access is
only via typed `RuntimeServices` ports (RFC §3.8, §10). `document_access` is the reference.
For document retrieval, `ctx.services.document_search.search(..., rerank=True)`
requests Knowledge Flow reranking after its visibility checks. The capability's
advanced `rerank` setting defaults to false; other port callers retain the false
default. Configure the remote model in Knowledge Flow, or use its local
CrossEncoder when no remote model is configured.
For conversation-scoped text files, use `ctx.services.conversation_filesystem`
(`ConversationFilesystemPort`) with absolute virtual paths such as `/notes.md` and an explicit
`origin` on every call. Use `origin="agent"` for model-supplied paths; the port enforces the
calling agent's filesystem rules. Use `origin="system"` only for trusted internal work, such as
writing an artifact under `/.deep/`. The runtime binds the conversation and routes mounts; the
capability cannot select a bucket or another conversation. Fail loudly when the optional port is
absent.
For a model call outside a turn (in `validate_config`, or a background job it starts), use
`SaveContext.services.capability_model` (`CapabilityModelPort.ainvoke(messages, *, profile_id)`).
It routes to the agent's default model and fails closed with
`CapabilityModelUnavailableError`, so keep a fallback without the model. For
image understanding in preparation, call Knowledge Flow through its configured
vision service. A capability route that
reads team-scoped rows takes `Depends(capability_team_authorizer)` and calls
`require_agent_editor(row.team_id)` (contract §8.120). A route that writes platform-wide state
calls `require_capability_manager()` instead (the Admin > Features gate), and gets a model port
bound to no team from `Depends(capability_platform_model)` (contract §8.122). The
`web_research` routes reach the pod's engine settings through
`Depends(capability_web_research_settings)` (`WebResearchSettingsPort`, None when the
pod's YAML leaves web research off).

---

## Evolving a capability's config — additive vs breaking (RFC §3.8, §3.9)

Every persisted `capability_config` slice is stamped `{"schema_version":
manifest.version, "config": {...}}` at save time. `resolve_stored_config`
(`fred_runtime/capabilities/assembly.py`) reads it back: version matches →
plain `StoredConfigModel.model_validate(...)`; version differs → the
capability's `upgrade_config()` hook runs lazily, once, at read time — never a
mass row migration. This is a **separate mechanism** from the Alembic table
migrations described under "Registration, boot invariants, tables" below
(RFC §7.1): that's for a capability's *owned SQL tables*, this is for the
*stored config JSON blob* every capability has.

- **Adding an optional field with a default** — the common case, free: leave
  `manifest.version` unchanged, no `upgrade_config` override needed. An old
  stored slice missing the new key validates fine; Pydantic fills the
  default. Proof pattern: `test_default_upgrade_hook_validates_additive_old_shape`
  (`libs/fred-runtime/tests/test_capability_selection_1974.py`) — the
  default `upgrade_config` (plain `StoredConfigModel` validation) is
  correct for this case, nothing to write.
- **Removing, renaming, or retyping a field** — a real breaking change: bump
  `manifest.version` **and** override `upgrade_config(stored, from_version)`
  to map the old shape onto the new one. Copy the pattern from
  `GreeterCapability` in the same test file (lines ~75-99) — a worked
  `salutation` → `greeting` rename, with its own round-trip test
  (`test_version_mismatch_runs_upgrade_hook_lazily`). Write an equivalent
  test for your own migration; there is no other way to prove it works.
  A `model_validator(mode="before")` may also accept old keys still arriving
  in submitted, copied or imported values (`DocumentAccessConfig._upgrade_legacy_slices`
  is the in-tree example), but release preparation still bumps the affected manifest.
- **If `upgrade_config` is missing or raises** for a real mismatch, the
  failure surfaces as the named `CapabilityConfigInvalidError` → the
  `capability_config_invalid` suspension reason (RFC §3.9) — the agent is
  suspended with an actionable message ("reset its parameters and re-save"),
  never a silent misbehavior or a crash. Still worth avoiding by preferring
  the additive path whenever the change allows it — a suspension is visible
  and disruptive to whoever owns that agent instance.
- **Release policy:** Before a Fred release, bump each affected
  `manifest.version` by one patch independently of its PyPI package version.
  A package with several manifests bumps only those affected by the change.
  Test an envelope saved under the previous version through
  `resolve_stored_config`; the default upgrade hook suffices for compatible
  shapes. A breaking shape needs a tested `upgrade_config` override before
  release. New manifests start at their declared version.

---

## Platform settings

Declare non-secret `platform_settings_fields` to let a capability manager configure a capability across teams in Admin > Features. The capability must be advertised by one logical runtime, which can run multiple replicas. A managed turn reads the saved values through `ctx.services.preparation_artifacts.settings` using the key `<capability_id>:platform:_settings`. The reserved `_settings_updated_at` value orders successive settings snapshots for limits that apply across turns.

## Scope-private settings — what may leave the agent's scope

An agent lives in a **scope**: today a team or a personal space. Projects and
organisations are expected to become scopes too. When an agent is copied to
another scope, each capability setting falls into exactly one class:

| Class | Meaning | On a copy to another scope | Declare with |
| --- | --- | --- | --- |
| **scope-private** | points to an item the scope owns (library, folder, document, tag) | reset to its default; the capability stays enabled | `ScopePrivate[...]` |
| **asset key** | names a configuration file stored through `agent_assets` | the file is fetched and re-submitted to your `validate_config` in the target, in its slot | `Annotated[str, AssetKey("<slot>")]` |
| **public** | everything else (options, limits, texts) | kept as is | nothing, or `Public[...]` for an identifier-like field that is safe to copy |

Classify against "the scope", never against "the team": the question is
whether the value means anything outside the place the agent lives, and it does
not change when new kinds of scope arrive. A duplicate in the same scope keeps
every setting and still re-submits configuration files for the new instance.

```python
from fred_sdk.contracts.capability import AssetKey, Public, ScopePrivate

class Config(BaseModel):
    library_tag_ids: ScopePrivate[list[str]] = []      # must have a default
    template_key: Annotated[str, AssetKey("template")] = "template.pptx"
    output_key: Public[str] = "summary"                # a name, not a reference
```

- Markers work at any depth (`KeyField.folder_tag_id` in
  `fred_capability_ppt_filler/parser.py` is nested in a list of slides).
- Keep the file extension in an asset key: the slot's `accepted_types` gate
  runs on it when the file is re-submitted.
- Catalog-declared fields of an open model (MCP servers in `mcp_catalog.yaml`)
  classify with `scope_private: true` (or `false` for public) on the field.
- The runtime does the copy (`POST /agents/capabilities/{id}/copy-config`,
  `fred_runtime/capabilities/copy.py`); you write no copy code. Your
  `validate_config` must accept its own stored config back with the files as
  uploads, which is the normal "editor uploads a file" path.
- A file may reference items the new scope lacks (ppt-filler image folders).
  When `ctx.copied_from_another_scope` is true, prefer leaving such a reference
  unset over rejecting, and append to `ctx.notices` what an editor must redo;
  the user sees it after the copy.
- Guard: `apps/fred-agents/tests/test_capability_scope_classification.py` fails
  on any text field whose name looks like a reference (`*_id(s)`, `*_uid(s)`,
  `*_key(s)`, `*folder(s)`, `*library/libraries`, `*tag(s)`, `*path(s)`) that
  carries no class.

---

## Requirement → hook (RFC §5.1)

Map a runtime need to a primitive; do not invent a new hook. Tools and declarative HITL work on ReAct, Deep and Graph agents. Model-loop hooks
use LangChain middleware on ReAct/Deep.

| Need | Hook |
| --- | --- |
| Add tools | `tools(ctx)` — works on ReAct, Deep and Graph agents |
| Tool built at chat time | `middleware()` override, `wrap_model_call` editing `request.tools` — ReAct only |
| Runtime context split from LLM args | `CapabilityContext` via the middleware closure |
| Edit conversation state (edit notice, attachment note) | `before_model` returning a state-update dict `[T2]` |
| Contribute a system-prompt fragment | `wrap_model_call` / `modify_model_request` editing the prompt |
| Guardrails / summarization / PII / retries | prebuilt LangChain middleware — free |
| Tool approval (HITL) | declare `HitlSpec`s from `hitl_specs()`; the single platform gate merges them — capabilities never ship interrupt middleware (RFC §5.4) |
| Save starts background work the agent must wait for | `readiness(stored, identity)` returning `CapabilityReadiness.pending()` / `.failed(detail)`; return quickly (it may start background work, never wait for it); control-plane keeps the agent suspended (`capability_pending`) until it returns ready (`RUNTIME-EXECUTION-CONTRACT.md` §8.121); ship a frontend locale key `capability.<id>.preparing` (a lowercase fragment saying what it prepares) so the agent card and form name the work instead of the generic text |

All three runtimes build `CapabilityContext` through the same assembly path:
identity, typed stored config, turn options, team settings and `RuntimeServices`
reach `tools(ctx)` unchanged. Graph keeps those original tool objects and calls
LangChain's `ainvoke`, including native argument validation and asynchronous
execution of synchronous tools. `content_and_artifact` results preserve Fred
sources/UI parts; content fills empty artifact blocks without replacing authored
blocks. For reliable failure classification on Graph, return a typed
`ToolInvocationResult(is_error=True)` artifact or let exceptions propagate. A
plain-content tool using native `handle_tool_error` / `handle_validation_error`
returns only its handled string on Graph, with no failure status; use
`content_and_artifact` if configuring those handlers. Model middleware and MCP prompt-group injection remain specific to the
ReAct/Deep model loop; Graph authors control their own model prompts.

For a document-reading tool, append `ToolContentBlock.document_context(uids)`
to the successful artifact when the result contains content from authorized
documents. Use the UIDs of documents that contributed content to the result.
Query inputs and catalog listings are scope or discovery metadata. The context
block stays out of the model text and supports provider-block notices separately
from the answer's citation list.

Graph capability approval uses the same `HitlSpec` predicate, question and choices
as ReAct/Deep. Only an explicit `proceed` executes the tool. A refusal returns an
`is_error` tool result to the graph node. Deep child agents still cannot open a
human wait; approval belongs to their parent.

Set `manifest.available_to_subagents=False` for a capability that creates a
downloadable file or other user-facing deliverable. The default is `True`.
Deep currently keeps a disabled capability's tools, middleware, HITL bindings
and tool instructions on the parent; native children cannot invoke those tools
or see their instructions. Children can return working data and sources through
other capabilities, and the parent decides whether to publish a deliverable.
Parent ReAct and Graph agents are unaffected.

Graph tool calls through `invoke_tool` and `invoke_runtime_tool` use native
LangGraph tasks. Completed results and the exact invocation awaiting approval
survive node replay. Keep call ordering deterministic across resume. This does
not checkpoint arbitrary side effects in node code, model calls or delegation;
external writes still need idempotency for crash recovery between the write and
its checkpoint.

Chat-time controls: return `ChatControlSpec`s from `chat_controls(config)` (computed at
session-prep, never persisted — RFC §3.3, §3.7). A stock widget's params are SDK models
(`contracts/models.py`) — import them, never re-declare them — and they carry the
widget's *default* only: the value the user then picks travels on `RuntimeContext`, not
in the capability's turn options. Chat parts: extend the `UiPart` union
by declaring a part with a `Literal` `type` discriminator in `manifest.chat_parts`
(RFC §3.6). Both are shown in `fred-capability-document-access`.

Needs the bytes of a file the user attaches in chat? The platform keeps none
(fast-ingest extracts text, then deletes the file). Declare
`onChatAttachment(file, {capabilityId, baseUrl, teamId, sessionId, dispatch})` on the
frontend plugin: the chat calls it for every attached file in a session where the
capability is active, in parallel with ingestion and before the attachment turns
"ready" — best-effort, a rejection never fails the attachment. It may return a
"forget" callback, which the chat calls when the user removes that file, so the
capability's copy goes with it. The hook only fires when
the composer shows its paperclip, i.e. when some capability on the agent declares the
`attach_files` chat control — today `document_access` with its attachments source on,
so an agent using such a hook needs that capability too. Upload what you need
to your own `manifest.router` route and keep it in an owned table. Contract:
`features/capabilities/chatAttachmentRegistry.ts` (handler lookup) and
`ManagedChatPage/useChatAttachments.ts` (call site).
`word_template` uses this hook for placeable images only; its document base
always comes from a configured template library.

**Used a `middleware()`-only row above?** Declare `manifest.execution_models =
("react",)` — the default is `("react", "graph")`. Skipping this is not a safe default:
a Graph agent selecting a `middleware()`-only capability that left the default fails
loudly at assembly (`CapabilityError`) rather than silently getting no tools.

**Is it even a capability?** If the thing you want to add adjusts *how the model
is called* rather than *what the model can call*, it is probably not one.
Reasoning went through a full capability implementation before being withdrawn
for exactly this reason (`CONTROL-PLANE-PRODUCT-CONTRACT.md` §33): an agent does
not *use* reasoning the way it uses document search, so offering it in the Tools
tab put the decision in the wrong mental model. It now ships as a plain agent
field plus a platform-emitted chat control. Model-call parameters, per-turn
platform options, and anything an author would not describe as "a thing this
agent can do" belong outside the capability system.

---

## The three authoring lanes (RFC §7)

| You need | You author | Fred code written |
| --- | --- | --- |
| Tools + config + prompt fragment | an **MCP server** registered in the catalog → it *is* a capability, id == the catalog server id (no prefix — #1988) | **zero** `[T1]` |
| Full vertical (`validate_config`, middleware, `router`, `tables`, team settings) | a **capability package** built on `fred-sdk` | the package only |
| First-party | same package model, installed in the `fred-agents` pod via a `pyproject.toml` dependency (worked example: `libs/capabilities/fred-capability-ppt-filler`, #1903) | the package only |

First-party capabilities (`libs/capabilities/*`) are published to PyPI with the
libs, each under its own version, one package each. A third-party pod
declares the ones it needs as dependencies, exactly as `fred-agents` does:
installing a package registers its capabilities, so a pod carries only those.

**Do not** build a "capability pod" and **do not** put capability runtime code in
control-plane — it stays the proxy/registry/team-policy authority (RFC §7).

---

## Registration, boot invariants, tables

Declare `supports_default_activation=True` for a native tool that runs with
its built-in defaults. Both agent configuration models must accept `{}`.
Inherited tools skip the agent save hook. Optional uploads and preparation
remain available when the defaults leave the preparation activation field
empty. Declare prerequisites on the pod under `default_activation_services`.
Editors can exclude an inherited tool or save custom settings as an explicit
selection on one agent.

Declare a `fred.capabilities` entry point pointing at the subclass — see any
`libs/capabilities/*/pyproject.toml`. `fred-runtime` declares none: it ships the
capability framework, never a capability. The registry
auto-discovers installed packages at pod boot and **fails startup loudly** on any invalid
registration (`libs/fred-runtime/fred_runtime/capabilities/registry.py`,
`boot_capability_registry`): `DuplicateCapabilityIdError`, `DuplicateChatPartKindError`,
`MissingRequiredEnvError`, `DefaultOnRequiredSettingsError` (RFC §4). Never register a
capability twice (entry point *and* manual `register`) — that trips the duplicate gate.

Owns tables? Put them under the capability's **own** `DeclarativeBase`, name them
`cap_<id>_*`, use no foreign keys, ship an Alembic tree beside the package, and
return its path from `migrations_location()`. `python -m fred_runtime migrate` applies it
under `cap_<id>_alembic_version` (RFC §7.1). `fred-capability-writable-document`
is the pattern — `store.py` + `writable_document_migrations/`.

**Team scope** (RFC §8.3): `TeamScopePolicy.DEFAULT_ON` (usable without an admin gate — a
capability with a *required* team-settings field cannot be default-on) or `ADMIN_GATED`
(default). `document_access` is default-on. MCP catalog servers carry the same policy via
`MCPServerConfiguration.team_scope` in `mcp_catalog.yaml` (default `admin_gated` — a
deployment must explicitly opt a server into `default_on`, #1988); there is no separate
MCP enablement mechanism.

**Manifest id pattern (#1988):** `CapabilityManifest.id` must match
`^[A-Za-z0-9][A-Za-z0-9._-]{0,255}$` (FGA- and URL-safe) — a bad id fails pod boot
loudly instead of crashing control-plane FGA tuple writes later. No capability id may
carry a `:` or other separator; this is why MCP capability ids are the bare catalog
server id, not a `mcp:`-prefixed string.

**Manifest icon:** `CapabilityManifest.icon` is a **Material Symbols name in
snake_case** (e.g. `graphic_eq`, `find_in_page`, `extension`) — the frontend renders
it as a font ligature, so a name outside the supported set shows as raw text. The
supported set is the `materialIcons` list in
`apps/frontend/src/rework/components/shared/utils/Type.ts`; to use a new glyph, add
its name there (any name from https://fonts.google.com/icons works). Unknown names
fall back to a generic capability icon in the admin catalog.

---

## Conversation state and forks

Decide what the user should be able to resume from an earlier assistant reply.
Keep scratch state that can be rebuilt in the current turn. Persist an unfinished
draft only when another turn or worker needs it, and give it an owner and a cleanup
condition. Publish downloadable files through the conversation filesystem.

For an editable deliverable, join the Runtime's fork lifecycle through the SDK
hooks in `fred_sdk/contracts/capability/base.py`:

- Scope durable rows by `session_id` and declare them in `manifest.tables`.
  List the live metadata and content references in `conversation_state_tables`.
  Use `conversation_state_keys` to select the records needed at the checkpoint,
  such as the images already placed in a document.
- Store substantial contents as immutable payloads in the owning capability.
  Reuse one payload per content digest within a conversation. Both the live
  editor and the version index should reference it. Keep full documents,
  file bytes, and edit journals out of `session_editing_versions.state`.
  Keep payloads while a live row or a retained checkpoint needs them.
  Release superseded drafts once they have no readers.
- Implement `copy_conversation_version_assets` to resolve the payloads required
  by the supplied retained states within `max_bytes`, and persist them under the
  target conversation. Runtime restores the selected checkpoint as the target's
  live state. The source and target can then evolve and be erased independently.
  Register additional session-owned payload and cache tables in
  `conversation_cleanup_tables` and use the Runtime's session write fence for
  delayed writes that could recreate erased data.
- For historical downloads, declare `conversation_export` and implement
  `render_conversation_version` using the target session's stored references.
  Use `restore_fork_documents` when restored documents need chat cards and
  `require_ready_fork_routes` for conversation-scoped editor routes that need
  the target to be ready.

`spreadsheet` is the reference for a versioned workbook spec.

For staged chat output, declare `conversation_publication_kind` and
implement `publish_conversation_parts`. The Runtime calls it in the same
managed transaction as history and editing snapshots. Use
`CapabilityIdentity.exchange_id` for drafts that must survive a resume.
`technical_diagram` shows how to publish a final revision per object and
copy immutable payloads when forking.
`word_template` shows how to retain templates, images, and edit batches for
historical rendering. Validate the checkpoint path on PostgreSQL using
`apps/fred-agents/tests/test_fork_editing_state.py` as a starting point.

---

## Ships a side panel? Declare its launcher (#2459)

A side panel is declared in the capability's frontend plugin
(`apps/frontend/src/rework/features/capabilities/<id>/plugin.ts`), keyed by the
manifest's `SidePanelSpec.widget`. The value is a spec, not a bare component:

```ts
sidePanels: {
  ppt_preview_pane: { Component: PptPreviewPane, icon: "slideshow", useHasContent: useHasPptPreview },
},
```

- `icon` - the glyph of the panel's launcher in the chat page's floating rail, from
  the same `materialIcons` set as the manifest icon above. Reuse the glyph the
  capability's own chat card and pane header already carry, so the launcher reads as
  the same thing they open (`slideshow` for the ppt_filler deck, `edit_document` for
  the writable_document editor).
- `useHasContent` - a hook answering "does this panel have anything to show for the
  OPEN conversation?". Omit it and the launcher is always offered; a capability that
  produces something on demand should implement it, or every session that merely
  ACTIVATES the capability gets a button onto an empty panel. Scope the answer to the
  conversation in the URL - capability slices are global, so state from a previous
  conversation otherwise lights the launcher up on a fresh chat. Read the id with
  `useOpenSessionId()` (`features/capabilities/useOpenSessionId.ts`), and answer from
  the capability's own list endpoint when it has one: `writable_document` does, so its
  launcher is right as soon as the conversation loads, while `ppt_filler` has to wait
  for its chat cards to render and register their deck.

`useHasContent` also gates **restoring** the panel: re-opening a conversation
brings back whichever panel the user left open there, and this hook is what says
the content is still around. So answer `false` while it is on its way, never
"probably not" — the host waits for a `true` rather than concluding there is
nothing. Nothing else is needed to take part: a panel is restored because it is
declared, not because the capability wired anything up (2026-09-11 — this
replaced a `sessionProbes` plugin field that only one capability ever used).

---

## Ships something users see? Add its tutorial tour

A capability users interact with gets a short discover tour, listed only when the
personal space grants it: a `TourDefinition` in
`apps/frontend/src/rework/features/onboarding/tours.ts` with
`requiresFeature: "<capability id>"`, `data-tour` anchors on the capability's UI,
FR/EN texts, and a sample file under `apps/frontend/public/tutorial/` if it needs
one. How-to and step options: `docs/swift/ux/COMPONENT-UX.md`, Guided tutorial.

## Ships a router? Regenerate its API slice (#1979)

A capability whose manifest declares a `router` gets its own OpenAPI doc and its own
generated RTK Query slice under `apps/frontend/src/rework/features/capabilities/<id>/api/`.
Touched the router → regenerate that capability's slice:

```
cd apps/frontend && make update-<id>-capability-api    # e.g. update-demo-echo-capability-api
```

The generated slice + dumped schema are `.prettierignore`d (see `apps/frontend/Makefile`
and `apps/frontend/.prettierignore`). Never hand-edit them.

**Skip every query until the capability is routed.** `createCapabilityBaseQuery`
resolves the pod's base URL from `capabilityRoutingSlice` at request time and fails
loudly when it is not there yet. On a hard page load that answer lands after the
first render, so a query fired too early gets its failure cached against args that
never change again - the capability then looks empty for the whole page load, while a
client-side navigation into the same page works (routing is already in the store).
Guard every hook on the capability's own API:

```ts
const routed = useCapabilityRouted(CAPABILITY_ID);
const { currentData } = useListThingsQuery({ sessionId }, { skip: !sessionId || !routed });
```

Prefer `currentData` over `data` for anything scoped to the open conversation: `data`
deliberately keeps the last resolved result across an arg change, so on a session
switch it answers for the conversation the user just left.

---

## Testing expectations

### Long-running preparation

Declare `PreparationSpec` on the manifest when a saved asset needs expensive work
before an agent can use the capability. List accepted asset slots, input and
output limits, a rules version, timeout, retry count and whether the result
gates agent readiness. Set `config_fields` to the saved fields that affect
preparation so display or turn-only edits do not start a new job. Implement
`AgentCapability.prepare(context)` in the
capability package. The context supplies immutable original assets, a bounded
artifact writer and optional shared services such as Knowledge Flow vision.
Return a reference under the current attempt's artifact prefix plus a short
summary. The runtime registry resolves the hook in the standalone
`fred-agents` preparation worker; chat pods do not start these jobs.

The control plane accepts declared uploads, persists an intention with the
agent revision, dispatches it to Temporal and publishes the result only while
that revision is current. Status and retry use the generic preparation API.
At turn admission, all current gating preparations must have succeeded. A
capability consuming derived artifacts reads the current result reference from
`SaveContext`/`RuntimeServices`, not an earlier result or a process-local cache.
Copy/export paths carry the original asset into a new owner scope. Superseded
artifacts and originals are reclaimed after a grace period by the worker.
The `example` and `reverse` fixtures in the control-plane and runtime worker
tests show the same save, dispatch, status, readiness and hook path for two
different capabilities.

This contract is for agent-owned preparations. Platform-owned PPT defaults
also need an effective-pointer policy so a failed replacement cannot interrupt
the current default.

Unit-test the capability in isolation (see `libs/fred-runtime/tests/test_capability_*`):
register it and call `registry.validate()` to prove it passes the boot invariant; exercise
`validate_config`, `chat_controls`, and each tool with a stubbed `RuntimeServices` port
(a bare harness may inject `None` — fail loud, as `document_access` does). Shipped a
breaking config change (removed/renamed/retyped a field)? Add a `resolve_stored_config`
round-trip test for the `upgrade_config` path too — see "Evolving a capability's config"
above. Run the affected tests and `make code-quality` from the monorepo root.

---

## Hard rules (do not break)

- **Link, don't duplicate** — import the SDK models and reference the pilot by path;
  never restate a manifest field inline (RFC §14).
- **Never hand-edit the central union/registry hotspots** the abstraction exists to
  eliminate (RFC §1.1); extend the `UiPart` union by *declaring* a chat part, not by
  editing the union.
- **No capability runtime code in control-plane** (RFC §7).
- **Classify every reference-like setting** scope-private, asset key or public (see
  "Scope-private settings"); the guard test fails otherwise.
- **Never persist asset blobs in `tuning_json`** — store binaries through a service in
  `validate_config` and keep only their keys (RFC §3.8).
- **Keep runtime info out of LLM-exposed tool signatures** (RFC §3.5).
- **Re-raise a run stop** — a tool that turns a failure into text first checks
  `unwrap_run_stop_error(exc)` from `fred_sdk.contracts.runtime` and re-raises what it
  finds, so a stopped run ends instead of reaching the model as tool text.

### Native web research port

`RuntimeServices.web_research` exposes the SDK `WebResearchPort` for bounded
search/fetch requests. As for every runtime service, `fred-runtime` implements the
port (engine and search providers in `fred_runtime/app/web_research_*.py`, bound to
the authenticated subject and activity store); the native capability provides only
its manifest, tools, citations and the Admin > Features settings router, which reaches
the engine through `capability_web_research_settings`. Proxy configuration, credentials,
identity and retention are deployment/runtime data and never tool arguments.
The engine runs inside Fred Agents with direct public access or an optional
operator-owned forward proxy in a DMZ. No extra Fred service is needed. See [web research operations](../ops/migrations/2980-native-web-research.md).
