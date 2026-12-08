// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from "vitest";
import type {
  ConversationTraceTurn,
  OtlpTraceSpan,
  TraceSseLane,
} from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import { orderTraceCalls, traceCallTimings, type TraceCall } from "./ConversationTraceTiming";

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

  it("interleaves model calls and tools using their recorded span order even when their bars use different clocks", () => {
    const first = lane("first", 10);
    const second = lane("second", 160);
    const tool: TraceCall = {
      kind: "tool",
      ref: "read",
      tool: {
        ref: "read",
        call_id: "read-args",
        tool_name: "read_document",
        source: "native",
        outcome: "success",
        attempt: 1,
        duration_ms: 20,
        observed_through_rank: null,
        completeness: "complete",
      },
    };
    const toolSpan: OtlpTraceSpan = {
      ...span("read", 120, 140),
      attributes: [{ key: "fred.evidence.ref", value: { stringValue: tool.ref } }],
    };
    const evidence = {
      lanes: new Map([
        [first.ref, first],
        [second.ref, second],
      ]),
      segments: [{ observed_through_rank: null, outgoing: null, provider: [first, second] }],
    };
    const timings = traceCallTimings(
      turn,
      [model("first"), model("second"), tool],
      [span("second", 180, 280), toolSpan, span("first", 30, 130)],
      evidence,
    );

    expect(timings).toMatchObject([
      { ref: "first", clock: "stream", start: 10 },
      { ref: "read", clock: "wall", start: 120 },
      { ref: "second", clock: "stream", start: 160, llmGapMs: 50 },
    ]);
    const partial = traceCallTimings(turn, [model("first"), tool, model("second")], [toolSpan], evidence);
    expect(partial.map(({ ref }) => ref)).toEqual(["first", "read", "second"]);

    const linkedTool = {
      ...tool,
      tool: { ...tool.tool, model_calls: [{ call_id: "first", relation: "requested" as const }] },
    };
    expect(
      orderTraceCalls(
        [model("first"), linkedTool, model("second")],
        new Map([
          ["first", 180],
          ["second", 30],
        ]),
      ).map(({ ref }) => ref),
    ).toEqual(["second", "first", "read"]);
  });

  it("orders overlapping attempts by their stream timestamps when retries share one model span", () => {
    const first = model("attempt-a");
    const retry = model("attempt-a-retry");
    if (first.kind !== "llm" || retry.kind !== "llm" || !first.attempt || !retry.attempt)
      throw new Error("Missing test attempts");
    retry.attempt.call_id = first.attempt.call_id;
    retry.attempt.attempt = 2;
    const lanes = [lane(first.ref, 10), lane(retry.ref, 100), lane("attempt-b", 50)];
    const timings = traceCallTimings(
      turn,
      [first, retry, model("attempt-b")],
      [span(first.ref, 14, 220), span("attempt-b", 55, 155)],
      {
        lanes: new Map(lanes.map((item) => [item.ref, item])),
        segments: [{ observed_through_rank: null, outgoing: null, provider: lanes }],
      },
    );
    expect(timings.map(({ ref }) => ref)).toEqual(["attempt-a", "attempt-b", "attempt-a-retry"]);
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
