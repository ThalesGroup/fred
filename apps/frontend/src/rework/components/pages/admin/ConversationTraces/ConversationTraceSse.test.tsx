// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
// @vitest-environment happy-dom

import { configureStore } from "@reduxjs/toolkit";
import { act, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Provider } from "react-redux";
import { expect, it, vi } from "vitest";
import type { TraceSseLane, TraceSseSegment } from "../../../../../slices/controlPlane/controlPlaneOpenApi";

const requests = vi.hoisted(() => ({
  headers: 0,
  blocked: undefined as Promise<void> | undefined,
  segments: undefined as TraceSseSegment[] | undefined,
  pageCalls: [] as string[],
  maskedPageCalls: [] as string[],
  frameCalls: [] as string[],
  frameData: "data: fixture\n\n",
  frameFixtures: new Map<string, { data: string; ready?: Promise<void> }>(),
  maskedFrameCalls: [] as string[],
  maskedFrameFixtures: new Map<number, { unavailable?: boolean; ready?: Promise<void> }>(),
  inFlightPages: 0,
  peakPageConcurrency: 0,
  denyPage: undefined as number | undefined,
  laneTimes: new Map<string, number[]>(),
}));
const protectedHeader = "fictional-upstream-id";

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
    t: (key: string, values?: { count?: number; total?: number }) => {
      const name = key.slice(key.lastIndexOf(".") + 1);
      return ["relaySamples", "relaySampled", "frameCount", "markerCount"].includes(name)
        ? [name, values?.count, ...(values?.total == null ? [] : [values.total])].join(":")
        : key;
    },
    i18n: { language: "en" },
  }),
}));
vi.mock("../../../../../common/dynamicBaseQuery", () => ({
  createDynamicBaseQuery:
    () =>
    async ({ url, params }: { url: string; params?: { index?: number } }) => {
      if (url.includes("/masked/") && url.endsWith("/sse")) {
        requests.maskedFrameCalls.push(url);
        const index = params?.index ?? 0;
        const fixture = requests.maskedFrameFixtures.get(index);
        if (fixture?.ready) await fixture.ready;
        const document = fixture?.unavailable ? { data: null, unavailable: true } : { data: { text: "<redacted>" } };
        return { data: { documents: { [index]: document } } };
      }
      if (url.includes("/sse-headers/")) {
        requests.headers++;
        if (requests.blocked) {
          await requests.blocked;
          return { error: { status: 403 } };
        }
        return { data: { headers: { "x-request-id": protectedHeader } } };
      }
      if (url.includes("/sse-frames/") || url.includes("/sse-index/")) {
        const masked = url.includes("/sse-index/");
        (masked ? requests.maskedPageCalls : requests.pageCalls).push(url);
        requests.inFlightPages++;
        requests.peakPageConcurrency = Math.max(requests.peakPageConcurrency, requests.inFlightPages);
        await new Promise((resolve) => setTimeout(resolve, 1));
        requests.inFlightPages--;
        const page = Number(url.slice(url.lastIndexOf("/") + 1));
        if (page === requests.denyPage) return { error: { status: 403 } };
        const path = url.split("/");
        const ref = path[path.length - 2];
        const times = requests.laneTimes.get(ref) ?? [ref === "d".repeat(32) ? 3205 : page * 10 + 5];
        return {
          data: {
            start_index: page * 256,
            frames: times.map((at_ms) => ({ at_ms, kind: "text", ...(masked ? {} : { offset: page, size: 10 }) })),
          },
        };
      }
      if (url.split("/sse/")[1]?.split("/").length === 3) {
        requests.frameCalls.push(url);
        const fixture = requests.frameFixtures.get(url.split("/").slice(-2).join("/"));
        if (fixture?.ready) await fixture.ready;
        return { data: { data: btoa(fixture?.data ?? requests.frameData) } };
      }
      if (requests.segments) return { data: requests.segments };
      return {
        data: [
          {
            observed_through_rank: 1,
            provider: [],
            outgoing: {
              ref: "0".repeat(32),
              started_ms: 0,
              headers_ms: 5,
              headers_available: true,
              end_ms: 10,
              last_event_ms: null,
              longest_gap: null,
              availability: "empty",
              ending: "completed",
              frame_count: 0,
            },
          },
        ],
      };
    },
}));

import { enhancedControlPlaneApi } from "../../../../../slices/controlPlane/controlPlaneApiEnhancements";
import { ConversationTraceSse, TraceSseFramePayload } from "./ConversationTraceSse";
import sseStyles from "./ConversationTraceSse.module.css";
import styles from "./ConversationTraces.module.css";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

it("keeps the expanded SSE viewer, wrap preference and focus when toggling the wire frame", async () => {
  const store = configureStore({
    reducer: { [enhancedControlPlaneApi.reducerPath]: enhancedControlPlaneApi.reducer },
    middleware: (getDefault) => getDefault().concat(enhancedControlPlaneApi.middleware),
  });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const raw = 'data: {"choices":[{"delta":{"content":"first\\nsecond"}}]}\r\n\r\n';
  const previous = requests.frameData;
  requests.frameData = raw;
  const button = (text: string) =>
    [...document.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent === text);
  try {
    await act(async () => {
      root.render(
        <Provider store={store}>
          <TraceSseFramePayload sessionId="session" exchangeId="exchange" refId="fixture" index={0} shared stored />
        </Provider>,
      );
    });
    await vi.waitFor(() => expect(button("viewRaw")).toBeTruthy());
    const wrap = () => button("rework.admin.conversationTraces.fullscreen.wrapLines");
    act(() => wrap()?.click());
    act(() => {
      host.querySelector<HTMLButtonElement>('[aria-label="rework.admin.conversationTraces.fullscreen.enter"]')?.click();
    });
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    const editor = dialog?.querySelector(".cm-editor");
    expect(dialog).toBeTruthy();

    const format = button("viewRaw");
    act(() => {
      format?.focus();
      format?.click();
    });
    expect(document.querySelector('[role="dialog"]')).toBe(dialog);
    expect(dialog?.querySelector("pre code")?.textContent).toBe(raw);
    expect(editor?.parentElement?.hasAttribute("hidden")).toBe(true);
    expect(wrap()).toBeUndefined();
    expect(button("viewJson")).toBe(format);
    expect(document.activeElement).toBe(format);

    act(() => format?.click());
    expect(document.querySelector('[role="dialog"]')).toBe(dialog);
    expect(dialog?.querySelector(".cm-editor")).toBe(editor);
    expect(editor?.parentElement?.hasAttribute("hidden")).toBe(false);
    expect(wrap()?.getAttribute("aria-pressed")).toBe("true");
    expect(document.activeElement).toBe(format);
  } finally {
    act(() => root.unmount());
    store.dispatch(enhancedControlPlaneApi.util.resetApiState());
    host.remove();
    requests.frameData = previous;
    requests.frameCalls.length = 0;
  }
});

it("shows SSE headers inline and reauthorizes a capture when revisiting it", async () => {
  requests.segments = [5, 8].map((headers_ms, index) => ({
    observed_through_rank: 1,
    provider: [],
    outgoing: {
      ref: String(index).repeat(32),
      started_ms: headers_ms - 1,
      headers_ms,
      headers_available: true,
      end_ms: headers_ms + 1,
      last_event_ms: null,
      longest_gap: null,
      availability: "empty",
      ending: "completed",
      frame_count: 0,
    },
  }));
  const store = configureStore({
    reducer: { [enhancedControlPlaneApi.reducerPath]: enhancedControlPlaneApi.reducer },
    middleware: (getDefault) => getDefault().concat(enhancedControlPlaneApi.middleware),
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  function blockRequest() {
    let finish = () => {};
    requests.blocked = new Promise<void>((resolve) => {
      finish = resolve;
    });
    return finish;
  }
  let finishRevocation = () => {};
  let finishRetry = () => {};
  try {
    await act(async () => {
      root.render(
        <Provider store={store}>
          <ConversationTraceSse
            sessionId="session"
            cutoffRank={1}
            turn={{
              exchange_id: "exchange",
              turn_number: 1,
              started_at: "2026-11-19T12:00:00Z",
              duration_ms: 10,
              outcome: "completed",
              availability: "captured",
              checkpoint_status: "unknown",
              call_ids: [],
              trace_id: null,
              span_id: null,
              access: "shared",
            }}
          />
        </Provider>,
      );
    });
    expect(host.querySelector(`[data-track="outgoing"] .${styles.headerMark}`)).toBeTruthy();
    const section = host.querySelector(`.${sseStyles.headers}`)!;
    const move = (label: string) =>
      act(async () => section.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!.click());
    expect(section.querySelector('[data-trace-navigation="sse-headers"][tabindex]')?.textContent).toBe("streamHeaders");
    expect(section.querySelector("details")).toBeNull();
    expect(section.textContent).toContain("1 / 2");
    await vi.waitFor(() => expect(host.textContent).toContain(protectedHeader));
    expect(requests.headers).toBe(1);
    finishRevocation = blockRequest();
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(requests.headers).toBe(2);
    expect(host.textContent).toContain(protectedHeader);
    await act(async () => {
      const pending = store.dispatch(enhancedControlPlaneApi.util.getRunningQueriesThunk());
      finishRevocation();
      await Promise.all(pending);
    });
    expect(host.textContent).toContain("headersUnavailable");
    expect(host.textContent).not.toContain(protectedHeader);

    finishRetry = blockRequest();
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(requests.headers).toBe(3);
    expect(host.textContent).not.toContain(protectedHeader);
    await move("nextHeaders");
    expect(requests.headers).toBe(4);
    expect(section.textContent).toContain("2 / 2");
    await move("previousHeaders");
    expect(requests.headers).toBe(5);
    expect(section.textContent).toContain("1 / 2");
    expect(host.textContent).not.toContain(protectedHeader);
    await act(async () => {
      const pending = store.dispatch(enhancedControlPlaneApi.util.getRunningQueriesThunk());
      finishRetry();
      await Promise.all(pending);
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(host.textContent).toContain("headersUnavailable");
    expect(host.textContent).not.toContain(protectedHeader);
  } finally {
    finishRevocation();
    finishRetry();
    act(() => root.unmount());
    store.dispatch(enhancedControlPlaneApi.util.resetApiState());
    host.remove();
    requests.headers = 0;
    requests.blocked = undefined;
    requests.segments = undefined;
  }
});

it("loads both tracks and later attempts with stable frame ordinals and enforces consent", async () => {
  const ref = "f".repeat(32);
  const outgoingRef = "e".repeat(32);
  const laterRef = "d".repeat(32);
  const pageCount = 313;
  const lastPage = pageCount - 1;
  const published: TraceSseSegment[] = [
    {
      observed_through_rank: 1,
      outgoing: {
        ref: outgoingRef,
        started_ms: 0,
        end_ms: 3250,
        headers_ms: null,
        last_event_ms: 5,
        longest_gap: null,
        availability: "captured",
        ending: "completed",
        frame_count: 1,
        page_starts_ms: [5],
      },
      provider: [
        {
          ref,
          started_ms: 0,
          end_ms: 3150,
          headers_ms: null,
          last_event_ms: 3125,
          longest_gap: null,
          availability: "partial",
          ending: "truncated",
          frame_count: lastPage * 256 + 1,
          page_starts_ms: Array.from({ length: pageCount }, (_, page) => page * 10 + 5),
        },
        {
          ref: laterRef,
          started_ms: 3200,
          end_ms: 3250,
          headers_ms: null,
          last_event_ms: 3205,
          longest_gap: null,
          availability: "captured",
          ending: "completed",
          frame_count: 1,
          page_starts_ms: [3205],
        },
      ],
    },
  ];
  requests.segments = [];
  const store = configureStore({
    reducer: { [enhancedControlPlaneApi.reducerPath]: enhancedControlPlaneApi.reducer },
    middleware: (getDefault) => getDefault().concat(enhancedControlPlaneApi.middleware),
  });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const settle = () =>
    act(async () => {
      await Promise.all(store.dispatch(enhancedControlPlaneApi.util.getRunningQueriesThunk()));
    });
  const markers = () => [...host.querySelectorAll<HTMLButtonElement>("[data-sse-frame]")];
  const render = (access: "shared" | "masked", capture_status: "saving" | "complete" = "complete") =>
    act(async () => {
      root.render(
        <Provider store={store}>
          <StrictMode>
            <ConversationTraceSse
              key={access}
              sessionId="session"
              cutoffRank={1}
              turn={{
                exchange_id: "exchange",
                turn_number: 1,
                started_at: "2026-11-19T12:00:00Z",
                duration_ms: 3250,
                outcome: "failed",
                availability: "partial",
                capture_status,
                checkpoint_status: "unknown",
                call_ids: [],
                trace_id: null,
                span_id: null,
                access,
              }}
            />
          </StrictMode>
        </Provider>,
      );
    });
  try {
    await render("masked", "saving");
    await settle();
    expect(host.querySelector('[data-track="provider"]')).toBeNull();

    requests.segments = published;
    await render("masked");
    await vi.waitFor(
      async () => {
        await settle();
        expect(markers()).toHaveLength(pageCount + 2);
      },
      { timeout: 4000 },
    );
    expect(requests.pageCalls).toHaveLength(0);
    expect(requests.maskedPageCalls).toHaveLength(pageCount + 2);
    expect(host.querySelector('[data-trace-navigation="sse"]')?.getAttribute("tabindex")).toBe("0");
    expect(host.querySelectorAll('[data-track="provider"] button[aria-label="eventAt"]')).toHaveLength(pageCount + 1);
    expect(host.querySelector("[data-sse-frame]")?.hasAttribute("title")).toBe(false);
    expect(requests.frameCalls).toHaveLength(0);
    expect(requests.maskedFrameCalls).toHaveLength(1);
    expect(host.textContent).toContain("<redacted>");
    expect(host.textContent).toContain("maskedFrameIndex");

    requests.maskedFrameFixtures.set(256, { unavailable: true });
    await act(async () =>
      markers()
        .find((button) => button.dataset.sseFrame === `${ref}-256`)!
        .click(),
    );
    await vi.waitFor(() => expect(host.textContent).toContain("masking.unavailable"));
    let releaseMaskedFrame!: () => void;
    const maskedFrame = new Promise<void>((resolve) => {
      releaseMaskedFrame = resolve;
    });
    requests.maskedFrameFixtures.set(512, { ready: maskedFrame });
    try {
      await act(async () =>
        markers()
          .find((button) => button.dataset.sseFrame === `${ref}-512`)!
          .click(),
      );
      expect(host.textContent).toContain("masking.loading");
      expect(host.textContent).not.toContain("masking.unavailable");
    } finally {
      releaseMaskedFrame();
    }
    await vi.waitFor(() => expect(host.textContent).toContain("<redacted>"));

    await render("shared");
    await vi.waitFor(
      async () => {
        await settle();
        expect(markers()).toHaveLength(pageCount + 2);
      },
      { timeout: 4000 },
    );
    expect(requests.pageCalls).toHaveLength(pageCount + 2);
    expect(requests.peakPageConcurrency).toBeGreaterThan(1);
    expect(requests.peakPageConcurrency).toBeLessThanOrEqual(4);
    expect(requests.pageCalls).toContainEqual(expect.stringMatching(new RegExp(`/${laterRef}/0$`)));
    expect(requests.frameCalls).toEqual([expect.stringMatching(new RegExp(`/${ref}/0$`))]);
    expect(host.querySelectorAll('[data-track="provider"] button')).toHaveLength(pageCount + 1);
    expect(host.querySelectorAll('[data-track="outgoing"] button')).toHaveLength(1);
    const firstEvent = markers()[0];
    await act(async () => {
      window.dispatchEvent(new Event("blur"));
      window.dispatchEvent(new Event("focus"));
    });
    expect(markers()[0]).toBe(firstEvent);
    expect(requests.pageCalls).toHaveLength(pageCount + 2);
    requests.frameCalls.length = 0;
    const lastFailedEvent = markers().find((button) => button.dataset.sseFrame === ref + "-79872")!;
    await act(async () => lastFailedEvent.click());
    expect(requests.frameCalls).toEqual([expect.stringMatching(new RegExp(`/${ref}/79872$`))]);

    const zoomEnd = host.querySelector('[role="slider"][aria-label="zoomEnd"]')!;
    act(() => zoomEnd.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true })));
    expect(zoomEnd.getAttribute("aria-valuenow")).toBe("100");
    expect(requests.pageCalls).toHaveLength(pageCount + 2);
    expect(markers()).toHaveLength(11);
    expect(host.querySelectorAll('[data-track="outgoing"] button')).toHaveLength(1);

    await render("masked");
    expect(host.textContent).toContain("maskedFrameIndex");

    requests.pageCalls.length = 0;
    requests.maskedPageCalls.length = 0;
    requests.denyPage = 4;
    await render("shared");
    await vi.waitFor(async () => {
      await settle();
      expect(host.textContent).toContain("frameIndexUnavailable");
    });
    expect(requests.pageCalls).toHaveLength(8);
    expect(markers()).toHaveLength(0);
  } finally {
    act(() => root.unmount());
    store.dispatch(enhancedControlPlaneApi.util.resetApiState());
    host.remove();
    requests.segments = undefined;
    requests.pageCalls.length = 0;
    requests.frameCalls.length = 0;
    requests.maskedFrameFixtures.clear();
    requests.peakPageConcurrency = 0;
    requests.denyPage = undefined;
  }
}, 15_000);

it("scopes outgoing markers to the selected attempt and navigates events along and between lanes", async () => {
  function lane(ref: string, started_ms: number, end_ms: number, times: number[]): TraceSseLane {
    requests.laneTimes.set(ref, times);
    return {
      ref,
      started_ms,
      end_ms,
      headers_ms: null,
      last_event_ms: times[times.length - 1] ?? null,
      longest_gap: null,
      availability: "captured",
      ending: "completed",
      frame_count: times.length,
      page_starts_ms: times.slice(0, 1),
    };
  }
  const first = { ...lane("first", 0, 10, [2, 5]), relay: { counts_ms: { 1: 19, 4: 1 }, pair_count: 20 } };
  const second = { ...lane("second", 20, 30, [21, 25]), relay: { counts_ms: { 0: 1, 50: 1 }, pair_count: 4 } };
  const outer = { ...lane("outer", 40, 80, [44, 75]), relay: { counts_ms: {}, pair_count: 0 } };
  const inner = lane("inner", 50, 60, [53]);
  requests.segments = [
    { observed_through_rank: 1, provider: [first, second], outgoing: lane("outgoing", 0, 35, [3, 6, 22, 27, 35]) },
    { observed_through_rank: 2, provider: [outer, inner], outgoing: lane("overlap", 40, 85, [45, 54, 76, 85]) },
  ];
  requests.frameFixtures.set("first/0", { data: "data: previous frame\n\n" });
  let releaseNext!: () => void;
  const nextFrame = new Promise<void>((resolve) => {
    releaseNext = resolve;
  });
  requests.frameFixtures.set("first/1", { data: "data: next frame\n\n", ready: nextFrame });
  const store = configureStore({
    reducer: { [enhancedControlPlaneApi.reducerPath]: enhancedControlPlaneApi.reducer },
    middleware: (getDefault) => getDefault().concat(enhancedControlPlaneApi.middleware),
  });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const render = (attemptRef?: string, exchangeId = "exchange", consentVersion = "first-grant") =>
    act(async () => {
      root.render(
        <Provider store={store}>
          <ConversationTraceSse
            sessionId="session"
            cutoffRank={2}
            consentVersion={consentVersion}
            attemptRef={attemptRef}
            turn={{
              exchange_id: exchangeId,
              turn_number: 1,
              started_at: "2026-11-19T12:00:00Z",
              duration_ms: 35,
              outcome: "completed",
              availability: "captured",
              checkpoint_status: "unknown",
              call_ids: [],
              trace_id: null,
              span_id: null,
              access: "shared",
            }}
          />
        </Provider>,
      );
    });
  const dots = (source: string) => host.querySelectorAll<HTMLButtonElement>(`[data-track="${source}"] button`);
  const expectDots = (provider: number, outgoing: number) =>
    vi.waitFor(async () => {
      await act(async () => {
        await Promise.all(store.dispatch(enhancedControlPlaneApi.util.getRunningQueriesThunk()));
      });
      expect(dots("provider")).toHaveLength(provider);
      expect(dots("outgoing")).toHaveLength(outgoing);
    });
  const selectedMarker = () => host.querySelector<HTMLButtonElement>('[data-sse-frame][aria-pressed="true"]');
  const cursor = () => host.querySelector<HTMLElement>("[data-sse-cursor]");
  const metric = () => host.querySelector(`.${sseStyles.metric}`)?.textContent;
  const distribution = () => host.querySelector<HTMLButtonElement>(`.${sseStyles.metricActions} button`);
  const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
  const slots = () => [...(dialog()?.querySelectorAll(`.${sseStyles.distributionBars} li`) ?? [])];
  const bucketLabels = () =>
    [...(dialog()?.querySelectorAll(`.${sseStyles.distributionBarControl}`) ?? [])].map((bar) =>
      bar.getAttribute("aria-label")?.split(" · ").slice(0, 2).join(":"),
    );
  const press = (key: string) =>
    act(() => document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })));
  try {
    await render(first.ref);
    await expectDots(2, 2);
    const grid = host.querySelector(`.${sseStyles.timelineGrid}`);
    const chart = grid?.querySelector(`.${sseStyles.chart}`);
    const labels = [...(chart?.querySelectorAll(`.${sseStyles.trackLabel}`) ?? [])];
    expect(labels.map((label) => label.firstElementChild?.textContent)).toEqual(["provider", "outgoing"]);
    expect(labels.map((label) => label.lastElementChild?.textContent)).toEqual(["frameCount:2", "markerCount:2"]);
    expect(chart?.querySelectorAll(`.${sseStyles.axis} span`)).toHaveLength(5);
    expect(grid?.querySelector(`.${sseStyles.zoom} [role="slider"]`)).toBeTruthy();
    expect(metric()).toBe("relayP95 1 ms · relaySamples:20");
    const pageReads = requests.pageCalls.length;
    const frameReads = requests.frameCalls.length;
    await act(async () => {
      distribution()?.focus();
      distribution()?.click();
    });
    expect(dialog()?.textContent).toContain("relayDistributionTitle");
    expect([...dialog()!.querySelectorAll("dd")].map((item) => item.textContent)).toEqual([
      "1 ms",
      "1 ms",
      "1 ms",
      "4 ms",
    ]);
    expect(slots()).toHaveLength(4);
    expect(slots().map((slot) => Boolean(slot.querySelector("button")))).toEqual([true, false, false, true]);
    expect(bucketLabels()).toEqual(["1 ms:relaySamples:19", "4 ms:relaySamples:1"]);
    expect(requests.pageCalls).toHaveLength(pageReads);
    expect(requests.frameCalls).toHaveLength(frameReads);
    await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true })));
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(distribution());
    expect(selectedMarker()?.dataset.sseFrame).toBe("first-0");
    expect(cursor()?.textContent).toBe("2 ms");
    expect(cursor()?.style.left).toBe(selectedMarker()?.style.left);
    await vi.waitFor(() => expect(host.querySelector("pre code")?.textContent).toContain("previous frame"));
    act(() => dots("provider")[0].click());
    press("ArrowRight");
    expect(selectedMarker()?.dataset.sseFrame).toBe("first-1");
    expect(host.querySelector("[inert] pre code")?.textContent).toContain("previous frame");
    await act(async () => releaseNext());
    await vi.waitFor(() => expect(host.querySelector("pre code")?.textContent).toContain("next frame"));
    expect(host.querySelector("[inert] pre code")).toBeNull();
    press("ArrowLeft");
    act(() => dots("outgoing")[0].click());
    expect(selectedMarker()?.dataset.sseFrame).toBe("outgoing-0");
    expect(document.activeElement).toBe(host.querySelector('[data-trace-navigation="sse"]'));
    press("ArrowRight");
    expect(selectedMarker()?.dataset.sseFrame).toBe("outgoing-1");
    expect(cursor()?.style.left).toBe(selectedMarker()?.style.left);
    press("ArrowUp");
    expect(selectedMarker()?.dataset.sseFrame).toBe("first-1");
    press("ArrowLeft");
    expect(selectedMarker()?.dataset.sseFrame).toBe("first-0");
    press("ArrowDown");
    expect(selectedMarker()?.dataset.sseFrame).toBe("outgoing-0");
    act(() => dots("provider")[0].click());
    await vi.waitFor(() => expect(host.querySelector("pre code")?.textContent).toContain("previous frame"));
    let releaseRenewedFrame!: () => void;
    const renewedFrame = new Promise<void>((resolve) => {
      releaseRenewedFrame = resolve;
    });
    requests.frameFixtures.set("first/0", { data: "data: renewed frame\n\n", ready: renewedFrame });
    try {
      await render(first.ref, "exchange", "renewed-grant");
      await vi.waitFor(() => expect(selectedMarker()?.dataset.sseFrame).toBe("first-0"));
      expect(host.querySelector("pre code")).toBeNull();
      expect(host.textContent).toContain("loadingFrame");
    } finally {
      releaseRenewedFrame();
    }
    await vi.waitFor(() => expect(host.querySelector("pre code")?.textContent).toContain("renewed frame"));
    await render(second.ref);
    await expectDots(2, 2);
    expect(metric()).toBe("relayP95 50 ms · relaySampled:2:4");
    const zoomStart = host.querySelector('[role="slider"][aria-label="zoomStart"]');
    const zoomEnd = host.querySelector('[role="slider"][aria-label="zoomEnd"]');
    expect(zoomStart?.getAttribute("aria-valuemin")).toBe("20");
    expect(zoomStart?.getAttribute("aria-valuenow")).toBe("20");
    expect(zoomEnd?.getAttribute("aria-valuenow")).toBe("30");
    expect(selectedMarker()?.dataset.sseFrame).toBe("second-0");
    await act(async () => distribution()?.click());
    expect(dialog()?.querySelectorAll("dd")[1]?.textContent).toBe("25 ms");
    await render(inner.ref);
    await expectDots(1, 0);
    expect(dialog()).toBeNull();
    expect(metric()).toBe("relayP95 relayUnavailable");
    expect(distribution()).toBeNull();
    await render(outer.ref);
    await expectDots(2, 1);
    expect(metric()).toBe("relayP95 relayUnavailable");
    await render();
    await expectDots(7, 9);
    expect(host.querySelector('[data-track="outgoing"]')?.textContent).toContain("markerCount:9");
    expect(metric()).toBe("relayP95 4 ms · relaySampled:22:24");
    await act(async () => distribution()?.click());
    expect(dialog()?.textContent).toContain("relaySampled:22:24");
    expect(slots()).toHaveLength(17);
    expect(bucketLabels()).toEqual(["0-2 ms:relaySamples:20", "3-5 ms:relaySamples:1", "48-50 ms:relaySamples:1"]);
    await act(async () =>
      [...(dialog()?.querySelectorAll("button") ?? [])].find((item) => item.textContent === "common.close")?.click(),
    );
    expect(dialog()).toBeNull();

    const dense = {
      ...lane("dense", 0, 10, []),
      relay: {
        counts_ms: { ...Object.fromEntries(Array.from({ length: 25 }, (_, index) => [index + 1, 4])), 2500: 1 },
        pair_count: 101,
      },
    };
    requests.segments = [{ observed_through_rank: 1, provider: [dense], outgoing: null }];
    await render(dense.ref, "dense-exchange");
    await vi.waitFor(() => expect(metric()).toBe("relayP95 24 ms · relaySamples:101"));
    await act(async () => distribution()?.click());
    expect(slots()).toHaveLength(20);
    expect(bucketLabels()).toEqual(["1-125 ms:relaySamples:100", "2,376-2,500 ms:relaySamples:1"]);
  } finally {
    releaseNext();
    act(() => root.unmount());
    store.dispatch(enhancedControlPlaneApi.util.resetApiState());
    host.remove();
    requests.segments = undefined;
    requests.laneTimes.clear();
    requests.frameFixtures.clear();
    requests.pageCalls.length = 0;
    requests.frameCalls.length = 0;
  }
});
