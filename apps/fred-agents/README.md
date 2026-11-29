# fred-agents

Fred's Weaver agent pod ships three templates:

- **Custom assistant** (`fred.github.assistant`): configurable ReAct assistant.
- **Custom planning assistant** (`fred.github.deep_assistant`): configurable Deep assistant with built-in workspace tools.
- **Test assistant** (`fred.github.test_assistant`): deterministic scenarios for UI and runtime validation.

The Custom and Planning templates impose no external capabilities by default.
Operators select each instance's tools from the capabilities authorized for its
organization. Capability packages remain installed independently of agent templates.

## Local Runtime Wiring

`apps/fred-agents` currently serves its runtime API under:

- `app.base_url = /fred/agents/v2`

That base path must stay aligned across three places during local development:

1. `apps/fred-agents/config/configuration*.yaml`
2. `apps/control-plane-backend` `platform.runtime_catalog_sources.*`
3. the frontend reverse proxy (`frontend/vite.config.ts` or nginx ingress)

Minimal local example:

```yaml
# apps/control-plane-backend/config/configuration*.yaml
platform:
  runtime_catalog_sources:
    - runtime_id: fred-agents
      base_url: http://127.0.0.1:8000/fred/agents/v2
      enabled: true
      ingress_prefix: /fred/agents/v2
```

And in the frontend proxy, expose `/fred` to the local pod on port `8000`.

If `base_url` is correct but `ingress_prefix` or the frontend proxy is wrong,
templates may still appear in the UI while managed execution fails later during
`prepare-execution` or runtime calls.

## Docker image contract

The shared base and the concrete agent image are defined in:

- `images/agent-pod-base/Dockerfile` - Ubuntu 24.04, Python 3.12,
  headless LibreOffice Writer and Impress, fonts, `fred-pod`, `fred-core`, `fred-sdk`, `fred-runtime`,
  and their locked third-party dependencies. It contains no capabilities.
- `apps/fred-agents/dockerfiles/Dockerfile-prod`

Build both from the repository root:

```bash
docker build -f images/agent-pod-base/Dockerfile -t agent-pod-base:local .
docker build --build-arg BASE_IMAGE=agent-pod-base:local \
  -f apps/fred-agents/dockerfiles/Dockerfile-prod -t fred-agents:local .
```

Or from the app directory:

```bash
make docker-build
make docker-run
```

`make docker-build` builds the base first. Every push to `weaver` publishes both
images as `v5-dev`; a `code/v*` tag publishes both under the same release
version. Pull request checks build the base from the same checkout as the agent
image without publishing either one. A base change also rebuilds the agent
image. Image CVE scans in PRs report findings without blocking publication.

The base has its own manifest and lock under `images/agent-pod-base/`. After
changing shared Python dependencies or refreshing `apps/fred-agents/uv.lock`,
realign the base lock with the agent's common package versions:

```bash
cp apps/fred-agents/uv.lock images/agent-pod-base/uv.lock
uv lock --project images/agent-pod-base --offline
python3 -m unittest discover -s scripts/tests -p 'test_agent_base_lock.py'
```

The CI alignment check catches changes to shared direct dependencies and
version drift. Capability packages remain in the final agent image.

Runtime contract:

- entrypoint: `python -m fred_agents`
- host / port / log level come from the mounted YAML config
- `.env` + `configuration.yaml` stay externalized under `/app/config`
- `mcp_catalog_external.yaml` is mounted by the Fred chart when configured.

Model offers, defaults and permissions come exclusively from the central Weaver
resolver, once per external turn. The pod has no model catalog or discovery.
`inference_credentials` provisions only local access: each entry binds
`credential_binding` and `api_root`, and names the locally supplied secret environment
variables that the connection's authentication requires, among `api_key_env`,
`client_secret_env` and `gateway_key_env`. An entry is required even without a secret.
Both values and that exact set of variables must match the approved resolver connection.
This configuration grants no model permission. No source or credential is enabled by
default. Connection forms are described in the
[Control Plane README](../control-plane/README.md#inference-connection). A missing or
mismatched binding refuses execution.

`ai.normalize_streamed_tool_call_ids` defaults to `true`. This deployment-only
switch controls the shared Python correction for malformed continuation IDs in
admitted Chat Completions streams. Set it to `false` and restart the affected pod
to diagnose a provider compatibility problem; restore `true` afterwards. It
applies to all admitted models in that pod, including title calls and native
children that use the same factory. It changes neither model permissions nor
arguments. There is no UI toggle; Responses API and Rust Ralph are unaffected.
With the Fred chart, set
`applications.fred-agents.configuration.ai.normalize_streamed_tool_call_ids`;
with the standalone agent-pod chart, set
`configuration.ai.normalize_streamed_tool_call_ids`.

M4 requires a managed instance and canonical `runtime_context.space_id`, plus
trusted person/workload delegation. Each turn, including a later HITL resume,
resolves again; retries and children keep the current turn's local authority.
Direct-template execution and the legacy pod draft endpoint refuse inference
without that context. Weaver agent drafts use the Control Plane's space-scoped
admission and embedded generation client.

Tabular instructions and composer controls come from the native
[`fred-capability-mcp`](../../libs/capabilities/fred-capability-mcp/README.md)
capability. Enable it through the ordinary capability policy; no MCP connection
or technical activation is required. Control Plane and each Agent Pod must
configure the same Knowledge Flow API base URL. Admission supplies its trusted
Tabular endpoint, and execution uses the user's delegated document scope.

No Tabular or Prometheus technical catalogue is packaged. Knowledge Flow pod
catalogue entries fail startup explicitly. Author defaults and agent selections
use the stable native Tabular capability ID directly.

Independent/non-migrated pod MCP catalogs retain the SDK loader and explicit
`FRED_MCP_CATALOG_FILE` / `FRED_MCP_EXTERNAL_CATALOG_FILE` configuration. Their
instruction files and custom capability behavior remain supported. New managed
external servers, including Streamable HTTP gateways, use the central MCP page;
none receive Fred identity or document context. `document_access` remains native
SDK/REST. See [the Knowledge Flow reception procedure](../control-plane/README.md#real-knowledge-flow-reception-two-pods).

Minimal run example:

```bash
docker run --rm -it \
  -p 8000:8000 \
  -v "$(pwd)/apps/fred-agents/config:/app/config:ro" \
  fred-agents
```
