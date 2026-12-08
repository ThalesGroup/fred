// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from "vitest";
import type {
  ConversationTraceTurn,
  OtlpTraceSpan,
  TraceSseLane,
} from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import { traceCallTimings, type TraceCall } from "./ConversationTraceTiming";

const turn: ConversationTraceTurn = {
  exchange_id: "exchange",
  turn_number: 1,
  started_at: "2026-12-03T13:37:36Z",
  duration_ms: 1000,
  outcome: "completed",
  availability: "captured",
  call_ids: [],
  trace_id: null,
  span_id: null,
};

function model(ref: string): TraceCall {
  return {
    kind: "llm",
    ref,
    attempt: {
      ref,
      call_id: ref,
      attempt: 1,
      duration_ms: 100,
      request_bytes: 0,
      response_bytes: 0,
      completeness: "complete",
    },
  };
}

function lane(ref: string, start: number): TraceSseLane {
  return {
    ref,
    started_ms: start,
    end_ms: start + 100,
    last_event_ms: null,
    headers_ms: null,
    longest_gap: null,
    frame_count: 2,
    ending: "completed",
    availability: "captured",
  };
}

function span(callId: string, start: number, end: number): OtlpTraceSpan {
  const turnNanos = BigInt(Date.parse(turn.started_at)) * 1_000_000n;
  const nanos = (ms: number) => String(turnNanos + BigInt(ms) * 1_000_000n);
  return {
    traceId: "trace",
    spanId: callId,
    name: "model",
    startTimeUnixNano: nanos(start),
    endTimeUnixNano: nanos(end),
    attributes: [{ key: "fred.call.id", value: { stringValue: callId } }],
  };
}

describe("trace call timing", () => {
  it("measures adjacent attempts only within one stream clock", () => {
    const first = lane("first", 10);
    const second = lane("second", 160);
    const last = lane("last", 330);
    const timings = traceCallTimings(turn, [model("first"), model("second"), model("last")], undefined, {
      lanes: new Map([first, second, last].map((item) => [item.ref, item])),
      segments: [
        { observed_through_rank: null, outgoing: null, provider: [first, second] },
        { observed_through_rank: null, outgoing: null, provider: [last] },
      ],
    });

    expect(timings).toMatchObject([
      { ref: "first", clock: "stream", start: 10, end: 110 },
      { ref: "second", clock: "stream", llmGapMs: 50 },
      { ref: "last", clock: "stream" },
    ]);
    expect(timings[2].llmGapMs).toBeUndefined();
  });

  it("does not compute a wall-clock gap across an intermediate stream-only call", () => {
    const middle = lane("second", 90);
    const timings = traceCallTimings(
      turn,
      [model("first"), model("second"), model("last")],
      [span("first", 20, 120), span("last", 400, 500)],
      {
        lanes: new Map([[middle.ref, middle]]),
        segments: [{ observed_through_rank: null, outgoing: null, provider: [middle] }],
      },
    );

    expect(timings.find(({ ref }) => ref === "first")).toMatchObject({ clock: "wall", start: 20, end: 120 });
    expect(timings.find(({ ref }) => ref === "last")?.llmGapMs).toBeUndefined();
  });
});
