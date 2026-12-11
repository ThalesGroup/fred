---
name: add-fred-capability
description: Author a new Fred agent capability (manifest + tools/middleware) built on fred-sdk, execution-model-agnostic (ReAct and Graph agents). Picks the right authoring lane, maps each runtime need to tools() or a middleware hook, wires entry-point registration, and enforces the capability boundary (never hand-edit union/registry hotspots, no capability code in control-plane, no runtime info in LLM tool signatures).
---

Add a new Fred **capability** — one modular agent feature carried end to end by one
object (declaration + `tools()`, its execution-model-agnostic runtime), not a feature
scattered across the codebase.

**The code is the spec; you are the map.** Read the live types and the in-tree pilot
before writing anything; never restate a manifest field from memory — it drifts.
Companion doc: `docs/swift/capabilities/AUTHORING.md`.

Tier tags `[T0]…[T4]` mark which tier a mechanism lands in (RFC §6). Unmarked = live
today. **Do not use a `[T2]`/`[T3]` mechanism as if it were live** unless the caller has
confirmed that tier is implemented on their branch — check the imports actually exist.

---

## Step 0 — Read the reference surface first (mandatory)

Do not skip this. Open and skim:

- **SDK contracts** — `libs/fred-sdk/fred_sdk/contracts/capability/`:
  `base.py` (`AgentCapability`, the four ClassVar models, `tools()`, `middleware()`),
  `manifest.py` (`CapabilityManifest`, `AssetSlot`, `ChatControlSpec`, `SidePanelSpec`,
  `TeamScopePolicy`, `UploadedFile`; `FieldSpec` lives in `fred_sdk.contracts.models`),
  `context.py` (`CapabilityContext`, `CapabilityIdentity`, `SaveContext`, `EmptyModel`),
  `hitl.py` (`HitlSpec`). Platform ports: `fred_sdk/contracts/runtime.py`
  (`RuntimeServices`, `DocumentSearchPort`, `DocumentTreePort`,
  `DocumentSummarizePort`, `DocumentPortCallError` — adapters map transport
  failures onto that typed error so capability tools can render `is_error`
  results without importing any HTTP stack).
  **Implement `tools()` — it is the primary authoring surface, execution-model-agnostic
  (works on ReAct, Deep and Graph agents).** `middleware()` has a default that wraps
  `tools()`; only override it directly for a hook `tools()` cannot express (see Step 3).
- **The canonical worked example** — `libs/capabilities/fred-capability-document-access/fred_capability_document_access/capability.py`
  (`DocumentAccessCapability`, #1906): a real tool wired to a platform service through a
  typed port, config-field scoping, one computed chat control, implemented via `tools()`.
  **Copy its shape.**
- **Not everything is a capability** — if the thing adjusts *how the model is
  called* rather than *what the model can call*, stop and reconsider. Reasoning
  was built as a full capability and then withdrawn
  (`CONTROL-PLANE-PRODUCT-CONTRACT.md` §33): an agent does not *use* reasoning
  the way it uses document search, so the Tools tab was the wrong home for it.
  It ships instead as a plain agent field (`AgentTuning.reasoning_enabled`,
  rendered in the Capabilities tab through the generic `CapabilityCard`) plus a
  platform-emitted chat control. Model-call parameters and per-turn platform
  options belong outside this system.
- **Native chat rendering tools**: a platform-owned, pure helper that turns
  supplied rows or points into a typed chat part belongs in
  `fred_sdk.support.builtins.catalog` with a `LOCAL` handler and optional
  output part. ReAct, Deep, Graph, and authored tools share that declaration.
  See `libs/fred-sdk/README.md#native-local-chat-tools`; do not create a
  capability manifest just to expose the helper.
- **Registration + boot rules** — any `libs/capabilities/*/pyproject.toml`
  (`[project.entry-points."fred.capabilities"]`; `fred-capability-documents` shows
  several entry points in one package) and
  `libs/fred-runtime/fred_runtime/capabilities/registry.py` (`boot_capability_registry`).
  MCP catalog packages use `fred.mcp_catalogs` instead: a loader accepting
  `fred_sdk.contracts.services.ServiceEndpointsPort` and returning
  `fred_sdk.resources.mcp.McpCatalog`. Pass the port as `services` to the SDK
  loaders. Internal HTTP entries declare a typed `service` and relative `path`;
  the runtime supplies the configured base URL (port and API prefix included).
  Only remote MCP transports are supported; concrete external `url` values
  remain supported.
  Follow
  `libs/capabilities/fred-capability-mcp/` for the loader and entry-point declaration;
  use the SDK catalog loaders to resolve packaged YAML and `prompt_file` references.
  New packages go under `libs/capabilities/fred-capability-<name>/` — the directory
  name is the distribution name.

---

## Step 1 — Pick the authoring lane (RFC §7)

| Caller need | Lane | Fred code |
| --- | --- | --- |
| Platform-owned pure chat rendering helper | **SDK native `LOCAL` built-in catalog** with a typed output part | SDK catalog and frontend part renderer |
| Tools + config + prompt fragment, nothing bespoke | **MCP server** registered in the catalog → it *is* a capability, id == the catalog server id, no `mcp:` prefix (#1988) | **zero** `[T1]` — do not write a capability class; register the MCP server |
| Full vertical: `validate_config`, middleware, `router`, `tables`, team settings | **Capability package** built on `fred-sdk` | the package only |
| First-party / default | Same package model, installed in the shared `fred-agents` pod (`fred-capabilities-core`) | in-tree |

If the request is "just some tools + a prompt," steer to the **MCP lane** - it needs zero
Fred code and federates across pods. Only write a capability class when the request needs
save-time validation, owned tables, a router, a chat control, a custom chat part, or a
Deep parent-only deliverable tool.

**Subagent eligibility:** `CapabilityManifest.available_to_subagents` defaults to `True`.
Set it to `False` when the capability creates a downloadable file or other user-facing
deliverable. Deep currently enforces this policy by keeping its tools, middleware,
HITL bindings and tool instructions on the parent. The flag applies to the entire
capability, not individual tools: keep child-useful search and analysis in separate
capabilities. Catalog-backed MCP capabilities currently use a generated manifest
with the default `True`, so the MCP-only lane cannot express this restriction.
See `AUTHORING.md` for the full contract.

---

## Step 2 — Declare the four typed models (RFC §3.2, §3.5, §8.2)

Declare as ClassVars on the subclass (`base.py` is authoritative):

- `ConfigModel` — what the user sends at agent creation → drives `manifest.config_fields`.
  A `FieldSpec` may set `ui=UIHints(widget="document_libraries")` to render the
  library/document tree picker in the agent form instead of the type-derived default
  input (#2023); unknown widget ids fall back gracefully. `ui.visible_when="<sibling_key>"`
  hides the field while that sibling is falsy (display-only — handle the value anyway).
- `StoredConfigModel` — what is persisted after `validate_config`; **defaults to
  `ConfigModel`**, so omit it unless save-time enrichment derives extra state.
- `TurnOptionsModel` — typed chat-time values from a chat control; `EmptyModel` if none. `[T0]`
- `TeamSettingsModel` — typed per-team enablement settings; `EmptyModel` until Tier 3. `[T3]`

Set `supports_default_activation=True` on native tools whose input and stored
configuration models both accept `{}` and whose defaults require no assets,
preparation or save-time hook. Declare any required pod service under
`default_activation_services`.

**The hard split (never violate):** a tool signature exposes ONLY LLM arguments. Identity,
config, turn options, and services reach the tool through the middleware closure over
`CapabilityContext` — never the tool schema. The per-turn binding and raw access token
**never** enter `CapabilityContext`; platform access is only through typed
`RuntimeServices` ports. `document_access` is the reference for all of this.
`DocumentSearchPort.search(..., rerank=True)` opts into Knowledge Flow reranking
after authorized retrieval; the port default is false for other callers.
For conversation files, use `ctx.services.conversation_filesystem` with absolute virtual paths.
Pass `origin="agent"` for model-supplied paths and `origin="system"` for trusted internal artifacts;
see `AUTHORING.md` for the permission and mount contract.

**Classify every setting by scope.** A setting that points to an item the agent's scope
owns (library, folder, document, tag id) is `ScopePrivate[...]` and must have a default; a
field holding a configuration-file key is `Annotated[str, AssetKey("<slot>")]`; an
identifier-like field safe to copy is `Public[...]`. A copy to another scope resets the
first, re-submits the second through `validate_config`, keeps the rest. Classify against
the scope, never the team. MCP catalog fields use `scope_private: true|false`. The guard
`apps/fred-agents/tests/test_capability_scope_classification.py` fails on an unclassified
reference. See AUTHORING.md "Scope-private settings".

**Adding a field to an already-shipped `ConfigModel`?** If it's optional with a default,
you're done — no version bump, no migration code, old stored configs just get the default.
Only a removed/renamed/retyped field needs `manifest.version` bumped plus an
`upgrade_config()` override. See AUTHORING.md's "Evolving a capability's config" section
for the full rule and the `GreeterCapability` test pattern to copy.

Declare `platform_settings_fields` for administrator settings shared by a runtime.
Use the [platform settings contract](../../../docs/swift/capabilities/AUTHORING.md#platform-settings)
to read them and order changes to process-wide limits.

---

## Step 3 — Map each runtime need to a hook (RFC §5.1)

Do not invent a hook; use the primitive. **Start with `tools()`** — it is the primary
authoring surface and the only row below that runs on both ReAct and Graph agents. Every
other row is a `middleware()` override — reachable from ReAct agents only; a Graph agent
never sees it. If your capability needs both plain tools AND one of these ReAct-only
hooks, implement `tools()` for the former and override `middleware()` for the latter —
do not fold tools into the `middleware()` override, or they vanish for Graph agents.

| Need | Hook |
| --- | --- |
| Add tools | `tools(ctx)` — execution-model-agnostic, works on ReAct, Deep and Graph |
| Tool built at chat time | `middleware()` override, `wrap_model_call` editing `request.tools` `[T2]` — ReAct only |
| Runtime context split from LLM args | `CapabilityContext` via the closure (either surface) |
| Edit conversation state | `middleware()` override, `before_model` returning a state-update dict `[T2]` — ReAct only |
| System-prompt fragment | `middleware()` override, `wrap_model_call` / `modify_model_request` — ReAct only |
| Guardrails / summarization / PII / retries | prebuilt LangChain middleware — free (ReAct only) |
| Tool approval (HITL) | declare `HitlSpec`s from `hitl_specs()` — the single platform gate merges them; **capabilities never ship interrupt middleware** (RFC §5.4) |
| Save starts background work the agent must wait for | `readiness(stored, identity)` → `CapabilityReadiness`; pending/failed keeps the agent suspended (`capability_pending`) — no control-plane code; add frontend locale key `capability.<id>.preparing` so the UI names the pending work |

Tools keep their original LangChain objects across runtimes. Use native `ainvoke`
semantics and `content_and_artifact` for structured Fred results; no Graph wrapper
or runtime-specific tool implementation is needed. `HitlSpec` works on all three
parent runtimes; Deep children cannot open a human wait. See `AUTHORING.md` for
Graph replay and idempotency constraints.

If a successful tool result includes document content, follow the document
context instructions in `AUTHORING.md` before returning its artifact.

Chat-time controls → return `ChatControlSpec`s from `chat_controls(config)` (computed at
prep, never persisted). Stock widget params (`DocumentScopeControlParams`,
`SearchPolicyControlParams`, `RagScopeControlParams`) are SDK models in
`contracts/models.py` — import, never re-declare; they carry the default only, the
user's pick travels on `RuntimeContext`. Custom chat card → a `BaseModel` with a `Literal` `type`
discriminator in `manifest.chat_parts` (the registry extends the `UiPart` union at boot;
you do **not** edit the union).

**Used any ReAct-only row above (and not `tools()`)?** Declare
`manifest.execution_models = ("react",)` — exactly that value, not just "something". A
Graph agent selecting a `middleware()`-only capability whose `execution_models` contains
`"graph"` fails loudly at assembly with a `CapabilityError`, rather than silently getting
no tools. You don't even have to remember this rule to be safe: pod boot itself refuses
registration (`InvalidExecutionModelError`) for ANY `middleware()`-only capability whose
`execution_models` contains `"graph"` — never mentioned (kept the default) or written
out explicitly, both fail the same way.

A separate, earlier gate sits on the agent side: `GraphAgentDefinition.supports_capabilities`
defaults `False`, so a Graph agent's picker offers no capability at all — yours included —
until that specific agent definition opts in. `execution_models` above only decides
compatibility once the picker is shown; it does not make one appear.

---

## Step 4 — Register + boot invariants (RFC §4, §7.1)

- Add one `[project.entry-points."fred.capabilities"]` line in the owning package's
  `pyproject.toml` pointing at the subclass (e.g.
  `my_cap = "acme_cap.capability:MyCapability"`). Installing the package IS the
  registration — there is no central list.
- **Register exactly once.** Entry point *or* a manual `registry.register(...)` in a
  test, never both — duplicate ids fail boot (`DuplicateCapabilityIdError`).
- Boot fails loudly (each a named error) on: duplicate id, duplicate chat-part
  discriminator, missing required env, and `default_on` + a required team-settings field.
- Owns tables? Own `DeclarativeBase`, `cap_<id>_*` names, no foreign keys, an Alembic
  tree beside the package, and `migrations_location()` returning its path. See
  `fred-capability-writable-document`: `store.py` + `writable_document_migrations/`.
- The user or agent can resume editing in a later turn? Follow [Conversation
  state and forks](../../../docs/swift/capabilities/AUTHORING.md#conversation-state-and-forks).
  Classify temporary drafts, editable state, and published files. Persist resumable
  state in shared, conversation-scoped storage. Register lightweight editing
  references in `conversation_state_tables` and give retained payloads a
  capability-owned copy and cleanup path. In the new conversation, both the
  restored editor and inherited checkpoints must resolve their own payloads.
- To stage parts until a managed reply completes, register
  `conversation_publication_kind` and implement
  `publish_conversation_parts`. Use the trusted exchange ID from
  `CapabilityIdentity` for drafts. See `technical_diagram` for the
  publication and fork example.
- Team scope: `TeamScopePolicy.DEFAULT_ON` (no admin gate; incompatible with a *required*
  team-settings field) or `ADMIN_GATED` (default). MCP catalog servers use the same enum
  via `MCPServerConfiguration.team_scope` in `mcp_catalog.yaml` — default `admin_gated`.
- Manifest id must match `^[A-Za-z0-9][A-Za-z0-9._-]{0,255}$` (FGA- and URL-safe, #1988) —
  no `:` or other separator. This is also why MCP capability ids are the bare catalog
  server id, not `mcp:<server>`; `mcp_ids.py`/`is_mcp_capability_id` are retired.
- Manifest `icon` is a **snake_case Material Symbols name** (`graphic_eq`, not
  `GraphicEq` — the frontend renders it as a font ligature, so a wrong name shows as raw
  text). Pick from the `materialIcons` list in
  `apps/frontend/src/rework/components/shared/utils/Type.ts`; to adopt a new glyph, add
  its name there first. Unknown names fall back to a generic icon in the admin catalog.

---

## Step 5 — Ships a router? Regenerate its API slice (#1979)

If the manifest declares a `router`, its client is generated per-capability:

```
cd apps/frontend && make update-<id>-capability-api
```

The generated slice + dumped schema (under
`apps/frontend/src/rework/features/capabilities/<id>/api/`) are `.prettierignore`d — never
hand-edit them. See `apps/frontend/Makefile` (`update-demo-echo-capability-api`).

Route authorization: `Depends(capability_team_authorizer)` then
`require_agent_editor(team_id)` for team-scoped rows, or `require_capability_manager()` for
platform-wide writes; `Depends(capability_platform_model)` gives such a route a model port
bound to no team; `Depends(capability_web_research_settings)` gives the pod's web research
settings port (None when disabled). See AUTHORING.md and `RUNTIME-EXECUTION-CONTRACT.md`
§8.120/§8.122.

---

## Step 6 — Verify (RFC §4)

- Unit test in isolation (pattern: `libs/fred-runtime/tests/test_capability_*`): register
  the capability and call `registry.validate()` to prove it passes the boot invariant;
  exercise `validate_config`, `chat_controls`, and each tool with a stubbed
  `RuntimeServices` port. A missing port must **fail loud**, not silently return nothing.
- For resumable state, exercise the PostgreSQL fork path before and after a change,
  edit both branches independently, fork again, and erase an ancestor. Check that
  historical downloads still resolve and that released drafts and erased files are cleaned up.
- Run the affected tests and `make code-quality` from the monorepo root.
- Users interact with it? Add its discover tour (`requiresFeature: "<capability id>"`), as
  `docs/swift/capabilities/AUTHORING.md` "Ships something users see?" describes.

---

## Hard should-nots (refuse these — the abstraction exists to prevent them)

- **Never hand-edit the central `UiPart` union or the registry hotspots** (RFC §1.1).
  Contribute a chat part by *declaring* it; the registry extends the union at boot.
- **Never put capability runtime code in control-plane** (RFC §7) — it stays the
  proxy/registry/team-policy authority. No "capability pod."
- **Never persist asset blobs in `tuning_json`** — store binaries through a service in
  `validate_config`, keep only their keys (RFC §3.8).
- **Never leak runtime info into an LLM-exposed tool signature** (RFC §3.5) — config,
  identity, scope, and services flow through the middleware closure only.
- **Never restate SDK fields from memory** — import the models, link the pilot.

---

## Close-out

Report: lane chosen; the capability class + entry-point line; which typed models declared;
which hooks/controls/parts used; router slice regenerated (if any); tests added +
`make test`/`make code-quality` result; and confirmation the boot invariant passes
(`registry.validate()` green).
