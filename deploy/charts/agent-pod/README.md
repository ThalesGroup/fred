# agent-pod

Deploys an agent pod built on [Fred](https://github.com/ThalesGroup/fred)'s `fred-runtime`:
your image, your pod's configuration, next to an existing Fred platform. The chart is
generic; nothing in it names a particular pod.

## TL;DR

```bash
kubectl -n fred create secret generic my-agents-secrets \
  --from-literal=KEYCLOAK_MY_AGENTS_CLIENT_SECRET=... \
  --from-literal=FRED_POSTGRES_PASSWORD=... \
  --from-literal=OPENSEARCH_PASSWORD=... \
  --from-literal=OPENFGA_API_TOKEN=... \
  --from-literal=OPENAI_API_KEY=...

helm install my-agents oci://ghcr.io/thalesgroup/fred-helm/agent-pod --version <version> \
  -n fred -f my-agents.yaml
```

with `my-agents.yaml`:

```yaml
image:
  repository: registry.example.com/my-agents
  tag: v1.0.0
secret:
  existingSecret: my-agents-secrets
configuration:
  app:
    runtime_id: my-agents
    name: My agents
    base_url: /my/agents/v2
    port: 8020                     # the port the image serves on
  security:
    m2m:
      realm_url: http://keycloak:8080/realms/app
      client_id: my-agents
      secret_env_var: KEYCLOAK_MY_AGENTS_CLIENT_SECRET
    user:
      realm_url: http://keycloak:8080/realms/app
      client_id: app
```

The install prints the entry that registers the pod in Fred (see
[Register](#register-in-fred)). The chart's `appVersion` identifies the
`fred-runtime` version used to generate its configuration schema. Build the pod
with a compatible `fred-runtime` version.

## Build a pod image

Fred publishes `ghcr.io/thalesgroup/fred-agent/agent-pod-base:<version>` beside
`fred-agents:<version>` at every `code/v*` release. External pod repositories can
use this base with a matching Fred release version:

Its [build definition](../../../images/agent-pod-base/Dockerfile) lives outside
`fred-agents`; this chart only deploys the image selected in its values.

```dockerfile
FROM ghcr.io/thalesgroup/fred-agent/agent-pod-base:vX.Y.Z
USER root
COPY . /app/my-agents
RUN cd /app/my-agents && UV_PROJECT_ENVIRONMENT=/app/venv uv sync --locked --no-default-groups
USER fred-user
ENTRYPOINT ["python", "-m", "my_agents"]
```

The base provides Ubuntu 24.04, Python 3.12, headless LibreOffice Writer and
Impress, fonts, `fred-pod`, `fred-core`, `fred-sdk`, and `fred-runtime`. It does
not contain Fred's default capabilities. Install your pod's own capability
packages and dependencies, and set its entrypoint in the final image. Declare
the Fred libraries your pod uses in its manifest and lock them to versions
compatible with the base; `uv sync` removes packages the pod does not declare.
Use a pinned release tag in production. Every push to `swift` republishes the
base and `fred-agents` with the mutable `swift-dev` tag.

## What it deploys

| Resource | Role |
| --- | --- |
| `Deployment <release>-agent-pod` | the pod, running the image's own command |
| `Service <release>-agent-pod` | ClusterIP `service.port`, to the pod's `configuration.app.port` |
| `ConfigMap <release>-agent-pod-config` | `configuration.yaml` and `extraConfigFiles`, mounted under `/app/config/` |
| `Ingress` | only with `ingress.enabled`, on `configuration.app.base_url` |
| `HTTPRoute` | only with `httpRoute.enabled`, on `configuration.app.base_url` |
| `Secret <release>-agent-pod-secret` | only with `secret.create: true` |

## Prerequisites

What the Fred platform must provide; the addresses go in `configuration`.

- **Keycloak**, the platform's realm: users sign in through its `app` client, and the pod
  needs its own confidential client with a service account holding `app/service_agent`
  (plus `fred-delegation/delegation_caller` when `security.delegation.act_for_people` is on).
- **The Control Plane and Knowledge Flow** the pod calls (`platform.control_plane_url`,
  `ai.knowledge_flow_url`).
- **PostgreSQL**, when `storage.postgres` is set: the LangGraph checkpointer, in Fred's
  database. **OpenSearch**, when `storage.opensearch` is set. **OpenFGA**, when
  `security.rebac` is enabled (required by `security.profile: c3`).
- **A model provider** for the models the pod's catalog names.

## Configure

### Required

| Value | Meaning |
| --- | --- |
| `image.repository`, `image.tag` | The pod's image. There is no default. |
| `configuration.app.runtime_id` | The pod's identity in Fred, its logs and its metrics. |
| `configuration.app.base_url` | The path the pod serves, and its `ingress_prefix` in Fred: canonical, as the Control Plane requires (`/my/agents/v2`: leading `/`, no trailing `/`, no `//`, `.` or `..`). |
| `configuration.security.m2m`, `configuration.security.user` | The pod's own client and the users' realm (`realm_url`, `client_id`). |
| Credentials | `secret.existingSecret`, `secret.create`, or an `extraEnvVars` entry named after `configuration.security.m2m.secret_env_var`; the chart refuses to render without one while M2M is enabled. |

`configuration` is the pod's configuration file, fred-runtime's `AgentPodConfig`.
`values.schema.json` embeds that model: a misspelled or misplaced key fails at
`helm install`, with its path.

### Credentials

Environment variables, read from Secrets only:

| Variable | Read by |
| --- | --- |
| the one `configuration.security.m2m.secret_env_var` names | the pod's M2M client |
| `FRED_POSTGRES_PASSWORD` | `configuration.storage.postgres` |
| `OPENSEARCH_PASSWORD` | `configuration.storage.opensearch` |
| `OPENFGA_API_TOKEN` | `configuration.security.rebac` |
| the model keys the catalog names (e.g. `OPENAI_API_KEY`) | the models |

`secret.existingSecret` mounts a whole Secret; `extraEnvVars` reads single keys from
Secrets the platform already owns (`valueFrom.secretKeyRef`), under other key names;
`secret.create` renders `secret.data`, for tests only.

### Optional

| Value | Default | Meaning |
| --- | --- | --- |
| `extraConfigFiles` | `{}` | other files under `/app/config/` (`models_catalog.yaml`...); a file left out stays the image's |
| `configuration.observability.kpi.prometheus` | not exposed | with `enabled: true` and `address: 0.0.0.0`, the chart opens `port` (9000 by default) and annotates the pod for scraping; it refuses a loopback address, the library's default |
| `ingress` | off | browser route on `base_url` through an Ingress |
| `httpRoute` | off | browser route on `base_url` through a Gateway API HTTPRoute |
| `service.port` | `80` | |
| `replicaCount`, `resources` | `1`, see `values.yaml` | |
| `preparationWorker.enabled` | `false` | deploy a separate Temporal worker from this image and its installed capability registry |
| `preparationWorker.replicaCount`, `preparationWorker.resources` | `1`, see `values.yaml` | independent worker capacity; no HTTP Service is created for it |
| `extraVolumes`, `extraVolumeMounts` | `[]` | e.g. a CA bundle |
| `imagePullSecrets` | `[]` | for a private registry |

### Gateway API HTTPRoute

Enable a browser route when the pod and Fred use a shared Gateway, including when they
run in separate namespaces. The Gateway listener must accept routes from the pod's
namespace, and its hostname must match the browser-facing Fred host.

```yaml
httpRoute:
  enabled: true
  parentRefs:
    - name: public-gateway
      namespace: envoy-gateway-system
      sectionName: https
  hostnames:
    - app.example.com
  requestTimeout: 300s
```

`parentRefs` and `hostnames` are required when enabled. The chart matches
`configuration.app.base_url`, forwards to its own Service, and uses the optional
`requestTimeout` for long-running streams. Set Fred's `runtime_catalog_sources`
`ingress_prefix` to that same base URL; the installation notes print the entry.
The HTTPRoute remains disabled unless selected in the values file.

### Capability preparation worker

Set `preparationWorker.enabled: true` to run `python -m fred_runtime
preparation-worker` in a separate Deployment. It uses the same image, mounted
configuration, credentials and object storage as the serving pod. Set
`configuration.platform.control_plane_url`, `configuration.scheduler.temporal`,
and `configuration.preparation.enabled_capabilities` for the pod. The chart
rejects an enabled worker without a Control Plane URL. The worker has its own
replica count and resource limits and is never selected by the HTTP Service.
Add this pod's `preparation_client_id` and `preparation_enabled: true` to the
Control Plane runtime catalog source when ready to accept preparations.

## Register in Fred

Fred serves the pod's agents once the Control Plane lists it. `helm install` prints the
entry, filled in for this release (`helm get notes <release>` prints it again); add it to
`runtime_catalog_sources` in the Fred chart's values
(`applications.control-plane-backend.configuration.platform`) and restart the Control Plane.

## Upgrade and uninstall

A change to `configuration` or `extraConfigFiles` restarts the pod (checksum annotation).
`helm uninstall` removes the workloads; conversations stay in Fred's database.
