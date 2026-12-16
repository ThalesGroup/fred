---
schema: 1
title: "Keep optional document tools selectable when document access is required"
impact: none
configuration: none
configuration_reason: "The agent editor reuses existing capability policy and settings."
no_action_reason: "Normal frontend deployment restores the Simple editor controls without changing stored agent selections or policy."
---
## Applicability

Weaver agents with required document access and optional document tools.

## Prerequisites

No additional prerequisites beyond the normal deployment procedure.

## Configuration

No configuration changes are required.

## Upgrade

Deploy the frontend normally. No data migration is introduced.

## Validation

Require document access, leave reading tools optional, then open an agent's
Simple editor. Verify that optional tools can be enabled and disabled while
document access remains required and configurable.

## Rollback

Restore the previous frontend version; stored selections and policy are unchanged.

## Limitations

Local component checks do not establish deployed UI acceptance.
