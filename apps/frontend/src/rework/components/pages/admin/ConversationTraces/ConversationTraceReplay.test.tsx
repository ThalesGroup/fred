// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
// @vitest-environment happy-dom

import { configureStore } from "@reduxjs/toolkit";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { Provider } from "react-redux";
import { MemoryRouter } from "react-router-dom";
import { expect, it, vi } from "vitest";
import { enhancedControlPlaneApi } from "../../../../../slices/controlPlane/controlPlaneApiEnhancements";
import type {
  ConversationTraceDetail,
  ConversationTraceTurn,
} from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import type { ChatMessage } from "../../../../../slices/runtime/runtimeOpenApi";
import { ConversationTraceReplay } from "./ConversationTraceReplay";

const request = vi.hoisted(() => vi.fn());

vi.mock("../../../../../common/dynamicBaseQuery", () => ({
  createDynamicBaseQuery: () => request,
}));

vi.mock("@core/hooks/useConversationTraceAccess", () => ({
  useConversationTraceAccess: () => ({
    organizationId: "organization",
    canRead: true,
    canManage: true,
    isLoading: false,
  }),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }),
}));

const now = "2026-12-03T13:35:57Z";
const exchange = {
  session_id: "session",
  exchange_id: "exchange",
  timestamp: now,
};
const history: ChatMessage[] = [
  {
    ...exchange,
    rank: 1,
    role: "user",
    channel: "final",
    parts: [{ type: "text", text: "Recorded question" }],
    metadata: {
      extras: {
        attachments: [
          { attachment_id: "front", name: "front.png", mime: "image/png" },
          { attachment_id: "back", name: "back.png", mime: "image/png" },
        ],
      },
    },
  },
  {
    ...exchange,
    rank: 2,
    role: "assistant",
    channel: "thought",
    parts: [{ type: "text", text: "I need to read the document first." }],
    metadata: { extras: { thought_id: "thinking", source: "model_native" } },
  },
  {
    ...exchange,
    rank: 3,
    role: "assistant",
    channel: "thought",
    parts: [{ type: "text", text: "I'll open the document now." }],
    metadata: { extras: { thought_id: "preamble", source: "model_native" } },
  },
  {
    ...exchange,
    rank: 4,
    role: "assistant",
    channel: "tool_call",
    parts: [{ type: "tool_call", call_id: "tool-id", name: "read_document", args: {} }],
  },
  {
    ...exchange,
    rank: 5,
    role: "tool",
    channel: "tool_result",
    parts: [{ type: "tool_result", call_id: "tool-id", latency_ms: 20, content: "Recorded result" }],
  },
  {
    ...exchange,
    rank: 6,
    role: "assistant",
    channel: "tool_call",
    parts: [{ type: "tool_call", call_id: "second-tool", name: "write_file", args: {} }],
  },
  {
    ...exchange,
    rank: 7,
    role: "tool",
    channel: "tool_result",
    parts: [{ type: "tool_result", call_id: "second-tool", content: "Written" }],
  },
  {
    ...exchange,
    rank: 8,
    role: "assistant",
    channel: "final",
    parts: [{ type: "text", text: "A **recorded answer**." }],
  },
];

const turn: ConversationTraceTurn = {
  exchange_id: exchange.exchange_id,
  turn_number: 1,
  started_at: now,
  duration_ms: 100,
  outcome: "completed",
  availability: "captured",
  checkpoint_status: "unknown",
  call_ids: [],
  trace_id: null,
  span_id: null,
  access: "shared",
};
const conversation: ConversationTraceDetail = {
  session_id: exchange.session_id,
  agent_display_name: "Assistant",
  has_failed_turn: false,
  space_kind: "team",
  team_id: "team",
  turns: [turn, { ...turn, turn_number: 2, exchange_id: "private", access: "masked" }],
  next_cursor: null,
};

it("combines cursor pages to highlight saved activity and the answer and hides revoked content", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const store = configureStore({
    reducer: { [enhancedControlPlaneApi.reducerPath]: enhancedControlPlaneApi.reducer },
    middleware: (getDefaultMiddleware) => getDefaultMiddleware().concat(enhancedControlPlaneApi.middleware),
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  let shared = true;
  request.mockImplementation(async ({ params }) => {
    if (!shared) return { error: { status: 403 } };
    if (params.after_rank === 4) return { data: { available: true, messages: history.slice(4, 7), next_rank: 7 } };
    if (params.after_rank === 7) return { data: { available: true, messages: history.slice(7) } };
    return { data: { available: true, messages: history.slice(0, 4), next_rank: 4 } };
  });
  const repaint = async (selection: Parameters<typeof ConversationTraceReplay>[0]["selection"]) =>
    await act(async () => {
      root.render(
        <Provider store={store}>
          <MemoryRouter>
            <ConversationTraceReplay
              conversation={conversation}
              selectedExchangeId={turn.exchange_id}
              selection={selection}
            />
          </MemoryRouter>
        </Provider>,
      );
    });

  try {
    await repaint(undefined);
    await vi.waitFor(() =>
      expect(container.querySelector("[aria-current=true]")?.textContent).toContain("Recorded question"),
    );
    expect(container.textContent).toContain("I need to read the document first.");
    expect(container.querySelector('[data-tour="chat-trace"]')).toBeNull();

    await repaint({ kind: "tool", ref: "attempt", callId: "tool-id" });
    await vi.waitFor(() => {
      expect(container.textContent).toContain("Recorded question");
      expect(container.querySelector("[aria-current=true]")?.textContent).toContain("20ms");
    });
    expect(container.querySelector("[aria-current=true]")?.textContent).toContain("read_document");

    await repaint({ kind: "llm", ref: "requestor", requestedToolCallIds: ["tool-id"] });
    expect(container.querySelector("[aria-current=true]")?.textContent).toContain("read the document first");

    await repaint({ kind: "llm", ref: "second-requestor", requestedToolCallIds: ["second-tool"] });
    expect(container.querySelector("[aria-current=true]")?.textContent).toContain("write_file");

    await repaint({ kind: "llm", ref: "final", isTerminal: true });
    await vi.waitFor(() =>
      expect(container.querySelector("[aria-current=true] strong")?.textContent).toBe("recorded answer"),
    );
    expect(container.textContent).toContain("Recorded question");
    expect(container.textContent).toContain("I need to read the document first.");
    const viewport = container.querySelector<HTMLElement>("[data-trace-scroll]")!;
    const scrolled = vi.spyOn(viewport, "getBoundingClientRect");
    await repaint({ kind: "llm", ref: "final", isTerminal: true, requestedToolCallIds: ["unavailable-tool"] });
    expect(scrolled).not.toHaveBeenCalled();
    scrolled.mockRestore();
    expect(request.mock.calls.every(([arg]) => arg.url.endsWith("/history/exchange"))).toBe(true);

    shared = false;
    await act(async () => window.dispatchEvent(new Event("focus")));
    await act(async () => {
      await vi.waitFor(() => expect(container.textContent).not.toContain("Recorded question"));
    });
    expect(container.querySelector("[aria-current=true]")).toBeNull();
    expect(container.textContent).toContain("historyMasked");
  } finally {
    await act(async () => root.unmount());
    store.dispatch(enhancedControlPlaneApi.util.resetApiState());
    container.remove();
    vi.unstubAllGlobals();
  }
});

it("keeps owner file references inert and clears earlier pages when history becomes unavailable", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const store = configureStore({
    reducer: { [enhancedControlPlaneApi.reducerPath]: enhancedControlPlaneApi.reducer },
    middleware: (getDefaultMiddleware) => getDefaultMiddleware().concat(enhancedControlPlaneApi.middleware),
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const documentId = "33333333-3333-4333-8333-333333333333";
  const file = `/control-plane/v1/spaces/11111111-1111-4111-8111-111111111111/sessions/22222222-2222-4222-8222-222222222222/files/${documentId}/content`;
  const messages = [
    history[0],
    { ...history[1], parts: [{ type: "text", text: `Saved thought [owner file](${file}) ![thought image](${file})` }] },
    {
      ...history[7],
      parts: [
        {
          type: "text",
          text: `Recorded answer [file](${file}) [absolute](${window.location.origin}${file}) ![saved image](${file})`,
        },
        { type: "link", kind: "download", href: file, document_uid: documentId, title: "Owner download" },
      ],
    },
  ];
  request.mockImplementation(async ({ params }) => ({
    data: params.after_rank === 8 ? { available: false, messages: [] } : { available: true, messages, next_rank: 8 },
  }));
  try {
    await act(async () =>
      root.render(
        <Provider store={store}>
          <MemoryRouter>
            <ConversationTraceReplay
              conversation={{ ...conversation, turns: [turn] }}
              selectedExchangeId={turn.exchange_id}
            />
          </MemoryRouter>
        </Provider>,
      ),
    );
    await vi.waitFor(() => expect(container.textContent).toContain("Recorded answer"));
    expect(container.querySelector("a[href], img")).toBeNull();
    expect(container.textContent).not.toContain("Owner download");
    expect(container.textContent).toContain("saved image");
    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label^="Saved thought"]')!.click());
    expect(container.querySelector("a[href], img")).toBeNull();
    expect(container.textContent).toContain("thought image");
    const more = [...container.querySelectorAll("button")].find((button) => button.textContent === "historyMore");
    expect(more).toBeDefined();
    await act(async () => more!.click());
    await vi.waitFor(() => expect(container.textContent).toContain("historyUnavailable"));
    expect(container.textContent).not.toContain("Recorded question");
    expect(container.textContent).not.toContain("Recorded answer");
    expect(container.textContent).not.toContain("historyMore");
  } finally {
    await act(async () => root.unmount());
    store.dispatch(enhancedControlPlaneApi.util.resetApiState());
    container.remove();
    vi.unstubAllGlobals();
  }
});
