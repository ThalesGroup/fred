---
schema: 1
title: "Consolidate Weaver's initial SQL schema and classify configuration and data"
impact: major
configuration: none
configuration_reason: "The Control Plane SQL model and migration history change; deployment configuration keys do not."
---

## Applicability

Weaver's initial release, installed against an empty Control Plane database.
Tracked in [#3878](https://github.com/ThalesGroup/fred/issues/3878).

## Prerequisites

Use the matching Control Plane code and baseline migration. Upgrades from Swift
or an earlier Weaver database are not supported.

## Configuration

No deployment configuration keys change. Table classes and configuration-to-data
anchors are documented in the architecture's configuration and data catalogue.

## Upgrade

For a fresh installation, run the normal schema initialization before starting
the APIs. Do not apply this baseline to an existing database or rewrite its
migration checksums. Existing test installations require a separately agreed
recreation of their database.

Model credentials, external observations and scheduler/inventory state now have
dedicated owners. Agent preparation readiness is derived; superseded
business-process review tables are removed.

## Validation

Verify fresh schema initialization, bootstrap and agent creation. Check that the
generated catalogue assigns one class to every Control Plane table and declares
configuration-to-data references, including JSON document anchors. Exercise
model credential rotation, MCP refresh and scheduled ingestion during reception.

## Rollback

There is no in-place downgrade across this baseline change. Return to the previous
code only with its matching database backup or a separately prepared fresh database.

## Limitations

Configuration export/import is not implemented by this change. Export policies
for secrets, identity mapping and business-process configuration in Wiki content
remain separate work.
