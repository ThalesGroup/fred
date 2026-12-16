---
schema: 1
title: "Read Weaver activity analytics from native PostgreSQL records"
impact: minor
configuration: production
configuration_reason: "Remove the Control Plane storage.history OpenSearch connection; runtime activity uses the existing runtime database."
---
## Applicability

Fresh Weaver installations. No Swift or earlier Weaver data upgrade is supported.

## Prerequisites

Apply the current PostgreSQL bootstrap and Control Plane migrations before the
runtime Alembic chain. Runtime needs REFERENCES on the existing conversation and
organization roots; Control Plane receives SELECT only on the two analytics views.

## Configuration

Remove `storage.history` from Control Plane configuration. No new connection,
credential, queue or statistics backend selector is introduced.

## Upgrade

Initialize the fresh database with the normal deployment migration jobs. Runtime
revision `m9c0d1e2f3a4` creates typed activity receipts and collective daily counters.
Reapplying bootstrap preserves the view-reading privileges. Do not copy Swift KPI
documents into these tables.

## Validation

Check that personal and collective activity cards, tool outcomes, skills and
exports respond without an OpenSearch analytics connection. A deleted conversation
leaves collective daily totals but no attributable activity receipts. Its
organization deletion removes those totals as well.

## Rollback

Use the previous application revision with a separately initialized disposable
database. This fresh-install schema has no supported in-place downgrade workflow.

## Limitations

Personal statistics and population measures describe retained conversations.
Collective fractions of a UTC day are unavailable when purged facts prevent an
exact answer; complete daily totals remain readable. Private resource dimensions
never enter retained collective counters. A statistics-write failure does not
change the actual tool result; affected measures are marked incomplete when the
activity completion receipt can commit, from the first failed write through completion
(conservatively through the completion's UTC day after purge). Statistics failure
also leaves history and staged publication intact. A failed completion receipt,
crash or lost lease cannot be reconstructed from anonymous counters; statistics-write
failures remain visible in operational logs. These changes do not alter model
consumption accounting, and local checks do not establish deployed acceptance.
