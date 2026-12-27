# Reference: operations and observability

Technical companion to the [operations and observability overview](08-operations.md).
Configuration, diagnostics and runtime topology across Fred services; Control Plane
commands also live in its [component README](../../apps/control-plane/README.md).

## Logging

Services write application logs to stdout, never directly to a log store. Local
k3d uses Fluent Bit; GKE uses Cloud Logging. The application chart installs no
collector: without platform collection, logs remain available through `kubectl logs`.
The platform owns collection, access and retention.

Structured stdout, in the format shared by every Fred process. Rust services use
`fred_rust_sdk::logging`, Python services `fred_core.logs`, Knowledge Base pods
`fred_sdk.knowledge_base.logs`; a shared
[contract file](../../libs/fred-core/fred_core/tests/logs/log_contract.json) tests the
first two. The monitor selects its output with `MONITOR_LOG_FORMAT` and
`MONITOR_LOG_LEVEL`.

An `event="invariant_violation"` error log reports a defect, not a user conflict.
Its `constraint` and `table` fields locate the rule in the
[storage catalogue](A2-manager-contracts.md#storage-assertions-and-effects) or a
CHECK in the migration chain; the fix belongs in the check that should have
refused the write upstream.

| `app.log_format` | Output |
| --- | --- |
| `json` | One object per line: `severity`, `message`, `timestamp` `{seconds, nanos}`, `logger`, `service` (`control-plane`), `service_role` (`api` for `serve`, `migration` for `initialize-schema`, `job` for another command), `category`, `logging.googleapis.com/sourceLocation` (`file`, `line`, `function` = module path), `process`, `thread` |
| `text` | `<rfc3339> <SEVERITY> control-plane/<role>/<logger> <message> key=value ...`, no wrapping, colors only on a terminal without `NO_COLOR` |

- Event fields and request context are top-level and never replace core fields.
  Fields named `token`, `access_token`, `refresh_token`, `id_token`, `authorization`,
  `cookie`, `password`, `secret`, `email`, `user`, `prompt`, `completion`, `content`,
  `body`, `arguments`, `result`, `url` or `signed_url` are dropped (I11).
- Python bounds an event's own fields and its request context to 32 each, so a wide
  context never removes the event's facts. An event field beyond that bound, with an
  invalid name, or with an unsupported or oversized value, is counted in
  `dropped_fields`, never removed silently.
- Office conversion and extraction diagnostics retain document identifiers, format
  and duration, never original filenames, derived paths or converter output.
  Ingestion stages originals under an opaque name while retaining their extension.
- Crates outside the service and `fred_*` log from WARNING only, as `Dependency
  diagnostic`, without their text or text fields; numeric and boolean fields such as
  a slow acquire's `elapsed_secs` remain (I11). An error field carries the error
  chain's text, without the query string of a failed HTTP call.
- Each request gets `X-Request-ID` and `X-Correlation-ID`; its lines carry
  `request_id`, `correlation_id` and, once authenticated, `user_id`. It ends with one
  event on logger `http`: `METHOD route → status | Nms`, fields `http_method`, `route`
  (template), `http_status`, `duration_ms`, `outcome`; without a matched route, the
  message and a `path` field name the request path, never its query string; INFO
  below 400, WARNING for other 4xx, ERROR for 5xx; successful routine polls use
  DEBUG in Rust and Python (capability/document cleanup, retired vector corpora,
  trace storage cleanup and onboarding). Matching uses method and route template;
  reports and failures retain their normal severity. Successful `/healthz` and
  `/ready` probes are omitted;
  `cancelled` when the client goes away (I13).
  Fork preparation retries retain `session_id` and `attempt_id`; authorized runtime
  purge requests bind `session_id`, which joins the CP deletion receipt. That receipt
  records current blocking reason and immutable request/retention attribution, not
  a history of each retry. `purge_stage=filesystem_writes_pending` in the runtime
  HTTP context distinguishes an unfinished object write from CP's DEBUG
  `purge_stage=trace_objects_pending`; both retain the same deletion receipt.
  Trace storage cleanup runs once per runtime process, including the preparation
  worker; SQL leases coordinate claims across processes. Two consecutive failures
  emit one payload-free WARNING, and completed storage work emits one recovery
  INFO per process. Empty polls during retry leases do not clear failure state.
  For authenticated application API errors, the proxy logs valid upstream UUID
  references as `upstream_request_id` and `upstream_correlation_id` under the CP
  request context. Response references remain CP-owned; this links diagnostics,
  not distributed traces, and emits nothing when no upstream reference is valid.
- SQL role writes emit `authz.relation.grant_written` or `authz.relation.revoke_written`
  on `fred.security.audit`, with `actor_uid` when known, `subject`, `relation`,
  `resource` and `outcome: uncommitted`; no other event carries those names. Revoking a
  space role that is not held emits nothing. This stream is always JSON and includes INFO
  even when the application threshold is WARNING or ERROR. Events precede SQL commit:
  a later rollback leaves these tentative writes in the journal. They do not prove
  that a role was effectively granted or revoked (I16).
- A changed personal acceptance emits `terms.accepted` on `fred.security.audit`
  with `actor_uid`, `version` and `outcome: succeeded`, after SQL persistence.
  Repeating an existing acceptance emits no new event.
- A single global filter applies the severity rules; a suppressed dependency probe
  cannot suppress the next application event. A fatal error after startup is one
  ERROR event, `control-plane stopped`.


## Metrics and consumption

Prometheus carries technical metrics; OpenSearch supports observations of agent
activity. Control Plane's PostgreSQL journal owns recorded consumption. This
separation keeps operational measurement and accounting under distinct contracts.

The [Python KPI factory](../../libs/fred-core/fred_core/kpi/kpi_factory.py),
[Prometheus label policy](../../libs/fred-core/fred_core/kpi/prometheus_kpi_store.py)
and [Rust metrics library](../../libs/fred-rust-sdk/src/metrics.rs) provide the
implementation references. Vectorization keeps its `vectorization_duration_ms`
histogram; its byte/chunk/vector counters use `vectorization_quantity_*_total`,
without a duration unit. [Consumption analytics](A12-control-plane-api.md#consumption-analytics)
defines recording and read contracts; [footprint estimation](A14-footprint.md)
defines the estimates derived from consumption.

## Distributed tracing

The [architecture overview](08-operations.md#traces-the-path-of-an-operation) explains
the tracing concepts. For developer diagnostics, both services select
`observability.tracer: diagnostic`
and `diagnostic.collector_endpoint` in YAML; the fixed sampler records sampled
parents and drops new roots. Python uses the [core context helpers](../../libs/fred-core/fred_core/technical_tracing.py)
and [runtime provider](../../libs/fred-runtime/fred_runtime/app/technical_tracing.py);
it exports only the core technical allowlist, without Langfuse observation mapping.
Rust uses the [shared SDK](../../libs/fred-rust-sdk/src/telemetry.rs).
The [collector pipeline](../../developer_tools/benchmarks/otel-collector.yaml)
filters the file destination; its [Langfuse overlay](../../developer_tools/benchmarks/otel-collector-langfuse.yaml)
receives the same content-free technical spans from diagnostic producers.

The [interactive CLI](../../developer_tools/benchmarks/bench.go) selects spaces
and agents through existing Control Plane APIs, then reuses the conversation
scenario and its JSON/JSONL outputs. [Browser login](../../developer_tools/benchmarks/bench_login.go)
uses Keycloak PKCE with in-memory renewal; [k3d retrieval](../../developer_tools/benchmarks/bench_traces.go)
reads the existing collector volume and retains only the run's trace IDs.
The benchmark creates a W3C context per turn without exporting a client root
span. The [report importer](../../developer_tools/benchmarks/report_traces.go)
joins exported spans to those client observations by trace ID. Configuration,
capture controls and collection commands live in the
[runtime guide](../../libs/fred-runtime/README.md) and
[collection guide](../../developer_tools/benchmarks/README.md#local-collection-one-turn-then-a-campaign).

The conversation-trace implementation is connected to the runtime's shared HTTP
client and workload identity, independently of delegated turn credentials. Capture
remains disabled by default; organization settings govern sampling, retention and
capacity. Direct organization Observers and Admins may read those settings; only
Admins change them, and administration does not grant evidence access. Observers
use the runtime's existing masked projections without
consent; original evidence still requires a current grant covering its observed
history rank. Exports distinguish metadata, masked evidence and consent-scoped
content, with masked projections outside the grant. These readers reuse the same
capture indexes and recheck access after reads; they do not create retained copies.
SSE index pages expose only frame times and kinds, without granting frame content.
All diagnostic responses use `Cache-Control: no-store`. A conversation owner's
stop annotation records intent on the existing segment; it distinguishes an
interrupted stream from a disconnection without controlling execution or changing
an established success or failure. Existing lifecycle deletion revokes access and
queues physical erasure; no evidence is retained for later inspection after
deletion. Code integration and deployed journey acceptance remain separate; this
implementation description does not establish local k3d or integration-platform
reception. Logs, metrics and OpenTelemetry spans remain independent.

## Errors

Application error bodies use `{"code": "<stable code>", "detail": "<safe message>"}`.
Unregistered paths and unsupported methods use the router's 404/405 responses.

| Status | When |
| --- | --- |
| 400 | Unknown role name, placement rule broken (I1), malformed multipart import |
| 401 | Missing or invalid bearer ([authentication details](A6-security.md#authentication)) |
| 403 | Permission denied (`forbidden`), wrong bootstrap secret, `user_not_accept_gcu` |
| 404 | Unknown id or unregistered path |
| 405 | Unsupported method on a registered path |
| 409 | Unique or foreign-key violation, invariant refusal, bootstrap completed, `gcu_version_changed` |
| 413 | Import exceeds 50 MiB compressed or 100 MiB expanded |
| 422 | Invalid ZIP/declarations, `not_yet_supported` import format; invalid JSON body, short bootstrap token, half a cursor |
| 503 | Bootstrap or platform-role administration with authentication disabled; grant with no directory or incompatible subject/realm mapping |
| 500 | Anything else, logged, answered `internal error` |

Original-storage handlers distinguish malformed JSON/multipart (400), invalid fields
(422), idle/total upload timeout (408), actual byte limit (413), unavailable transfer
capacity (429), and provider/dependency/backlog unavailability (503). Name, request
binding and retry-state conflicts use distinct 409 codes. Pending upload conflicts
include `Retry-After` and `Location`; successes include the receipt location.
Streaming download errors after headers abort the body rather than append JSON.


## Configuration

`CONFIG_FILE` (default `./config/configuration.yaml`) holds the settings, in sections
`app`, `security`, `storage`, `scheduler`, `policies`. An unknown key at any level
refuses startup and names the key; the chart's values schema rejects it before
rendering. `ENV_FILE` (default `./config/.env`) holds
secrets and the two token-time settings below, and never overrides the process environment.

| Token-time setting | Default |
| --- | --- |
| `FRED_JWT_MAX_LIFETIME_SECONDS` | `3600`, maximum `exp - iat` |
| `FRED_JWT_CLOCK_SKEW` | `0`, leeway in seconds |

| Secret | Read from |
| --- | --- |
| `FRED_POSTGRES_PASSWORD` | process or `.env` |
| `KEYCLOAK_CONTROL_PLANE_CLIENT_SECRET` (host default), `KEYCLOAK_CONTROL_PLANE_CLIENT_SECRET` (chart) | the variable `security.m2m.secret_env_var` names |
| `FRED_BOOTSTRAP_TOKEN` | the variable `app.bootstrap_token_env_var` names |
| `FRED_CONTENT_ACCESS_KEY`, `FRED_CONTENT_SECRET_KEY` | variables named by `storage.content.access_key_env_var` and `secret_key_env_var`, when content is configured |

Local reference configuration:

<!-- generated: include apps/control-plane/config/configuration.yaml yaml -->
```yaml
# control-plane on the host, against the local stack of fred-deployment-factory.
# Secrets come from config/.env.

app:
  gcu_version: v1
  base_url: /control-plane/v1
  address: 0.0.0.0
  port: 8222
  log_level: info
  log_format: text
  # One-time root platform-admin bootstrap secret, from config/.env.
  bootstrap_token_env_var: FRED_BOOTSTRAP_TOKEN

security:
  profile: c3
  m2m:
    enabled: true
    client_id: control-plane
    secret_env_var: KEYCLOAK_CONTROL_PLANE_CLIENT_SECRET
    realm_url: http://localhost:8080/realms/app
  user:
    enabled: true
    realm_url: http://localhost:8080/realms/app
    client_id: app
  authorized_origins:
    - http://localhost:5173
storage:
  # Optional read-only historical KPI source. TLS is verified; credentials are env references.
  # history:
  #   url: https://opensearch.example.test:9200
  #   index: weaver-kpi
  #   username: fred-kpi-reader
  #   password_env_var: FRED_KPI_READER_PASSWORD
  # Enable after provisioning a bucket without versioning, Object Lock or lifecycle.
  # content:
  #   endpoint: http://localhost:8333
  #   allow_insecure: true
  #   bucket: app-content-documents
  #   access_key_env_var: FRED_CONTENT_ACCESS_KEY
  #   secret_key_env_var: FRED_CONTENT_SECRET_KEY
  postgres:
    host: localhost
    port: 5432
    database: fred
    username: fred_cp

policies:
  purge_catalog_path: ./config/lifecycle_policy_catalog.yaml

scheduler:
  lifecycle:
    enabled: false
    sweep_interval: PT10M
    batch_size: 100
    temporal:
      host: localhost:7233
      namespace: default
      task_queue: control-plane-lifecycle
      workflow_id_prefix: control-plane-lifecycle
      connect_timeout_seconds: 5
      rpc_timeout_seconds: 10

# Agent discovery and local model test source.
platform:
  # Optional: per-pod workload allowed to prepare its installed PowerPoint library.
  # No organization-wide worker identity or browser-selected task queue.
  # capability_preparation:
  #   workers:
  #     fred-agents:
  #       issuer: http://localhost:8080/realms/app
  #       audience: app
  #       client_id: fred-agents
  # Enable Ralph's fixed search tool after granting the control-plane workload
  # the fred-delegation audience and delegation_caller role accepted by KF.
  # knowledge_flow_url: http://localhost:8111/knowledge-flow/v2
  # Workload-local attestation. Binding and destination must match admission.
  inference_credentials:
    - credential_binding: mistral
      api_root: https://api.mistral.ai/v1
      api_key_env: MISTRAL_API_KEY # pragma: allowlist secret (env var name only)
    - credential_binding: openai
      api_root: https://api.openai.com/v1
      api_key_env: OPENAI_API_KEY # pragma: allowlist secret (env var name only)
    - credential_binding: whisper-local
      api_root: http://127.0.0.1:8112/v1
      api_key_env: WHISPER_DICTATION_API_KEY # pragma: allowlist secret (env var name only)
  # Local test source, replacing Swift's Small/Medium static profiles.
  # Discovery lists all offers; in the Models tab, authorize chat models and
  # choose the documents' embedding model, e.g. mistral-embed.
  model_sources:
    - source_id: mistral
      revision: 1
      enabled: true
      inventory:
        kind: discovered
        url: https://api.mistral.ai/v1/models
        authentication:
          mode: bearer
          secret_env_var: MISTRAL_API_KEY # pragma: allowlist secret (env var name only)
          # API operations of the existing local test key, not OAuth scope names.
          provider_scopes: ["GET /v1/models", "POST /v1/chat/completions"]
          authority: discovery_and_inference
          # Explicit reuse of the existing Swift test key for discovery.
          accept_inference_authority: true
        qualification: mixed_capabilities_v1
        complete_inventory_guaranteed: true
      inference:
        credential_binding: mistral
        api_root: https://api.mistral.ai/v1
        wire: openai_chat
        route: standard
        dialect: mistral
        auth:
          kind: api_key
      visibility_scope: local-test-mistral-account
      # The provider list does not say which models embed; the platform attests it.
      embedding_models: [mistral-embed]
    # OpenAI's /v1/models lists chat, embedding, audio and image models without
    # capability metadata, so discovery cannot establish any aptitude. The platform
    # declares the offers it approves: chat, except the attested embedding models.
    - source_id: openai
      revision: 1
      enabled: true
      inventory:
        kind: declared
        models:
          - {id: gpt-4.1-mini}
          - {id: gpt-4.1}
          - {id: text-embedding-3-small}
          - {id: text-embedding-3-large}
      inference:
        credential_binding: openai
        api_root: https://api.openai.com/v1
        wire: openai_chat
        route: standard
        dialect: openai
        auth:
          kind: api_key
      visibility_scope: local-test-openai-account
      embedding_models: [text-embedding-3-small, text-embedding-3-large]
    - source_id: whisper-local
      revision: 1
      enabled: true
      allow_insecure_http: true
      inventory:
        kind: declared
        models:
          - {id: whisper, display_name: "Whisper (local)", audio_transcription: true}
      inference:
        credential_binding: whisper-local
        api_root: http://127.0.0.1:8112/v1
        wire: openai_chat
        route: standard
        dialect: openai_compatible
        auth: {kind: api_key}
      visibility_scope: platform-whisper
  runtime_catalog_sources:
    - runtime_id: fred-agents
      base_url: http://localhost:8000/fred/agents/v2
      public_base_url: /fred/agents/v2
      # Opt in only when this external runtime is running.
      enabled: false
```
<!-- end generated -->


## Outbound Keycloak directory

`security.m2m.enabled` enables the manager's own client-credentials identity, configured
by `realm_url`, `client_id` and `secret_env_var`. `enabled` is required; `false`
disables directory access. User bearer verification and service credentials remain
separate. Platform grants require Keycloak authentication with `claims.uid: sub` and
the same normalized user/directory realm; revocations remain available for stale grants.

The shared client rejects redirects and uses a five-second request timeout. A synchronized
process-local cache renews the service token five seconds before expiry; a 401 invalidates
that token and retries once. Errors expose operation and status, never upstream bodies,
credentials or raw transport diagnostics. User lookup encodes the subject as a path segment.


## Import boundary and feedback

The CLI reads the platform-admin bearer from a file, separately from the service-client
secret. HTTP accepts exactly one multipart `file` after verified platform-admin
authority. The ZIP parser accepts stored/deflated entries without extraction,
checks actual expanded bytes and rejects duplicate/path-bearing entries, inconsistent
headers, symlinks, encryption and corrupt data. Archive size is 50 MiB; expanded
data totals at most 100 MiB. The HTTP body limit adds 64 KiB for multipart framing.
Parsing runs on a blocking worker. Old formats return 422 `not_yet_supported`.
HTTP maps caller authentication to 401, authority to 403, invalid declarations
to 422, state/revision conflicts to 409, unavailable dependencies to 503 and internal
SQL failures to 500. Importer failures contain static reasons and safe counts, never dependency
diagnostics or input values. HTTP upload, parsing and initial authorization
failures contain a `detail` without reconciliation counts.
CLI initialization and validation failures report zero counters and no provisioning writes,
including configuration/file errors before logging starts. Bundle types do not implement
Debug or Serialize. Parsing diagnostics do not echo input
values; provisioning failures report a safe phase and acknowledgment counts, and the CLI exits
nonzero. Counts cover resolved/created identities, committed reconciled spaces and
acknowledged grants; a lost response can leave uncounted remote effects. Success returns
these counts as one JSON object (stdout or HTTP 200). The recovery action after a partial failure is replay
with a valid platform-admin token, after correcting the cause. Created identities are not deleted
as compensation.

## Deployment topology

Both stories run against the infrastructure of fred-deployment-factory. control-plane
requires its schema to be initialized before startup; the Keycloak realm starts empty.

```mermaid
flowchart LR
    subgraph host [Developer host]
        run["make run<br/>config/configuration.yaml<br/>config/.env"]
        browser["browser"]
    end
    subgraph infra [docker-up or k3d-up]
        pg[("Postgres :5432")]
        kc["Keycloak :8080"]
        tmp["Temporal :7233"]
    end
    subgraph cluster [k3d namespace fred]
        pod["release fred-app<br/>ConfigMap control-plane-backend-back<br/>Secret control-plane-backend-env"]
        secrets[["fred-secrets"]]
        traefik["Traefik :8088<br/>/control-plane"]
    end
    run --> pg & kc
    run --> tmp
    browser --> traefik --> pod
    secrets -. "POSTGRES_CP_PASSWORD,<br/>CONTROL_PLANE_BOOTSTRAP_TOKEN,<br/>KEYCLOAK_CONTROL_PLANE_CLIENT_SECRET" .-> pod
```

| | Host run | k3d release |
| --- | --- | --- |
| Start | `make docker-prepare DIR=../fred` in the factory, then `make run` | `make k3d-app FRED=weaver APP=fred DIR=../fred` in the factory |
| Configuration | `config/configuration_prod.yaml`, `log_format: text` | values `configuration`, rendered to ConfigMap `control-plane-backend-back`, `log_format: json` |
| Secrets | `config/.env` | `fred-secrets`, as `extraEnvVars` |
| Addresses | `localhost` ports | `postgres`, `temporal:7233`, `keycloak:8080` |
| Token issuer accepted | `http://keycloak:8080/realms/app` (hosts entry `127.0.0.1 keycloak`) | The same |
| Public URL | `http://localhost:8222/control-plane/v1` | `http://weaver.localhost:8088/control-plane/v1` |
| Bootstrap secret | `FRED_BOOTSTRAP_TOKEN` in `.env` | `CONTROL_PLANE_BOOTSTRAP_TOKEN` of `fred-secrets`, generated with the cluster |

The local profile runs the control-plane API and background tasks in one deployment,
with Knowledge Flow worker and frontend. The chart validates control-plane
configuration through its generated Rust schema. `generate-config-schema` runs
offline; `make generate-chart-schema` embeds the application contracts.

The image (`dockerfiles/Dockerfile-prod`) uses the repository root as its build
context, including the shared Rust SDK and workspace lockfile. It builds the
release binary with `protoc` and
`libprotobuf-dev`, then runs it as user 1000 on Debian slim; the schema is compiled into the binary.

The factory's standard `control-plane` confidential client has the
`realm-management/query-users`, `view-users` and `manage-users` grants. The cluster
configuration uses `KEYCLOAK_CONTROL_PLANE_CLIENT_SECRET` from `fred-secrets`.
A host process keeps its own `security.m2m.client_id` and `secret_env_var` settings;
when reusing this client, configure both settings and supply its secret in `.env`.

The local profile runs `control-plane-backend` using the image built from
`apps/control-plane`. Port 8222 serves `/control-plane/v1`. The initialization hook
invokes `control-plane initialize-schema` with `DATABASE_URL` alone, including the factory's
`postgresql+asyncpg` scheme. It creates the complete schema without loading identity,
authorization or runtime configuration. API startup verifies all migration versions
and checksums without applying them.

## SQLx schema initialization

The [SQL catalogue](A2-manager-contracts.md#control-plane-sql-catalogue) identifies
the control-plane tables and their responsibilities. The baseline
[`0001_schema.sql`](../../apps/control-plane/migrations/0001_schema.sql), squashed
before production while no upgrade was supported, creates the owned tables,
constraints, indexes and triggers, and the consumer views with their SELECT grants.
SQLx embeds the migration chain in the Rust binary and records fingerprints in
`control_plane._sqlx_migrations`. Once pushed, a migration is immutable: a schema
change adds a numbered transactional migration.

`control-plane initialize-schema` connects using `DATABASE_URL` without loading
application configuration. Both this command and the configured API pool explicitly
set `search_path=control_plane` in `PgConnectOptions`. Unqualified application
queries and SQLx history therefore resolve inside the owning schema.
The administrator must first execute `deploy/postgres/bootstrap.sql`; SQLx logs in
as `fred_cp`, never as the administrator. SQLx serializes concurrent initializers with a database
lock and executes each migration in a transaction. Repeating initialization on the
same schema preserves data. An incompatible history or checksum is refused with
an explicit incompatible-history error; no automatic reset or checksum rewrite occurs.

When enabled through `applications.control-plane-backend.migration.enabled`, the
shared chart renders a `control-plane-backend-schema-init` pre-install/pre-upgrade
Job. The checkout's k3d profile enables it and owns its command and database secret
reference. The base chart leaves the Job disabled. The existing hook settings are
reused; Python applications retain their separate migration commands and histories.

API pool initialization uses the read-only `db::require_initialized` check and
refuses empty, incomplete or incompatible history. Provisioning import performs
the same verification. Outside Kubernetes, run `control-plane initialize-schema`
before starting the API. This separates schema execution from normal startup;
database roles enforce the schema boundary independently of the application.

Weaver currently supports fresh installations only: no upgrade from an earlier schema
or draft history is supported. Pushed migrations are immutable. An incompatible local
database is recreated; recreating a shared one requires separate authorization. The
five-second lock timeout fails the hook safely under contention; retry after the
blocker ends. The regression `cp_read_document_tree_is_granted_to_its_reader_only`
checks actual Knowledge Flow reader access on a fresh schema; initialization replay
and incompatible-history rejection have a separate regression.

These read-only queries inspect an installation without reading user profiles or
document contents. Run them in the configured control-plane database (`fred` in
the local profile):

```sql
SELECT version, description, installed_on, success,
       encode(checksum, 'hex') AS checksum
FROM control_plane._sqlx_migrations
ORDER BY version;

SELECT tablename
FROM pg_catalog.pg_tables
WHERE schemaname = 'control_plane'
ORDER BY tablename;

SELECT table_name, ordinal_position, column_name, data_type, is_nullable
FROM information_schema.columns
WHERE table_schema IN ('control_plane', 'cp_read')
ORDER BY table_name, ordinal_position;
```

Checksums establish migration-file identity, not absence of manual schema drift.
For a schema audit, also inspect actual columns, constraints, indexes and triggers.
The diagram generator creates a temporary PostgreSQL database, applies the SQL
files and runs tbls; it does not connect to the application's database or export
its data. Regenerate the diagram after each schema change with
`make -C docs/architecture er`, and update its generated block in the contracts
reference through the dossier generator.

## Running provisioning

Initialize SQL with the schema-init Job or `control-plane initialize-schema`, then start
the service. Complete root bootstrap, then accept CGU in the UI. CLI import itself
never migrates SQL. It needs PostgreSQL and Keycloak; it does not need the HTTP
server or Temporal to remain running.

From `apps/control-plane`, with the directory client configured and a platform-admin access
token in a private file:

```sh
make bundle-demo
make import-provisioning BUNDLE=target/acme.zip TOKEN_FILE=/path/to/platform-admin-token
```

`bundle-demo` packages the five checked-in JSON files with Python's standard
ZIP library and atomically replaces its output. `DEMO_PROVISIONING_FIXTURE_DIR`
and `DEMO_BUNDLE_FILE` override source/output paths, including paths with spaces;
no running service is needed. The bundle's current account roster is maintained
in the [component README](../../apps/control-plane/README.md#import-a-provisioning-bundle).
It contains Acme, Bid, Cybersecurity, four accounts and no precreated projects or
platform-role grants; its contents are described in the
[fixture README](../../apps/control-plane/demos/acme/README.md).
The `admin` account is bootstrapped separately and is absent from the bundle.
Sign in as `alice.watson` to configure Acme, `lea.morel` to lead Bid, or
`marta.silva` to manage Cybersecurity; `elena.rossi` contributes to Bid.
Demo declarations live under `apps/control-plane/demos/`, separately from test
fixtures. Adding another organization ZIP reuses the same packager and changes
no automated-test roster; see [validation boundaries](../../validation/README.md).
The manifest retains `source_platform: "swift"`, the value required by the current
version-2 import format.

For an isolated coexistence exercise, `make bundle-migration` packages the separate
[Nova fixture](../../apps/control-plane/demos/nova/README.md)
through the same atomic ZIP builder. It declares three accounts, one organization,
one team and no project or platform grant. This is synthetic provisioning input,
not a Swift data migration. The separate `nova.editeur` account holds Member on
Nova and Editor on Pilote, without changing the responsible person's Owner-only
team role. Shared-SSO precautions and the additive reimport procedure for an
existing Nova installation are kept with the fixture.

HTTP clients submit the same ZIP as multipart `file` to
`/control-plane/v1/import-export/import` on the running server. Replay is additive:
it preserves existing identities and grants, and does not rename old organizations
or remove their memberships. Use a fresh demo installation for this roster; an
existing account attached elsewhere must be handled explicitly before import.

The bearer must identify a current platform admin, who may declare any platform role
and organization admins.
The platform-admin token is never used to administer Keycloak: that traffic uses the manager's
service identity from `identities.yaml`. Token validity and authority are rechecked during
import; replay after expiry uses a fresh platform-admin token.

## Frontend routing

The frontend uses same-origin `/control-plane/v1` requests. Vite resolves the
`/control-plane` prefix before its broad `/fred` rule and proxies to
`VITE_BACKEND_URL_CONTROL_PLANE`, default `http://localhost:8222`. Production nginx
forwards `/control-plane/` to `FRONTEND_CONTROL_PLANE_UPSTREAM`, default
`http://control-plane-backend:8222`, replacing the prefix with
`FRONTEND_CONTROL_PLANE_API_PREFIX` (default `/control-plane`). Direct
`/control-plane/` calls reach the same API. Read/send timeouts are 3600 seconds;
DNS resolves at request time. Local frontend `make docker-run` uses
`http://host.docker.internal:8222` and prefix `/control-plane` for a host manager.
On Kubernetes, the chart supplies `control-plane-backend.<namespace>.svc.cluster.local:8222`
for both manager and control-plane upstreams: nginx's request-time resolver does
not apply the pod's DNS search domains. These defaults survive replacement of the
frontend environment list by instance values. Explicit upstream entries in `env`
or `extraEnvVars` override them, including for a custom cluster DNS domain.
Access logs retain the bounded `control-plane` route family without paths, tokens
or upload contents. UI components and generated API paths are unchanged.

## Authorization initialization

The SQL schema owns direct grants and template policy. The initialization Job creates
the schema; first-user bootstrap records the administrator and completion atomically.
There is no separate authorization model, store publication or service token.

## First-user application entry

Manager and frontend are deployed together; personal consent is stored by manager.
The reference and k3d manager configurations require CGU version `v1`. Legal assets
in the frontend match the configured version; a version change requires renewed
personal acceptance. The frontend depends on manager public configuration before
login and displays a reload action if it is unavailable. Root bootstrap uses the
configured secret and grants no organization membership. The Make ZIP builder and
the UI provisioning page populate explicitly declared memberships. Fred retains
its existing business pages, navigation and controls. An unavailable product API
does not remove its UI; Home remains interactive while its bootstrap data is
loading or unavailable. Rebuilding the frontend preserves manager consent,
bootstrap and imported data.

The deployment-owned [upload notice](../../apps/control-plane/config/configuration.yaml) is exposed through authenticated `GET /me`, with browser acknowledgement tied to its content.

## Space deletion lifecycle

API and worker share `scheduler.lifecycle` and `policies.purge_catalog_path`.
The checkout's k3d profile explicitly enables lifecycle through `temporal:7233`.
That development profile overrides the default purge retention to one minute (`PT1M`).
Omitted lifecycle configuration is disabled. Each rule sets a retention, with
`P7D` as the default. Zero retention (`PT0S`) makes deletion due immediately,
still executed by the worker. Rules match
`space_id` and/or `space_kind`, most defined criteria first, then file order.
An empty match object matches every space. Durations accept nonnegative ISO weeks,
days, hours, minutes and seconds; unsupported fields, calendar/fractional durations,
empty match lists and overflows fail validation. Accepted deadlines never change
when a catalog is reloaded.
A document deletion inherits its space's retention and its receipt completes once
the document has been purged.

The self-test requests `immediate=true` when deleting a disposable drive document,
conversation, team or project. This requires platform administration as well as
the usual deletion authority. The document creator, conversation owner or direct
space owner must make the request. Immediate space deletion accepts a team or
project without child spaces or conversations. A new immediate receipt is due at
acceptance and starts a bounded workflow for that receipt. The periodic sweep
resumes work if the targeted workflow stops before cleanup completes. Replaying
an accepted deletion preserves its deadline.

`control-plane serve` supervises lifecycle tasks in the same process as HTTP and
the processing dispatcher. Acceptance and completion emit `deletion.accepted`
and `deletion.completed` on `fred.security.audit` after SQL commit.
Deletion worker logs inherit `operation_id` from the activity span and
`target_kind` once the batch has read its receipt.
Application data reset is unsupported for this Rust ingestion profile.

The manager-owned schedule defaults to PT10M and 100 candidates (range 1..5000),
skips overlap and reconciles idempotently at startup. Queue and workflow prefix
must begin with `control-plane-`. Connect/RPC
timeouts default to 5/10 seconds. Sweep cadence, backlog and outages add latency;
due time is an earliest cleanup time. Disabling every worker prevents cleanup and
pauses its schedule when Temporal is reachable. Settings load at process startup.

A sweep selects at most `batch_size` operations and performs one successful batch
per selected operation. This is not a throughput limit in folders or spaces per
minute. For an operation needing `B` successful batches and interval `I`, with no
backlog, failures or overlap skips, completion after its due time takes roughly
`delta + (B - 1) * I` plus execution time, where `delta` is the wait for the first
sweep (normally less than `I`). Retries after ambiguous effects can advance work
within the same sweep; outages and long sweeps can extend the delay without bound.

The worker purges documents marked by its operation once their derived results
are cleaned, before folders and spaces; it never deletes an unmarked document.

Folder and descendant-space batches add sweep intervals. Direct grants disappear
with their SQL space. Organization attachment persists while roles on retired rows
remain, and names remain reserved until the corresponding rows are removed.
Creation and role publication are atomic, so cleanup has no remote orphan tuples
to discover or repair.

Inspect safe errors through the receipt. `unsupported_documents` requires resolving
unexpected document metadata through its owning lifecycle; `unexpected_reference`
or `unexpected_hierarchy` requires reconciling the scope before retry.
`dependency_unavailable` retries the transaction. The conversation-storage
implementation and its validation limits are recorded in the
[Control Plane README](../../apps/control-plane/README.md#conversation-metadata-and-browser-preparation-m5a).
`make test-lifecycle-temporal` verifies HTTP acceptance, a real worker restart,
schedule reuse, history replay, SIGTERM during a SQL lock wait and exhausted-retry
recovery against disposable services.

## Original storage

Optional `storage.content` enables original upload/download and housekeeping in the
API process. Without it, combined folder browsing stays available and storage
operations return 503. The [chart overlay](../../deploy/charts/fred/examples/document-storage.yaml)
provides explicit endpoint/bucket, Secret references and bounded ephemeral storage.
The API creates a private 0700 child under the mounted spool directory; it does
not chmod the root-owned mount. Replica subdirectories are locked separately,
so startup removes abandoned files without removing another active replica's files.

Provision the bucket before startup. Required operations are PutObject, GetObject,
DeleteObject, ListBucket and inspection of bucket versioning, Object Lock and
lifecycle configuration. Startup refuses versioned (including suspended-versioning),
Object-Locked or enabled-lifecycle buckets and unavailable inspection. The provisioner
keeps those policies unchanged while manager runs. Never enable expiration of
published originals. Production endpoints require HTTPS; `allow_insecure` explicitly
permits a local HTTP service. SeaweedFS 4.29 is exercised by the disposable contract
fixture; arbitrary S3-compatible services are not assumed equivalent.

The database binds endpoint, bucket, prefix and a generated namespace UUID. Changed
coordinates refuse startup; a fresh database uses a new namespace and never adopts
old keys. Originals carry that namespace in `fred-installation` metadata; cleanup
skips unknown/foreign objects and all non-input paths in the shared bucket. The SDK uses one shared client, at most two attempts and finite connect,
operation and streaming deadlines. It verifies complete content after conditional
Put, including an ambiguous acknowledgment; provider errors expose no credentials.

Defaults bound files to 100 MiB, eight uploads and eight downloads per replica,
800 MiB temporary data, 30 s idle, 300 s transfer and 120 s per S3 operation. The
file limit can decrease but cannot exceed 100 MiB. Temporary capacity must cover
all admitted uploads; pod resources must also cover runtime, SDK and log overhead.
Quota defaults are 5 GiB per personal space, team (projects included) or organization.
Failed-object backlog admission stops at 1 GiB. Quotas count SQL ready bytes plus
pending reservations, not provider-reported sizes.

The API sweeps every 30 s with batches of 100 by default. Its upload lease is
`2 * s3_seconds + transfer_seconds + 60` (600 s by default). A stalled process
therefore leaves durable pending work until expiry; no stale token can publish it.
Journal delete attempts back off exponentially up to one hour; inventory retries
independently on periodic scans. Contended organization expiration is deferred 30 s. Inventory cursor, incomplete orphan bytes and last
completion are durable in `document_storage_inventory`. The persisted journal and inventory
row expose cleanup backlog for SQL inspection;
journal HEAD/Delete failures emit INFO with `outcome=retry`, inventory HEAD/Delete failures
conservatively accumulate `orphan_bytes` without blocking subsequent keys, and interrupted sweeps emit WARN before later retries.
Failed, cleaned receipts expire after seven days by default; successful receipts
preserve idempotency. Reconciliation uses no Temporal or ingestion service.

Back up/restore SQL and its matching object namespace together. During restore,
set both `uploads_enabled: false` and `cleanup_enabled: false`; uploads cannot be
active with cleanup suspended. Re-enable after validating namespace and originals.
Restoring only SQL can lose bytes; restoring only objects lets cleanup remove keys
without matching metadata. The ordinary local reset does not migrate content.
SQL migration and recovery rules are described under [SQLx schema initialization](#sqlx-schema-initialization).


## Document processing

`scheduler.processing` configures manager admission, the existing KF Temporal
namespace/queue, exported worker contract, allowed service identity and the shared
S3 documents bucket. `manager_processing` configures KF callbacks, credentials,
separate durable vectors and per-activity temporary capacity. Settings are validated
at API and worker startup, including when new admissions are disabled. The existing
worker image supplies LibreOffice. The [processing overlay](../../deploy/charts/fred/examples/document-processing.yaml)
and [local deployment guide](../../deploy/k3d/README.md) describe provisioning and deployment.

The dispatcher uses bounded batches and leases, with no Temporal RPC under a SQL
lock. Each admission notifies it on commit; `limits.poll_seconds` is the safety-net
interval for a notification missed while its listener, which holds one pool
connection, was disconnected. A tick leases never-delivered intents before running
work due for reconciliation, runs at most 16 Temporal RPCs concurrently and repeats
while it leases full `limits.batch` batches. Running work is described again every
two minutes; an uncertain delivery is retried after 15 seconds. Namespace retention must exceed the accepted queue horizon. An uncertain
start is reconciled by workflow identity; missing acknowledged history cannot
create another execution. Queue/execution expiry produces a durable safe failure.
HTTP, lifecycle work and the dispatch loop are supervised together by `control-plane serve`.

Each attempt bounds output bytes, artifact count, chunks and generations. Stage
claims reserve derived capacity; cleanup releases abandoned reservations only after
confirmed cleanup. KF cleanup polls bounded batches, verifies vector deletion and
retains failed work for later sweeps. Published generation objects and vector
ordinals remain protected. SQL failure prevents cleanup acknowledgment.

Extraction runs in the existing supervised child. Original and output budgets are
checked before staging; converter scratch belongs to the activity workspace and
is included in periodic capacity checks. PDF/Parquet intermediates move without a
second full copy. CSV output monitors its complete workspace during DuckDB
conversion and interrupts that connection when capacity is exceeded. Transient
growth can exceed the configured budget between checks. A Kubernetes ephemeral-
storage limit supplies an eviction backstop after excess usage is observed, not
a synchronous filesystem cap. Size the volume for concurrent activities and
converter overhead.

Disable admission to drain, retaining the configuration and worker credentials
until active attempts and abandoned cleanup finish. Restore manager SQL, original
and derived objects and matching vector stores together, with writers stopped.
Changing worker code or policy requires compatible deployment or draining; frozen
policy does not pin the installed Python implementation.


## Complete local ingestion profile

The [k3d entry point](../../deploy/k3d/README.md) uses the factory's complete
`k3d-apps/fred/values-weaver.yaml`, including retained SQL/identity/model
references. With `workerContract.exportFromWorkerImage`, an init container of the
control plane exports the contract from the worker's image and configuration, without
service secrets. The worker's image and configuration determine a checksum on the
control-plane pod template: changing either rolls the API, and an export failure stops
the pod from starting. This is deployment provenance, not a
runtime comparison with the installed Python code; incompatible changes require
draining.

The profile allows four 100 MiB uploads with 400 MiB admitted spool and a 2 GiB
API ephemeral limit. KF serves four worker roles, each limited to one activity;
four 1 GiB workspaces plus overhead fit its 8 GiB ephemeral limit (5 GiB request).
Its memory request/limit is 2/6 GiB. Converter peaks remain workload-dependent.
Legacy PDF expiry is disabled. Legacy corpus repair/deletion must not operate on
manager documents; the auxiliary KF credential cannot read, list or mutate document
objects. It can inspect bucket existence/location for the existing adapters' startup.
Application data reset is unsupported for this Rust profile.

Local deviations include single replicas, HTTP inside the cluster, a self-signed
OpenSearch certificate and local static Secrets. The object adapter uses the S3
API; these settings make no native GCS/Workload Identity compatibility claim.
