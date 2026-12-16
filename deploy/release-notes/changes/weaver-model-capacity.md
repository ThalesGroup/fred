---
schema: 1
title: "Optional model capacity waits on dedicated evaluation pods"
impact: minor
configuration: production
configuration_reason: "Adds ai.wait_for_model_capacity, disabled by default, to AgentPodConfig and both agent-pod chart configurations."
---
## Applicability

Fresh Weaver installations running a dedicated evaluation Agent Pod. Normal pods
keep their existing retry behavior.

## Prerequisites

Use a pod dedicated to evaluation: the option affects every admitted async model
call on that pod, including external evaluation clients and Deep compaction.

## Configuration

Set `configuration.ai.wait_for_model_capacity: true` on the `agent-pod` chart, or
`applications.fred-agents.configuration.ai.wait_for_model_capacity: true` on the `fred` chart,
then restart the pod. For a local pod, use `ai.wait_for_model_capacity` in its YAML.
See [runtime configuration](../../../libs/fred-runtime/README.md) for retry semantics.

## Upgrade

Deploy normally with the default `false`; enable only on the dedicated pod when
provider capacity should delay evaluation instead of exhausting normal retries.
No database or browser configuration changes are required.

## Validation

On the dedicated pod, transient HTTP 429 responses produce
`event=model_capacity_wait` logs and the same request resumes when capacity
returns. This lot validates the behavior with simulated HTTP transports, including
Deep compaction; no live provider or deployed evaluation campaign is claimed.

## Rollback

Set the option to `false` and restart the pod to restore normal SDK retry budgets.
No stored data conversion is needed.

## Limitations

Waiting has no attempt or overall time limit. Network timeouts remain unchanged.
Task cancellation and local run stops apply; disconnecting from JSON `/evaluate`
does not itself stop execution. Cooldowns are shared per admitted source and
provider origin within one process, not across replicas. Permanent rejections
return to normal SDK handling. Accepted streams and tools are never replayed.
HTTP traces mark themselves incomplete after retaining 64 attempts per model call.
