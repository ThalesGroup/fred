---
schema: 1
title: "Deploy Swift Knowledge Flow extraction profiles remotely"
impact: minor
configuration: production
configuration_reason: "Operators can configure the Knowledge Flow API, dispatch pollers, worker URL, secrets and certificate trust for remote extraction."
---
## Applicability

Swift deployments that run Knowledge Flow ingestion with Temporal.

## Prerequisites

Apply the Knowledge Flow schema migration through the normal upgrade. A remote
extractor also needs a reachable URL and HTTPS access to the base callback URL.

## Configuration

Set `remote_extraction` at the base and `remote_extractor` at the remote
worker. The [operator guide](../REMOTE-KNOWLEDGE-FLOW-EXTRACTION.md) provides
the settings, credential references and TLS deployment examples.

## Upgrade

Upgrade the Knowledge Flow API and base worker together. Drain any profile
selected for remote execution before enabling its destination.

## Validation

Submit a document in a remote profile and confirm successful indexing in
Fred after the worker's completion callback.

## Rollback

Drain the remote profile and remove its URL to return extraction to the
base. Use the normal rollback procedure for the base package and migration.

## Limitations

The base owns the `common` role and the shared staging store. GPU execution
requires the CUDA extractor variant and a compatible NVIDIA runtime.
