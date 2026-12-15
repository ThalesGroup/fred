---
schema: 1
title: "Enable native conversation forks in managed chat"
impact: minor
configuration: none
configuration_reason: "Native forks use the existing preparation worker, scheduler, workload identity and storage settings."
---

## Applicability

Weaver's initial release with matching Control Plane, runtime, native agents and
frontend packages. No upgrade from Swift or an older Weaver is supported.

## Prerequisites

Use the fresh-install migration chains and run the existing native preparation
worker alongside the API. Document ingestion must be available for copied
attachments. Extension pods do not advertise fork support by default.

## Configuration

No additional feature flag, queue or service is required. Native advertisement
requires the existing scheduler, Control Plane connection, workload identity and
durable SQL stores. Public reply eligibility also requires a committed anchor.

## Upgrade

Deploy matching packages using the fresh-install procedure. This increment adds
no SQL migration. Private editor and file copies retain the existing quotas.

## Validation

Branch an earlier completed reply, including while a later source turn runs.
Verify the new conversation remains visible and cannot send while preparing,
including after reload. Check explicit failure retry, unavailable-file warnings,
source provenance and restoration of applicable composer choices. Withdraw a
previous model choice and verify fallback to the current recommendation.
Deleting the source must leave the ready fork usable and independently forkable.

## Rollback

Deploy the previous matching API and frontend packages. Prepared copies remain
conversation data; do not rewrite migrations or erase conversations to roll back.

## Limitations

Replies without a retained durable anchor cannot be forked. Local HTTP fixtures,
SQL checks and browser tests do not establish reception on a deployed platform.
No branch tree or message deep link is provided.
