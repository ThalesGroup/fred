---
schema: 1
title: "Reliable document copy reservations and standalone validation"
impact: none
configuration: none
configuration_reason: "No deployment settings change; only disposable test resources and test selection are adjusted."
no_action_reason: "The existing document reservation and bounded copy retry handle a concurrently published name without a schema migration or operator action."
---
## Applicability

Weaver fresh installations using document copies and developers running the
standalone integration suite. Upgrades from Swift or older Weaver installations
remain unsupported.

## Prerequisites

Normal Weaver deployment prerequisites. Standalone tests retain their existing
local toolchain and disposable-service prerequisites.

## Configuration

No deployment configuration changes. The test runner gives disposable PostgreSQL
a 1 GiB shared-memory ceiling and retains per-suite logs under
`target/test-integration-standalone/`. Wiki latency sampling is explicitly selected
through the command in the Control Plane README; functional checks remain selected.

## Upgrade

Deploy Fred normally within the supported fresh-install scope. No SQL migration,
stored-data rewrite or additional operator action is introduced.

## Validation

Concurrent copies into one folder preserve the source and receive distinct
numbered names even when another copy publishes before their reservation.
Run `make test-integration-standalone` from the repository root; the functional
wiki checks and the dedicated Documents browser journey remain included.

## Rollback

Use the normal release rollback procedure within the supported deployment scope.
No data migration is introduced; reverting restores the concurrent-copy failure.

## Limitations

Copy retries remain bounded. Standalone validation does not replace deployed
functional reception or tests requiring separately supplied infrastructure.
The optional latency sampler does not establish production capacity.
