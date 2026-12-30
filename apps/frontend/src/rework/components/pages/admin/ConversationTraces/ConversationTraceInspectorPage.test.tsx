// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
// @vitest-environment happy-dom

import { configureStore } from "@reduxjs/toolkit";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { Provider } from "react-redux";
import { createMemoryRouter, MemoryRouter, Route, RouterProvider, Routes } from "react-router-dom";
import { formatLocalTime } from "@rework/utils/formatDateTime";
import { beforeEach, expect, it, vi } from "vitest";

import { enhancedControlPlaneApi } from "../../../../../slices/controlPlane/controlPlaneApiEnhancements";
import ConversationTraceInspectorPage from "./ConversationTraceInspectorPage";
import ConversationTraceListPage from "./ConversationTraceListPage";
import { ConversationTraceSettingsPage } from "./ConversationTraceSettings";
import { TRACE_LIST_PATH } from "./traceControls";

const traceId = "1".repeat(32);
const spanId = (id: number) => id.toString(16).padStart(16, "0");
const ref = (id: number) => id.toString(16).padStart(32, "0");
const leftTask = ref(10);
const rightTask = ref(11);
const leftWrite = ref(12);
const rightWrite = ref(13);
const rightAttempt = ref(14);
const earlierAttempt = ref(16);
const catalogPath = "/control-plane/v1/organizations/organization/conversation-traces";
const catalogRequest = vi.fn();
const saveCapture = vi.fn();
const showSuccess = vi.fn();
vi.mock("@shared/molecules/Toast/ToastProvider", () => ({ useToast: () => ({ showSuccess }) }));
let observer = true;
let capture = {
  enabled: false,
  retention_days: 30,
  storage_cap_bytes: 1000000000,
  sampling_percent: 100,
  used_bytes: 0,
  reserved_bytes: 0,
};
let crossPageCount = 2;
let crossPageSelectionCount = 2;
let crossPageFirstId = "session";
let holdCrossPageSelection: Promise<void> | undefined;
beforeEach(() => {
  localStorage.clear();
  observer = true;
  saveCapture.mockClear();
  showSuccess.mockClear();
  catalogRequest.mockClear();
  capture = { ...capture, enabled: false, retention_days: 30 };
  crossPageCount = 2;
  crossPageSelectionCount = 2;
  crossPageFirstId = "session";
  holdCrossPageSelection = undefined;
});
const focusFixture = {
  pending: undefined as Promise<void> | undefined,
  shared: true,
  text: "first saved message",
  timestamp: "2025-11-19T13:14:15.265Z",
  secondTimestamp: undefined as string | undefined,
  nextRank: null as number | null,
};

function span(id: number, parent: number, name: string, attribute: string, value: string) {
  return {
    traceId,
    spanId: spanId(id),
    parentSpanId: parent ? spanId(parent) : undefined,
    name,
    startTimeUnixNano: String(id * 1000),
    endTimeUnixNano: "10000",
    attributes: [{ key: attribute, value: { stringValue: value } }],
  };
}

const tools = [
  { ref: leftTask, call_id: "task-left", tool_name: "task" },
  { ref: rightTask, call_id: "task-right", tool_name: "task" },
  { ref: rightWrite, call_id: "write-right", tool_name: "write_file" },
  { ref: leftWrite, call_id: "write-left", tool_name: "write_file" },
].map((tool) => ({
  ...tool,
  source: "native",
  outcome: "success",
  attempt: 1,
  duration_ms: 10,
  observed_through_rank: 1,
  completeness: "complete",
}));

vi.mock("@core/hooks/useConversationTraceAccess", () => ({
  useConversationTraceAccess: () => ({
    organizationId: "organization",
    canRead: observer,
    canManage: true,
    isLoading: false,
  }),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: { status?: number }) => (values?.status ? `${key}:${values.status}` : key),
    i18n: { language: "en" },
  }),
}));
vi.mock("../../../../../hooks/useFrontendProperties", () => ({
  useFrontendProperties: () => ({ agentsNicknameSingular: "Agent", agentsNicknamePlural: "Agents" }),
}));
vi.mock("../../../../../common/dynamicBaseQuery", () => ({
  createDynamicBaseQuery:
    () =>
    async ({
      url,
      params,
      method,
      body,
    }: {
      url: string;
      params?: Record<string, unknown>;
      method?: string;
      body?: Partial<typeof capture>;
    }) => {
      const interrupted = url.includes("/interrupted");
      if (url === catalogPath) {
        catalogRequest(params);
        if (params?.selection_only) {
          const selectionCount = crossPageSelectionCount;
          if (holdCrossPageSelection) await holdCrossPageSelection;
          return {
            data: {
              conversations: [],
              next_cursor: null,
              total: selectionCount,
              selection: [
                { session_id: "session", access: "shared" },
                { session_id: "second", access: "masked" },
              ].slice(0, selectionCount),
            },
          };
        }
        const row = {
          session_id: params?.query === "cross-page" ? (params.cursor ? "second" : crossPageFirstId) : "session",
          title: params?.cursor ? "Second page conversation" : "First page conversation",
          user_display_name: "Support user",
          team_name: "Team",
          agent_display_name: "Deep",
          outcome: "failed",
          failure_category: "content_policy_blocked",
          content_policy_http_statuses: params?.cursor ? undefined : [400, 422, null],
          availability: "captured",
          access: "shared",
          has_active_consent: !params?.cursor,
          latest_started_at: new Date(2026, 10, 19, 21, 8, 30).toISOString(),
          last_error_at: new Date(2026, 10, 18, 19, 7, 42).toISOString(),
        };
        if (params?.query === "recovered") {
          return {
            data: {
              conversations: [
                {
                  ...row,
                  session_id: "recovered",
                  outcome: "completed",
                  availability: "partial",
                  failure_category: null,
                  content_policy_http_statuses: undefined,
                  last_error_at: null,
                  has_diagnostics: true,
                },
              ],
              next_cursor: null,
              total: 1,
              offset: 0,
            },
          };
        }
        return {
          data: {
            conversations:
              params?.query === "stream results"
                ? ["stop_requested", "disconnected"].map((chat_stream_end) => ({
                    ...row,
                    outcome: "unknown",
                    session_id: chat_stream_end,
                    failure_category: null,
                    content_policy_http_statuses: undefined,
                    chat_stream_end,
                  }))
                : [row],
            next_cursor: params?.cursor ? null : "session|first",
            total: params?.query === "cross-page" ? crossPageCount : 2,
            offset: params?.cursor ? 1 : 0,
          },
        };
      }
      if (url === catalogPath + "/settings") {
        if (method === "PUT") {
          if (saveCapture(body) === false) return { error: { status: 500 } };
          capture = { ...capture, ...body };
        }
        return { data: capture };
      }
      if (url === catalogPath + "/teams") return { data: [] };
      if (url === catalogPath + "/recovered/failures") {
        return { data: [{ exchange_id: "first", turn_number: 1, outcome: "http_429", http_status: 429 }] };
      }
      if (url === catalogPath + "/session/failures") {
        return {
          data: [
            { exchange_id: "first", turn_number: 1, outcome: "content_policy_blocked", http_status: 422 },
            { exchange_id: "first", turn_number: 1, outcome: "http_429", http_status: 429 },
            { exchange_id: "second", turn_number: 2, outcome: "content_policy_blocked", http_status: 400 },
          ],
        };
      }
      const focusTrace = url.startsWith(catalogPath + "/focus-refresh");
      if (focusTrace && url.endsWith("/history/exchange")) {
        await focusFixture.pending;
        return focusFixture.shared
          ? {
              data: {
                available: true,
                messages: [
                  {
                    rank: 1,
                    role: "user",
                    timestamp: focusFixture.timestamp,
                    parts: [{ type: "text", text: focusFixture.text }],
                  },
                  {
                    rank: 2,
                    role: "assistant",
                    timestamp: focusFixture.secondTimestamp,
                    parts: [{ type: "text", text: "second saved message" }],
                  },
                ],
                next_rank: focusFixture.nextRank,
              },
            }
          : { error: { status: 403 } };
      }
      if (url.includes("/spans/")) {
        if (interrupted) return { data: [] };
        return {
          data: [
            span(1, 0, "agent.stream", "fred.capture.ref", "capture"),
            span(2, 1, "task", "fred.evidence.ref", leftTask),
            span(3, 1, "task", "fred.evidence.ref", rightTask),
            span(4, 3, "model", "fred.call.id", "model-right"),
            span(5, 3, "write_file", "fred.evidence.ref", rightWrite),
            span(6, 2, "write_file", "fred.evidence.ref", leftWrite),
          ],
        };
      }
      if (url.includes("/http/")) {
        const attempt = {
          ref: rightAttempt,
          call_id: "model-right",
          attempt: 1,
          model: "test-model",
          status: 200,
          duration_ms: 10,
          request_bytes: 20,
          response_bytes: 20,
          completeness: "complete",
        };
        if (!interrupted) return { data: [attempt] };
        return {
          data: [
            { ...attempt, ref: earlierAttempt, call_id: "model-left" },
            ...Array.from({ length: 120 }, (_, index) => ({
              ...attempt,
              ref: ref(index + 100),
              call_id: "earlier-model-" + index,
            })),
            { ...attempt, failure_stage: "response_body" },
          ],
        };
      }
      if (url.includes("/sse/")) return { data: [] };
      if (url.includes("/model/")) {
        return {
          data: [
            {
              ref: ref(15),
              call_id: "model-right",
              model: "test-model",
              observed_through_rank: 1,
              completeness: "complete",
            },
          ],
        };
      }
      if (url.includes("/tool/")) return { data: tools };
      if (focusTrace) await focusFixture.pending;
      const turn = {
        exchange_id: "exchange",
        turn_number: 1,
        started_at: "2025-11-19T12:00:00Z",
        outcome: url.includes("/stop_requested") ? "unknown" : interrupted ? "failed" : "completed",
        chat_stream_end: url.includes("/stop_requested") ? "stop_requested" : null,
        failure_category: interrupted ? "stream_interrupted" : null,
        availability: interrupted ? "partial" : "captured",
        access: focusTrace && focusFixture.shared ? "shared" : "masked",
        trace_id: traceId,
        span_id: spanId(1),
        checkpoint_status: "unknown",
        call_ids: ["model-right", "write-right", "other-call"],
      };
      return {
        data: {
          session_id: focusTrace ? "focus-refresh" : "session",
          team_id: "team",
          agent_display_name: "Deep",

          next_cursor: null,
          turns: url.endsWith("/multi-day")
            ? [
                { ...turn, started_at: new Date(2025, 10, 19, 12).toISOString() },
                {
                  ...turn,
                  exchange_id: "same-day",
                  turn_number: 2,
                  started_at: new Date(2025, 10, 19, 23).toISOString(),
                  outcome: "failed",
                },
                {
                  ...turn,
                  exchange_id: "next-day",
                  turn_number: 3,
                  started_at: new Date(2026, 10, 23, 12).toISOString(),
                },
              ]
            : [turn],
        },
      };
    },
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

function createStore() {
  return configureStore({
    reducer: { [enhancedControlPlaneApi.reducerPath]: enhancedControlPlaneApi.reducer },
    middleware: (getDefault) => getDefault().concat(enhancedControlPlaneApi.middleware),
  });
}

it.each([true, false])("saves capture and limits together, with observer access %s", async (canRead) => {
  observer = canRead;
  const store = createStore();
  const router = createMemoryRouter([
    { path: "/", element: <ConversationTraceSettingsPage /> },
    { path: "/admin", element: <div /> },
  ]);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <Provider store={store}>
          <RouterProvider router={router} />
        </Provider>,
      ),
    );
    if (canRead) {
      expect(catalogRequest).toHaveBeenCalledWith(expect.objectContaining({ technical_failures_only: true, limit: 3 }));
      expect(document.querySelector(`a[href="${TRACE_LIST_PATH}/session"]`)).toBeTruthy();
    } else {
      expect(catalogRequest).not.toHaveBeenCalled();
      expect(document.body.textContent).toContain("observerRequired");
    }
    const saveButton = () =>
      [...document.querySelectorAll("button")].find((item) => item.textContent?.includes("saveSettings"));
    expect(saveButton()).toBeUndefined();
    const toggle = document.querySelector<HTMLInputElement>('[role="switch"]')!;
    await act(async () => toggle.click());
    expect(saveButton()?.disabled).toBe(false);
    await act(async () => toggle.click());
    expect(saveButton()).toBeUndefined();
    await act(async () => toggle.click());
    const save = saveButton()!;
    const retention = document.querySelectorAll<HTMLInputElement>('input[type="number"]')[1];
    const change = (value: string) =>
      act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(retention, value);
        retention.dispatchEvent(new Event("input", { bubbles: true }));
      });
    await change("0");
    expect(save.disabled).toBe(true);
    await change("14");
    expect(saveCapture).not.toHaveBeenCalled();
    saveCapture.mockReturnValueOnce(false);
    await act(async () => save.click());
    expect(saveCapture).toHaveBeenCalledExactlyOnceWith({ enabled: true, retention_days: 14 });
    expect(document.body.textContent).toContain("settingsSaveError");
    expect(showSuccess).not.toHaveBeenCalled();
    expect(retention.value).toBe("14");
    expect(save.disabled).toBe(false);
    await act(async () => save.click());
    expect(saveCapture).toHaveBeenLastCalledWith({ enabled: true, retention_days: 14 });
    expect(showSuccess).toHaveBeenCalledExactlyOnceWith({ summary: "settingsSaved", detail: "captureOn" });
    expect(router.state.location.pathname).toBe("/admin");
    expect(document.querySelector('[role="switch"]')).toBeNull();
    if (!canRead) expect(catalogRequest).not.toHaveBeenCalled();
    if (canRead) expect(catalogRequest).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    router.dispose();
  }
});

it("closes standalone capture settings without reopening on Back and closes inline settings in place", async () => {
  const store = createStore();
  const router = createMemoryRouter(
    [
      { path: "/admin", element: <div /> },
      { path: TRACE_LIST_PATH, element: <ConversationTraceListPage /> },
      { path: TRACE_LIST_PATH + "/settings", element: <ConversationTraceSettingsPage /> },
    ],
    { initialEntries: [TRACE_LIST_PATH + "?q=stream", TRACE_LIST_PATH + "/settings"] },
  );
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const button = (label: string) =>
    [...document.querySelectorAll("button")].find((item) => item.textContent?.includes(label));
  try {
    await act(async () =>
      root.render(
        <Provider store={store}>
          <RouterProvider router={router} />
        </Provider>,
      ),
    );
    await act(async () => button("closeSettings")!.click());
    expect(router.state.location.pathname).toBe("/admin");
    await act(async () => router.navigate(-1));
    expect(router.state.location.pathname).toBe(TRACE_LIST_PATH);

    await act(async () => button("settings")!.click());
    expect(button("closeSettings")).toBeDefined();
    await act(async () => button("closeSettings")!.click());
    expect(button("closeSettings")).toBeUndefined();
    expect(router.state.location).toMatchObject({ pathname: TRACE_LIST_PATH, search: "?q=stream" });
  } finally {
    act(() => root.unmount());
    router.dispose();
    store.dispatch(enhancedControlPlaneApi.util.resetApiState());
    host.remove();
  }
});

it("shows deliberate Stop and unexpected disconnection as distinct trace results", async () => {
  const store = createStore();
  const router = createMemoryRouter(
    [
      { path: TRACE_LIST_PATH, element: <ConversationTraceListPage /> },
      { path: TRACE_LIST_PATH + "/:sessionId", element: <ConversationTraceInspectorPage /> },
    ],
    { initialEntries: [TRACE_LIST_PATH + "?q=stream+results&status=all&consent=all"] },
  );
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const settle = () =>
    act(async () => {
      await Promise.all(store.dispatch(enhancedControlPlaneApi.util.getRunningQueriesThunk()));
    });

  try {
    await act(async () =>
      root.render(
        <Provider store={store}>
          <RouterProvider router={router} />
        </Provider>,
      ),
    );
    await settle();
    const rowBadge = (sessionId: string) =>
      host
        .querySelector(`a[href="${TRACE_LIST_PATH}/${sessionId}"]`)
        ?.closest('[class*="datatable-row"]')
        ?.querySelector("[data-outcome]");
    expect(rowBadge("stop_requested")?.textContent).toBe("outcome.stop_requested");
    expect(rowBadge("disconnected")?.textContent).toBe("outcome.stream_interrupted");

    await act(async () =>
      router.navigate(TRACE_LIST_PATH + "?q=outcome.stop_requested&outcome=stop_requested&consent=all"),
    );
    await settle();
    expect(catalogRequest).toHaveBeenLastCalledWith(
      expect.objectContaining({ outcomes: ["stop_requested"], query_outcomes: ["stop_requested"] }),
    );

    await act(async () => router.navigate(TRACE_LIST_PATH + "/stop_requested"));
    await settle();
    expect(host.querySelector('[data-outcome="stop_requested"]')?.textContent).toBe("outcome.stop_requested");
  } finally {
    act(() => root.unmount());
    router.dispose();
    store.dispatch(enhancedControlPlaneApi.util.resetApiState());
    host.remove();
  }
});

it("keeps a recovered incident in the popup for a completed turn with no last-error date", async () => {
  const store = createStore();
  const router = createMemoryRouter([{ path: TRACE_LIST_PATH, element: <ConversationTraceListPage /> }], {
    initialEntries: [TRACE_LIST_PATH + "?q=recovered"],
  });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const bounds = vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockReturnValue(DOMRect.fromRect({ y: 120, width: 100, height: 40 }));
  try {
    await act(async () =>
      root.render(
        <Provider store={store}>
          <RouterProvider router={router} />
        </Provider>,
      ),
    );
    await act(async () => {
      await Promise.all(store.dispatch(enhancedControlPlaneApi.util.getRunningQueriesThunk()));
    });
    expect(host.querySelectorAll("time")).toHaveLength(1);
    expect(host.textContent).toContain("noRecordedError");
    const badge = [...host.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="dialog"]')].find(
      (button) => button.textContent === "failures.title",
    );
    expect(badge).toBeTruthy();
    expect(badge?.parentElement?.textContent).toContain("outcome.completed");
    await act(async () => badge!.click());
    await act(async () => {
      await Promise.all(store.dispatch(enhancedControlPlaneApi.util.getRunningQueriesThunk()));
    });
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("HTTP 429");
  } finally {
    act(() => root.unmount());
    bounds.mockRestore();
    router.dispose();
    store.dispatch(enhancedControlPlaneApi.util.resetApiState());
    host.remove();
  }
});

it("refreshes a current calendar preset after five minutes and lets operators turn refresh off", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 10, 24, 12));
  catalogRequest.mockClear();
  const store = createStore();
  const router = createMemoryRouter([{ path: TRACE_LIST_PATH, element: <ConversationTraceListPage /> }], {
    initialEntries: [`${TRACE_LIST_PATH}?period=today`],
  });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <Provider store={store}>
          <RouterProvider router={router} />
        </Provider>,
      ),
    );
    expect(catalogRequest).toHaveBeenCalledTimes(1);
    const first = catalogRequest.mock.calls[0][0];
    const selector = host.querySelector<HTMLButtonElement>('button[aria-label="autoRefresh"]');
    expect(selector?.textContent).toContain("5 min");
    const interval = selector?.closest('[title="autoRefresh"]');
    expect(interval?.nextElementSibling?.getAttribute("aria-label")).toBe("refresh");
    const exportActions = interval?.parentElement?.previousElementSibling;
    expect(exportActions?.textContent).toContain("exportSelected");
    const exportAll = [...host.querySelectorAll("button")].find((button) => button.textContent?.includes("exportAll"));
    expect(exportAll).toBeUndefined();
    await act(async () => vi.advanceTimersByTimeAsync(300_000));
    expect(catalogRequest).toHaveBeenCalledTimes(2);
    expect(catalogRequest).toHaveBeenLastCalledWith(first);
    await act(async () => selector?.click());
    const off = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
      (option) => option.textContent === "refreshOff",
    );
    expect(off).toBeDefined();
    await act(async () => off?.click());
    expect(new URLSearchParams(router.state.location.search).get("refresh")).toBe("0");
    await act(async () => vi.advanceTimersByTimeAsync(300_000));
    expect(catalogRequest).toHaveBeenCalledTimes(2);
  } finally {
    act(() => root.unmount());
    store.dispatch(enhancedControlPlaneApi.util.resetApiState());
    host.remove();
    vi.useRealTimers();
  }
});

it("keeps an open transcript mounted during focus refresh and hides it when consent is revoked", async () => {
  const store = createStore();
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const section = () => host.querySelector('section[aria-label="savedHistory"]');
  let finishRefresh = () => {};
  const settle = () =>
    act(async () => {
      await Promise.all(store.dispatch(enhancedControlPlaneApi.util.getRunningQueriesThunk()));
    });
  try {
    await act(async () => {
      root.render(
        <Provider store={store}>
          <MemoryRouter initialEntries={[`${TRACE_LIST_PATH}/focus-refresh?turn=exchange&view=history`]}>
            <Routes>
              <Route path={`${TRACE_LIST_PATH}/:sessionId`} element={<ConversationTraceInspectorPage />} />
            </Routes>
          </MemoryRouter>
        </Provider>,
      );
    });
    await settle();
    const history = section();
    expect(history).toBeTruthy();
    const savedTime = history?.querySelector("li:first-child summary time");
    expect(savedTime?.getAttribute("datetime")).toBe(focusFixture.timestamp);
    const clock = formatLocalTime(new Date(focusFixture.timestamp), true);
    expect(savedTime?.textContent).toBe(`${clock}.265`);
    expect(history?.querySelector("li:nth-child(2) summary time")).toBeNull();
    const header = host.querySelector('article[aria-label="turnSummary"] > header');
    expect(header?.textContent).toContain("outcome.completed");
    expect(header?.querySelector("[data-tone]")).toBeNull();
    // Flush the lazy highlighter and React's Suspense update before capturing the stable block.
    await act(async () => vi.dynamicImportSettled());
    expect(history?.querySelector("pre")?.className).not.toMatch(/plainSource/);
    const code = history?.querySelector("pre");
    expect(code?.textContent).toBe(focusFixture.text);
    focusFixture.pending = new Promise<void>((resolve) => {
      finishRefresh = resolve;
    });
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(section()).toBe(history);
    expect(section()?.querySelector("pre")).toBe(code);
    expect(code?.textContent).toBe("first saved message");

    focusFixture.text = "updated saved message";
    focusFixture.secondTimestamp = "2025-11-19T13:14:15.673Z";
    finishRefresh();
    await settle();
    expect(section()).toBe(history);
    expect(section()?.querySelector("pre")).toBe(code);
    expect(code?.textContent).toBe(focusFixture.text);
    expect([...history!.querySelectorAll("summary time")].map((time) => time.textContent)).toEqual([
      `${clock}.265`,
      `${clock}.673`,
    ]);

    focusFixture.secondTimestamp = "2025-11-19T13:14:15.265123Z";
    await act(async () => window.dispatchEvent(new Event("focus")));
    await settle();
    expect(history?.querySelector("p time")?.getAttribute("datetime")).toBe(focusFixture.timestamp);
    expect(history?.querySelectorAll("summary time")).toHaveLength(0);

    focusFixture.nextRank = 2;
    await act(async () => window.dispatchEvent(new Event("focus")));
    await settle();
    expect(history?.querySelectorAll("summary time")).toHaveLength(2);

    focusFixture.shared = false;
    await act(async () => window.dispatchEvent(new Event("focus")));
    await settle();
    expect(section()?.textContent).toContain("historyMasked");
    expect(host.contains(code ?? null)).toBe(false);
  } finally {
    finishRefresh();
    focusFixture.pending = undefined;
    focusFixture.secondTimestamp = undefined;
    focusFixture.nextRank = null;
    act(() => root.unmount());
    store.dispatch(enhancedControlPlaneApi.util.resetApiState());
    host.remove();
  }
});

it("nests interleaved Deep calls under the task span that ran them and preserves HTTP deep links", async () => {
  const store = createStore();
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const link = (call: string) => host.querySelector<HTMLAnchorElement>(`nav a[href*="call=${call}"]`);

  try {
    await act(async () => {
      root.render(
        <Provider store={store}>
          <MemoryRouter
            initialEntries={[`/admin/conversation-traces/session?turn=exchange&call=${rightAttempt}&view=http`]}
          >
            <Routes>
              <Route path="/admin/conversation-traces/:sessionId" element={<ConversationTraceInspectorPage />} />
            </Routes>
          </MemoryRouter>
        </Provider>,
      );
    });
    await act(async () => {
      await Promise.all(store.dispatch(enhancedControlPlaneApi.util.getRunningQueriesThunk()));
    });
    await act(async () => {
      await Promise.all(store.dispatch(enhancedControlPlaneApi.util.getRunningQueriesThunk()));
    });

    const leftBranch = link(leftTask)?.closest("li");
    const rightBranch = link(rightTask)?.closest("li");
    expect(leftBranch?.contains(link(leftWrite))).toBe(true);
    expect(rightBranch?.contains(link(rightWrite))).toBe(true);
    expect(leftBranch?.contains(link(rightWrite))).toBe(false);
    expect(rightBranch?.contains(link(leftWrite))).toBe(false);
    expect(rightBranch?.contains(link(rightAttempt))).toBe(true);
    expect(link(rightAttempt)?.getAttribute("aria-current")).toBe("true");
    const turnLink = host.querySelector<HTMLAnchorElement>('nav a[href*="view=turn-sse"]');
    expect(turnLink?.textContent).toContain("turnNumber");
    expect(turnLink?.querySelector("time")).toBeTruthy();
    const toggle = host.querySelector<HTMLButtonElement>('nav button[aria-expanded="true"]');
    expect(toggle).toBeTruthy();
    await act(async () => toggle!.click());
    expect(turnLink?.getAttribute("aria-current")).toBe("true");

    await act(async () => turnLink!.click());
    const information = [...host.querySelectorAll("button")].find((button) => button.textContent === "information");
    expect(information).toBeDefined();
    await act(async () => information!.click());
    const summary = [...host.querySelectorAll("details > summary")].find((item) => item.textContent === "callIds");
    expect(summary).toBeDefined();
    const identifiers = summary?.parentElement;
    expect(identifiers?.hasAttribute("open")).toBe(false);
    expect(identifiers?.querySelector('code[title="model-right"]')?.closest("li")?.textContent).toContain("test-model");
    expect(identifiers?.querySelector('code[title="write-right"]')?.closest("li")?.textContent).toContain("write_file");
    expect(identifiers?.querySelector('code[title="other-call"]')?.closest("li")?.textContent).toContain(
      "unidentifiedCall",
    );
    expect(identifiers?.querySelectorAll("li")).toHaveLength(3);
  } finally {
    act(() => root.unmount());
    store.dispatch(enhancedControlPlaneApi.util.resetApiState());
    host.remove();
  }
});

it("expands every turn by default and groups turns by local date", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 10, 24, 12));
  const store = createStore();
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <Provider store={store}>
          <MemoryRouter initialEntries={[TRACE_LIST_PATH + "/multi-day"]}>
            <Routes>
              <Route path={TRACE_LIST_PATH + "/:sessionId"} element={<ConversationTraceInspectorPage />} />
            </Routes>
          </MemoryRouter>
        </Provider>,
      ),
    );
    const tree = host.querySelector('nav[aria-label="callTree"]');
    const entries = [...(tree?.children ?? [])].filter((entry) => ["H3", "SECTION"].includes(entry.tagName));
    expect(entries.map((entry) => entry.tagName)).toEqual(["H3", "SECTION", "SECTION", "H3", "SECTION"]);
    expect(entries[0]?.lastElementChild?.textContent).toBe("Wednesday 19 November 2025");
    expect(entries[3]?.lastElementChild?.textContent).toBe("Monday 23 November");
    const times = [...(tree?.querySelectorAll("time") ?? [])];
    expect(times.map((time) => time.textContent)).toEqual(["12:00:00", "23:00:00", "12:00:00"]);
    const toggles = [...(tree?.querySelectorAll<HTMLButtonElement>("button[aria-expanded]") ?? [])];
    expect(toggles.map((toggle) => toggle.getAttribute("aria-expanded"))).toEqual(["true", "true", "true"]);
    await act(async () => toggles[2].click());
    expect(toggles[2].getAttribute("aria-expanded")).toBe("false");
    await act(async () => toggles[1].click());
    expect(toggles[1].getAttribute("aria-expanded")).toBe("false");
    const history = entries[2]?.querySelector<HTMLAnchorElement>('a[href*="view=turn-sse"]');
    expect(history).toBeTruthy();
    await act(async () => history?.click());
    expect(toggles.map((toggle) => toggle.getAttribute("aria-expanded"))).toEqual(["true", "false", "false"]);
    expect(history?.getAttribute("aria-current")).toBe("true");
    await act(async () => host.querySelector<HTMLButtonElement>('[data-trace-mode="details"]')?.click());
    const tabs = host.querySelector('[aria-label="turnEvidenceTabs"]');
    const information = tabs?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]');
    const timeline = [...(tabs?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find(
      (button) => button.textContent === "sse.turnTimeline",
    );
    expect(information?.textContent).toBe("sse.turnTimeline");
    expect(timeline?.textContent).toBe("sse.turnTimeline");
    await act(async () => timeline?.click());
    expect(timeline?.getAttribute("aria-pressed")).toBe("true");
    expect(history?.getAttribute("aria-current")).toBe("true");
    await act(async () => toggles[1].click());
    expect(toggles[1].getAttribute("aria-expanded")).toBe("true");
    expect(timeline?.getAttribute("aria-pressed")).toBe("true");
  } finally {
    act(() => root.unmount());
    store.dispatch(enhancedControlPlaneApi.util.resetApiState());
    host.remove();
    vi.useRealTimers();
  }
});

it("keeps the interrupted HTTP 200 attempt accessible in the regular list from the turn summary", async () => {
  const store = createStore();
  const pathname = TRACE_LIST_PATH + "/interrupted";
  const router = createMemoryRouter(
    [{ path: TRACE_LIST_PATH + "/:sessionId", element: <ConversationTraceInspectorPage /> }],
    { initialEntries: [pathname] },
  );
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const settle = () =>
    act(async () => {
      await Promise.all(store.dispatch(enhancedControlPlaneApi.util.getRunningQueriesThunk()));
    });

  try {
    await act(async () =>
      root.render(
        <Provider store={store}>
          <RouterProvider router={router} />
        </Provider>,
      ),
    );
    await settle();
    const failedLink = host.querySelector(`a[aria-current="true"][href*="call=${rightAttempt}"]`);
    expect(failedLink?.textContent).toContain("200");
    expect(host.querySelector(`a[href*="call=${earlierAttempt}"]`)).toBeNull();
    const previous = [...host.querySelectorAll<HTMLButtonElement>('nav[aria-label="callPages"] button')].find(
      (button) => button.textContent === "previous",
    );
    expect(previous?.disabled).toBe(false);
    await act(async () => previous!.click());
    expect(host.querySelector(`a[aria-current="true"][href*="call=${rightAttempt}"]`)).toBeNull();

    await act(async () => router.navigate(pathname + "?turn=exchange&view=history"));
    await settle();
    const header = host.querySelector('article[aria-label="turnSummary"] > header');
    const captureNotice = header?.querySelector("[data-tone]");
    expect(captureNotice?.textContent).toContain("evidence.partial");
    expect(captureNotice?.querySelector('[aria-hidden="true"]')).toBeTruthy();
    expect(header?.textContent).not.toContain("access.");
    expect(host.textContent).not.toContain("jumpToFailedCall");
    const next = [...host.querySelectorAll<HTMLButtonElement>('nav[aria-label="callPages"] button')].find(
      (button) => button.textContent === "next",
    );
    await act(async () => next!.click());
    await act(async () => next!.click());
    expect(host.querySelector(`a[data-trace-sidebar-row][href*="call=${rightAttempt}"]`)?.textContent).toContain("200");
  } finally {
    act(() => root.unmount());
    router.dispose();
    store.dispatch(enhancedControlPlaneApi.util.resetApiState());
    host.remove();
  }
});

it("selects identifiers across pages and keeps selection coherent after catalogue refresh", async () => {
  const store = createStore();
  const router = createMemoryRouter([{ path: TRACE_LIST_PATH, element: <ConversationTraceListPage /> }], {
    initialEntries: [TRACE_LIST_PATH + "?q=cross-page"],
  });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const header = () => host.querySelector<HTMLButtonElement>('button[aria-label="selectAllMatching"]');
  const checks = () => [...host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
  const settle = async () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  try {
    await act(async () =>
      root.render(
        <Provider store={store}>
          <RouterProvider router={router} />
        </Provider>,
      ),
    );
    await settle();
    await act(async () => header()!.click());
    await settle();
    expect(catalogRequest).toHaveBeenLastCalledWith(
      expect.objectContaining({ selection_only: true, query: "cross-page" }),
    );
    expect(header()?.getAttribute("aria-pressed")).toBe("true");
    expect(host.querySelector('[aria-live="polite"][aria-label="selectedCount"]')?.textContent).toContain("2 / 2");
    const next = [...host.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent === "next");
    await act(async () => next!.click());
    await settle();
    expect(checks()[1]?.checked).toBe(true);
    await act(async () => checks()[1].click());
    expect(header()?.getAttribute("aria-pressed")).toBe("false");
    expect(host.querySelector('[aria-live="polite"][aria-label="selectedCount"]')?.textContent).toContain("1 / 2");
    crossPageSelectionCount = 1;
    await act(async () => header()!.click());
    await settle();
    expect(host.querySelector('[aria-live="polite"][aria-label="selectedCount"]')?.textContent).toContain("1 / 2");
    const previous = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
      (item) => item.textContent === "previous",
    );
    await act(async () => previous!.click());
    await settle();
    crossPageCount = 1;
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="refresh"]')!.click());
    await settle();
    expect(header()?.getAttribute("aria-pressed")).toBe("false");
    expect(host.textContent).toContain("selectionChanged");

    crossPageCount = 2;
    crossPageSelectionCount = 2;
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="refresh"]')!.click());
    await settle();
    await act(async () => header()!.click());
    await settle();
    expect(header()?.getAttribute("aria-pressed")).toBe("true");
    expect(host.textContent).not.toContain("selectionChanged");

    crossPageFirstId = "replacement";
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="refresh"]')!.click());
    await settle();
    expect(header()?.getAttribute("aria-pressed")).toBe("false");
    expect(host.textContent).not.toContain("2 / 2");
    expect(host.textContent).toContain("selectionChanged");

    crossPageFirstId = "session";
    let releaseSelection: () => void = () => undefined;
    holdCrossPageSelection = new Promise((resolve) => {
      releaseSelection = resolve;
    });
    await act(async () => header()!.click());
    await settle();
    crossPageCount = 1;
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="refresh"]')!.click());
    await settle();
    await act(async () => releaseSelection());
    await settle();
    expect(header()?.getAttribute("aria-pressed")).toBe("false");
    expect(host.textContent).not.toContain("2 / 1");
    expect(host.textContent).toContain("selectionChanged");
  } finally {
    act(() => root.unmount());
    router.dispose();
    store.dispatch(enhancedControlPlaneApi.util.resetApiState());
    host.remove();
  }
});

it("restores catalog filters, sort, search and page through either return path", async () => {
  const store = createStore();
  const router = createMemoryRouter(
    [
      { path: TRACE_LIST_PATH, element: <ConversationTraceListPage /> },
      { path: TRACE_LIST_PATH + "/:sessionId", element: <ConversationTraceInspectorPage /> },
    ],
    { initialEntries: [TRACE_LIST_PATH + "?sort=consent&direction=asc"] },
  );
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const catalogLink = () => host.querySelector<HTMLAnchorElement>(`a[href="${TRACE_LIST_PATH}/session"]`);
  const searchInput = () => host.querySelector<HTMLInputElement>('input[type="search"]')!;
  const settleCatalog = () =>
    act(async () => {
      await Promise.all(store.dispatch(enhancedControlPlaneApi.util.getRunningQueriesThunk()));
    });
  const click = async (element: HTMLElement | null | undefined) => {
    expect(element).toBeTruthy();
    await act(async () => element!.click());
    await settleCatalog();
  };
  const button = (label: string) =>
    [...host.querySelectorAll("button")].find((item) => item.textContent?.includes(label));
  const typeSearch = async (value: string) => {
    vi.useFakeTimers();
    try {
      await act(async () => {
        const input = searchInput();
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(async () => vi.advanceTimersByTimeAsync(250));
    } finally {
      vi.useRealTimers();
    }
    await settleCatalog();
  };

  try {
    await act(async () => {
      root.render(
        <Provider store={store}>
          <RouterProvider router={router} />
        </Provider>,
      );
    });
    await settleCatalog();
    expect(catalogRequest).toHaveBeenLastCalledWith(expect.objectContaining({ sort: "latest", direction: "desc" }));
    expect(host.querySelector("time > span")?.textContent).toBe("21:08:30");
    expect(host.querySelector("time > small")?.textContent).toBe("19 Nov 2026");
    const lastError = host.querySelectorAll("time")[1];
    expect(lastError.querySelector("span")?.textContent).toBe("19:07:42");
    expect(lastError.querySelector("small")?.textContent).toBe("18 Nov 2026");
    expect(button("quickStatus.all")?.getAttribute("aria-pressed")).toBe("true");
    expect(button("consentOptions.shared")?.getAttribute("aria-pressed")).toBe("true");
    expect(
      [...host.querySelectorAll('[data-outcome="content_policy_blocked"]')].map((badge) => badge.textContent),
    ).toEqual([
      "outcome.content_policy_blocked_http:400",
      "outcome.content_policy_blocked_http:422",
      "outcome.content_policy_blocked",
    ]);
    const bounds = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockReturnValue(DOMRect.fromRect({ y: 120, width: 100, height: 40 }));
    try {
      await click(
        [...host.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="dialog"]')].find(
          (button) => button.textContent === "failures.title",
        ),
      );
      const popup = document.querySelector('[role="dialog"]');
      expect(popup?.textContent).toContain("failures.title");
      expect([...popup!.querySelectorAll("[data-outcome]")].map((badge) => badge.textContent)).toEqual([
        "outcome.content_policy_blocked_http:422",
        "HTTP 429",
        "outcome.content_policy_blocked_http:400",
      ]);
      await click(
        [...popup!.querySelectorAll<HTMLButtonElement>("button")].find(
          (button) => button.textContent === "failures.close",
        ),
      );
    } finally {
      bounds.mockRestore();
    }
    await click(button("lastError"));
    expect(catalogRequest).toHaveBeenLastCalledWith(expect.objectContaining({ sort: "last_error", direction: "asc" }));
    await click(button("lastError"));
    expect(catalogRequest).toHaveBeenLastCalledWith(expect.objectContaining({ sort: "last_error", direction: "desc" }));
    expect(catalogRequest).toHaveBeenCalledWith(expect.objectContaining({ failed_only: false, include_total: true }));
    await click(button("quickStatus.all"));
    await click(button("consentOptions.all"));
    await click(button("conversation"));
    await typeSearch("Support ");
    expect(searchInput().value).toBe("Support ");
    await typeSearch(searchInput().value + "user");
    await click(button("next"));
    const filteredSearch = router.state.location.search;
    expect(new URLSearchParams(filteredSearch)).toEqual(
      new URLSearchParams({
        status: "all",
        outcome: "all",
        consent: "all",
        team: "",
        period: "last30d",
        sort: "title",
        direction: "asc",
        q: "Support user",
      }),
    );

    await click(catalogLink());
    await act(async () => router.navigate(-1));
    await settleCatalog();
    expect(catalogLink()?.textContent).toContain("Second page conversation");

    await click(catalogLink());
    await click(host.querySelector<HTMLAnchorElement>('nav a[href*="view=turn-sse"]'));
    const breadcrumb = host.querySelector<HTMLAnchorElement>('a[href*="status=all"]');
    await click(breadcrumb);
    expect(router.state.location.search).toBe(filteredSearch);
    expect(searchInput().value).toBe("Support user");
    expect(catalogLink()?.textContent).toContain("Second page conversation");
    expect(catalogRequest).toHaveBeenLastCalledWith(
      expect.objectContaining({
        outcomes: undefined,
        consent: "all",
        sort: "title",
        direction: "asc",
        query: "Support user",
        cursor: "session|first",
      }),
    );
    await click(button("previous"));
    expect(catalogLink()?.textContent).toContain("First page conversation");

    await act(async () => router.navigate(TRACE_LIST_PATH + filteredSearch));
    await settleCatalog();
    expect(button("quickStatus.all")?.getAttribute("aria-pressed")).toBe("true");
    expect(searchInput().value).toBe("Support user");
    expect(catalogRequest).toHaveBeenLastCalledWith(
      expect.objectContaining({ sort: "title", query: "Support user", cursor: undefined }),
    );

    await typeSearch("");
    expect(new URLSearchParams(router.state.location.search).has("q")).toBe(false);
    await typeSearch("Support user");
    await act(async () => router.navigate(TRACE_LIST_PATH));
    await settleCatalog();
    expect(button("quickStatus.all")?.getAttribute("aria-pressed")).toBe("true");
    expect(button("consentOptions.all")?.getAttribute("aria-pressed")).toBe("true");
    expect(searchInput().value).toBe("");
  } finally {
    act(() => root.unmount());
    router.dispose();
    store.dispatch(enhancedControlPlaneApi.util.resetApiState());
    host.remove();
  }
});

it("returns to the saved catalog page when the inspector has no prior history entries", async () => {
  const store = createStore();
  const catalogSearch = "?q=Support+user&consent=all";
  const router = createMemoryRouter(
    [
      { path: TRACE_LIST_PATH, element: <ConversationTraceListPage /> },
      { path: TRACE_LIST_PATH + "/:sessionId", element: <ConversationTraceInspectorPage /> },
    ],
    {
      initialEntries: [
        {
          pathname: TRACE_LIST_PATH + "/session",
          state: {
            listSearch: catalogSearch,
            listSteps: 3,
            listHistory: { pages: ["session|first"], openedAt: Date.now(), total: 2 },
          },
        },
      ],
    },
  );
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <Provider store={store}>
          <RouterProvider router={router} />
        </Provider>,
      ),
    );
    const breadcrumb = host.querySelector<HTMLAnchorElement>("header a");
    expect(breadcrumb?.getAttribute("href")).toBe(TRACE_LIST_PATH + catalogSearch);
    await act(async () => breadcrumb?.click());
    await act(async () => {
      await Promise.all(store.dispatch(enhancedControlPlaneApi.util.getRunningQueriesThunk()));
    });
    expect(router.state.location.pathname).toBe(TRACE_LIST_PATH);
    expect(router.state.location.search).toBe(catalogSearch);
    expect(host.textContent).toContain("Second page conversation");
    expect(catalogRequest).toHaveBeenLastCalledWith(
      expect.objectContaining({ query: "Support user", cursor: "session|first" }),
    );
  } finally {
    act(() => root.unmount());
    router.dispose();
    store.dispatch(enhancedControlPlaneApi.util.resetApiState());
    host.remove();
  }
});

it("navigates the two modes and keeps technical tabs independent of the sidebar shortcuts", async () => {
  const store = createStore();
  const pathname = TRACE_LIST_PATH + "/interrupted";
  const router = createMemoryRouter(
    [{ path: TRACE_LIST_PATH + "/:sessionId", element: <ConversationTraceInspectorPage /> }],
    { initialEntries: [pathname] },
  );
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const settle = () =>
    act(async () => {
      await Promise.all(store.dispatch(enhancedControlPlaneApi.util.getRunningQueriesThunk()));
    });
  const selectedMode = () => host.querySelector<HTMLButtonElement>('[data-trace-mode][aria-pressed="true"]');
  const selectedTab = () => host.querySelector<HTMLButtonElement>('[data-trace-technical-tabs] [aria-pressed="true"]');
  const currentRow = () => host.querySelector<HTMLAnchorElement>('[data-trace-sidebar-row][aria-current="true"]');
  const press = async (target: EventTarget | null, key: string, modifiers: KeyboardEventInit = {}) => {
    await act(async () => {
      target?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...modifiers }));
      document.body.dispatchEvent(new KeyboardEvent("keyup", { key, bubbles: true }));
    });
    await settle();
  };

  try {
    await act(async () =>
      root.render(
        <Provider store={store}>
          <RouterProvider router={router} />
        </Provider>,
      ),
    );
    await settle();
    expect(selectedMode()?.dataset.traceMode).toBe("conversation");
    await press(document.body, "Tab");
    expect(selectedMode()?.dataset.traceMode).toBe("conversation");
    await act(async () => host.querySelector<HTMLButtonElement>('[data-trace-mode="details"]')!.click());
    await press(selectedMode(), "Tab");
    await press(currentRow(), "Tab", { shiftKey: true });
    expect(selectedMode()?.dataset.traceMode).toBe("details");
    expect(selectedTab()?.textContent).toBe("exchangeTab");
    await press(currentRow(), "CapsLock");
    expect(selectedTab()?.textContent).toBe("sseTab");
    await press(selectedTab(), "ArrowLeft");
    expect(selectedTab()?.textContent).toBe("sseTab");
    await press(document.body, "Unidentified", { code: "CapsLock" });
    expect(selectedTab()?.textContent).toBe("infoTab");
    await press(selectedTab(), "CapsLock");
    expect(selectedTab()?.textContent).toBe("langchainTab");

    const currentHref = currentRow()?.href;
    await act(async () => {
      const row = currentRow();
      row?.dispatchEvent(new KeyboardEvent("keydown", { key: "Control", ctrlKey: true, bubbles: true }));
      row?.dispatchEvent(new KeyboardEvent("keydown", { key: "c", ctrlKey: true, bubbles: true }));
      row?.dispatchEvent(new KeyboardEvent("keyup", { key: "Control", bubbles: true }));
    });
    expect(currentRow()?.href).toBe(currentHref);
    await press(selectedTab(), "Shift", { shiftKey: true });
    expect(currentRow()?.href).not.toBe(currentHref);

    await act(async () => host.querySelector<HTMLButtonElement>('[data-trace-mode="conversation"]')!.click());
    expect(selectedMode()?.dataset.traceMode).toBe("conversation");
    expect(new URLSearchParams(router.state.location.search).get("presentation")).toBe("conversation");
  } finally {
    act(() => root.unmount());
    router.dispose();
    store.dispatch(enhancedControlPlaneApi.util.resetApiState());
    host.remove();
  }
});
