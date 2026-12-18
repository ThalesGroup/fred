// @vitest-environment jsdom
// Copyright Thales 2026. Licensed under the Apache License, Version 2.0.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "src/slices/runtime/runtimeOpenApi";
import { toThreadMessages } from "@rework/components/pages/ManagedChatPage/toThreadMessages";
import { upsertOne } from "@rework/core/hooks/chatSseUtils";
import { ASSISTANT_PROGRESS_THOUGHT_TITLE } from "@rework/utils/assistantProgress";
import { TraceDrawerProvider } from "@shared/molecules/ThoughtTrace/traceDrawerContext";
import { AssistantTurn } from "./AssistantTurn";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@shared/atoms/Icon/Icon", () => ({ default: ({ type }: { type: string }) => <span data-icon={type} /> }));
vi.mock("@shared/molecules/Toast/ToastProvider", () => ({
  useToast: () => ({ showError: vi.fn(), showSuccess: vi.fn() }),
}));
vi.mock("@shared/molecules/AssistantMessage/AssistantMessage", () => ({
  AssistantMessage: ({ text, searchMatch }: { text: string; searchMatch?: boolean }) =>
    text ? <p data-chat-search-match={searchMatch ? "" : undefined}>{text}</p> : null,
}));

function message(rank: number, overrides: Partial<ChatMessage>): ChatMessage {
  return {
    session_id: "session",
    exchange_id: "exchange",
    rank,
    timestamp: "2026-12-18T10:00:00Z",
    role: "assistant",
    channel: "final",
    parts: [],
    ...overrides,
  };
}

const user = message(0, { role: "user", parts: [{ type: "text", text: "Read the file and summarize it." }] });

function thought(rank: number, id: string, text: string, progress = false, streaming = false): ChatMessage {
  return message(rank, {
    channel: "thought",
    parts: [{ type: "text", text }],
    metadata: {
      extras: {
        thought_id: id,
        phase: "planning",
        source: "model_native",
        title: progress ? ASSISTANT_PROGRESS_THOUGHT_TITLE : "Model reasoning",
        streaming_delta: streaming,
      },
    },
  });
}

function call(rank: number, id: string, name = "read_document", args: Record<string, unknown> = {}): ChatMessage {
  return message(rank, { channel: "tool_call", parts: [{ type: "tool_call", call_id: id, name, args }] });
}

function result(rank: number, id: string, content = "result"): ChatMessage {
  return message(rank, {
    role: "tool",
    channel: "tool_result",
    parts: [{ type: "tool_result", call_id: id, ok: true, content }],
  });
}

const openTrace = vi.fn();
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  openTrace.mockClear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

async function render(messages: ChatMessage[], streaming: boolean, searchMatchProgressRank?: number) {
  const rows = toThreadMessages(messages, streaming);
  const turns = rows.filter((row) => row.role === "assistant");
  expect(turns).toHaveLength(1);
  const [turn] = turns;
  await act(async () =>
    root.render(
      <TraceDrawerProvider value={{ openTrace }}>
        <AssistantTurn
          key={turn.id}
          text={turn.text}
          traceMessages={turn.traceMessages}
          sources={[]}
          uiParts={[]}
          isStreaming={turn.isStreaming}
          searchMatchProgressRank={searchMatchProgressRank}
          activityCards={rows.flatMap((row) =>
            row.activityAnchor?.assistantId === turn.id
              ? [
                  {
                    rank: row.activityAnchor.rank,
                    id: row.id,
                    content: <div data-historical-hitl={row.role}>{row.text}</div>,
                  },
                ]
              : [],
          )}
        />
      </TraceDrawerProvider>,
    ),
  );
}

const headers = () => [...host.querySelectorAll<HTMLButtonElement>('button[data-tour="chat-trace"]')];
const toolRow = (id: string) => host.querySelector<HTMLElement>(`[role="button"][data-trace-entry-key="tool:${id}"]`);
const progressRows = () => [...host.querySelectorAll("p")];

describe("assistant progress messages", () => {
  it("commits prose between independently collapsible activity sections and keeps the original turn", async () => {
    const first = call(2, "first");
    const initial = [user, thought(1, "intro", "Plan the first read."), first];
    await render(initial, true);
    expect(host.textContent).toContain("Plan the first read.");
    const firstHeader = headers()[0];
    await act(async () => firstHeader.click());
    expect(firstHeader.getAttribute("aria-expanded")).toBe("true");

    const text = "I found the file. I will check it again.";
    const provisional = message(3, {
      parts: [{ type: "text", text }],
      metadata: { extras: { streaming_delta: true } },
    });
    const partial = thought(4, "progress-1", text, true, true);
    await render([...initial, provisional, partial], true);
    expect(progressRows().map((row) => row.textContent)).toEqual([text]);
    expect(headers()).toHaveLength(1);

    const progress = thought(4, "progress-1", text, true);
    const second = call(5, "second");
    const nextThought = thought(7, "detail", "Check the data before the next step.");
    let messages = upsertOne([...initial, provisional, partial], progress);
    messages = [...messages, second, nextThought];
    await render(messages, true);
    expect(toolRow("first")?.textContent).toContain("rework.chatTrace.toolStatus.running");
    expect(toolRow("first")?.textContent).not.toContain("rework.chatTrace.toolStatus.interrupted");
    expect(firstHeader.querySelector('[class*="activityLetter"]')).not.toBeNull();
    messages = [...messages, result(6, "first")];
    await render(messages, true);
    const [closedHeader, runningHeader] = headers();
    expect(closedHeader).toBe(firstHeader);
    expect(closedHeader.getAttribute("aria-expanded")).toBe("true");
    expect(runningHeader.getAttribute("aria-expanded")).toBe("false");
    expect(toolRow("first")?.textContent).toContain("rework.chatTrace.toolStatus.success");
    expect(toolRow("second")).toBeNull();
    expect(progressRows().map((row) => row.textContent)).toEqual([text]);
    expect(firstHeader.compareDocumentPosition(progressRows()[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(progressRows()[0].compareDocumentPosition(runningHeader) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(host.textContent).not.toContain("Check the data before the next step.");
    expect(firstHeader.querySelector('[class*="activityLetter"]')).toBeNull();
    expect(runningHeader.querySelector('[class*="activityLetter"]')).not.toBeNull();
    await act(async () => runningHeader.click());
    expect(host.textContent).not.toContain("Check the data before the next step.");
    const brains = host.querySelectorAll<HTMLButtonElement>(
      'button[aria-label="rework.chatTrace.openActivityReasoning"]',
    );
    expect(brains).toHaveLength(2);
    await act(async () => brains[1].click());
    expect(openTrace).toHaveBeenLastCalledWith({ kind: "solo", message: nextThought });
    expect(toolRow("first")).not.toBeNull();
    expect(host.querySelector('[data-trace-entry-key="tool:second"]')).not.toBeNull();
    expect(host.querySelectorAll('[data-trace-entry-key="tool:first"]')).toHaveLength(1);

    const secondText = "The check is complete. I will summarize the findings.";
    const progress2 = thought(9, "progress-2", secondText, true);
    const third = call(10, "third", "summarize_document");
    messages = [...messages, result(8, "second"), progress2, third, result(11, "third")];
    await render(messages, true);
    expect(progressRows().map((row) => row.textContent)).toEqual([text, secondText]);
    expect(headers()[2].querySelector('[class*="activityLetter"]')).not.toBeNull();
    messages = [...messages, message(12, { parts: [{ type: "text", text: "Final reply." }] })];
    await render(messages, true);
    expect(progressRows().map((row) => row.textContent)).toEqual([text, secondText, "Final reply."]);
    expect(headers()).toHaveLength(3);
    expect(host.querySelector('[class*="activityLetter"]')).toBeNull();
    await render(messages, false, progress2.rank);
    expect(headers()).toHaveLength(3);
    expect(headers()[2].getAttribute("aria-expanded")).toBe("false");
    expect(progressRows().map((row) => row.textContent)).toEqual([text, secondText, "Final reply."]);
    expect(host.querySelector("[data-chat-search-match]")?.textContent).toBe(secondText);
    expect(host.querySelector('[class*="activityLetter"]')).toBeNull();
  });

  it("keeps saved confirmations between the progress messages that actually surround them", async () => {
    const before = thought(1, "progress-before", "I need your confirmation.", true);
    const after = thought(6, "progress-after", "The tool is approved. I will continue.", true);
    const request = message(3, {
      role: "system",
      channel: "hitl_request",
      parts: [
        {
          type: "hitl_request",
          stage: "tool_approval",
          title: "Confirm",
          question: "Proceed?",
          choices: [{ id: "proceed", label: "Proceed" }],
          interrupt_id: "approval",
          pending_calls: [{ tool_call_id: "gated", tool_name: "read_document", args_preview: "{}" }],
        },
      ],
    });
    const response = message(4, {
      role: "user",
      channel: "hitl_response",
      parts: [{ type: "hitl_response", choice_id: "proceed" }],
    });
    await render(
      [
        user,
        before,
        call(2, "gated"),
        request,
        response,
        result(5, "gated"),
        after,
        call(7, "next"),
        result(8, "next"),
        message(9, { parts: [{ type: "text", text: "Final reply." }] }),
      ],
      false,
    );
    const [requestRow, responseRow] = host.querySelectorAll("[data-historical-hitl]");
    expect(requestRow?.textContent).toBe("Proceed?");
    expect(responseRow).toBeDefined();
    const [beforeRow, afterRow, finalRow] = progressRows();
    expect(beforeRow.compareDocumentPosition(requestRow) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(requestRow.compareDocumentPosition(responseRow) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(responseRow.compareDocumentPosition(afterRow) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(afterRow.compareDocumentPosition(finalRow) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("preserves the document passage context across progress boundaries", async () => {
    const page = (start: number, end: number, text: string) =>
      `${text}\n\n[More text remains \u2014 chars ${start}\u2013${end} of 12 read. You have NOT seen the whole document yet; do not present this page as the complete document. You may call this tool again with offset=${end} to continue reading.]`;
    const args = { document_uid: "doc", offset: 0 };
    await render(
      [
        user,
        call(1, "read-a", "read_document", args),
        result(2, "read-a", page(0, 3, "ABC")),
        thought(3, "update", "I read the first passage.", true),
        call(4, "read-b", "read_document", { ...args, offset: 3 }),
        result(5, "read-b", page(3, 6, "DEF")),
        message(6, { parts: [{ type: "text", text: "Final reply." }] }),
      ],
      false,
    );
    const [first, second] = headers();
    await act(async () => first.click());
    await act(async () => second.click());
    expect(toolRow("read-a")?.getAttribute("aria-label")).toContain("documentReadStep.start");
    expect(toolRow("read-b")?.getAttribute("aria-label")).toContain("documentReadStep.otherPassage");
  });
});
