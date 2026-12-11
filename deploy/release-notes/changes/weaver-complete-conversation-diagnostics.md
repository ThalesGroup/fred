---
schema: 1
title: "Complete Weaver conversation diagnostics and governed evidence access"
impact: minor
configuration: none
configuration_reason: "Capture uses existing organization settings, workload identity and storage; no deployment configuration keys change."
---

## Applicability

Weaver's initial release with matching Control Plane, runtime and frontend versions.
Upgrades from Swift or an earlier Weaver installation are not supported.

## Prerequisites

Initialize an empty Control Plane database through the packaged SQLx migration
chain, including `0002_trace_consent_provenance.sql`. Keep the existing runtime
workload identity, object storage and erasure support available.

## Configuration

Capture remains disabled by default. An organization Admin may enable it using
the existing sampling, retention and storage settings. Direct organization
Observers inspect diagnostics; administration alone does not grant evidence access.

## Upgrade

Deploy the matching components together through Weaver's fresh-install procedure.
No live database change or deployed journey reception is performed by this port.

## Validation

Enable capture in one organization and exercise the catalogue, masked evidence,
SSE timeline and exports. Verify owner sharing and revocation, and an Observer's
recording of externally obtained consent with a required private source note.
Check Stop versus disconnection, organization switching and deletion: deleting a
conversation revokes diagnostic access and schedules normal evidence erasure,
without a retention exception. Receive this journey in the target environment.

## Rollback

Disable capture and finish diagnostic erasure before reverting to code without
these readers and cleanup routes. There is no supported in-place schema downgrade;
use the previous code with its matching database backup or a separately prepared
fresh database. Never rewrite SQLx migration checksums.

## Limitations

Capture remains best effort and may produce partial evidence. Original content
requires current consent covering its history boundary; masked projections are
used outside that boundary. External consent does not share the conversation title.
Focused local checks do not replace deployed user reception.
