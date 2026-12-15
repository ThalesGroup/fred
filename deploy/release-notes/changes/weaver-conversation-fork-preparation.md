---
schema: 1
title: "Prepare governed conversation fork creation in Control Plane"
impact: none
configuration: none
configuration_reason: "Preparation reuses existing runtime discovery, worker identity and Temporal delivery configuration."
no_action_reason: "Current runtimes do not advertise complete fork support, so this protocol preparation does not activate a new user journey."
---

## Applicability

Weaver's initial release with matching Control Plane, runtime and frontend versions.
Upgrades from Swift or an earlier Weaver installation are not supported.

## Prerequisites

Initialize an empty Control Plane database through the packaged SQLx migration
chain, including `0003_session_fork.sql`.

## Configuration

No deployment configuration changes are required. Runtime catalogue metadata
defaults `supports_conversation_fork` to false; it must remain false until the
owning runtime implements complete preparation, including independent resources.

## Upgrade

Use Weaver's normal fresh-install procedure. This change adds session provenance
and readiness fields plus a separate Temporal delivery table. It performs no
live database operation or deployed journey reception.

## Validation

Check that current runtimes reject fork creation without allocating a session.
The protocol's targeted tests cover reservation, retries, worker confirmation,
deletion and preparation expiry. Pending and failed forks expose metadata but
cannot admit turns or expose their private history and conversation resources.

## Rollback

There is no supported in-place schema downgrade. Use the previous code with its
matching database backup or a separately prepared fresh database. Never rewrite
SQLx migration checksums.

## Limitations

The native preparation worker, independent file copies, editable capability
state and the user interface remain to be integrated. This change does not
activate conversation forks or establish end-to-end reception.
