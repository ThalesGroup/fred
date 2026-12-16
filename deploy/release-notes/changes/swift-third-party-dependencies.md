---
schema: 1
title: "Reconcile Swift third-party dependency updates"
impact: none
configuration: none
configuration_reason: "Only Python dependency locks and the benchmark Go toolchain change; application and chart configuration are unchanged."
no_action_reason: "Normal image deployment installs the updated Python locks; the optional benchmark build selects its declared Go toolchain automatically."
---
## Applicability

Fresh Weaver installations and developers building the optional benchmark tool.

## Prerequisites

The benchmark tool requires Go 1.25 or newer. Its build script and Make targets
select Go 1.25.0 by default and respect an explicit `GOTOOLCHAIN` override.
Cache that toolchain and its dependencies before using offline reports.

## Configuration

No application or chart configuration changes are required.

## Upgrade

Deploy the normal Weaver images. Python locks retain Weaver's Fred 5.0 package
bounds and update only filelock: 4.3.0 for the affected agent libraries and
capabilities, and 4.4.2 for Knowledge Flow and its shared library.
The benchmark tool uses klauspost/compress 1.20.2.

## Validation

Run `./build.sh` in `developer_tools/benchmarks`, then `./bench -help` to verify
that the local binary starts without connecting to a deployment.

## Rollback

Restore the preceding image or benchmark revision. No data migration is introduced.

## Limitations

This update does not validate a deployed ingestion or benchmark campaign.
Upgrades from Swift or earlier Weaver installations remain unsupported.
