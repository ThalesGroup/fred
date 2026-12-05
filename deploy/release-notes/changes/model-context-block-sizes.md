---
schema: 1
title: "Record the size of each system-prompt block and of the turn context per model call"
impact: none
configuration: none
configuration_reason: "Only the fields the agent runtime adds to its model-call completion log and trace change; no configuration key, default or chart value changes."
no_action_reason: "The new size fields appear on model calls after a normal deployment; they add no migration, stored format, metric or API change."
---
## Applicability

Existing Fred deployments upgrading to this release.

## Prerequisites

No additional prerequisites beyond the normal deployment procedure.

## Configuration

No configuration changes are required.

## Upgrade

Deploy Fred normally; no additional operator or user action is required.

## Validation

Ask an agent a question: the runtime's `llm_call_completed` log line carries `chars_block_tools` and `chars_turn_context`, as numbers only, beside `chars_system`, all measured on the final model input.

## Rollback

Use the normal rollback procedure; this change introduces no data migration.

## Limitations

Sizes are per block; a capability fragment is counted within its block, not separately. The Control Plane embedded Rust agent still records no prompt size.
