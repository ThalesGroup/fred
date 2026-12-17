// @vitest-environment jsdom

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

import { act } from "react";
import type { ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../../../../locales/en/translation.json";
import type { ChatMessage } from "../../../../../slices/runtime/runtimeOpenApi";
import { ThoughtTrace } from "./ThoughtTrace";
import { TraceDrawerProvider } from "./traceDrawerContext";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: { count?: number }) => {
      const { toolAttempts_other: attempts, toolStatus: statuses } = en.rework.chatTrace;
      if (key === "rework.chatTrace.toolAttempts") return attempts.replace("{{count}}", String(values?.count));
      const status = key.slice("rework.chatTrace.toolStatus.".length) as keyof typeof statuses;
      return key.startsWith("rework.chatTrace.toolStatus.") ? (statuses[status] ?? key) : key;
    },
  }),
}));

vi.mock("@shared/atoms/Icon/Icon", () => ({ default: () => null }));

function message(channel: ChatMessage["channel"], parts: ChatMessage["parts"]): ChatMessage {
  return {
    session_id: "session",
    exchange_id: "turn",
    rank: 0,
    timestamp: "2026-01-01T00:00:00.000Z",
    role: channel === "tool_result" ? "tool" : "assistant",
    channel,
    parts,
  };
}

function call(callId: string, name = "lookup_record") {
  return message("tool_call", [{ type: "tool_call", call_id: callId, name, args: { query: callId } }]);
}

function result(callId: string, ok: boolean) {
  return message("tool_result", [{ type: "tool_result", call_id: callId, ok, content: "result" }]);
}

describe("chat tool groups", () => {
  const openTrace = vi.fn();
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    openTrace.mockClear();
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  function show(messages: ChatMessage[], props?: Partial<ComponentProps<typeof ThoughtTrace>>) {
    act(() =>
      root.render(
        <TraceDrawerProvider value={{ openTrace }}>
          <ThoughtTrace messages={messages} alwaysExpanded groupToolAttempts {...props} />
        </TraceDrawerProvider>,
      ),
    );
  }

  function groupButton() {
    const button = host.querySelector<HTMLButtonElement>("button[aria-controls]");
    if (!button) throw new Error("Missing tool group");
    return button;
  }

  it("keeps a failed group green through reasoning and until its last parallel result arrives", () => {
    const reasoning = {
      ...message("thought", [{ type: "text", text: "Try a narrower query" }]),
      metadata: { extras: { thought_id: "retry-reasoning", source: "model_native" } },
    };
    const messages = [call("a1"), result("a1", false), reasoning, call("a2")];
    show(messages);
    expect(groupButton().getAttribute("aria-label")).toContain("2 attempts");
    expect(groupButton().querySelector('[class*="dot_active"]')).not.toBeNull();
    expect(host.textContent).toContain("Try a narrower query");
    expect(host.querySelector('[class*="dot_error"]')).toBeNull();

    const nextTool = call("b", "get_summary");
    show([...messages, nextTool, result("b", true)]);
    expect(groupButton().querySelector('[class*="dot_active"]')).not.toBeNull();

    show([...messages, nextTool, result("b", true), result("a2", false), call("a3")]);
    expect(groupButton().querySelector('[class*="dot_error"]')).not.toBeNull();
    expect(host.querySelectorAll("button[aria-controls]")).toHaveLength(1);
    expect(host.querySelectorAll('[role="button"]')).toHaveLength(2);
  });

  it("closes the last group on turn end and preserves an approval pause", () => {
    const messages = [call("a1"), result("a1", false), call("a2"), result("a2", false)];
    show(messages, { done: true });
    expect(groupButton().querySelector('[class*="dot_error"]')).not.toBeNull();

    show([call("approval", "save_record"), ...messages], { done: true, pendingToolCallIds: ["approval"] });
    expect(groupButton().querySelector('[class*="dot_active"]')).not.toBeNull();
    expect(host.textContent).toContain("rework.chatTrace.awaitingConfirmation");
  });

  it("uses a skill load as a separate activity between calls to the same tool", () => {
    const skillLoaded = {
      ...message("system_note", []),
      metadata: { extras: { skill_load: { name: "glossary", origin: "agent", load_id: "skill" } } },
    };
    show([
      call("a1"),
      result("a1", false),
      call("skill", "load_skill"),
      skillLoaded,
      result("skill", true),
      call("a2"),
    ]);
    expect(host.querySelectorAll("button[aria-controls]")).toHaveLength(0);
    expect(host.querySelector('[class*="dot_error"]')).not.toBeNull();
    expect(host.textContent).toContain("chatbot.skills.loaded");
  });

  it("closes a group when the next tool is displayed in the task list", () => {
    const todo = message("tool_call", [
      {
        type: "tool_call",
        call_id: "todo",
        name: "write_todos",
        args: { todos: [{ content: "Check data", status: "in_progress" }] },
      },
    ]);
    show([call("a1"), result("a1", false), todo, result("todo", true), call("a2"), result("a2", true)]);
    expect(host.querySelectorAll("button[aria-controls]")).toHaveLength(0);
    expect(host.querySelectorAll('[role="button"]')).toHaveLength(2);
    expect(host.querySelector('[class*="dot_error"]')).not.toBeNull();
  });

  it("keeps keyboard focus on a call when the next attempt turns it into a group", () => {
    const first = call("a1");
    show([first, result("a1", false)]);
    const singleton = host.querySelector<HTMLElement>('[role="button"]');
    singleton?.focus();
    expect(document.activeElement).toBe(singleton);

    show([first, result("a1", false), call("a2")]);
    expect(document.activeElement).toBe(groupButton());
  });

  it("opens each original attempt with a text status and opens a single call directly", () => {
    const failed = call("a1");
    const succeeded = call("a2");
    const single = call("b", "get_summary");
    show([failed, result("a1", false), succeeded, result("a2", true), single, result("b", true)], { done: true });

    const group = groupButton();
    expect(group.querySelector('[class*="dot_ok"]')).not.toBeNull();
    expect(group.getAttribute("aria-expanded")).toBe("false");
    act(() => group.click());
    expect(group.getAttribute("aria-expanded")).toBe("true");
    const attempts = host.querySelectorAll<HTMLElement>('[role="button"]');
    expect(attempts[0].textContent).toContain("Failed");
    expect(attempts[1].textContent).toContain("Success");
    expect(host.querySelector('[class*="dot_error"]')).toBeNull();
    act(() => attempts[0].click());
    act(() => attempts[1].click());
    act(() => attempts[2].click());
    expect(openTrace.mock.calls.map(([entry]) => entry.call)).toEqual([failed, succeeded, single]);
  });

  it("shows cancellation separately and reveals a searched attempt in history", () => {
    const cancelled = {
      ...result("a2", false),
      metadata: { extras: { cancelled_by_user: true } },
    };
    show([call("a1"), result("a1", false), call("a2"), cancelled], {
      done: true,
      searchMatchCall: { callId: "a2", key: "history" },
    });
    expect(groupButton().getAttribute("aria-expanded")).toBe("true");
    expect(host.querySelector('[class*="dot_error"]')).toBeNull();
    expect(host.textContent).toContain("Cancelled");
  });
});
