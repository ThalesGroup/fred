// Copyright Thales 2026
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "../../../../../slices/runtime/runtimeOpenApi";
import { toThreadMessages } from "@rework/components/pages/ManagedChatPage/toThreadMessages";
import { TraceDrawerProvider } from "../ThoughtTrace/traceDrawerContext";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const computed = vi.hoisted(() => ({ calls: 0 }));

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("../ChatSidePanel/ChatSidePanel", () => ({
  default: ({
    open,
    title,
    headerActions,
    children,
  }: {
    open: boolean;
    title: string;
    headerActions: ReactNode;
    children: ReactNode;
  }) => (
    // Like the real drawer, its content stays mounted while it slides out.
    <aside data-title={title} data-open={open}>
      {headerActions}
      {children}
    </aside>
  ),
}));
vi.mock("../MarkdownRenderer/MarkdownRenderer", () => ({
  MarkdownRenderer: ({ text }: { text: string }) => <div data-markdown>{text}</div>,
}));
vi.mock("@shared/atoms/Tooltip/Tooltip", () => ({
  Tooltip: ({ text, children }: { text: string; children: ReactNode }) => <span data-tooltip={text}>{children}</span>,
}));
vi.mock("./fullReasoning", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./fullReasoning")>();
  return {
    ...actual,
    fullReasoning: (...args: Parameters<typeof actual.fullReasoning>) => {
      computed.calls++;
      return actual.fullReasoning(...args);
    },
  };
});

import { FullReasoningPanel } from "./FullReasoningPanel";

const base = { session_id: "s1", exchange_id: "e1", timestamp: "2026-01-01T00:00:00.000Z", role: "assistant" } as const;
const MESSAGES: ChatMessage[] = [
  { ...base, rank: 0, role: "user", channel: "final", parts: [{ type: "text", text: "List the files" }] },
  {
    ...base,
    rank: 1,
    channel: "thought",
    parts: [{ type: "text", text: "I will call the document tree tool." }],
    metadata: { extras: { thought_id: "t1", duration_ms: 1500 } },
  },
];

const render = (open: boolean, messages = MESSAGES) =>
  renderToStaticMarkup(
    <FullReasoningPanel open={open} onClose={() => undefined} thread={toThreadMessages(messages, false)} />,
  );

describe("FullReasoningPanel", () => {
  it("shows each turn's question above its reasoning, with the block's duration", () => {
    const html = render(true);
    expect(html).toContain("List the files");
    expect(html).toContain("I will call the document tree tool.");
    expect(html).toContain("1.5s");
  });

  it("offers the copy action with a tooltip naming it", () => {
    expect(render(true)).toContain('data-tooltip="chatbot.fullReasoning.copy"');
  });

  it("says so when the conversation holds no reasoning yet", () => {
    expect(render(true, [MESSAGES[0]])).toContain("chatbot.fullReasoning.empty");
  });

  it("hides restatements when the toggle is turned on", () => {
    const repeated: ChatMessage = { ...MESSAGES[1], rank: 2, metadata: { extras: { thought_id: "t2" } } };
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    act(() =>
      root.render(
        <FullReasoningPanel open onClose={() => undefined} thread={toThreadMessages([...MESSAGES, repeated], false)} />,
      ),
    );
    const toggle = container.querySelector<HTMLInputElement>(
      'input[aria-label="chatbot.fullReasoning.hideRestatements"]',
    );
    expect(container.textContent).not.toContain("rework.chatTrace.restatedReasoning");

    act(() => toggle?.click());

    expect(toggle?.checked).toBe(true);
    expect(container.textContent).toContain("rework.chatTrace.restatedReasoning");
    act(() => root.unmount());
    container.remove();
  });

  it("opens the compact tool detail from the scoped reasoning panel", () => {
    const call: ChatMessage = {
      ...base,
      rank: 2,
      channel: "tool_call",
      parts: [{ type: "tool_call", call_id: "c1", name: "read_document", args: {} }],
    };
    const result: ChatMessage = {
      ...base,
      rank: 3,
      role: "tool",
      channel: "tool_result",
      parts: [{ type: "tool_result", call_id: "c1", ok: false, content: "failed" }],
    };
    const thread = toThreadMessages([...MESSAGES, call, result], false);
    const container = document.createElement("div");
    const root = createRoot(container);
    const openTrace = vi.fn();
    act(() =>
      root.render(
        <TraceDrawerProvider value={{ openTrace }}>
          <FullReasoningPanel open onClose={() => undefined} thread={thread} scopeEntryKey="thought:t1" />
        </TraceDrawerProvider>,
      ),
    );
    expect(container.textContent).toContain("I will call the document tree tool.");
    expect(container.textContent).not.toContain("List the files");
    const tool = container.querySelector<HTMLElement>('[data-trace-entry-key="tool:c1"]')!;
    expect(tool.textContent).toContain("rework.chatTrace.toolStatus.failure");
    expect(tool.querySelector(".material-symbols-outlined")?.textContent).toBe("menu_book");
    expect(tool.querySelector('[class*="dot_"]')).toBeNull();
    act(() => tool.click());
    expect(openTrace).toHaveBeenCalledWith({ kind: "combo", call, result });
    act(() => root.unmount());
  });

  it("keeps focus in the reasoning panel if a pending tool is replaced by a recorded skill load", () => {
    const call: ChatMessage = {
      ...base,
      rank: 2,
      channel: "tool_call",
      parts: [{ type: "tool_call", call_id: "skill", name: "load_skill", args: {} }],
    };
    const loaded: ChatMessage = {
      ...base,
      rank: 3,
      role: "system",
      channel: "system_note",
      parts: [],
      metadata: { extras: { skill_load: { name: "glossary", origin: "agent", load_id: "skill" } } },
    };
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const render = (messages: ChatMessage[]) =>
      act(() =>
        root.render(<FullReasoningPanel open onClose={() => undefined} thread={toThreadMessages(messages, true)} />),
      );
    render([...MESSAGES, call]);
    const row = container.querySelector<HTMLElement>('[data-trace-entry-key="tool:skill"]')!;
    row.focus();
    render([...MESSAGES, call, loaded]);
    expect(container.querySelector('[data-trace-entry-key="tool:skill"]')).toBeNull();
    expect(document.activeElement).toBe(
      container.querySelector('input[aria-label="chatbot.fullReasoning.hideRestatements"]'),
    );
    act(() => root.unmount());
    container.remove();
  });

  // `messages` changes on every streamed token; a closed panel must not pay for it.
  it("does not compute the reasoning while closed", () => {
    computed.calls = 0;
    render(false);
    expect(computed.calls).toBe(0);
  });

  // The drawer still shows its content during the close animation: emptying it
  // on close flashed the empty state and disabled the copy action on the way out.
  it("keeps the last reasoning on screen once closed, without recomputing it", () => {
    const container = document.createElement("div");
    const root = createRoot(container);
    const mount = (open: boolean, messages: ChatMessage[]) =>
      act(() =>
        root.render(
          <FullReasoningPanel open={open} onClose={() => undefined} thread={toThreadMessages(messages, false)} />,
        ),
      );

    mount(true, MESSAGES);
    computed.calls = 0;
    mount(false, [...MESSAGES]);

    expect(container.textContent).toContain("I will call the document tree tool.");
    expect(container.textContent).not.toContain("chatbot.fullReasoning.empty");
    expect(computed.calls).toBe(0);
    act(() => root.unmount());
  });
});
