---
schema: 1
title: "Improve local Control Plane startup diagnostics and configuration"
impact: minor
configuration: local
configuration_reason: "The Compose profile reads its generated worker contract from config/ and enables metrics on port 9222."
---
## Applicability

Local host runs using the Docker Compose Control Plane profile.

## Prerequisites

The existing Knowledge Flow worker environment and configuration.

## Configuration

The local worker contract moves from `apps/control-plane/target/worker-contract.json`
to `apps/control-plane/config/worker-contract.json`, remains ignored by Git and
survives `make clean`. `app.metrics_port` is now 9222 in the Compose profile.
Local observation instructions use `~/.local/state/fred/structured-logs`.

## Upgrade

For an already prepared checkout, move the existing worker contract to its new
path. Fresh preparation uses the updated root `make docker-prepare` export.
Regenerate the contract when worker code or configuration changes.

## Validation

Check that the configured worker contract exists. Missing startup files now report
their setting and path while retaining the I/O cause. On the next normal local
start, verify Prometheus metrics at `http://localhost:9222/metrics`.

## Rollback

Restore the previous local configuration and move the contract back to `target/`.
No database change is involved.

## Limitations

No chart, metric emitter or database behavior changes. Live startup and metrics
scraping require the developer's local functional validation.
