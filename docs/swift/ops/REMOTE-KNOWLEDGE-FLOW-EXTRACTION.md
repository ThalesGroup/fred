# Remote Knowledge Flow extraction on Swift

A remote extractor serves one or more of the `fast`, `medium` and `rich`
profiles. The base Knowledge Flow worker keeps serving all of its Temporal
queues. Each profile with a worker URL sends the document to that endpoint.
The standalone worker acknowledges the job, then calls the base Knowledge Flow
API with heartbeat and completion requests. The base publishes the artifacts
and `common` indexes them through the usual workflow.

## Base settings

Deploy the Knowledge Flow migration using the existing release migration job.
Configure both the Knowledge Flow API and the base ingestion workers. They
use the same PostgreSQL database and shared content store, with the latter
also holding verified result bundles until their retention expires.

```yaml
applications:
  knowledge-flow-backend:
    configuration:
      remote_extraction: &remote
        callback_url: https://fred.example/knowledge-flow/v1
        profiles:
          rich:
            url: https://extractor.example
            token_env: KF_RICH_WORKER_TOKEN
            ca_file: /run/ca/worker-ca.pem
  knowledge-flow-worker:
    configuration:
      remote_extraction: *remote
    extraEnvVars:
      - name: KF_RICH_WORKER_TOKEN
        valueFrom:
          secretKeyRef:
            name: rich-extractor-auth
            key: token
    extraVolumes:
      - name: worker-ca
        secret:
          secretName: rich-extractor-ca
    extraVolumeMounts:
      - name: worker-ca
        mountPath: /run/ca
        readOnly: true
```

Merge the worker values into the existing topology and retain its other
environment variables. In isolated mode the extraction deployments inherit
the common worker's configuration. Keep a base poller on every profile queue.
Declare additional entries under `profiles` to route `fast` or `medium`
independently. The worker URL is the service root. The callback URL is the
base Knowledge Flow API root, including its configured path prefix.

In this example, the `rich-extractor-ca` Secret contains the `worker-ca.pem`
key. Omitting `ca_file` and the CA volume uses the system trust store. Plain
HTTP requires `allow_http: true` in the applicable configuration. HTTPS
always verifies the certificate and hostname.

## Standalone worker

Use the same Swift build as the base. Start with
[`configuration_worker.yaml`](../../../apps/knowledge-flow-backend/config/configuration_worker.yaml)
and copy the processing profiles from the base. Replace the corresponding
settings below and use the same `storage.tabular_store.artifacts_prefix` as
the base. Supply credentials for any external vision model used on the
remote host. Set `processing.path_base_model` to `/app` in the Swift
container, or to the directory containing `models/` on a VM.

```yaml
scheduler:
  enabled: false
content_storage:
  type: local
filesystem:
  type: local
storage:
  postgres:
    sqlite_path: /tmp/extractor.sqlite
  # Remove storage.opensearch from the worker configuration.
  vector_store:
    type: in_memory
remote_extractor:
  profiles: [rich]
  token_env: KF_RICH_WORKER_TOKEN
  callback_url: https://fred.example/knowledge-flow/v1
  callback_ca_file: /run/ca/fred-ca.pem
  concurrency: 1
```

Provision the same dispatch token in the base poller and the extractor with
their deployment secrets. Fred issues a separate per-attempt credential for
callbacks. The extractor callback URL must match the one configured at the
base. Omit `callback_ca_file` when the base certificate chains to system trust.

On a VM use the standalone entry point. The certificate and key flags enable
TLS termination on the worker. Use file mounts or operator-managed paths.

```bash
CONFIG_FILE=/etc/worker/configuration.yaml uvicorn \
  knowledge_flow_backend.main_extractor:create_app --factory \
  --host 0.0.0.0 --port 8112 \
  --ssl-certfile /run/tls/tls.crt --ssl-keyfile /run/tls/tls.key
```

For Kubernetes, use the [standalone example](../../../deploy/examples/knowledge-flow-extractor.yaml).
Create the referenced configuration ConfigMap, token Secret and Ingress TLS
Secret in the target namespace. Set the image and hostname. The Ingress
terminates TLS and forwards to the extractor's Service. An internal service
can also be addressed directly with a certificate for that service name.
For a private base CA, create the `knowledge-flow-extractor-base-ca` Secret
with the `fred-ca.pem` key. The example mounts it at `/run/ca`.
Size request-body and idle timeouts on both gateways for the transfers
allowed by the worker and base. Each default input limit is 100 MiB, the
result bundle limit is 512 MiB and the file count limit is 2048. The per-profile
Temporal activity timeout bounds the complete job. The example uses the
[ingress-nginx body size settings](https://kubernetes.github.io/ingress-nginx/user-guide/nginx-configuration/annotations/#custom-max-body-size)
for the worker endpoint.

## NVIDIA CUDA variant

Build the optional image from the same Swift Knowledge Flow image that the
base uses. The CUDA image uses the Swift lock's PyTorch and ONNX Runtime
versions with CUDA 13 wheels. The VM needs a compatible NVIDIA driver and
container runtime. In Kubernetes, request a GPU in the container's resource
limits and schedule it to the GPU pool.

```bash
docker build -f apps/knowledge-flow-backend/dockerfiles/Dockerfile-extractor-cuda \
  --build-arg BASE_IMAGE=registry.example/knowledge-flow-backend:swift \
  -t registry.example/knowledge-flow-extractor:swift-cuda .
```

Set `require_cuda: true` under `remote_extractor` to require CUDA during
startup and select it for Docling. Deploy the CUDA image, route a scanned PDF
through `rich`, and confirm GPU execution during extraction and successful
indexing in Fred. See the [PyTorch binaries](https://pytorch.org/get-started/previous-versions/)
and [ONNX Runtime CUDA provider](https://onnxruntime.ai/docs/execution-providers/CUDA-ExecutionProvider.html).

## Enablement and recovery

Drain the selected profile before switching its URL. Submit a mixed-profile
batch, verify completion in Fred and restart the remote worker during an
extraction to confirm that the profile retries. The PostgreSQL attempt record
allows any base API replica to receive the callback. A replay uses the accepted
bundle and the base rejects completion from a superseded attempt.

During final publication, Fred serializes replacement and deletion of that
document with its artifact writes. If cancellation arrives during a storage
call, publication waits for the current write to finish before releasing the
document.

For rollback, drain or expire remote attempts and remove each profile's remote
mapping. Keep the migration in place. To keep cleanup active while disabling
all remote routes, allow finished staging to reach its 24-hour retention before
removing the base API's block.
