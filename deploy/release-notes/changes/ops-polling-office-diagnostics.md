---
schema: 1
title: "Quiet routine polling and protect Office diagnostics"
impact: minor
configuration: none
configuration_reason: "The existing logging and metrics configuration remains valid; no settings, pool sizing or logging thresholds change."
---
## Applicability

Weaver deployments using Control Plane, Fred agent pods and the Knowledge Flow
worker, and operators maintaining custom Prometheus queries.

## Prerequisites

No additional infrastructure or database prerequisites.

## Configuration

No application or chart configuration changes. Successful routine polls use
DEBUG; HTTP errors retain WARNING/ERROR. Trace cleanup reports an outage once
after two consecutive failures and its recovery once per process. Empty polls
between retry leases preserve failure state; recovery requires completed storage work.

## Upgrade

Deploy the affected components normally. No schema or data migration is added;
Weaver's fresh-install-only deployment contract remains unchanged.

Update custom queries from `vectorization_duration_ms_quantity_*_total` to
`vectorization_quantity_*_total` for `bytes_in`, `chunks` and `vectors`.
The `vectorization_duration_ms` histogram is unchanged. No references to the old
quantity names were found in the inspected versioned Fred or deployment-factory
dashboards. Activity metrics now infer PPTX from the original extension when
metadata still reports the default `other` type.

## Validation

At rest, trace cleanup and retired-corpus polls produce no INFO completions.
A persistent trace cleanup failure produces one WARNING and recovery one INFO.
Office diagnostics retain document identifiers, format and duration without
original filenames, derived paths, converter output or document excerpts.
Only DOC/DOCX/PPT/PPTX/ODT inputs use opaque staging names; other processors retain
the original basename in their searchable previews and transcripts.
Verify custom quantity queries use the new names.

## Rollback

Redeploy the previous images and restore the old quantity names in custom queries.
No data rollback is required.

## Limitations

The renamed counters start new Prometheus series; historical series are not
rewritten. Outage deduplication is process-local and resets on process restart.
