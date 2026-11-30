---
schema: 1
title: "Surface provider content decisions in managed chat"
impact: minor
configuration: production
configuration_reason: "The agent-pod Helm configuration accepts the optional content policy analysis flag, which defaults to off."
---

## Applicability

Applies to runtime pods that store conversation history. Content notices appear
as soon as the runtime and frontend are upgraded. Optional analysis defaults
to off.

## Upgrade

Apply both Alembic heads using the ordinary service migration commands before
starting the upgraded services. Fred Runtime revision `2ca6e751bfd3` adds the
analysis fields and partial index to `session_history` and the policy marker to
`session_trace_incidents`. Control Plane revision `c76e4921bd5a` adds the marker
to its conversation trace turns and incidents. Each service owns its own
migration history. Existing rows need no backfill. The private analysis job
shares the lifetime of the terminal history row.

Development databases already at either final revision can upgrade normally.
If a development database is still at the intermediate Runtime revision
`b131ce5af248` from the original branch, run its original migration chain
through `2ca6e751bfd3` before switching to the squashed branch.

## Prerequisites

Use the existing runtime database and ordinary migration process. PostgreSQL
provides shared worker leases when multiple replicas enable analysis.

## Configuration

Set `platform.content_policy_analysis: true` in the runtime configuration to
enable the optional worker on its replicas. It uses the platform default chat
binding selected for that turn, or the runtime default when the binding is
unset. The job uses the existing runtime database and model credentials.

## Validation

Replay a structured provider block and an ordinary validation error. Confirm
that the first produces an inline notice on the live turn and after reload.
For a block after document retrieval, open the request context and verify that
titles resolve for documents the viewer can read. The validation error has its
own technical alert. Existing history displays the context available at capture.
Confirm the same exchange can still accept a new user message. When analysis
is enabled, check that a supported result augments that notice.

## Rollback

Disable analysis in runtime configuration to stop scheduling and processing
jobs. Basic notices continue. When rolling back the release, restore the
previous services and frontend before considering schema downgrade. Downgrade
removes the private work fields and the separate policy markers. Terminal
history metadata is preserved.

## Limitations

The runtime requires affirmative, structured evidence of a content decision.
A request-wide filter verdict may omit both the category and the origin.
Asynchronous provider filtering may expose provisional tokens until the
terminal signal arrives.
