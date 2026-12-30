---
schema: 1
title: "Support multiple organization administrators and improve trace settings, document previews and build details"
impact: none
configuration: none
configuration_reason: "The frontend build receives image metadata from CI. HTTPS table reads reuse the existing DuckDB verification and CA settings."
no_action_reason: "Normal deployment updates the services. Existing administrator grants, observer access and capture policies are preserved. No schema migration or document reprocessing is needed."
---

## Applicability

Weaver deployments using the frontend, Control Plane and Knowledge Flow.

## Prerequisites

The Knowledge Flow container needs a readable trust bundle for HTTPS object storage.
Private certificate authorities must be trusted by the system bundle or the configured DuckDB bundle.

## Configuration

HTTPS table reads now enable server certificate verification by default.
Explicit settings still apply. The existing `storage.tabular_store.query.duckdb_ca_cert_file`
setting takes precedence over the system CA file. See the [Knowledge Flow configuration](../../../apps/knowledge-flow-backend/config/README.md).

## Upgrade

Deploy Control Plane before using the updated organization form. Publish the frontend
through the Docker workflow to embed its image version, source revision and build date.
The capture settings apply to the selected organization. The observer role remains separate.

## Validation

On a test organization, verify that adding a second administrator preserves the first.
Change a capture setting, save it and reopen the dialog. Check the original TXT and
XLSX previews and query a known row from an authorized HTTPS-backed table.
Compare the release notes with the published frontend image.

## Rollback

Roll back the frontend before Control Plane. If multiple administrators were added,
avoid changing those grants with a previous single-administrator client.
Rolling back the services leaves saved policies and grants in place.

## Limitations

Existing images keep their original build information when reused. Large workbooks
have a bounded preview. The original remains available subject to download permissions.
Turning on capture cannot recover earlier uncaptured exchanges.
