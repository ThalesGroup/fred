// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

// @vitest-environment happy-dom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import type {
  ConversationTraceTurn,
  OtlpTraceSpan,
  TraceSseFrameIndexPage,
  TraceSseLane,
} from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import { ConversationTraceTiming, orderTraceCalls, traceCallTimings, type TraceCall } from "./ConversationTraceTiming";

vi.mock("@core/hooks/useConversationTraceAccess", () => ({
  useConversationTraceAccess: () => ({
    organizationId: "organization",
    canRead: true,
    canManage: true,
    isLoading: false,
  }),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: { delay: string }) => (values ? `${key} +${values.delay}` : key),
    i18n: { language: "en" },
  }),
}));

const turn: ConversationTraceTurn = {
  exchange_id: "exchange",
  turn_number: 1,
  started_at: "2026-12-03T13:37:36Z",
  duration_ms: 1000,
  access: "masked",
  outcome: "completed",
  availability: "captured",
  checkpoint_status: "unknown",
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
    parentSpanId: null,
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
      { ref: "first", clock: "stream", start: 10, transport: "SSE" },
      { ref: "read", clock: "wall", start: 120 },
      { ref: "second", clock: "stream", start: 160, llmGapMs: 50, transport: "SSE" },
    ]);
    expect(timings[1].transport).toBeUndefined();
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

  it("uses transport evidence independently of the clock used to position a call", () => {
    const rejection = { ...lane("retry", 10), ending: "http_rejected", frame_count: 0 } as const;
    const http = model("retry");
    if (http.kind !== "llm" || !http.attempt) throw new Error("Missing HTTP attempt");
    const remote: TraceCall = {
      kind: "tool",
      ref: "remote",
      tool: {
        ref: "remote",
        call_id: "read",
        tool_name: "read_query",
        source: "mcp",
        outcome: "success",
        attempt: 1,
        duration_ms: 20,
        observed_through_rank: null,
        completeness: "complete",
        http_attempts: [{ ...http.attempt, ref: "remote-http", call_id: "read" }],
      },
    };

    expect(
      traceCallTimings(turn, [http, remote], undefined, {
        lanes: new Map([[rejection.ref, rejection]]),
        segments: [{ observed_through_rank: null, outgoing: null, provider: [rejection] }],
      }),
    ).toMatchObject([
      { ref: "retry", clock: "stream", transport: "HTTP" },
      { ref: "remote", transport: "HTTP" },
    ]);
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

it("places gaps above the intervening tools and selects rows in that order", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  try {
    await act(async () =>
      root.render(
        <ConversationTraceTiming
          turn={turn}
          timings={[
            { ref: "first", kind: "llm", clock: "stream", transport: "SSE", start: 0, end: 100, duration: 100 },
            { ref: "read", kind: "tool", clock: "wall", start: 110, end: 140, duration: 30, name: "read_document" },
            { ref: "second", kind: "llm", clock: "stream", start: 150, end: 250, duration: 100, llmGapMs: 50 },
            {
              ref: "third",
              kind: "llm",
              clock: "stream",
              transport: "HTTP",
              start: 310,
              end: 410,
              duration: 100,
              llmGapMs: 60,
            },
          ]}
          evidence={{ lanes: new Map(), segments: undefined, pages: undefined, hasError: false, isLoading: false }}
        />,
      ),
    );
    const rows = [...host.querySelectorAll<HTMLButtonElement>("[data-trace-timing-row]")];
    expect(rows.map((row) => row.dataset.traceTimingRow)).toEqual(["call", "gap", "call", "call", "gap", "call"]);
    const [first, gap, tool, second, laterGap] = rows;
    expect(first.querySelector("small")?.textContent).toBe("SSE");
    expect(rows[5].querySelector("small")?.textContent).toBe("HTTP");
    expect(tool.querySelector("small")).toBeNull();
    expect(tool.textContent).toContain("read_document");
    const press = async (target: HTMLElement, key: string) =>
      await act(async () =>
        target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })),
      );
    expect(first.getAttribute("aria-pressed")).toBe("true");
    await press(first, "ArrowDown");
    expect(document.activeElement).toBe(gap);
    expect(gap.getAttribute("aria-pressed")).toBe("true");
    expect(host.textContent).toContain("llmGapstart+100 msduration50 msend+150 ms");
    await press(gap, "ArrowRight");
    expect(document.activeElement).toBe(tool);
    expect(tool.getAttribute("aria-pressed")).toBe("true");
    await press(tool, "ArrowDown");
    expect(document.activeElement).toBe(second);
    expect(second.getAttribute("aria-pressed")).toBe("true");
    await act(async () => laterGap.click());
    expect(laterGap.getAttribute("aria-pressed")).toBe("true");
    expect(host.textContent).toContain("llmGapstart+250 msduration60 msend+310 ms");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("marks received and sent text on the selected call at its recorded positions", async () => {
  const provider = lane("provider", 300);
  const outgoing = lane("outgoing", 300);
  const second = lane("second", 500);
  const lanes = new Map([provider, second].map((item) => [item.ref, item]));
  const segments = [{ observed_through_rank: null, outgoing, provider: [provider, second] }];
  const pages = new Map<string, TraceSseFrameIndexPage[]>([
    [
      provider.ref,
      [
        {
          start_index: 0,
          frames: [
            { kind: "reasoning", at_ms: 310 },
            { kind: "text", at_ms: 350 },
          ],
        },
      ],
    ],
    [
      outgoing.ref,
      [
        {
          start_index: 0,
          frames: [
            { kind: "text", at_ms: 353 },
            { kind: "done", at_ms: 399 },
          ],
        },
      ],
    ],
  ]);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  try {
    await act(async () =>
      root.render(
        <ConversationTraceTiming
          turn={turn}
          timings={traceCallTimings(turn, [model(provider.ref), model(second.ref)], undefined, { lanes, segments })}
          evidence={{ lanes, segments, pages, hasError: false, isLoading: false }}
        />,
      ),
    );
    const active = host.querySelector('[data-trace-timing-row="call"][aria-pressed="true"]');
    expect(active?.querySelector('[data-text-marker="received"]')?.getAttribute("d")).toBe("M350 2V6");
    expect(active?.querySelector('[data-text-marker="sent"]')?.getAttribute("d")).toBe("M353 14V18");
    expect(host.querySelector('span[data-text-marker="received"]')?.textContent).toBe("firstText +50 ms");
    expect(host.querySelector('span[data-text-marker="sent"]')?.textContent).toBe("firstOutgoing +53 ms");

    const gap = host.querySelector<HTMLButtonElement>('[data-trace-timing-row="gap"]');
    await act(async () => gap?.click());
    expect(gap?.getAttribute("aria-pressed")).toBe("true");
    expect(host.querySelector("[data-text-marker]")).toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
