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
      const { toolAttempts_other: attempts, toolStatus: statuses, toolLabels } = en.rework.chatTrace;
      const documents = toolLabels.capabilities.documents;
      if (key === "rework.chatTrace.toolAttempts") return attempts.replace("{{count}}", String(values?.count));
      if (key === "rework.chatTrace.thinking") return en.rework.chatTrace.thinking;
      const documentPrefix = "rework.chatTrace.toolLabels.capabilities.documents.";
      if (key.startsWith(documentPrefix)) {
        return documents[key.slice(documentPrefix.length) as keyof typeof documents] ?? key;
      }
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
    vi.restoreAllMocks();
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
    const button = host.querySelector<HTMLButtonElement>("button[data-trace-entry-key][aria-controls]");
    if (!button) throw new Error("Missing tool group");
    return button;
  }

  it("animates Thinking before the first tool and leaves the completed summary static", () => {
    const active = { alwaysExpanded: false };
    const start = Date.parse("2026-01-01T00:00:00.000Z");
    const now = vi.spyOn(Date, "now").mockReturnValue(start);
    const letters = () => [...host.querySelectorAll<HTMLSpanElement>('[class*="activityLetter"]')];
    const delays = () => letters()[0].style.animationDelay.split(",").map(Number.parseFloat);

    show([], active);
    expect(
      letters()
        .map((letter) => letter.textContent)
        .join(""),
    ).toBe(en.rework.chatTrace.thinking);
    expect(delays()).toEqual([0, 500]);

    now.mockReturnValue(start + 1100);
    const thought = reasoning("intro", "Inspect the document.");
    show([thought], active);
    expect(host.querySelector('button[data-tour="chat-trace"]')).not.toBeNull();
    expect(
      letters()
        .map((letter) => letter.textContent)
        .join(""),
    ).toBe(en.rework.chatTrace.thinking);
    expect(delays()).toEqual([-1100, -600]);

    now.mockReturnValue(start + 1400);
    const tool = { ...call("read", "read_document"), timestamp: new Date(start + 1400).toISOString() };
    show([thought, tool], active);
    expect(
      letters()
        .map((letter) => letter.textContent)
        .join(""),
    ).toBe("Reading a document");
    expect(delays()).toEqual([0, 500]);

    show([thought, tool, result("read", true)], { ...active, done: true });
    expect(letters()).toHaveLength(0);
    expect(host.querySelector('[aria-live="polite"]')?.textContent).toBe("rework.chatTrace.summaryTools");
  });

  it("reveals the last tool started and keeps the same letters through retries and late results", () => {
    const first = call("read-1", "read_document");
    const retry = call("read-2", "read_document");
    const overlap = call("summarize", "summarize_document");
    const active = { alwaysExpanded: false };
    const status = () => host.querySelector('[aria-live="polite"]')!;
    const disclosure = () => host.querySelector<HTMLButtonElement>('button[data-tour="chat-trace"]')!;
    const letters = () => [...disclosure().querySelectorAll<HTMLSpanElement>('[class*="activityLetter"]')];

    show([first], active);
    const toggle = disclosure();
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.getAttribute("aria-labelledby")).toBe(status().id);
    expect(document.getElementById(toggle.getAttribute("aria-controls")!)?.hidden).toBe(true);
    expect(status().textContent).toBe("Reading a document");
    const firstLetters = letters();
    expect(firstLetters.map((letter) => letter.textContent)).toEqual(Array.from("Reading a document"));
    toggle.focus();

    const calls = [first, result("read-1", false), reasoning("retry", "Read the next page."), retry];
    show(calls, active);
    expect(letters()[0]).toBe(firstLetters[0]);
    expect(status().textContent).toBe("Reading a document");

    show([...calls, overlap], active);
    const nextLetters = letters();
    expect(nextLetters[0]).not.toBe(firstLetters[0]);
    expect(status().textContent).toBe("Summarizing a document");
    expect(document.activeElement).toBe(toggle);

    show([...calls, overlap, result("read-2", true), first], active);
    expect(letters()[0]).toBe(nextLetters[0]);
    expect(status().textContent).toBe("Summarizing a document");

    show([...calls, overlap, call("extract", "extract_from_document")], active);
    const longLabel = letters();
    expect(longLabel.map((letter) => letter.textContent)).toEqual(Array.from("Extracting information from a document"));
    const revealDelay = (letter: HTMLSpanElement) => Number.parseFloat(letter.style.animationDelay);
    expect(revealDelay(longLabel[longLabel.length - 1]) - revealDelay(longLabel[0])).toBeLessThanOrEqual(432);
  });

  it("keeps a readable reasoning beginning under the collapsed turn and restores all reasoning among its calls", () => {
    const active = { alwaysExpanded: false };
    const intro = reasoning("intro", "Inspect the attached documents.");
    const row = (id: string) => host.querySelector<HTMLButtonElement>(`[data-trace-entry-key="thought:${id}"]`);
    const header = () => host.querySelector<HTMLButtonElement>('button[data-tour="chat-trace"]')!;

    show([intro], active);
    expect(row("intro")?.textContent).toContain("Inspect the attached documents.");
    expect(header().getAttribute("aria-expanded")).toBe("false");
    const previewControl = row("intro")!;
    expect(previewControl.dataset.focusReturnId).toBe(header().id);
    previewControl.focus();

    const first = [intro, call("a1"), result("a1", true)];
    const empty = {
      ...reasoning("between-1", ""),
      metadata: { extras: { thought_id: "between-1", source: "model_native", streaming_delta: true } },
    };
    show([...first, empty], active);
    expect(row("intro")).toBe(document.activeElement);
    expect(row("between-1")).toBeNull();

    const betweenFirst = reasoning("between-1", "The first document covers the northern region.");
    show([...first, betweenFirst], active);
    expect(row("intro")).toBeNull();
    expect(row("between-1")).toBe(previewControl);
    expect(row("between-1")).toBe(document.activeElement);

    const betweenSecond = reasoning("between-2", "The next document contains the southern region.");
    const opening = `Opening details. ${"Earlier material. ".repeat(100)}`;
    const streaming = {
      ...reasoning("last", opening),
      metadata: { extras: { thought_id: "last", source: "model_native", streaming_delta: true } },
    };
    const previousMessages = [
      ...first,
      betweenFirst,
      call("a2"),
      result("a2", true),
      betweenSecond,
      call("a3"),
      result("a3", true),
    ];
    show([...previousMessages, streaming], active);
    const initialPreview = row("last")?.textContent;
    const initialLabel = row("last")?.getAttribute("aria-label");
    expect(initialPreview).toContain("Opening details.");
    expect(initialLabel).toContain("Opening details.");

    const latest = {
      ...streaming,
      parts: [{ type: "text" as const, text: `${opening}Verify the totals now.` }],
    };
    const messages = [...previousMessages, latest];
    show(messages, active);
    expect(row("between-1")).toBeNull();
    expect(row("between-2")).toBeNull();
    expect(row("last")?.textContent).toBe(initialPreview);
    expect(row("last")?.textContent).not.toContain("Verify the totals now.");
    expect(row("last")?.getAttribute("aria-label")).toBe(initialLabel);
    expect(row("last")).toBe(document.activeElement);
    act(() => row("last")!.click());
    expect(openTrace).toHaveBeenLastCalledWith({ kind: "solo", message: latest });

    act(() => header().click());
    const macro = groupButton();
    expect(host.querySelectorAll('[data-trace-entry-key="thought:last"]')).toHaveLength(1);
    act(() => macro.click());
    const details = document.getElementById(macro.getAttribute("aria-controls")!)!;
    const blocks = [...details.querySelectorAll("button, [role='button']")].map((control) => control.textContent);
    expect(blocks).toEqual([
      expect.stringContaining("Success"),
      expect.stringContaining("The first document covers the northern region."),
      expect.stringContaining("Success"),
      expect.stringContaining("The next document contains the southern region."),
      expect.stringContaining("Success"),
      expect.stringContaining("Opening details."),
    ]);
    expect(host.querySelectorAll('[data-trace-entry-key="thought:last"]')).toHaveLength(1);

    act(() => header().click());
    expect(row("between-1")).toBeNull();
    expect(host.querySelectorAll('[data-trace-entry-key="thought:last"]')).toHaveLength(1);
    const approval = call("approval", "save_record");
    show([...messages, approval], { ...active, done: true, pendingToolCallIds: ["approval"] });
    expect(row("last")?.textContent).toContain("Opening details.");
    expect(header().getAttribute("aria-expanded")).toBe("false");
    expect(host.querySelector('[aria-live="polite"]')?.textContent).toBe("Awaiting confirmation");
    row("last")!.focus();

    show([...messages, approval, result("approval", true)], { ...active, done: true });
    expect(row("last")).toBeNull();
    expect(document.activeElement).toBe(header());
  });

  it("keeps consecutive calls from one tool batch together with their recorded reasoning", () => {
    show([
      reasoning("before", "Read the three images in this batch."),
      call("a1"),
      call("a2"),
      call("a3"),
      result("a1", true),
      result("a2", true),
      result("a3", true),
      reasoning("after", "The three images have been read."),
    ]);
    const macro = groupButton();
    act(() => macro.click());
    const details = document.getElementById(macro.getAttribute("aria-controls")!)!;
    expect(
      [...details.querySelectorAll("[data-trace-entry-key]")].map((row) => row.getAttribute("data-trace-entry-key")),
    ).toEqual(["tool:a1", "tool:a2", "tool:a3", "thought:after"]);
    expect(host.querySelectorAll('[data-trace-entry-key^="thought:"]')).toHaveLength(2);
  });

  it("cascades the wave through the running attempt when details open late", () => {
    const first = call("first");
    const start = Date.parse(first.timestamp);
    const now = vi.spyOn(Date, "now").mockReturnValue(start);
    const glyphs = '[class*="activityLetter"]';
    const delays = (row: ParentNode) =>
      row.querySelector<HTMLSpanElement>(glyphs)!.style.animationDelay.split(",").map(Number.parseFloat);
    const period = (row: ParentNode) =>
      row.querySelector<HTMLSpanElement>(glyphs)!.parentElement!.style.getPropertyValue("--wave-period");

    show([first]);
    const header = host.querySelector<HTMLElement>('[class*="header"]')!;
    const standalone = host.querySelector<HTMLElement>('[role="button"]')!;
    const [, headerWave] = delays(header);
    expect(delays(standalone)[1] - headerWave).toBe(155);
    expect(period(header)).toBe("2200ms");

    const retry = { ...call("retry"), timestamp: new Date(start + 1200).toISOString() };
    const messages = [first, result("first", false), retry];
    now.mockReturnValue(start + 1200);
    show(messages);
    const group = groupButton();
    expect(delays(group)[1] + 1200 - headerWave).toBe(155);
    expect(period(group)).toBe(period(header));

    now.mockReturnValue(start + 1600);
    act(() => group.click());
    const [failed, running] = host.querySelectorAll<HTMLElement>('[role="button"]');
    expect(failed.textContent).toContain("Failed");
    expect(failed.querySelector(glyphs)).toBeNull();
    const [reveal, wave] = delays(running);
    expect(reveal).toBeLessThan(0);
    expect(wave + 1600 - headerWave - 2200).toBe(310);
    expect(period(running)).toBe(period(header));

    show([...messages, result("retry", true)]);
    expect(group.querySelector(glyphs)).toBeNull();
    expect(running.querySelector(glyphs)).toBeNull();
    expect(header.querySelector(glyphs)).not.toBeNull();
  });

  it.each([
    ["Failed", result("only", false)],
    ["Success", result("only", true)],
    ["Cancelled", { ...result("only", false), metadata: { extras: { cancelled_by_user: true } } }],
  ])("shows %s on a settled standalone attempt while the tool can still retry", (status, toolResult) => {
    show([call("only", "web_search"), toolResult]);
    const row = host.querySelector<HTMLElement>('[role="button"]')!;
    expect(row.getAttribute("aria-label")).toContain(status);
    expect(row.textContent).toContain(status);
    expect(row.querySelector('[class*="index"]')).toBeNull();
    expect(row.querySelector('[class*="dot_active"]')).not.toBeNull();
    expect(row.querySelector('[class*="activityLetter"]')).toBeNull();
  });

  it("shows approval and completion summaries while an opened turn stays open", () => {
    const approval = call("approval", "summarize_document");
    const active = { alwaysExpanded: false };
    show([approval], active);
    const toggle = host.querySelector<HTMLButtonElement>('button[data-tour="chat-trace"]')!;
    act(() => toggle.click());

    const status = host.querySelector('[aria-live="polite"]')!;
    show([approval], { ...active, done: true, pendingToolCallIds: ["approval"] });
    expect(status.textContent).toBe("Awaiting confirmation");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(host.querySelector('[class*="activityLetter"]')).toBeNull();

    show([approval], { ...active, done: true });
    expect(status.textContent).toBe("rework.chatTrace.summaryTools");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
  });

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
    expect(groupButton().textContent).toContain("Failed");
    expect(host.querySelectorAll("button[aria-controls]")).toHaveLength(1);
    expect(host.querySelectorAll('[role="button"]')).toHaveLength(2);
  });

  it("shows each retry reasoning block once in the collapsed and expanded layouts", () => {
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
    const details = document.getElementById(toggle.getAttribute("aria-controls") ?? "")!;
    expect(details.hidden).toBe(true);
    const collapsedPreview = group.nextElementSibling as HTMLButtonElement;
    expect(collapsedPreview.textContent).toContain("Use a date filter");
    collapsedPreview.focus();
    act(() => toggle.click());
    const retryRow = details.querySelector<HTMLButtonElement>(
      'button[aria-label="Use a date filter for the next search."]',
    )!;
    expect(retryRow).not.toBeNull();
    expect(host.querySelectorAll('[data-trace-entry-key="thought:retry"]')).toHaveLength(1);
    expect(document.activeElement).toBe(retryRow);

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
    expect(host.querySelector("[data-trace-preview-for]")).toBeNull();
    expect(host.querySelectorAll('[data-trace-entry-key="thought:adjustment"]')).toHaveLength(1);
    act(() => retryRow.click());
    expect(openTrace).toHaveBeenLastCalledWith({ kind: "solo", message: retry });
    act(() => toggle.click());
    expect(details.hidden).toBe(true);
    expect(group.nextElementSibling?.textContent).toContain("Check the archived records");
    expect(host.querySelectorAll('[data-trace-entry-key="thought:adjustment"]')).toHaveLength(1);
    expect(host.textContent).not.toContain("Use a date filter");
  });

  it("streams the latest reasoning in the current group layout", () => {
    const previous = reasoning("previous", "Inspect the headers first.");
    const messages = [call("a1"), result("a1", false), previous, call("a2"), result("a2", false)];
    const streaming = (text: string) => ({
      ...reasoning("stream", text),
      metadata: { extras: { thought_id: "stream", source: "model_native", streaming_delta: true } },
    });

    show(messages);
    const toggle = groupButton();
    const previousPreview = toggle.parentElement!.nextElementSibling as HTMLElement;
    previousPreview.focus();
    show([...messages, streaming("")]);
    expect(toggle.parentElement?.nextElementSibling).toBe(previousPreview);

    show([...messages, streaming("Check archived rows")]);
    const preview = toggle.parentElement!.nextElementSibling!;
    expect(preview.textContent).toContain("Check archived rows");
    expect(preview.querySelector('[class*="marker"]')).toBeNull();
    expect(document.activeElement).toBe(preview);

    show([...messages, streaming("Check archived rows as well.")]);
    expect(toggle.parentElement?.nextElementSibling).toBe(preview);
    expect(preview.textContent).toContain("Check archived rows as well.");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    act(() => toggle.click());
    const details = document.getElementById(toggle.getAttribute("aria-controls") ?? "")!;
    const streamedReasoning = details.querySelector('button[aria-label="Check archived rows as well."]');
    expect(streamedReasoning?.querySelector('[class*="marker"]')).toBeNull();
    expect(streamedReasoning?.textContent).toContain("Check archived rows as well.");
    expect(host.querySelectorAll('[data-trace-entry-key="thought:stream"]')).toHaveLength(1);

    show([...messages, reasoning("stream", "Check archived rows as well for the missing records.")], { done: true });
    expect(streamedReasoning?.textContent).toContain("missing records");
    expect(host.querySelector("[data-trace-preview-for]")).toBeNull();
    expect(details.textContent).toContain("Inspect the headers first.");
  });

  it("opens the latest block even when it repeats earlier reasoning", () => {
    const text = "Compare the rows in the archived workbook.";
    const latest = reasoning("latest", text);
    show([call("a1"), result("a1", false), reasoning("earlier", text), call("a2"), result("a2", true), latest], {
      done: true,
    });

    const preview = groupButton().parentElement!.nextElementSibling as HTMLElement;
    expect(preview.textContent).toContain(text);
    act(() => preview.click());
    expect(openTrace).toHaveBeenLastCalledWith({ kind: "solo", message: latest });
  });

  it("shows a repeated block while it streams and keeps focus on the timeline preview", () => {
    const text = "Check all sources in the company database.";
    const earlier = reasoning("planning", text);
    const retry = reasoning("retry", "Use a different join.");
    const messages = [earlier, call("a1"), result("a1", false), retry, call("a2"), result("a2", false)];
    show(messages);
    const toggle = groupButton();
    (toggle.parentElement!.nextElementSibling as HTMLElement).focus();

    const latest = {
      ...reasoning("stream", text),
      metadata: { extras: { thought_id: "stream", source: "model_native", streaming_delta: true } },
    };
    show([...messages, latest]);
    const preview = toggle.parentElement!.nextElementSibling as HTMLElement;
    expect(preview.textContent).toContain(text);
    expect(preview.querySelector('[class*="marker"]')).toBeNull();
    expect(document.activeElement).toBe(preview);
    act(() => preview.click());
    expect(openTrace).toHaveBeenLastCalledWith({ kind: "solo", message: latest });
  });

  it.each(["header", "attempt", "reasoning"] as const)(
    "shows reasoning between different tools and preserves focus from the %s",
    (focusedRow) => {
      const transition = reasoning("transition", "Switch to the summary tool to compare the sources.");
      const messages = [call("a1"), result("a1", false), transition];
      show(messages);
      const toggle = groupButton();
      const reasonSelector = 'button[aria-label="Switch to the summary tool to compare the sources."]';
      const preview = toggle.parentElement!.nextElementSibling;
      expect(preview?.matches(reasonSelector)).toBe(true);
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
      if (focusedRow === "header") expect(transitionRow).toBe(preview);
      expect(host.querySelectorAll(reasonSelector)).toHaveLength(1);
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
    expect(host.textContent).toContain("Awaiting confirmation");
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

  it("keeps the active tool name when its result moves out of the timeline", () => {
    const todo = message("tool_call", [
      {
        type: "tool_call",
        call_id: "todo",
        name: "write_todos",
        args: { todos: [{ content: "Check data", status: "in_progress" }] },
      },
    ]);
    const messages = [reasoning("plan", "List the next steps."), todo];
    const active = { alwaysExpanded: false };
    show(messages, active);
    const status = host.querySelector('[aria-live="polite"]')!;
    const label = status.textContent;
    expect(label).toBeTruthy();
    expect(label).not.toBe("rework.chatTrace.thinking");
    show([...messages, result("todo", true)], active);
    expect(status.textContent).toBe(label);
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
    expect(group.querySelector('[class*="index"]')).toBeNull();
    expect([...group.querySelectorAll('[class*="discriminator"]')].map((node) => node.textContent)).toEqual([
      "2 attempts",
      "Success",
    ]);
    expect(group.getAttribute("aria-expanded")).toBe("false");
    act(() => group.click());
    expect(group.getAttribute("aria-expanded")).toBe("true");
    const attempts = host.querySelectorAll<HTMLElement>('[role="button"]');
    expect(attempts[0].textContent).toContain("Failed");
    expect(attempts[1].textContent).toContain("Success");
    expect(attempts[0].querySelector('[class*="index"]')?.textContent).toBe("1");
    expect(attempts[1].querySelector('[class*="index"]')?.textContent).toBe("2");
    expect(attempts[2].querySelector('[class*="index"]')).toBeNull();
    expect(attempts[2].getAttribute("aria-label")).not.toMatch(/^\d+\./);
    expect(attempts[0].querySelector('[class*="toolStatus"]')?.previousElementSibling?.className).toContain("label");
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
    show([call("a1"), result("a1", false), reasoning("retry", "Use a narrower query."), call("a2"), cancelled], {
      done: true,
      searchMatchCall: { callId: "a2", key: "history" },
    });
    expect(groupButton().getAttribute("aria-expanded")).toBe("true");
    expect(host.querySelectorAll('[data-trace-entry-key="thought:retry"]')).toHaveLength(1);
    expect(host.querySelector("[data-trace-preview-for]")).toBeNull();
    expect(host.querySelector('[class*="dot_error"]')).toBeNull();
    expect(host.textContent).toContain("Cancelled");
  });

  it("resets the group disclosures when a search-opened trace closes", () => {
    const messages = [call("a1"), result("a1", false), call("a2"), result("a2", true)];
    const props = { done: true, alwaysExpanded: false };
    show(messages, { ...props, searchMatchCall: { callId: "a2", key: "history" } });
    const outer = host.querySelector<HTMLButtonElement>('button[data-tour="chat-trace"]')!;
    const group = groupButton();
    expect(group.getAttribute("aria-expanded")).toBe("true");
    act(() => group.click());
    act(() => group.click());
    expect(group.getAttribute("aria-expanded")).toBe("true");

    show(messages, props);
    expect(outer.getAttribute("aria-expanded")).toBe("false");
    act(() => outer.click());
    expect(groupButton().getAttribute("aria-expanded")).toBe("false");
  });
});
