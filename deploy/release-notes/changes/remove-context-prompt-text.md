---
schema: 1
title: "Ignore context_prompt_text sent to the agent runtime"
impact: none
configuration: none
configuration_reason: "Only an unused field of the agent runtime's request contract is removed; no configuration key, default or chart value changes."
no_action_reason: "The Weaver UI and Control Plane never send context_prompt_text, so conversations behave the same after a normal deployment; there is no migration, stored format or configuration change."
---
## Applicability

Existing Fred deployments upgrading to this release.

## Prerequisites

No additional prerequisites beyond the normal deployment procedure.

## Configuration

No configuration changes are required.

## Upgrade

Deploy Fred normally; no additional operator or user action is required.

A direct API caller of the agent runtime that still sends `runtime_context.context_prompt_text` is not rejected: the field is ignored and no longer reaches the system prompt. Agent and capability code built on `fred-sdk` can no longer read `RuntimeContext.context_prompt_text`; instructions belong in the agent's own instructions or in a capability fragment (`add_prompt_fragment`).

## Validation

Send an execute request to the agent runtime with `runtime_context.context_prompt_text` set: the turn runs normally and the text does not appear in the model's system prompt.

## Rollback

Use the normal rollback procedure; this change introduces no data migration.

## Limitations

No additional migration limitations identified for this change.
