---
schema: 1
title: "Prepare the Fred v3.22.0 release"
impact: none
configuration: none
configuration_reason: "The preparation synchronizes package metadata and locks, pod chart app versions, and release documentation. Runtime settings and defaults stay the same."
no_action_reason: "These release inputs introduce no upgrade steps. The reviewed filelock updates use the existing application setup, and the Go compression and toolchain updates affect only the developer benchmark."
covers: [b769e888cacc9c9431f47bdad24d654e3d248be1, 50ff7b30ff69c5daa1572e9eb9d7d54155966181]
---

## Applicability

Existing Fred deployments upgrading from v3.21.0.

## Prerequisites

Follow the ordered procedures in the v3.22.0 operator guide.

## Configuration

No additional runtime configuration is needed for the release inputs or the reviewed dependency updates.

## Upgrade

Follow the release guide for the application upgrade. The filelock version changes are resolved by the existing Python locks in Knowledge Flow, Documents and HTML Artifact. The Go and compression dependency changes build the developer benchmark only.

## Validation

Verify that the guide matches the release and the Python projects install using their updated locks.

## Rollback

Use the rollback steps for the affected services in the guide. The release preparation adds no database changes.

## Limitations

The actions required for individual features are documented in their source migration notes.
