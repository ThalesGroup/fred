---
schema: 1
title: "Add capability instructions inside the system-prompt blocks, escaped"
impact: none
configuration: local
configuration_reason: "One sentence of the platform instructions file shipped in the agent image changes; it is not an operator setting, and no configuration key, default or chart value changes."
no_action_reason: "The change applies to new model calls after a normal deployment; it adds no migration, stored format or API change."
---
## Applicability

Existing Fred deployments upgrading to this release.

## Prerequisites

No additional prerequisites beyond the normal deployment procedure.

## Configuration

No configuration changes are required. The shipped platform instructions now say that the system prompt opens with the four blocks and that text after them is turn context.

## Upgrade

Deploy Fred normally; no additional operator or user action is required.

Capability authors: `add_prompt_fragment` from `fred_sdk.contracts` is the supported way to add instructions to the system prompt. It escapes the text and places it as a named fragment at the end of the `tools` or `agent_instructions` block; text appended after the blocks is read as turn context, not as instruction.

## Validation

In a team whose wiki has rules, ask an agent with the read-only team wiki capability to edit a wiki page: it still follows the team's rules and still says it cannot change the wiki rather than claiming the page was updated.

## Rollback

Use the normal rollback procedure; this change introduces no data migration.

## Limitations

The team wiki's rules now rank below the agent's own instructions on conflict, as the wiki instructions state.
