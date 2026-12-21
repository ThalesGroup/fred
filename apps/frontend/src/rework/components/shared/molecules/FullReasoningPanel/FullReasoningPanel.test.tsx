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
vi.mock("../../../../../common/config", () => ({ getConfig: () => ({ frontend_basename: "/fred" }) }));
vi.mock("../MermaidBlock/MermaidBlock", () => ({ MermaidBlock: () => null }));
vi.mock("../MindMapBlock", () => ({ MindMapBlock: () => null }));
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
  renderToStaticMarkup(<FullReasoningPanel open={open} onClose={() => undefined} messages={messages} />);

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
    act(() => root.render(<FullReasoningPanel open onClose={() => undefined} messages={[...MESSAGES, repeated]} />));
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
      act(() => root.render(<FullReasoningPanel open={open} onClose={() => undefined} messages={messages} />));

    mount(true, MESSAGES);
    computed.calls = 0;
    mount(false, [...MESSAGES]);

    expect(container.textContent).toContain("I will call the document tree tool.");
    expect(container.textContent).not.toContain("chatbot.fullReasoning.empty");
    expect(computed.calls).toBe(0);
    act(() => root.unmount());
  });
});

it("does not navigate model-invented reasoning links", () => {
  const html = render(true, [
    MESSAGES[0],
    {
      ...MESSAGES[1],
      parts: [{ type: "text", text: "[Invented](/team/x/managed-chat/id) [Web](https://example.com)" }],
    },
  ]);
  const doc = document.createElement("div");
  doc.innerHTML = html;
  expect(doc.textContent).toContain("Invented");
  const links = doc.querySelectorAll("a");
  expect(links).toHaveLength(1);
  expect(links[0].href).toBe("https://example.com/");
  expect(links[0].target).toBe("_blank");
});
