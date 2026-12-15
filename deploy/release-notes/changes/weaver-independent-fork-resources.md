---
schema: 1
title: "Prepare independent file and resource copies for conversation forks"
impact: minor
configuration: none
configuration_reason: "Copies reuse document storage, upload limits, quotas, processing and the existing runtime worker identity."
---

## Applicability

Weaver's initial release with matching Control Plane, runtime, SDK and capability
packages. Upgrades from Swift or an earlier Weaver installation are not supported.

## Prerequisites

Initialize empty component databases through their packaged SQLx and Alembic
migration chains. Independent copies use the existing object store and attachment
processing service.

## Configuration

No deployment configuration changes are required. The existing document transfer
and conversation limits apply. Copied attachments consume their own quota and
are processed again for search.

## Upgrade

Use Weaver's normal fresh-install procedure. The new private copy records and
reply metadata are initialized by their owning components. No live database
operation is performed by this port.

## Validation

The focused checks cover exact version copying, independent target ownership,
missing files, retries and typed reference remapping. Historical prose and tool
arguments remain unchanged. Fork creation remains unavailable with the current
native runtime capability advertisement.

## Rollback

There is no supported in-place schema downgrade. Use the previous code with its
matching database backup or a separately prepared fresh database. Never rewrite
migration checksums.

## Limitations

This increment does not activate the preparation worker or the user interface.
It does not retain deleted source files for future forks. Missing historical
versions remain unavailable; a newer version is never substituted. Word and
PowerPoint editing state still requires dedicated reply snapshots before full
editor continuation can be activated. Local checks do not establish end-to-end
user reception.
