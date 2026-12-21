# Model Configuration Summary

This document is the central summary for model configuration across:

- `apps/fred-agents` (and any third-party agent pod built with `fred-runtime`)
- `knowledge-flow-backend`

## Source Of Truth

The two surfaces configure models differently.

- **Agent pods** (`apps/fred-agents`, or your own pod)
  - Model routing comes from `apps/fred-agents/config/models_catalog.yaml`
  - The catalog can be overridden with the `FRED_MODELS_CATALOG_FILE` environment variable
  - The production routing surface currently publishes `chat` profiles only

- **Knowledge Flow backend**
  - Models are configured directly in `knowledge-flow-backend/config/configuration*.yaml`
  - Main keys:
    - `chat_model`
    - `embedding_model`
    - `vision_model`

Detailed examples are centralized in:

- `apps/fred-agents/config/models_catalog.yaml`
- `apps/fred-agents/config/configuration_prod.yaml`
- `knowledge-flow-backend/config/configuration_prod.yaml`

## Agent Pod Model Catalog

### Catalog Shape

Agent pods use a catalog-first model routing file (`models_catalog.yaml`) with this structure:

- `version`
- `common_model_settings`
- `common_model_settings_by_capability`
- `default_profile_by_capability`
- `profiles`
- `agent_profile_overrides`

The strict loader lives in:

- `libs/fred-runtime/fred_runtime/model_routing/catalog.py`

Important behavior:

- `default_profile_by_capability.chat` selects the pod's chat fallback
- each `profile` contains one `ModelConfiguration`
- `common_model_settings` are merged into profile settings
- `agent_profile_overrides` optionally maps an `agent_id` to a chat profile
- team policy is configured in control-plane, not in this file

### Minimal Catalog Example

```yaml
version: v1

common_model_settings:
  max_retries: 0
  temperature: 0.0

default_profile_by_capability:
  chat: default.chat.mistral

profiles:
  - profile_id: default.chat.mistral
    capability: chat
    context_window_tokens: 256000
    model:
      provider: openai
      name: mistral-medium-latest
      settings:
        base_url: https://api.mistral.ai/v1

agent_profile_overrides:
  my.expensive.agent: default.chat.mistral
```

Profile ids are opaque identifiers: use readable names, but do not rely on a
`chat.` prefix for behavior. The declared `capability: chat` is authoritative.
Do not duplicate chat profiles as `language` profiles; `language` has no active
first-party routing consumer.

### Chat context capacity

Set `context_window_tokens` on each chat profile to the total window served by
its deployment. Set `max_input_tokens` when the endpoint has a separate input
limit and `max_output_tokens` when the output ceiling is known. The router
reserves output within the total window and applies the lower input limit.
ReAct and the conversation's Deep Agent use that input budget. Deep applies
its native compaction policy and falls back to its native model profile when
the router has no resolved limit.
These fields belong beside `capability`, outside `model.settings`.

The pod's Fred Runtime configuration controls automatic compaction for ReAct,
Deep (including its native subagent), and opted-in Graph agents:

```yaml
ai:
  context_compaction_threshold_percent: 85
```

The threshold accepts integer percentages from 1 to 99 and defaults to 85.
Manual `/compact` works independently of this threshold. Input limits and Deep's
native overflow protection still apply. Without known capacity, Deep scales
its native fixed-token threshold by the configured percentage.

A configured discovery source can report `context_length`, `max_model_len` or
`max_context_length`, as well as separate input and output limits. A smaller
reported limit applies to profiles for the same provider, endpoint and wire
model. Discovery runs with the existing catalog refresh. For a gateway whose
discovery omits these fields, declare the actual served window in its catalog.
When a platform binding matches the provider, endpoint and wire model of a
catalog entry, it can use that entry's limits.
Without a trusted input limit, ReAct uses a 16,000-token input budget.

The bundled catalog and Fred Helm values declare the published ceilings.
Custom ConfigMaps or chart overlays can set smaller limits for their routes.
[OpenAI model catalog](https://developers.openai.com/api/docs/models) ·
[Mistral limits](https://docs.mistral.ai/resources/known-limitations) ·
[Mistral Large 4](https://docs.mistral.ai/models/mistral-large-4-0) ·
[Claude context windows](https://platform.claude.com/docs/en/build-with-claude/context-windows) ·
[Ollama Mistral](https://ollama.com/library/mistral)

## Knowledge Flow Backend

### Where To Configure

Knowledge Flow still configures models directly in `configuration*.yaml`:

```yaml
chat_model:
  provider: openai
  name: gpt-4o-mini
  settings:
    temperature: 0
    max_retries: 0

embedding_model:
  provider: vertex-ai-model-garden
  name: publishers/baai/models/bge-m3
  settings:
    project: your-gcp-project-id
    location: europe-west1

vision_model:
  provider: vertex-ai
  name: gemini-2.5-flash
  settings:
    project: your-gcp-project-id
    location: europe-west1
```

## Minimal Examples

### Agent Pod Profiles (`models_catalog.yaml`)

OpenAI chat profile:

```yaml
- profile_id: chat.openai.gpt-6.2-sol
  capability: chat
  model:
    provider: openai
    name: gpt-6.2-sol
    settings:
      temperature: null
      use_responses_api: true
```

OpenAI-compatible Mistral profile:

```yaml
- profile_id: chat.mistral.medium
  capability: chat
  model:
    provider: openai
    name: mistral-medium-latest
    settings:
      base_url: https://api.mistral.ai/v1
```

Azure APIM chat profile:

```yaml
- profile_id: chat.apim.gpt-6-sol
  capability: chat
  model:
    provider: azure-apim
    name: gpt-6-sol
    settings:
      azure_apim_base_url: https://api.thalesdigital.io
      azure_apim_resource_path: /ai-models/openai
      azure_openai_api_version: 2024-06-01
      azure_tenant_id: "${AZURE_TENANT_ID}"
      azure_ad_client_id: "${AZURE_AD_CLIENT_ID}"
      azure_ad_client_scope: "${AZURE_AD_CLIENT_SCOPE}"
      request_timeout: 300
      stream_usage: false
      temperature: null
      extra_body:
        reasoning_effort: none
```

Azure APIM uses Chat Completions on the deployment URL by default, including
when the agent binds tools. Set `use_responses_api: true` only for profiles
whose APIM product exposes the `/v1/responses` operation.

Ollama chat profile:

```yaml
- profile_id: chat.ollama.mistral
  capability: chat
  model:
    provider: ollama
    name: mistral:latest
    settings:
      base_url: http://host.docker.internal:11434
```

Vertex AI Model Garden chat profile:

```yaml
- profile_id: chat.vertex.mistral-small
  capability: chat
  model:
    provider: vertex-ai-model-garden
    name: mistral-small-3.1-24b-instruct-2503
    settings:
      model_family: mistral
      project: your-gcp-project-id
      location: europe-west1
      request_timeout: 90
```

### Knowledge Flow Models (`configuration*.yaml`)

OpenAI chat + embeddings + vision:

```yaml
chat_model:
  provider: openai
  name: gpt-4o-mini
  settings:
    temperature: 0

embedding_model:
  provider: openai
  name: text-embedding-3-large
  settings: {}

vision_model:
  provider: openai
  name: gpt-4o-mini
  settings:
    temperature: 0
```

Ollama chat + embeddings:

```yaml
chat_model:
  provider: ollama
  name: qwen2.5:3b-instruct
  settings:
    base_url: http://localhost:11434
    temperature: 0.7

embedding_model:
  provider: ollama
  name: nomic-embed-text
  settings:
    base_url: http://localhost:11434
```

Azure OpenAI chat + embeddings:

```yaml
chat_model:
  provider: azure-openai
  name: your-chat-deployment
  settings:
    azure_endpoint: https://<your-azure-openai>.openai.azure.com
    azure_openai_api_version: 2024-06-01

embedding_model:
  provider: azure-openai
  name: your-embedding-deployment
  settings:
    azure_endpoint: https://<your-azure-openai>.openai.azure.com
    azure_openai_api_version: 2024-06-01
```

Vertex AI Gemini chat + embeddings + vision:

```yaml
chat_model:
  provider: vertex-ai
  name: gemini-2.5-flash
  settings:
    project: your-gcp-project-id
    location: europe-west1
    temperature: 0
    request_timeout: 90

embedding_model:
  provider: vertex-ai
  name: text-embedding-005
  settings:
    project: your-gcp-project-id
    location: europe-west1

vision_model:
  provider: vertex-ai
  name: gemini-2.5-flash
  settings:
    project: your-gcp-project-id
    location: europe-west1
    temperature: 0
```

Vertex AI Model Garden embeddings with BGE M3:

```yaml
embedding_model:
  provider: vertex-ai-model-garden
  name: publishers/baai/models/bge-m3
  settings:
    project: your-gcp-project-id
    location: europe-west1
```

Vertex AI Model Garden embeddings with BGE Large:

```yaml
embedding_model:
  provider: vertex-ai-model-garden
  name: publishers/baai/models/bge-large-en-v1.5
  settings:
    project: your-gcp-project-id
    location: europe-west1
```

Vertex AI Model Garden embeddings with Qwen:

```yaml
embedding_model:
  provider: vertex-ai-model-garden
  name: publishers/qwen/models/qwen3-embedding-0.6b
  settings:
    project: your-gcp-project-id
    location: europe-west1
```

## Supported Providers

Provider support implemented in `fred-core/fred_core/model/factory.py`:

| Provider                 | Chat | Embeddings | Vision                    |
| ------------------------ | ---- | ---------- | ------------------------- |
| `openai`                 | yes  | yes        | yes                       |
| `azure-openai`           | yes  | yes        | yes                       |
| `azure-apim`             | yes  | yes        | yes                       |
| `ollama`                 | yes  | yes        | yes (if multimodal model) |
| `vertex-ai`              | yes  | yes        | yes                       |
| `vertex-ai-model-garden` | yes  | yes        | no                        |

## Required Settings By Provider

- `openai`
  - No required YAML setting.
  - Required secret in env: `OPENAI_API_KEY`.

- `azure-openai`
  - Required YAML settings:
    - `azure_endpoint`
    - `azure_openai_api_version`
  - Required secret in env: `AZURE_OPENAI_API_KEY`.

- `azure-apim`
  - Required YAML settings:
    - `azure_ad_client_id`
    - `azure_ad_client_scope`
    - `azure_apim_base_url`
    - `azure_apim_resource_path`
    - `azure_openai_api_version`
    - `azure_tenant_id`
  - Required secrets in env:
    - `AZURE_APIM_SUBSCRIPTION_KEY`
    - `AZURE_AD_CLIENT_SECRET`

- `ollama`
  - Common YAML setting:
    - `base_url` (example: `http://localhost:11434`)

- `vertex-ai` (Gemini/GenAI)
  - Required YAML settings:
    - `project`
    - `location`
  - Auth:
    - local/dev: `GOOGLE_APPLICATION_CREDENTIALS`
    - on GCP: ADC attached to runtime (no key file required)

- `vertex-ai-model-garden`
  - Chat required YAML settings:
    - `project`
    - `location`
    - `model_family` (`mistral`, `llama`, `anthropic`)
  - Embeddings required YAML settings:
    - `project`
    - `location`
  - Embeddings naming:
    - set `name` to the full Vertex model path, for example `publishers/baai/models/bge-m3`
    - embeddings do not use `model_family`
  - Typical auth: same as `vertex-ai` (ADC)

## Notes

- Keep secrets in `.env`, not in YAML.
- For agent pods (`apps/fred-agents` or your own pod), use `models_catalog.yaml` as the source of truth.
- For `knowledge-flow-backend`, keep using `chat_model` / `embedding_model` / `vision_model` in the runtime config files.
- Knowledge Flow's `embedding_model` is direct service configuration. It is
  not selected by the current agent chat-routing policy.
- Use environment-specific files only for active runtime values and deployment-specific overrides.

### Diagnosing streaming deadlines

For OpenAI-compatible chat wrappers, `stream_chunk_timeout` bounds each wait for
an SDK streaming chunk after response setup. This is separate from HTTPX
connect/read/write/pool timeouts and from any gateway idle/absolute deadline.
A stream may have produced substantial output before its chunk deadline fires.
Increasing the HTTP read timeout alone does not change the chunk watchdog.

Fred's factory defaults remain connect/read/write/pool = 10/120/30/5 seconds,
with SDK `max_retries=0`; deployments can override these settings. The constructed
wrapper's effective settings appear in `llm_model_configuration` and model-call
start logs. Shared HTTP pool tuning remains first-initialization-wins, with
mismatches logged; a requested second pool configuration is not applied. The
wrapper may separately apply an explicit per-request timeout. No new setting or
changed default is introduced by the diagnostics.

Use [LLM incident diagnosis](OBSERVABILITY-AND-AUDIT.md#llm-streaming-incident-diagnosis)
to compare effective settings, streaming progress and process pressure before
changing deadlines or adding retries. Replaying a partially completed agent turn
can repeat tool effects; the diagnostic change adds no such replay.


The factory installs a narrow compatibility guard for LangChain's eager tool-call
fragment parsing. It skips JSON repair when a fragment cannot start an object;
raw fragments and final argument reconstruction remain intact. The guard targets
LangChain's internal `AIMessageChunk` parser reference, leaving its public JSON
utility unchanged. Recheck the equivalence/stream tests on dependency upgrades
and remove the guard when upstream resolves this cost. Object-prefixed malformed
fragments and large valid JSON still use upstream parsing and can consume CPU;
this is not a general event-loop latency bound.

### Waiting for provider capacity in local evaluations

Set `FRED_EVAL_MODE=true` before starting a dedicated evaluation agent pod.
Leave it unset on interactive pods. The mode applies to the whole process when
Fred first builds its shared HTTP clients. Restart the pod to change it.

On the shared async client, buffered POST requests to Chat Completions,
Responses and Messages wait through transient HTTP 429 responses. This covers
the parent, workers and Deep's context summaries when using the OpenAI-compatible
profiles. The client closes the rejected response before sleeping. It honors
`retry-after-ms` and then `Retry-After` in order of preference. Without a usable
hint it backs off exponentially up to 60 seconds. Each wait includes jitter.
Parallel calls to the same origin on this pod share the cooldown. Other pods
have independent cooldowns. There is no fixed worker limit.

Retries have no attempt or elapsed-time limit. Cancel the run to stop waiting.
Look for `event=eval_model_throttled` in the pod logs for retry counts and wait
times. These HTTP retries occur inside one logical model call. Optional HTTP
tracing stops retaining further eval retries after 64 attempts per call and
marks the trace incomplete. Normal per-request network deadlines still apply.
Explicit quota or billing failures, provider
instructions against retrying and failures after a successful stream starts
remain subject to the existing SDK and runtime error handling. Sync calls,
SDK-owned clients and non-model requests do not use this policy.
