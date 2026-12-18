---
schema: 1
title: "Use model token budgets for conversation context"
impact: minor
configuration: production
configuration_reason: "The bundled and Helm-mounted model catalogs declare context limits using existing optional profile fields."
---

## Applicability

Agent pods running ReAct, Deep or opted-in Graph agents, and pods using the
bundled or Helm-mounted chat model catalog.

## Prerequisites

Normal platform upgrade prerequisites apply.

## Configuration

Profiles can declare `context_window_tokens`, `max_input_tokens` and
`max_output_tokens`. Confirm that custom gateway profiles use the limits
actually served. For existing custom profiles that omit capacity and have
no trusted model metadata, ReAct can use a 16,000-token input budget.
Set the optional `ai.context_compaction_threshold_percent` in the agent pod's
configuration to customize automatic compaction (default 85, range 1 to 99).
See the [model catalog guide](../../platform/MODEL_CONFIGURATION.md#chat-context-capacity).

## Upgrade

Deploy the updated agent pod image and chart normally. Eligible conversations generate a rolling summary when their model input
reaches the compaction threshold. Graph agent authors must explicitly enable
`context_compaction_enabled` in their SDK definitions. Publish compatible SDK
and runtime versions together for these pods. The normal runtime migration applies revision `68dd2b5734ac`
before the upgraded pods start and adds the nullable `context_compacted_after`
column to `session_history`.

## Validation

Continue a conversation after a large tool result and verify the continuation
uses the original request and plan. Fork a completed reply from that conversation
and check that the branch can continue from its selected reply. Use
`llm.call_latency_ms` to inspect model calls and `agent.context_summary_total`
to inspect ReAct and Graph summaries.

On an idle ReAct, Deep or opted-in Graph conversation with earlier exchanges, run `/compact`
from the composer. Verify the notice after the latest reply and the new token count in
the composer's context ring. Check that the notice survives a reload and the
latest reply can still be forked. Automatic compaction shows a notice before
the corresponding reply.

## Rollback

Restore the previous runtime image and values through the normal deployment
process. The original conversation messages are available in the checkpoint.

## Limitations

The local input count is an estimate. A request can still exceed the served
model's limit if its current content cannot be represented within the budget.
The rolling summary adds a small value to the checkpoint. Storage retention
and the existing fork copy limits are managed independently.
