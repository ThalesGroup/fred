---
schema: 1
title: "Use dollar or slash prefixes for prompts and skills"
impact: none
configuration: local
configuration_reason: "One sentence of the platform instructions shipped in the agent image recognizes the dollar prefix; it is not an operator setting, and no configuration key, default or chart value changes."
no_action_reason: "Normal component deployment enables the alternate prefix; existing slash invocations and stored conversations remain supported."
---
## Applicability

Weaver conversations using prompts or skills from the existing catalogs.

## Prerequisites

No additional prerequisites beyond the existing prompt and skill requirements.

## Configuration

No configuration changes are required.

## Upgrade

Deploy the matching components normally. No data migration is introduced.

## Validation

Select a prompt or skill with `$name`, then edit, copy and reopen the message.
Verify that its prefix is preserved, `/name` still works and dollar amounts
remain plain text.

## Rollback

Restore the previous component versions. They continue to support slash
invocations but do not offer the new dollar-prefix behavior.

## Limitations

This changes prompt and skill notation only; conversation actions are separate.
Automated checks do not establish deployed UI acceptance.
