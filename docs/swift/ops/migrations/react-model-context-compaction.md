---
schema: 1
title: "Use model token budgets for ReAct context"
impact: none
configuration: production
configuration_reason: "The bundled and Helm-mounted model catalogs declare context limits using existing optional profile fields."
no_action_reason: "The updated runtime can read existing catalogs and checkpoints on normal deployment."
---

## Applicability

Agent pods running ReAct and pods using the bundled or Helm-mounted chat model catalog.

## Prerequisites

Normal platform upgrade prerequisites apply.

## Configuration

Profiles can declare `context_window_tokens`, `max_input_tokens` and
`max_output_tokens`. Confirm that custom gateway profiles use the limits
actually served. For existing custom profiles that omit capacity and have
no trusted model metadata, ReAct can use a 16,000-token input budget.
See the [model catalog guide](../../platform/MODEL_CONFIGURATION.md#chat-context-capacity).

## Upgrade

Deploy the updated agent pod image and chart normally. Existing conversations
generate a rolling summary when their model input reaches the compaction
threshold.

## Validation

Continue a conversation after a large tool result and verify the continuation
uses the original request and plan. Fork a completed reply from that conversation
and check that the branch can continue from its selected reply. Use the
`llm.call_latency_ms` and `agent.context_summary_total` metrics to inspect
compaction alongside the regular model calls.

On an idle ReAct conversation with earlier exchanges, run `/compact` from the
composer. Verify the confirmation and the new token count in the composer's
context ring. The transcript still contains the original exchanges and the
latest reply can still be forked.

## Rollback

Restore the previous runtime image and values through the normal deployment
process. The original conversation messages are available in the checkpoint.

## Limitations

The local input count is an estimate. A request can still exceed the served
model's limit if its current content cannot be represented within the budget.
The rolling summary adds a small value to the checkpoint. Storage retention
and the existing fork copy limits are managed independently.
