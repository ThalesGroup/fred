---
schema: 1
title: "Default enabled standalone chart metrics to the pod network"
impact: none
configuration: none
configuration_reason: "This chart rendering fix adds no setting and requires no changes to existing valid values; enabled exporters accept an omitted bind address."
no_action_reason: "Normal chart deployment suffices; existing explicit bind addresses and exporter enablement settings remain valid."
---
## Applicability

Fresh Fred v5 installations using the standalone `agent-pod` or `knowledge-base`
charts with Prometheus exporters enabled.

## Prerequisites

A metrics collector with network access to the selected pod and exporter port.

## Configuration

Set `configuration.observability.kpi.prometheus.enabled: true`, or
`configuration.observability.temporal.prometheus.enabled: true` for Knowledge Base
engine metrics. Enabled exporters default to `address: 0.0.0.0`; explicit
non-loopback addresses and ports remain supported. Explicit loopback addresses
are rejected. Metrics Services and ServiceMonitors retain their existing settings.

The main Fred chart already supplies reachable bind addresses for its Python API
and ingestion-worker exporters. Shared Python defaults remain loopback.

## Upgrade

Deploy the updated standalone chart with the existing exporter enablement settings.
An explicit `address: 0.0.0.0` can be retained. No data migration is required.

## Validation

Render the chart and verify the embedded exporter address and container port.
After deployment, scrape `/metrics` on that pod IP and port from the collector
and confirm the expected series are present.

## Rollback

Restore the previous chart version and explicitly set `address: 0.0.0.0` for each
enabled exporter. The previous chart rejects an omitted address when metrics are enabled.

## Limitations

Helm rendering checks do not establish network reachability or validate a live
scrape. Chart exposure requires explicit `enabled: true`; without it, library
defaults still apply, including the loopback bind address. The capability
preparation worker has no metrics endpoint.
