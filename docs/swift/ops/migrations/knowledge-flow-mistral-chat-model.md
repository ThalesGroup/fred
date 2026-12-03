---
schema: 1
title: "Replace the retired Mistral chat model in local Knowledge Flow configuration"
impact: none
configuration: local
configuration_reason: "Only apps/knowledge-flow-backend/config/configuration_prod.yaml and configuration_worker.yaml change, both local Docker Compose configurations; the Fred chart's Knowledge Flow chat model (gpt-4o-mini) is unaffected."
no_action_reason: "Local configurations reload on start; production values and data are unchanged."
---
## Applicability

Developers running Knowledge Flow locally with `configuration_prod.yaml` or
`configuration_worker.yaml`.

## Prerequisites

No additional prerequisites beyond the normal deployment procedure.

## Configuration

The local chat model moves from `mistral-medium-2508`, which Mistral no longer
serves (`400 invalid_model`), to `mistral-medium-latest`. Production chart
values are unchanged.

## Upgrade

Deploy Fred normally; no additional operator or user action is required.

## Validation

Save an agent with a Word template library: its preparation succeeds instead of
failing with `Text service unavailable`.

## Rollback

Use the normal rollback procedure; this change introduces no data migration.

## Limitations

The local vision model `pixtral-12b-2409` is also no longer served by Mistral
and is not changed here.
