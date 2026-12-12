---
schema: 1
title: "Orchestrate independent conversation forks in the shared preparation worker"
impact: minor
configuration: none
configuration_reason: "Fork preparation reuses the existing Temporal worker, workload identity, SQL and object storage."
---

## Applicability

Weaver's initial release with matching Control Plane, runtime and native agent
packages. Upgrades from Swift or an earlier Weaver are not supported.

## Prerequisites

Initialize empty component databases through their packaged migration chains.
The runtime migration adds bounded warnings to its private fork copy receipt.

## Configuration

No additional setting, queue or service is required. The existing native
`python -m fred_agents --mode worker` handles conversation fork preparation.

## Upgrade

Use the normal fresh-install procedure with matching API and worker packages.
Do not rewrite migration checksums or attempt live data conversion.

## Validation

In a disposable integration fixture, verify that preparation copies the selected
reply and editing state, waits for attachment indexing, and survives a lost
confirmation after source deletion. Missing source files yield warnings; quota
refusal or failed ingestion prevents readiness. Retrying failed ingestion reuses
the copied file rather than consuming quota again.

## Rollback

Use previous code with its matching database backup or a separately prepared
fresh database.

## Limitations

Native template advertisement and the browser fork flow remain disabled. Local
worker and database checks do not replace deployed end-to-end reception. The
existing copy size limits remain; production capacity has not been measured.
