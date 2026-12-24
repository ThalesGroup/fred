// @vitest-environment jsdom
// Copyright Thales 2026. Licensed under the Apache License, Version 2.0.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "src/slices/runtime/runtimeOpenApi";
import {
  pendingToolsByExchange,
  reconstructPendingHitls,
  toThreadMessages,
} from "@rework/components/pages/ManagedChatPage/toThreadMessages";
import type { ContentPreparation } from "@rework/types/thread";
import {
  groupWorkSteps,
  WorkStepsGroup,
} from "@rework/components/pages/ManagedChatPage/ConversationThread/WorkStepsGroup";
import { upsertOne } from "@rework/core/hooks/chatSseUtils";
import { ASSISTANT_PROGRESS_THOUGHT_TITLE } from "@rework/utils/assistantProgress";
import { fullReasoning } from "@shared/molecules/FullReasoningPanel/fullReasoning";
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
  vi.useRealTimers();
  host.remove();
  vi.unstubAllGlobals();
});

async function render(
  messages: ChatMessage[],
  streaming: boolean,
  searchMatchProgressRank?: number,
  preparingContent?: ContentPreparation,
) {
  const rows = toThreadMessages(messages, streaming, undefined, [], undefined, preparingContent);
  const pending = pendingToolsByExchange(null, reconstructPendingHitls(messages));
  await act(async () =>
    root.render(
      <TraceDrawerProvider value={{ openTrace }}>
        {groupWorkSteps(rows).map((group) => (
          <WorkStepsGroup
            key={group.id}
            rows={group.rows}
            pendingToolCallIds={pending.get(group.id)}
            searchMatch={
              searchMatchProgressRank === undefined
                ? undefined
                : { rank: searchMatchProgressRank, key: `search:${searchMatchProgressRank}` }
            }
            renderMessage={(turn, workDisclosure) =>
              turn.role === "user" ? (
                <div data-user-message>{turn.text}</div>
              ) : turn.role === "assistant" ? (
                <AssistantTurn
                  text={turn.text}
                  traceMessages={turn.traceMessages}
                  sources={turn.sources}
                  uiParts={turn.uiParts}
                  isStreaming={turn.isStreaming}
                  streamPhase={turn.streamPhase}
                  workDisclosure={workDisclosure}
                  pendingToolCallIds={pending.get(group.id)}
                  isIntermediateReply={turn.isIntermediateReply}
                  searchMatch={
                    searchMatchProgressRank !== undefined && turn.historyRanks?.includes(searchMatchProgressRank)
                  }
                  searchMatchProgressRank={
                    turn.traceMessages.some((message) => message.rank === searchMatchProgressRank)
                      ? searchMatchProgressRank
                      : undefined
                  }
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
              ) : null
            }
          />
        ))}
      </TraceDrawerProvider>,
    ),
  );
}

const headers = () => [...host.querySelectorAll<HTMLButtonElement>('button[data-tour="chat-trace"]')];
const reasoningActions = () =>
  host.querySelectorAll<HTMLButtonElement>('button[aria-label="rework.chatTrace.openActivityReasoning"]');
const workToggles = () => [...host.querySelectorAll<HTMLButtonElement>('button[data-tour="chat-work-steps"]')];
const visibleProse = () =>
  progressRows()
    .filter((row) => !row.closest("[hidden]"))
    .map((row) => row.textContent);
const toolRow = (id: string) => host.querySelector<HTMLElement>(`[role="button"][data-trace-entry-key="tool:${id}"]`);
const progressRows = () => [...host.querySelectorAll("p")];

describe("assistant progress messages", () => {
  const provisional = (text: string) =>
    message(4, {
      parts: [{ type: "text", text }],
      metadata: { extras: { streaming_delta: true } },
    });
  const statusLabels = () => [...host.querySelectorAll('[aria-live="polite"]')].map((node) => node.textContent);

  it("keeps preparation below progress and out of the preceding activity until the tool starts", async () => {
    vi.useFakeTimers();
    const text = "I'll prepare a presentation.";
    const previous = [user, call(1, "read"), result(2, "read")];
    const messages = [...previous, provisional(text)];
    await render(messages, true);
    const activity = headers()[0];
    const summary = activity.textContent;
    expect(activity.querySelector('[data-tool-run-id="read"]')).toBeNull();
    await act(async () => activity.click());
    const details = document.getElementById(activity.getAttribute("aria-controls")!)!;
    await act(async () => vi.advanceTimersByTime(1499));
    expect(statusLabels()).not.toContain("rework.chatTrace.thinking");
    await act(async () => vi.advanceTimersByTime(1));
    expect(statusLabels().pop()).toBe("rework.chatTrace.thinking");
    const waiting = progressRows()[0].nextElementSibling!;
    expect(waiting.querySelector('[class*="activityLetter"]')).not.toBeNull();
    await render(messages, true, undefined, { kind: "preparing_content", format: "PowerPoint" });
    expect(progressRows()[0].nextElementSibling).toBe(waiting);
    expect(statusLabels().filter((label) => label === "rework.chatTrace.preparingFormat")).toHaveLength(1);
    expect(details.lastElementChild).toBe(toolRow("read"));
    expect(details.textContent).not.toContain("rework.chatTrace.preparingFormat");
    expect(activity.textContent).toBe(summary);
    expect(waiting.textContent).toContain("rework.chatTrace.preparingFormat");
    expect(waiting.querySelector("svg")).not.toBeNull();
    expect(headers()).toHaveLength(1);
    const confirmed = [...previous, thought(5, "progress", text, true)];
    await render(confirmed, true, undefined, { kind: "preparing_content", format: "PowerPoint" });
    expect(headers()[0]).toBe(activity);
    expect(activity.textContent).toBe(summary);
    expect(details.lastElementChild).toBe(toolRow("read"));
    expect(progressRows()[0].nextElementSibling?.textContent).toContain("rework.chatTrace.preparingFormat");
    expect(statusLabels().filter((label) => label === "rework.chatTrace.preparingFormat")).toHaveLength(1);
    await render([...confirmed, call(6, "deck", "build_presentation")], true);
    expect(details.textContent).not.toContain("rework.chatTrace.preparingFormat");
    expect(statusLabels()).not.toContain("rework.chatTrace.preparingFormat");
    expect(headers()).toHaveLength(2);
    expect(headers()[1].querySelector('[data-tool-run-id="deck"]')).not.toBeNull();
  });

  it("cancels the silence timer on resumed text, a real parallel call or a confirmed answer", async () => {
    vi.useFakeTimers();
    const thinking = "rework.chatTrace.thinking";
    await render([user, provisional("First")], true);
    await act(async () => vi.advanceTimersByTime(1500));
    expect(statusLabels()).toEqual([thinking]);
    await render([user, provisional("First sentence.")], true);
    expect(statusLabels()).not.toContain(thinking);
    await render([user, call(1, "parallel"), call(2, "read"), result(3, "read"), provisional("First sentence.")], true);
    await act(async () => vi.advanceTimersByTime(1500));
    expect(statusLabels()).not.toContain(thinking);
    await render(
      [user, call(1, "parallel"), result(2, "parallel"), message(4, { parts: [{ type: "text", text: "Done." }] })],
      true,
    );
    await act(async () => vi.advanceTimersByTime(1500));
    expect(statusLabels()).not.toContain(thinking);
  });

  it("keeps the reasoning preview during prose and stops waiting when the turn ends", async () => {
    vi.useFakeTimers();
    const messages = [user, thought(1, "plan", "Check the facts."), provisional("Draft")];
    await render(messages, true);
    expect(host.textContent).toContain("Check the facts.");
    await act(async () => vi.advanceTimersByTime(1500));
    expect(statusLabels().filter((label) => label === "rework.chatTrace.thinking")).toHaveLength(1);
    await render(
      [...messages, message(3, { role: "system", channel: "error", parts: [{ type: "text", text: "Error" }] })],
      false,
    );
    await act(async () => vi.advanceTimersByTime(1500));
    expect(host.textContent).toContain("Draft");
    expect(statusLabels()).not.toContain("rework.chatTrace.thinking");
    await render([user, message(4, { parts: [{ type: "text", text: "Done." }] })], true);
    expect(statusLabels()).toEqual([]);
  });

  it("reuses the current activity for preparation without creating a disclosure or a saved step", async () => {
    await render([user], true, undefined, { kind: "preparing_content" });
    expect(statusLabels()).toEqual(["rework.chatTrace.preparingContent"]);
    expect(headers()).toHaveLength(0);
    expect(host.querySelector('[class*="activityLetter"]')).not.toBeNull();
    await render([user, call(1, "deck", "build_presentation")], true);
    expect(statusLabels()).not.toContain("rework.chatTrace.preparingContent");
    expect(headers()).toHaveLength(1);
    await render([user, message(2, { parts: [{ type: "text", text: "Done." }] })], false, undefined, {
      kind: "preparing_content",
    });
    expect(statusLabels()).toEqual([]);
    expect(workToggles()).toHaveLength(0);
  });

  it("keeps the live preview above a completed tool-free answer and opens the full reasoning on click", async () => {
    const start = [user, thought(1, "plan", "Consider the question.")];
    await render(start, true);
    const preview = host.querySelector<HTMLButtonElement>('[data-trace-entry-key="thought:plan"]')!;
    expect(preview.textContent).toBe("Consider the question.");
    const complete = [...start, message(2, { parts: [{ type: "text", text: "Hello!" }] })];
    await render(complete, false);
    expect(visibleProse()).toEqual(["Hello!"]);
    expect(workToggles()).toHaveLength(0);
    expect(headers()).toEqual([preview]);
    expect(preview.compareDocumentPosition(progressRows()[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(host.textContent).not.toContain("rework.chatTrace.openActivityReasoning");
    await act(async () => preview.click());
    expect(openTrace).toHaveBeenLastCalledWith({ kind: "solo", message: start[1] });
    expect(fullReasoning(toThreadMessages(complete, false))[0].steps).toMatchObject([
      { kind: "reasoning", text: "Consider the question." },
    ]);
  });

  it("previews only the latest readable block in history and keeps the complete detail in the side panel", async () => {
    const longText = "Check the summary. ".repeat(100);
    const messages = [
      user,
      thought(1, "intro", "Read the question."),
      thought(2, "detail", longText),
      thought(3, "empty", ""),
      message(4, { parts: [{ type: "text", text: "Done." }] }),
    ];
    await render(messages, false);
    const [preview] = headers();
    expect(headers()).toHaveLength(1);
    expect(preview.textContent).toMatch(/^Check the summary\..*\.\.\.$/);
    expect(host.textContent).not.toContain("Read the question.");
    await act(async () => preview.click());
    expect(openTrace).toHaveBeenLastCalledWith({ kind: "solo", message: messages[2] });
    const detail = fullReasoning(toThreadMessages(messages, false), false, "thought:detail");
    expect(detail[0].steps).toMatchObject([{ text: "Read the question." }, { text: longText }]);
  });

  it("does not keep a preview when a tool ran before a progress update or a queued clarification", async () => {
    const earlier = [user, call(1, "read"), result(2, "read"), thought(3, "progress", "I found the notes.", true)];
    const clarification = message(4, { role: "user", parts: [{ type: "text", text: "Only October." }] });
    const final = [
      thought(5, "detail", "Check the dates."),
      message(6, { parts: [{ type: "text", text: "Here are the notes." }] }),
    ];
    for (const start of [earlier, [...earlier, clarification]]) {
      await render([...start, ...final], false);
      expect(host.querySelector('[data-trace-entry-key="thought:detail"]')).toBeNull();
      expect(visibleProse()).toEqual(["Here are the notes."]);
    }
  });

  it("only keeps a preview for a confirmed answer, independent of tools from another exchange", async () => {
    const previous = [
      user,
      call(1, "read"),
      result(2, "read"),
      message(3, { parts: [{ type: "text", text: "Done." }] }),
    ];
    const next = [
      ...previous,
      { ...user, rank: 4, exchange_id: "next" },
      { ...thought(5, "new", "Check the summary."), exchange_id: "next" },
    ];
    await render(next, false);
    expect(host.textContent).not.toContain("Check the summary.");
    await render([...next, message(6, { exchange_id: "next", parts: [{ type: "text", text: "Hello!" }] })], false);
    expect(host.querySelector('[data-trace-entry-key="thought:new"]')?.textContent).toBe("Check the summary.");
    expect(workToggles()).toHaveLength(1);
  });

  it.each([
    message(1, {
      role: "system",
      channel: "system_note",
      metadata: { extras: { skill_load: { name: "notes", origin: "user", child: false, load_id: "pin:notes" } } },
    }),
    thought(1, "progress", "I checked the notes.", true),
  ])("keeps the tool-free preview outside folded $channel steps", async (step) => {
    const reflection = thought(2, "plan", "Check the summary.");
    await render([user, step, reflection, message(3, { parts: [{ type: "text", text: "Done." }] })], false);
    const [work] = workToggles();
    expect(work.getAttribute("aria-expanded")).toBe("false");
    const preview = host.querySelector<HTMLButtonElement>('[data-trace-entry-key="thought:plan"]')!;
    expect(preview.closest("[hidden], [inert]")).toBeNull();
    await act(async () => work.click());
    expect(host.querySelectorAll('[data-trace-entry-key="thought:plan"]')).toHaveLength(1);
    expect(host.querySelector('button[aria-label="rework.chatTrace.openActivityReasoning"]')).toBeNull();
    await act(async () => preview.click());
    expect(openTrace).toHaveBeenLastCalledWith({ kind: "solo", message: reflection });
  });

  it("keeps a confirmed progress message accessible even without a tool call", async () => {
    const update = thought(1, "progress", "I checked the notes.", true);
    await render([user, update, message(2, { parts: [{ type: "text", text: "Done." }] })], false);
    expect(workToggles()).toHaveLength(1);
    await act(async () => workToggles()[0].click());
    expect(visibleProse()).toEqual(["I checked the notes.", "Done."]);
  });

  it("keeps each activity before its progress message through confirmation, late results and replay", async () => {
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
    expect(firstHeader.compareDocumentPosition(progressRows()[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    const progress = thought(4, "progress-1", text, true);
    const second = call(5, "second");
    const nextThought = thought(7, "detail", "Check the data before the next step.");
    let messages = upsertOne([...initial, provisional, partial], progress);
    messages = [...messages, second, nextThought];
    await render(messages, true);
    expect(host.querySelectorAll('[data-trace-entry-key^="thought:"]')).toHaveLength(1);
    expect(host.textContent).not.toContain("Plan the first read.");
    expect(toolRow("first")?.textContent).toContain("rework.chatTrace.toolStatus.running");
    expect(toolRow("first")?.textContent).not.toContain("rework.chatTrace.toolStatus.interrupted");
    expect(firstHeader.querySelector('[class*="activityLetter"]')).not.toBeNull();
    expect(firstHeader.compareDocumentPosition(progressRows()[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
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
    const preview = host.querySelector<HTMLButtonElement>('[data-trace-entry-key="thought:detail"]')!;
    expect(preview.textContent).toBe("Check the data before the next step.");
    expect(firstHeader.querySelector('[class*="activityLetter"]')).toBeNull();
    expect(runningHeader.querySelector('[class*="activityLetter"]')).not.toBeNull();
    await act(async () => runningHeader.click());
    expect(host.querySelector('[data-trace-entry-key="thought:detail"]')).toBe(preview);
    expect(toolRow("second")!.compareDocumentPosition(preview) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(reasoningActions()).toHaveLength(0);
    await act(async () => preview.click());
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
    expect(progressRows()[0].compareDocumentPosition(runningHeader) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(progressRows()[1].compareDocumentPosition(headers()[2]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(runningHeader.compareDocumentPosition(progressRows()[1]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(headers()[2].querySelector('[class*="activityLetter"]')).not.toBeNull();
    messages = [...messages, message(12, { parts: [{ type: "text", text: "Final reply." }] })];
    await render(messages, true);
    expect(progressRows().map((row) => row.textContent)).toEqual([text, secondText, "Final reply."]);
    expect(headers()).toHaveLength(3);
    expect(host.querySelector('[class*="activityLetter"]')).toBeNull();
    expect(workToggles()).toHaveLength(0);
    expect(reasoningActions()).toHaveLength(0);
    runningHeader.focus();
    await render(messages, false);
    const [work] = workToggles();
    expect(work.getAttribute("aria-expanded")).toBe("false");
    expect(visibleProse()).toEqual(["Final reply."]);
    expect(document.activeElement).toBe(work);
    await act(async () => work.click());
    expect(visibleProse()).toEqual([text, secondText, "Final reply."]);
    expect(firstHeader.compareDocumentPosition(progressRows()[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(runningHeader.compareDocumentPosition(progressRows()[1]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(firstHeader.getAttribute("aria-expanded")).toBe("true");
    expect(runningHeader.getAttribute("aria-expanded")).toBe("true");
    const links = reasoningActions();
    expect(links).toHaveLength(2);
    await act(async () => links[1].click());
    expect(openTrace).toHaveBeenLastCalledWith({ kind: "solo", message: nextThought });
    await act(async () => work.click());
    await render(messages, false, progress2.rank);
    expect(work.getAttribute("aria-expanded")).toBe("true");
    expect(headers()).toHaveLength(3);
    expect(headers()[2].getAttribute("aria-expanded")).toBe("false");
    expect(progressRows().map((row) => row.textContent)).toEqual([text, secondText, "Final reply."]);
    expect(host.querySelector("[data-chat-search-match]")?.textContent).toBe(secondText);
    expect(host.querySelector('[class*="activityLetter"]')).toBeNull();
  });

  it("waits for the whole exchange before offering reasoning above calls made before a clarification", async () => {
    const earlier = thought(1, "original", "Check the notes.");
    const messages = [
      user,
      earlier,
      call(2, "read"),
      result(3, "read"),
      message(4, {
        role: "user",
        parts: [{ type: "text", text: "Focus on October" }],
        metadata: { extras: { steered_message_id: "steer-1", steering_state: "delivered" } },
      }),
      thought(5, "clarified", "Check October."),
    ];
    await render(messages, true);
    await act(async () => headers()[0].click());
    expect(toolRow("read")).not.toBeNull();
    expect(reasoningActions()).toHaveLength(0);
    expect(host.querySelector('[data-trace-entry-key="thought:clarified"]')).not.toBeNull();
    await render([...messages, message(6, { parts: [{ type: "text", text: "October notes." }] })], false);
    await act(async () => workToggles()[0].click());
    await act(async () => reasoningActions()[0].click());
    expect(openTrace).toHaveBeenLastCalledWith({ kind: "solo", message: earlier });
  });

  it("folds each user-delimited segment independently once the exchange completes", async () => {
    const firstProgress = thought(3, "first-progress", "I found the notes.", true);
    const secondProgress = thought(7, "second-progress", "I will focus on October.", true);
    const clarification = message(4, {
      role: "user",
      parts: [{ type: "text", text: "Focus on October" }],
      metadata: { extras: { steered_message_id: "steer-1", steering_state: "delivered" } },
    });
    const messages = [
      user,
      call(1, "first"),
      result(2, "first"),
      firstProgress,
      clarification,
      call(5, "second"),
      result(6, "second"),
      secondProgress,
    ];
    await render(messages, true);
    expect(workToggles()).toHaveLength(0);
    expect(visibleProse()).toEqual(["I found the notes.", "I will focus on October."]);
    const final = message(8, { parts: [{ type: "text", text: "Here are the October notes." }] });
    await render([...messages, final], false);
    const [first, second] = workToggles();
    expect(workToggles()).toHaveLength(2);
    expect(first.id).not.toBe(second.id);
    const controls = workToggles().map((button) => button.getAttribute("aria-controls")!);
    expect(new Set(controls).size).toBe(2);
    expect(controls.every((id) => document.getElementById(id)?.hidden)).toBe(true);
    expect(visibleProse()).toEqual(["Here are the October notes."]);
    expect([...host.querySelectorAll("[data-user-message]")].map((row) => row.textContent)).toEqual([
      "Read the file and summarize it.",
      "Focus on October",
    ]);
    const [, clarificationRow] = host.querySelectorAll("[data-user-message]");
    expect(first.compareDocumentPosition(clarificationRow) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(clarificationRow.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(second.compareDocumentPosition(progressRows().slice(-1)[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await act(async () => first.click());
    expect(visibleProse()).toEqual(["I found the notes.", "Here are the October notes."]);
    await act(async () => second.click());
    expect(visibleProse()).toEqual(["I found the notes.", "I will focus on October.", "Here are the October notes."]);
    expect(progressRows()[0].compareDocumentPosition(clarificationRow) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(clarificationRow.compareDocumentPosition(progressRows()[1]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await act(async () => first.click());
    expect(visibleProse()).toEqual(["I will focus on October.", "Here are the October notes."]);
    await act(async () => second.click());
    await render([...messages, final], false, secondProgress.rank);
    expect(first.getAttribute("aria-expanded")).toBe("false");
    expect(second.getAttribute("aria-expanded")).toBe("true");
    expect(visibleProse()).toEqual(["I will focus on October.", "Here are the October notes."]);
    await render([...messages, final], false, firstProgress.rank);
    expect(visibleProse()).toEqual(["I found the notes.", "Here are the October notes."]);
  });

  it("disables folding steps immediately and keeps them open when a search interrupts the transition", async () => {
    const messages = [user, call(1, "first"), result(2, "first"), thought(3, "update", "I checked the notes.", true)];
    await render(messages, true);
    const first = headers()[0];
    first.focus();
    const panel = first.closest<HTMLElement>("[data-focus-return-id]")!;
    let finish!: () => void;
    const finished = new Promise<void>((resolve) => {
      finish = resolve;
    });
    Object.defineProperty(panel, "getAnimations", { value: () => [{ finished }] });

    const completed = [...messages, message(4, { parts: [{ type: "text", text: "Final reply." }] })];
    await render(completed, false);
    expect(document.activeElement).toBe(workToggles()[0]);
    expect(panel.hasAttribute("inert")).toBe(true);
    expect(panel.hidden).toBe(false);
    expect(progressRows()[1].closest("[inert]")).toBeNull();

    await render(completed, false, 3);
    await act(async () => finish());
    expect(panel.hasAttribute("inert")).toBe(false);
    expect(visibleProse()).toEqual(["I checked the notes.", "Final reply."]);
  });

  it("preserves an opened work group while folding a subsequent completed exchange", async () => {
    const first = [
      user,
      thought(1, "progress", "I checked the notes.", true),
      call(2, "first"),
      result(3, "first"),
      message(4, { parts: [{ type: "text", text: "First answer." }] }),
    ];
    await render(first, false);
    const [work] = workToggles();
    await act(async () => work.click());
    const next = [
      message(5, { role: "user", parts: [{ type: "text", text: "Check November too." }] }),
      call(6, "next"),
      result(7, "next"),
      message(8, { parts: [{ type: "text", text: "November answer." }] }),
    ].map((row) => ({ ...row, exchange_id: "next" }));
    await render([...first, ...next], false);
    const [previous, current] = workToggles();
    expect(previous).toBe(work);
    expect(previous.getAttribute("aria-expanded")).toBe("true");
    expect(current.getAttribute("aria-expanded")).toBe("false");
    expect(visibleProse()).toEqual(["I checked the notes.", "First answer.", "November answer."]);
  });

  it("keeps earlier work before the clarification and skips consecutive messages without work", async () => {
    const clarification = message(3, { role: "user", parts: [{ type: "text", text: "Focus on October" }] });
    await render(
      [
        user,
        call(1, "first"),
        result(2, "first"),
        clarification,
        message(4, { role: "user", parts: [{ type: "text", text: "Only the summary" }] }),
        message(5, { parts: [{ type: "text", text: "October notes." }] }),
      ],
      false,
    );
    const [work] = workToggles();
    const [, clarificationRow] = host.querySelectorAll("[data-user-message]");
    expect(workToggles()).toHaveLength(1);
    expect(work.getAttribute("aria-expanded")).toBe("false");
    expect(work.compareDocumentPosition(clarificationRow) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(host.querySelectorAll("[data-user-message]")).toHaveLength(3);
    expect(work.compareDocumentPosition(progressRows().slice(-1)[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await act(async () => work.click());
    expect(headers()[0].compareDocumentPosition(clarificationRow) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(visibleProse()).toEqual(["October notes."]);
  });

  it("leaves work visible when a provisional reply is interrupted", async () => {
    const messages = [user, call(1, "first"), result(2, "first")];
    const provisional = message(3, {
      parts: [{ type: "text", text: "Still working." }],
      metadata: { extras: { streaming_delta: true } },
    });
    await render([...messages, provisional], false);
    expect(workToggles()).toHaveLength(0);
    expect(headers()[0].closest("[hidden]")).toBeNull();
    await render([...messages, thought(3, "update", "I need confirmation.", true)], false);
    expect(workToggles()).toHaveLength(0);
    expect(visibleProse()).toEqual(["I need confirmation."]);
  });

  it("folds a saved steering reply with the work and reveals it for search", async () => {
    const clarification = message(3, { role: "user", parts: [{ type: "text", text: "Focus on October" }] });
    const steeringReply = message(4, {
      parts: [{ type: "text", text: "I will focus on October." }],
      metadata: { extras: { steered_reply_for: ["clarification"] } },
    });
    const final = message(7, { parts: [{ type: "text", text: "Final reply." }] });
    const messages = [
      user,
      call(1, "first"),
      result(2, "first"),
      clarification,
      steeringReply,
      call(5, "second"),
      result(6, "second"),
    ];
    await render(messages, true);
    expect(visibleProse()).toEqual(["I will focus on October."]);
    await render([...messages, final], false);
    expect(workToggles()).toHaveLength(2);
    expect(workToggles()[1].getAttribute("aria-controls")!.split(" ")).toHaveLength(2);
    expect(visibleProse()).toEqual(["Final reply."]);
    await render([...messages, final], false, steeringReply.rank);
    expect(workToggles()[0].getAttribute("aria-expanded")).toBe("false");
    expect(workToggles()[1].getAttribute("aria-expanded")).toBe("true");
    expect(visibleProse()).toEqual(["I will focus on October.", "Final reply."]);
  });

  it("omits an empty work disclosure when a successful todo call is represented in the todo panel", async () => {
    await render(
      [
        user,
        call(1, "todo", "write_todos", { todos: [{ content: "Inspect the notes", status: "in_progress" }] }),
        result(2, "todo"),
        message(3, { parts: [{ type: "text", text: "Final reply." }] }),
      ],
      false,
    );
    expect(workToggles()).toHaveLength(0);
    expect(visibleProse()).toEqual(["Final reply."]);
  });

  it("keeps one static, clickable preview during a review without an associated tool call", async () => {
    const detail = thought(3, "review", "Verify the uploaded notes.");
    const review = message(4, {
      role: "system",
      channel: "hitl_request",
      parts: [
        {
          type: "hitl_request",
          stage: "assist_review",
          title: "Review",
          question: "Keep these notes?",
          choices: [{ id: "proceed", label: "Proceed" }],
          interrupt_id: "review",
        },
      ],
    });
    await render([user, call(1, "read"), result(2, "read"), detail, review], false);
    await act(async () => headers()[0].click());
    expect(reasoningActions()).toHaveLength(0);
    const previews = host.querySelectorAll<HTMLButtonElement>('[data-trace-entry-key^="thought:"]');
    expect(previews).toHaveLength(1);
    expect(previews[0].querySelector('[class*="previewWave"]')).toBeNull();
    await act(async () => previews[0].click());
    expect(openTrace).toHaveBeenLastCalledWith({ kind: "solo", message: detail });
  });

  function savedApproval() {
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
    return { request, response };
  }

  it("folds a saved approval and its decision with the call even without progress prose", async () => {
    const { request, response } = savedApproval();
    const final = message(6, { parts: [{ type: "text", text: "Done." }] });
    await render([user, call(2, "gated"), request, response, result(5, "gated"), final], false);
    const cards = host.querySelectorAll("[data-historical-hitl]");
    expect(cards).toHaveLength(2);
    for (const card of cards) expect(card.closest("[hidden]")).not.toBeNull();
    await act(async () => workToggles()[0].click());
    for (const card of cards) expect(card.closest("[hidden]")).toBeNull();
  });

  it("keeps saved confirmations between the progress messages that actually surround them", async () => {
    const before = thought(1, "progress-before", "I need your confirmation.", true);
    const after = thought(6, "progress-after", "The tool is approved. I will continue.", true);
    const { request, response } = savedApproval();
    const initial = [user, before, call(2, "gated"), request, response, result(5, "gated")];
    await render(initial, true);
    const [requestRow, responseRow] = host.querySelectorAll<HTMLElement>("[data-historical-hitl]");
    expect(requestRow?.textContent).toBe("Proceed?");
    expect(responseRow).toBeDefined();
    responseRow.tabIndex = -1;
    responseRow.focus();
    const continued = [...initial, after, call(7, "next")];
    await render(continued, true);
    expect(host.querySelectorAll("[data-historical-hitl]")[1]).toBe(responseRow);
    expect(document.activeElement).toBe(responseRow);
    await render(
      [...continued, result(8, "next"), message(9, { parts: [{ type: "text", text: "Final reply." }] })],
      false,
    );
    await act(async () => workToggles()[0].click());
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
    await act(async () => workToggles()[0].click());
    const [first, second] = headers();
    await act(async () => first.click());
    await act(async () => second.click());
    expect(toolRow("read-a")?.getAttribute("aria-label")).toContain("documentReadStep.start");
    expect(toolRow("read-b")?.getAttribute("aria-label")).toContain("documentReadStep.otherPassage");
  });
});
