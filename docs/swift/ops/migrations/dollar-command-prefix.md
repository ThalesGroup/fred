---
schema: 1
title: "Invoke prompts and skills with a dollar sign"
impact: none
configuration: local
configuration_reason: "apps/fred-agents/config/platform_prompt.json updates bundled skill instructions only. No production settings change."
no_action_reason: "Existing sessions and API payloads remain compatible with normal deployment."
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

Type `$` in chat, select a prompt and check that its prefix survives sending and copying.

## Rollback

Use the normal rollback procedure; this change introduces no data migration.

## Limitations

No additional migration limitations identified for this change.
