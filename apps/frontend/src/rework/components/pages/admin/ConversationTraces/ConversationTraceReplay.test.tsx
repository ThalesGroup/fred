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
  ChatMessage,
  ConversationTraceDetail,
  ConversationTraceTurn,
} from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import { ConversationTraceReplay } from "./ConversationTraceReplay";

const request = vi.hoisted(() => vi.fn());

vi.mock("../../../../../common/dynamicBaseQuery", () => ({
  createDynamicBaseQuery: () => request,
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
    channel: "tool_call",
    parts: [{ type: "tool_call", call_id: "search", name: "find_similar_passages", args: { anchor: "Report" } }],
  },
  {
    ...exchange,
    rank: 3,
    role: "tool",
    channel: "tool_result",
    parts: [
      {
        type: "tool_result",
        call_id: "search",
        ok: true,
        content: JSON.stringify({ hits: [{ document_uid: "report-doc", file_name: "Report.pdf" }] }),
      },
    ],
  },
  {
    ...exchange,
    rank: 4,
    role: "assistant",
    channel: "thought",
    parts: [{ type: "text", text: "I need to read the document first." }],
    metadata: { extras: { thought_id: "thinking", source: "model_native" } },
  },
  {
    ...exchange,
    rank: 5,
    role: "assistant",
    channel: "thought",
    parts: [{ type: "text", text: "I'll open the document now." }],
    metadata: { extras: { thought_id: "preamble", source: "model_native" } },
  },
  {
    ...exchange,
    rank: 6,
    role: "assistant",
    channel: "tool_call",
    parts: [{ type: "tool_call", call_id: "tool-id", name: "read_document", args: { document_uid: "report-doc" } }],
  },
  {
    ...exchange,
    rank: 7,
    role: "tool",
    channel: "tool_result",
    parts: [{ type: "tool_result", call_id: "tool-id", ok: true, latency_ms: 20, content: "Recorded result" }],
  },
  {
    ...exchange,
    rank: 8,
    role: "assistant",
    channel: "tool_call",
    parts: [{ type: "tool_call", call_id: "second-tool", name: "build_presentation", args: {} }],
  },
  {
    ...exchange,
    rank: 9,
    role: "tool",
    channel: "tool_result",
    parts: [{ type: "tool_result", call_id: "second-tool", ok: true, content: "Delivered: 'Budget.pptx', 1 slides." }],
  },
  {
    ...exchange,
    rank: 10,
    role: "assistant",
    channel: "final",
    parts: [{ type: "text", text: "A **recorded answer**." }],
    metadata: {
      ui_parts: [
        {
          type: "ppt_preview",
          capability_id: "ppt_builder",
          file_name: "Budget.pptx",
          summary: [{ title: "Financial overview", number: 1, part: 1, parts: 1, kind: "title", notes: [] }],
        },
      ] as unknown as NonNullable<ChatMessage["metadata"]>["ui_parts"],
    },
  },
];

const turn: ConversationTraceTurn = {
  exchange_id: exchange.exchange_id,
  turn_number: 1,
  started_at: now,
  duration_ms: 100,
  outcome: "completed",
  availability: "captured",
  call_ids: [],
  trace_id: null,
  span_id: null,
  access: "shared",
};
const conversation: ConversationTraceDetail = {
  session_id: exchange.session_id,
  agent_display_name: "Assistant",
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
    if (params.after_rank === 6) return { data: { available: true, messages: history.slice(6, 9), next_rank: 9 } };
    if (params.after_rank === 9) return { data: { available: true, messages: history.slice(9) } };
    return { data: { available: true, messages: history.slice(0, 6), next_rank: 6 } };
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
    const attachments = container.querySelector('[aria-label="chatbot.attachmentChip.ariaLabel"]');
    expect(attachments?.textContent).toContain("front.png");
    expect(attachments?.textContent).toContain("back.png");
    expect(container.querySelector('[data-tour="chat-sent-images"]')).toBeNull();

    await repaint({ kind: "tool", ref: "attempt", callId: "tool-id" });
    await vi.waitFor(() => {
      expect(container.textContent).toContain("Recorded question");
      expect(container.querySelector("[aria-current=true]")?.textContent).toContain("20ms");
    });
    const readStep = container.querySelector("[aria-current=true]");
    expect(readStep?.textContent).toContain("read_document");
    expect(readStep?.textContent).toContain("Report.pdf");

    await repaint({ kind: "llm", ref: "requestor", requestedToolCallIds: ["tool-id"] });
    expect(container.querySelector("[aria-current=true]")?.textContent).toContain("read the document first");

    await repaint({ kind: "llm", ref: "second-requestor", requestedToolCallIds: ["second-tool"] });
    const activeTool = container.querySelector<HTMLElement>("[aria-current=true]")!;
    expect(activeTool.textContent).toContain("build_presentation");
    act(() => activeTool.click());
    const drawer = container.querySelector<HTMLElement>('[data-tour="chat-trace-details"]');
    expect(drawer?.textContent).toContain("Budget.pptx");

    await repaint({ kind: "llm", ref: "final", isTerminal: true });
    await vi.waitFor(() => {
      expect(container.querySelector("[aria-current=true] strong")?.textContent).toBe("recorded answer");
      expect(drawer?.textContent).toContain("Financial overview");
    });
    act(() => drawer?.querySelector("button")?.click());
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
