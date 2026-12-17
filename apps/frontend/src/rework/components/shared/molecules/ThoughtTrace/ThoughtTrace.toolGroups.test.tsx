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

function reasoning(id: string, text: string): ChatMessage {
  return {
    ...message("thought", [{ type: "text", text }]),
    metadata: { extras: { thought_id: id, source: "model_native" } },
  };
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
    const retry = reasoning("retry", "Try a narrower query");
    const messages = [call("a1"), result("a1", false), retry, call("a2")];
    show(messages);
    expect(groupButton().getAttribute("aria-label")).toContain("2 attempts");
    expect(groupButton().querySelector('[class*="dot_active"]')).not.toBeNull();
    expect(host.querySelector('[class*="dot_error"]')).toBeNull();

    const nextTool = call("b", "get_summary");
    show([...messages, nextTool, result("b", true)]);
    expect(groupButton().querySelector('[class*="dot_active"]')).not.toBeNull();

    show([...messages, nextTool, result("b", true), result("a2", false), call("a3")]);
    expect(groupButton().querySelector('[class*="dot_error"]')).not.toBeNull();
    expect(host.querySelectorAll("button[aria-controls]")).toHaveLength(1);
    expect(host.querySelectorAll('[role="button"]')).toHaveLength(2);
  });

  it("keeps retry reasoning in the collapsed group before the next attempt starts", () => {
    const intro = reasoning("intro", "Start with the exact reference.");
    const retry = reasoning("retry", "Use a date filter for the next search.");
    const adjustment = reasoning("adjustment", "Check the archived records as well.");
    const firstAttempt = [intro, call("a1"), result("a1", false)];

    show(firstAttempt);
    const group = host.querySelector('[role="button"]')!.parentElement!;
    const planning = host.querySelector('button[aria-label="Start with the exact reference."]');
    expect(planning).not.toBeNull();
    expect(group.contains(planning)).toBe(false);

    show([...firstAttempt, retry]);
    const toggle = groupButton();
    expect(toggle.parentElement).toBe(group);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(host.textContent).not.toContain("Use a date filter");
    act(() => toggle.click());
    const details = document.getElementById(toggle.getAttribute("aria-controls") ?? "")!;
    const retryRow = details.querySelector<HTMLButtonElement>(
      'button[aria-label="Use a date filter for the next search."]',
    )!;
    expect(retryRow).not.toBeNull();
    retryRow.focus();

    show([...firstAttempt, retry, call("a2"), result("a2", false), adjustment, call("a3"), result("a3", true)]);
    expect(groupButton()).toBe(toggle);
    expect(document.activeElement).toBe(retryRow);
    const blocks = [...details.querySelectorAll('button, [role="button"]')].map((row) => row.textContent);
    expect(blocks).toEqual([
      expect.stringContaining("Failed"),
      expect.stringContaining("Use a date filter"),
      expect.stringContaining("Failed"),
      expect.stringContaining("Check the archived records"),
      expect.stringContaining("Success"),
    ]);
    act(() => retryRow.click());
    expect(openTrace).toHaveBeenLastCalledWith({ kind: "solo", message: retry });
    act(() => toggle.click());
    expect(host.textContent).not.toContain("Check the archived records");
  });

  it.each(["header", "attempt", "reasoning"] as const)(
    "shows reasoning between different tools and preserves focus from the %s",
    (focusedRow) => {
      const transition = reasoning("transition", "Switch to the summary tool to compare the sources.");
      const messages = [call("a1"), result("a1", false), transition];
      show(messages);
      const toggle = groupButton();
      expect(host.textContent).not.toContain("Switch to the summary tool");
      const reasonSelector = 'button[aria-label="Switch to the summary tool to compare the sources."]';
      if (focusedRow === "header") {
        toggle.focus();
      } else {
        act(() => toggle.click());
        const selector = focusedRow === "attempt" ? '[role="button"]' : reasonSelector;
        host.querySelector<HTMLElement>(selector)!.focus();
      }

      show([...messages, call("b", "get_summary")]);
      const [first, second] = host.querySelectorAll('[role="button"]');
      const transitionRow = host.querySelector(reasonSelector);
      expect(transitionRow).not.toBeNull();
      expect(first?.parentElement?.nextElementSibling).toBe(transitionRow);
      expect(transitionRow?.nextElementSibling).toBe(second?.parentElement);
      expect(document.activeElement).toBe(focusedRow === "reasoning" ? transitionRow : first);
    },
  );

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
    const afterTodo = reasoning("todo-plan", "I will look up the next record now.");
    show([call("a1"), result("a1", false), todo, result("todo", true), afterTodo, call("a2"), result("a2", true)]);
    expect(host.querySelectorAll("button[aria-controls]")).toHaveLength(0);
    expect(host.querySelectorAll('[role="button"]')).toHaveLength(2);
    expect(host.querySelector('[class*="dot_error"]')).not.toBeNull();
    const preview = host.querySelector<HTMLButtonElement>('button[aria-label="I will look up the next record now."]')!;
    expect(preview).not.toBeNull();
    expect(preview.previousElementSibling?.querySelector('[class*="dot_error"]')).toBeTruthy();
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
