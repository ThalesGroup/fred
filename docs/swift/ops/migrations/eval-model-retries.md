---
schema: 1
title: "Wait for model capacity on dedicated local evaluation pods"
impact: none
configuration: local
configuration_reason: "FRED_EVAL_MODE is a local benchmark option for a dedicated agent process. Deployed pods and production chart defaults stay unchanged."
no_action_reason: "Existing deployments retain bounded retries and require no changes to configuration, data, permissions or clients."
---
## Applicability

Local developers running model evaluations on a dedicated agent pod.

## Prerequisites

No additional prerequisites for a normal upgrade.

## Configuration

Leave FRED_EVAL_MODE unset for normal operation. Local benchmark developers
can start a dedicated evaluation pod with FRED_EVAL_MODE=true.

## Upgrade

Deploy normally. No migration or special rollout order is required.

## Validation

With the flag unset, verify that repeated HTTP 429 responses still exhaust
the existing retry budget. In a local evaluation, check for
event=eval_model_throttled and recovery after a mocked provider accepts the request.

## Rollback

Unset the flag and restart the local evaluation pod. No data changes are required.

## Limitations

A persistent transient throttle can wait until cancellation. Cooldowns apply
to the shared async model client within one evaluation process.
