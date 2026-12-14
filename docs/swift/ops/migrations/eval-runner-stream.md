---
schema: 1
title: "Keep the local evaluation stream open during provider cooldowns"
impact: none
configuration: local
configuration_reason: "The FRED_EVAL_MODE flag affects only the local developer runner. No production chart settings change."
no_action_reason: "Existing services and clients retain their current timeouts. No deployment steps are required."
---
## Applicability

Existing Fred deployments upgrading to this release.

## Prerequisites

No additional prerequisites beyond the normal deployment procedure.

## Configuration

No configuration changes are required.

## Upgrade

Deploy normally. No additional operator or user action is required.

## Validation

Run the managed session mock tests and check that only the chat stream read deadline changes in eval mode.

## Rollback

Unset FRED_EVAL_MODE in the local runner environment to restore the read timeout.

## Limitations

Interrupt the local runner manually if the stream stalls in eval mode.
