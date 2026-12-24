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
import { createInstance } from "i18next";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../../../../locales/en/translation.json";
import type { ChatMessage } from "../../../../../slices/runtime/runtimeOpenApi";
import { ThoughtTrace } from "./ThoughtTrace";
import { TraceDrawerProvider } from "./traceDrawerContext";

const labels = createInstance();
beforeAll(async () => {
  await labels.init({ lng: "en", resources: { en: { translation: en } }, interpolation: { escapeValue: false } });
});

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      /^rework\.chatTrace\.(thinking|preparing|summary|activitySummary\.|toolLabels\.|toolStatus\.)/.test(key)
        ? labels.t(key, options)
        : key,
    i18n: labels,
  }),
}));

vi.mock("@shared/atoms/Icon/Icon", () => ({ default: ({ type }: { type: string }) => <span data-icon={type} /> }));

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

function result(callId: string, ok: boolean, latencyMs?: number, content = "result") {
  return message("tool_result", [{ type: "tool_result", call_id: callId, ok, content, latency_ms: latencyMs }]);
}

function reasoning(id: string, text: string): ChatMessage {
  return {
    ...message("thought", [{ type: "text", text }]),
    metadata: { extras: { thought_id: id, source: "model_native" } },
  };
}

describe("chat activity trace", () => {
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

  function show(
    messages: ChatMessage[],
    props?: Partial<ComponentProps<typeof ThoughtTrace>>,
    reasoningScope?: { entryKey: string },
  ) {
    act(() =>
      root.render(
        <TraceDrawerProvider value={{ openTrace, reasoningScope }}>
          <ThoughtTrace messages={messages} alwaysExpanded activityMode {...props} />
        </TraceDrawerProvider>,
      ),
    );
  }

  const header = () => host.querySelector<HTMLButtonElement>("button[aria-controls]")!;
  const reasoningAction = () =>
    host.querySelector<HTMLButtonElement>('button[aria-label="rework.chatTrace.openActivityReasoning"]')!;
  const toolRow = (id: string) => host.querySelector<HTMLElement>(`[data-trace-entry-key="tool:${id}"]`);
  const reasoningRow = (id: string) => host.querySelector<HTMLButtonElement>(`[data-trace-entry-key="thought:${id}"]`);
  const glyphs = '[class*="activityLetter"]';
  const animatedIcon = '[class*="activityIcon"]';
  const completedTitle = '[class*="completedTools"]';
  const waveDelay = (row: ParentNode) =>
    Number.parseFloat(row.querySelector<HTMLSpanElement>(glyphs)!.style.animationDelay.split(",")[1]);

  it("uses the file pencil and the current format without adding a trace entry", () => {
    const active = { alwaysExpanded: false };
    for (const format of ["PowerPoint", "Excel", "Word", "HTML", "diagram"] as const) {
      show([], { ...active, preparingContent: { kind: "preparing_content", format } });
      const label = format === "diagram" ? "Preparing the diagram" : `Preparing ${format} content`;
      expect(host.querySelector('[aria-live="polite"]')?.textContent).toBe(label);
      expect([...host.querySelectorAll(glyphs)].map((span) => span.textContent).join("")).toBe(label);
      expect(host.querySelector("[data-tool-run-id]")).toBeNull();
      expect(header()).toBeNull();
    }
    const pencil = host.querySelector("svg path")?.getAttribute("d");
    expect(pencil).toBeTruthy();
    expect(host.querySelector(`${animatedIcon} svg path`)).not.toBeNull();
  });

  it("shows preparation last in the open list without a clickable or saved call", () => {
    const read = call("read", "read_document");
    const messages = [read, result("read", true)];
    const start = Date.parse(read.timestamp);
    const now = vi.spyOn(Date, "now").mockReturnValue(start);
    const active = { alwaysExpanded: false };
    const preparingContent = { kind: "preparing_content", format: "PowerPoint", startedAt: read.timestamp } as const;
    show(messages, { ...active, preparingContent });
    const details = document.getElementById(header().getAttribute("aria-controls")!)!;
    expect(header().querySelector('[data-icon="expand_more"]')).not.toBeNull();
    expect(details.textContent).toBe("");
    const pencil = header().querySelector("svg path")?.getAttribute("d");
    const headerDelay = waveDelay(header());
    now.mockReturnValue(start + 900);
    act(() => header().click());
    const row = details.lastElementChild as HTMLElement;
    expect(row.previousElementSibling).toBe(toolRow("read"));
    expect(row.textContent).toBe("Preparing PowerPoint content");
    expect(row.querySelector(`${animatedIcon} svg path`)?.getAttribute("d")).toBe(pencil);
    expect(waveDelay(row) + 900 - headerDelay).toBe(155);
    expect(row.tabIndex).toBe(-1);
    expect(row.closest('button,[role="button"]')).toBeNull();
    expect(row.querySelector("button,[role=button],[tabindex]")).toBeNull();
    act(() => row.click());
    expect(openTrace).not.toHaveBeenCalled();
    expect(host.querySelectorAll("[data-trace-entry-key]")).toHaveLength(1);
    const withDeck = [...messages, call("deck", "build_presentation")];
    show(withDeck, { ...active, preparingContent });
    expect(details.lastElementChild).toBe(toolRow("deck"));
    expect(host.textContent).not.toContain("Preparing");
    act(() => toolRow("deck")!.click());
    expect(openTrace).toHaveBeenCalledTimes(1);
    show([...withDeck, result("deck", true)], { ...active, preparingContent, done: true });
    expect(details.children).toHaveLength(2);
    expect(host.textContent).not.toContain("Preparing");
  });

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
    const thinkingLetter = letters()[0];
    expect(thinkingLetter.parentElement?.previousElementSibling).toBeNull();

    now.mockReturnValue(start + 1100);
    const thought = reasoning("intro", "Inspect the document.");
    show([thought], active);
    expect(host.querySelector('button[data-tour="chat-trace"]')).not.toBeNull();
    expect(
      letters()
        .map((letter) => letter.textContent)
        .join(""),
    ).toBe(en.rework.chatTrace.thinking);
    expect(letters()[0]).toBe(thinkingLetter);
    expect(delays()).toEqual([0, 500]);

    now.mockReturnValue(start + 1400);
    const tool = { ...call("read", "read_document"), timestamp: new Date(start + 1400).toISOString() };
    show([thought, tool], active);
    expect(
      letters()
        .map((letter) => letter.textContent)
        .join(""),
    ).toBe("Reading a document");
    expect(delays()).toEqual([0, 500]);

    act(() => header().click());
    const details = () => document.getElementById(header().getAttribute("aria-controls")!)!;
    const liveClasses = details().className;
    expect(liveClasses).toContain("details");
    show([thought, tool, result("read", true)], { ...active, done: true });
    expect(details().className).toBe(liveClasses);
    expect(letters()).toHaveLength(0);
    expect(host.querySelector('[aria-live="polite"]')?.textContent).toBe("Read documents");
  });

  it("keeps counts and timing out of the chat trace, including expanded calls", () => {
    const messages = [
      call("excel", "create_spreadsheet"),
      result("excel", false, 300),
      call("retry", "create_spreadsheet"),
      result("retry", true, 200),
      call("ppt", "build_presentation"),
      result("ppt", true, 200, "Delivered: 'Budget.pptx', 3 slides."),
    ];
    show(messages, { done: true, alwaysExpanded: false });
    const title = "Created Excel and PowerPoint files";
    expect(host.querySelector('[aria-live="polite"]')?.textContent).toBe(title);
    expect(header().querySelector(completedTitle)?.textContent).toBe(title);
    expect(header().querySelector(animatedIcon)).toBeNull();
    expect(header().textContent).toBe(title);
    act(() => header().click());
    expect(header().textContent).toBe(title);
    expect(host.querySelectorAll("[data-trace-entry-key]")).toHaveLength(3);
    expect(host.querySelectorAll(completedTitle)).toHaveLength(1);
    expect(host.textContent).not.toMatch(/\d+ms/);
    act(() => header().click());
    expect(header().textContent).toBe(title);
  });

  it("shows only the latest active tool and keeps its letters through retries and late results", () => {
    const first = call("read-1", "read_document");
    const retry = call("read-2", "read_document");
    const overlap = call("summarize", "summarize_document");
    const active = { alwaysExpanded: false };
    const status = () => host.querySelector('[aria-live="polite"]')!;
    const disclosure = () => host.querySelector<HTMLButtonElement>('button[data-tour="chat-trace"]')!;
    const letters = (id: string) => [
      ...disclosure().querySelectorAll<HTMLSpanElement>(`[data-tool-run-id="${id}"] ${glyphs}`),
    ];

    show([first], active);
    const toggle = disclosure();
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.getAttribute("aria-labelledby")).toBe(status().id);
    expect(document.getElementById(toggle.getAttribute("aria-controls")!)?.hidden).toBe(true);
    expect(status().textContent).toBe("Reading a document");
    const firstLetters = letters("read-1");
    expect(firstLetters.map((letter) => letter.textContent)).toEqual(Array.from("Reading a document"));
    toggle.focus();

    const calls = [first, result("read-1", false), reasoning("retry", "Read the next page."), retry];
    show(calls, active);
    expect(letters("read-1")[0]).toBe(firstLetters[0]);
    expect(status().textContent).toBe("Reading a document");

    show([...calls, overlap], active);
    const nextLetters = letters("summarize");
    expect(letters("read-1")).toHaveLength(0);
    expect(nextLetters).not.toHaveLength(0);
    expect(status().textContent).toBe("Summarizing a document");
    expect(document.activeElement).toBe(toggle);

    show([...calls, overlap, result("read-2", true), first], active);
    expect(letters("read-1")).toHaveLength(0);
    expect(letters("summarize")[0]).toBe(nextLetters[0]);
    expect(status().textContent).toBe("Summarizing a document");

    show([...calls, overlap, call("extract", "extract_from_document")], active);
    const longLabel = letters("extract");
    expect(longLabel.map((letter) => letter.textContent)).toEqual(Array.from("Extracting information from a document"));
    const revealDelay = (letter: HTMLSpanElement) => Number.parseFloat(letter.style.animationDelay);
    expect(revealDelay(longLabel[longLabel.length - 1]) - revealDelay(longLabel[0])).toBeLessThanOrEqual(432);
  });

  it("shows one header and animates every parallel call in the open disclosure", () => {
    const read = call("read", "read_document");
    const start = Date.parse(read.timestamp);
    const now = vi.spyOn(Date, "now").mockReturnValue(start + 300);
    const summarize = { ...call("summary", "summarize_document"), timestamp: new Date(start + 300).toISOString() };
    const messages = [read, summarize];
    const active = { alwaysExpanded: false, replyTextVisible: true };
    const iconDelay = (row: ParentNode) =>
      Number.parseFloat(row.querySelector<HTMLSpanElement>(animatedIcon)!.style.animationDelay);
    const run = (id: string) => header().querySelector<HTMLElement>(`[data-tool-run-id="${id}"]`)!;
    show([read], active);
    const readWave = waveDelay(run("read"));
    expect(run("read").querySelector(`${animatedIcon} [data-icon="menu_book"]`)).not.toBeNull();
    expect(iconDelay(run("read"))).toBe(readWave - 55);
    expect(header().querySelector(completedTitle)).toBeNull();
    show(messages, active);
    expect(run("read")).toBeNull();
    expect(header().querySelectorAll("[data-tool-run-id]")).toHaveLength(1);
    expect(toolRow("read")).toBeNull();
    expect(toolRow("summary")).toBeNull();
    const summaryWave = waveDelay(run("summary"));
    const summaryLetter = run("summary").querySelector(glyphs);
    now.mockReturnValue(start + 800);
    act(() => header().click());
    expect(run("read")).toBeNull();
    expect(waveDelay(toolRow("read")!) + 500 - readWave).toBe(155);
    expect(waveDelay(toolRow("summary")!) + 500 - summaryWave).toBe(155);
    for (const id of ["read", "summary"]) {
      expect(iconDelay(toolRow(id)!)).toBe(waveDelay(toolRow(id)!) - 55);
    }
    show([...messages, result("read", true)], active);
    expect(run("read")).toBeNull();
    expect(toolRow("read")?.querySelector(glyphs)).toBeNull();
    expect(toolRow("read")?.querySelector(animatedIcon)).toBeNull();
    expect(toolRow("summary")?.querySelector(animatedIcon)).not.toBeNull();
    expect(run("summary").querySelector(glyphs)).toBe(summaryLetter);
    expect(toolRow("summary")?.querySelector(glyphs)).not.toBeNull();
    show([...messages, result("read", true), result("summary", true)], active);
    expect(host.querySelector(glyphs)).toBeNull();
    expect(host.querySelector(animatedIcon)).toBeNull();
  });

  it("uses the current call's label when parallel file reads serve different purposes", () => {
    const read = (id: string, path: string) =>
      message("tool_call", [{ type: "tool_call", call_id: id, name: "read_file", args: { file_path: path } }]);
    const instructions = read("skill", "/skills/meeting-minutes/references/model.md");
    const file = read("file", "/workspace/report.csv");
    const active = { alwaysExpanded: false };
    show([instructions, file], active);
    expect(host.querySelector('[aria-live="polite"]')?.textContent).toBe("Reading a file");
    show([instructions, file, result("file", true)], active);
    expect(host.querySelector('[aria-live="polite"]')?.textContent).toBe("Reading instructions");
  });

  it("sweeps the stable preview only while reasoning streams and uses it to open the activity", () => {
    const active = { alwaysExpanded: false };
    const intro = {
      ...reasoning("intro", "Inspect the attached documents."),
      metadata: { extras: { thought_id: "intro", source: "model_native", duration_ms: 1250 } },
    };
    show([intro], active);
    const preview = reasoningRow("intro")!;
    expect(preview.textContent).toBe("Inspect the attached documents.");
    const wave = () => preview.querySelector('[class*="previewWave"]');
    expect(wave()).toBeNull();
    expect(preview.id).toBeTruthy();
    expect(preview.dataset.focusReturnId).toBe(preview.id);
    expect(header()).toBeNull();
    preview.focus();

    const first = [intro, call("a1"), result("a1", false)];
    const opening = `Try another query. ${"Earlier material. ".repeat(100)}`;
    const stream = (text: string) => ({
      ...reasoning("retry", text),
      metadata: { extras: { thought_id: "retry", source: "model_native", streaming_delta: true } },
    });
    show([...first, stream("")], active);
    expect(reasoningRow("intro")).toBe(preview);
    show([...first, stream(opening)], active);
    expect(reasoningRow("retry")).toBe(preview);
    const sweep = wave();
    expect(sweep).not.toBeNull();
    expect(sweep!.childElementCount).toBe(0);
    const readableText = preview.textContent;
    const readableLabel = preview.getAttribute("aria-label");
    const latest = stream(`${opening}Verify the totals now.`);
    show([...first, latest], active);
    expect(wave()).toBe(sweep);
    expect(preview.textContent).toBe(readableText);
    expect(preview.getAttribute("aria-label")).toBe(readableLabel);
    expect(document.activeElement).toBe(preview);
    act(() => preview.click());
    expect(openTrace).toHaveBeenLastCalledWith({ kind: "solo", message: latest });
    expect(reasoningAction()).toBeNull();
    expect(preview.dataset.focusReturnId).toBe(header().id);
    act(() => header().click());
    expect(host.querySelectorAll('[data-trace-entry-key^="thought:"]')).toHaveLength(1);
    expect(reasoningRow("retry")).toBe(preview);
    expect(reasoningAction()).toBeNull();
    expect(wave()).toBe(sweep);
    expect(preview.dataset.focusReturnId).toBe(header().id);
    expect(toolRow("a1")!.compareDocumentPosition(preview) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    act(() => preview.click());
    expect(openTrace).toHaveBeenLastCalledWith({ kind: "solo", message: latest });
    expect(toolRow("a1")?.textContent).toContain("Failed");
    expect(header().getAttribute("aria-expanded")).toBe("true");
    act(() => header().click());
    expect(reasoningAction()).toBeNull();
    expect(reasoningRow("retry")).not.toBeNull();
    show([...first, reasoning("retry", opening)], active);
    expect(wave()).toBeNull();
    const approval = call("approval", "save_record");
    show([...first, latest, approval], { ...active, done: true, pendingToolCallIds: ["approval"] });
    expect(reasoningRow("retry")).not.toBeNull();
    expect(wave()).toBeNull();
    act(() => header().click());
    expect(reasoningAction()).toBeNull();
    reasoningRow("retry")!.focus();
    show([...first, latest, approval, result("approval", true)], { ...active, done: true });
    expect(reasoningRow("retry")).toBeNull();
    expect(document.activeElement).toBe(header());
    expect(reasoningAction().compareDocumentPosition(toolRow("a1")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    act(() => reasoningAction().click());
    expect(openTrace).toHaveBeenLastCalledWith({ kind: "solo", message: intro });
    expect(host.querySelector(glyphs)).toBeNull();
  });

  it.each([false, true])("keeps the drawer's focus target without a tool (reply visible: %s)", (replyTextVisible) => {
    const thought = reasoning("intro", "Inspect the document.");
    const active = { alwaysExpanded: false, replyTextVisible };
    const scope = { entryKey: "thought:intro" };
    show([thought], active);
    const preview = reasoningRow("intro")!;
    const target = preview.id;
    preview.focus();
    show([thought], active, scope);
    expect(reasoningAction()).toBeNull();
    expect(document.activeElement?.id).toBe(target);
    expect(document.activeElement?.getAttribute("data-focus-return-id")).toBe(target);
    expect(document.activeElement?.getAttribute("tabindex")).toBe("-1");
    show([thought], active);
    expect(document.activeElement).toBe(reasoningRow("intro"));
    show([thought], active, scope);
    show([thought, call("read", "read_document")], active, scope);
    expect(header().id).toBe(target);
    expect(document.activeElement).toBe(header());
  });

  it("restores the saved preview and its focus when the matching reasoning panel closes", () => {
    const messages = [reasoning("plan", "Check the summary.")];
    const saved = { done: true, alwaysExpanded: false, keepReasoningPreview: true };
    show(messages, saved, { entryKey: "thought:another" });
    const preview = reasoningRow("plan")!;
    expect(preview.querySelector('[class*="previewWave"]')).toBeNull();
    preview.focus();
    show(messages, saved, { entryKey: "thought:plan" });
    expect(host.textContent).not.toContain("Check the summary.");
    expect(document.activeElement).toBe(reasoningAction());
    show(messages, saved);
    expect(reasoningRow("plan")?.textContent).toBe("Check the summary.");
    expect(document.activeElement).toBe(reasoningRow("plan"));
    expect(reasoningAction()).toBeNull();
  });

  it("keeps authored titles and conclusions inside the same bounded live preview", () => {
    const entry = {
      ...reasoning("authored", "Read the documents."),
      metadata: {
        extras: {
          thought_id: "authored",
          source: "authored",
          title: "Check sources",
          conclusion: "Details. ".repeat(200),
        },
      },
    };
    show([entry], { alwaysExpanded: false });
    const preview = reasoningRow("authored")!;
    expect(preview.textContent).toMatch(/^Check sources Read the documents\. Details\./);
    expect(preview.textContent!.length).toBeLessThanOrEqual(1027);
    expect(preview.getAttribute("aria-label")!.length).toBeLessThanOrEqual(243);
    act(() => preview.click());
    expect(openTrace).toHaveBeenCalledWith({ kind: "solo", message: entry });
  });

  it("renders the live reasoning in a single place while its detail panel is open", () => {
    const intro = reasoning("intro", "Read the attached document.");
    const active = { alwaysExpanded: false };
    const messages = [intro, call("read", "read_document")];
    show(messages, active);
    expect(reasoningRow("intro")).not.toBeNull();
    show(messages, active, { entryKey: "thought:another-activity" });
    expect(reasoningRow("intro")).not.toBeNull();
    show(messages, active, { entryKey: "thought:intro" });
    expect(reasoningRow("intro")).toBeNull();
    act(() => header().click());
    expect(reasoningAction()).toBeNull();
    expect(reasoningRow("intro")).toBeNull();
    show(messages, active);
    expect(reasoningRow("intro")).not.toBeNull();
  });

  it("opens each repeated or different call directly, with neutral inline statuses and action icons", () => {
    const failed = call("a1", "create_spreadsheet");
    const succeeded = call("a2", "create_spreadsheet");
    const image = call("b", "read_image");
    const messages = [
      reasoning("intro", "Create an example."),
      failed,
      result("a1", false),
      reasoning("retry", "Simplify the workbook."),
      succeeded,
      result("a2", true),
      image,
      result("b", true),
    ];
    show(messages, { done: true, alwaysExpanded: false });
    expect(toolRow("a1")).toBeNull();
    expect(reasoningAction()).toBeNull();
    act(() => header().click());
    expect(reasoningAction()).not.toBeNull();
    const rows = [...host.querySelectorAll<HTMLElement>('[data-trace-entry-key^="tool:"]')];
    expect(rows.map((row) => row.getAttribute("data-trace-entry-key"))).toEqual(["tool:a1", "tool:a2", "tool:b"]);
    const statuses = rows.map((row) => row.querySelector('[class*="toolStatus"]')!);
    expect(statuses.map((status) => status.textContent)).toEqual(["Failed", "Success", "Success"]);
    expect(statuses.every((status) => !status.className.includes("discriminator"))).toBe(true);
    expect(rows[0].querySelector("svg path")?.getAttribute("d")).toBe(
      rows[1].querySelector("svg path")?.getAttribute("d"),
    );
    expect(rows[2].querySelector('[data-icon="image"]')).not.toBeNull();
    expect(host.querySelectorAll("button[aria-controls]")).toHaveLength(1);
    expect(host.querySelector('[class*="dot_"]')).toBeNull();
    expect(host.querySelector('[class*="index"]')).toBeNull();
    expect(host.textContent).not.toContain("Simplify the workbook.");
    rows.forEach((row) => act(() => row.click()));
    expect(openTrace.mock.calls.map(([entry]) => entry.call)).toEqual([failed, succeeded, image]);
  });

  it("uses the pencil for file creation and editing and Material icons for reading, extraction and the web", () => {
    const writing = [
      "write_file",
      "edit_file",
      "create_spreadsheet",
      "build_presentation",
      "fill_ppt_template",
      "write_document",
      "edit_document",
      "open_writable_document",
      "render_html_artifact",
      "concat_files",
      "create_technical_diagram",
    ];
    const materialIcons = {
      image: [
        "read_image",
        "mcp__knowledge_flow__get_visual_evidence_artifact_2",
        "list_images_in_folder",
        "list_presentation_images",
      ],
      language: ["web_search", "mcp__tavily__tavily_search_2"],
      newsmode: ["fetch_url", "mcp__web_research__fetch_url_2"],
      menu_book: [
        "read_document",
        "summarize_document",
        "read_file",
        "read_template",
        "get_tabular_document_markdown",
        "wiki_read_page",
      ],
      text_snippet: [
        "extract_from_document",
        "mcp__knowledge_flow__get_document_chunks_ordered",
        "find_similar_passages",
      ],
    };
    show(
      [...writing, ...Object.values(materialIcons).flat()].flatMap((name) => [call(name, name), result(name, true)]),
      { done: true },
    );
    const pencil = toolRow("edit_file")?.querySelector("svg path")?.getAttribute("d");
    expect(pencil).toBeTruthy();
    for (const name of writing) {
      expect(toolRow(name)?.querySelector("svg path")?.getAttribute("d")).toBe(pencil);
    }
    for (const [icon, names] of Object.entries(materialIcons)) {
      for (const name of names) {
        expect(toolRow(name)?.querySelector(`[data-icon="${icon}"]`)).not.toBeNull();
      }
    }
  });

  it("cascades the wave from the activity to the running call when details open late", () => {
    const first = call("first");
    const start = Date.parse(first.timestamp);
    const now = vi.spyOn(Date, "now").mockReturnValue(start);
    const delays = (row: ParentNode) =>
      row.querySelector<HTMLSpanElement>(glyphs)!.style.animationDelay.split(",").map(Number.parseFloat);
    show([first], { alwaysExpanded: false });
    const headerWave = delays(header())[1];
    const retry = { ...call("retry"), timestamp: new Date(start + 1200).toISOString() };
    const messages = [first, result("first", false), retry];
    now.mockReturnValue(start + 1600);
    show(messages, { alwaysExpanded: false });
    act(() => header().click());
    const running = toolRow("retry")!;
    const [reveal, wave] = delays(running);
    expect(reveal).toBeLessThan(0);
    expect(wave + 1600 - headerWave - 2200).toBe(155);
    expect(Number.parseFloat(running.querySelector<HTMLSpanElement>(animatedIcon)!.style.animationDelay)).toBe(
      wave - 55,
    );
    expect(toolRow("first")?.querySelector(glyphs)).toBeNull();
    show([...messages, result("retry", true)], { alwaysExpanded: false });
    expect(running.querySelector(glyphs)).toBeNull();
    expect(header().querySelector(glyphs)).not.toBeNull();
    show([...messages, result("retry", true)], { alwaysExpanded: false, replyTextVisible: true });
    expect(header().querySelector(glyphs)).toBeNull();
  });

  it("keeps the wave between calls and summarizes settled tools as soon as prose follows", () => {
    const active = { alwaysExpanded: false };
    const first = call("first", "read_document");
    const parallel = call("parallel", "read_document");
    const messages = [first, parallel, result("parallel", true)];
    show(messages, active);
    const firstLetter = header().querySelector(glyphs);
    expect(firstLetter).not.toBeNull();

    const completed = [...messages, result("first", false)];
    show(completed, active);
    expect(header().querySelector(glyphs)).toBe(firstLetter);
    expect(header().textContent).toContain("Reading a document");
    show(completed, { ...active, replyTextVisible: true });
    expect(header().querySelector(glyphs)).toBeNull();
    expect(header().querySelector(completedTitle)?.textContent).toBe("Read documents");

    const retry = call("retry", "read_document");
    show([...completed, retry], active);
    expect(header().querySelector(glyphs)).not.toBeNull();

    const other = call("other", "summarize_document");
    show([...completed, retry, other, result("other", true)], { ...active, replyTextVisible: true });
    expect(header().querySelector(glyphs)).not.toBeNull();
    expect(header().textContent).toContain("Reading a document");
    act(() => header().click());
    expect(toolRow("retry")?.querySelector(glyphs)).not.toBeNull();
    expect(toolRow("other")?.querySelector(glyphs)).toBeNull();
    show([...completed, retry, other, result("other", true), result("retry", true)], {
      ...active,
      replyTextVisible: true,
    });
    expect(header().querySelector(glyphs)).toBeNull();
    expect(header().textContent).toBe("Read documents");
    expect(host.querySelector('[aria-live="polite"]')?.textContent).toBe("Read documents");
  });

  it("keeps each running call and late parallel result independent", () => {
    const first = call("a1");
    const second = call("a2");
    const third = call("b", "get_summary");
    const messages = [first, result("a1", false), second, third];
    show(messages);
    const row = toolRow("a1")!;
    row.focus();
    expect(toolRow("a2")?.textContent).toContain("Running");
    expect(toolRow("b")?.textContent).toContain("Running");
    show([...messages, result("b", true), result("a2", false)]);
    expect(toolRow("a1")).toBe(row);
    expect(document.activeElement).toBe(row);
    expect(toolRow("a2")?.textContent).toContain("Failed");
    expect(toolRow("b")?.textContent).toContain("Success");
  });

  it("keeps the activity disclosure open through confirmation and completion", () => {
    const approval = call("approval", "summarize_document");
    const active = { alwaysExpanded: false };
    show([approval], active);
    const toggle = header();
    act(() => toggle.click());
    show([approval], { ...active, done: true, pendingToolCallIds: ["approval"] });
    expect(host.querySelector('[aria-live="polite"]')?.textContent).toBe("Awaiting confirmation");
    expect(toolRow("approval")?.textContent).toContain("Awaiting confirmation");
    expect(host.querySelector(animatedIcon)).toBeNull();
    expect(host.querySelector(completedTitle)).toBeNull();
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(host.querySelector(glyphs)).toBeNull();
    show([approval], { ...active, done: true });
    expect(toolRow("approval")?.textContent).toContain("Interrupted");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
  });

  it.each([
    ["Unavailable", "unavailable"],
    ["Unknown", "unknown"],
  ])("retains the historical %s confirmation annotation", (label, hitl_resume_status) => {
    const unavailable = { ...call("approval"), metadata: { extras: { hitl_resume_status } } };
    show([unavailable], { done: true });
    expect(toolRow("approval")?.textContent).toContain(label);
  });

  it("reveals a searched cancelled call and closes again when the search clears", () => {
    const cancelled = { ...result("a2", false), metadata: { extras: { cancelled_by_user: true } } };
    const messages = [
      call("a1"),
      result("a1", false),
      reasoning("retry", "Use a narrower query."),
      call("a2"),
      cancelled,
    ];
    const props = { done: true, alwaysExpanded: false };
    show(messages, { ...props, searchMatchCall: { callId: "a2", key: "history" } });
    const disclosure = header();
    expect(disclosure.getAttribute("aria-expanded")).toBe("true");
    expect(toolRow("a2")?.textContent).toContain("Cancelled");
    expect(reasoningRow("retry")).toBeNull();
    toolRow("a2")!.focus();
    show(messages, props);
    expect(disclosure.getAttribute("aria-expanded")).toBe("false");
    expect(toolRow("a2")).toBeNull();
    expect(document.activeElement).toBe(disclosure);
  });

  it("keeps a skill load as a separate flat activity without a status dot", () => {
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
    expect(host.querySelectorAll('[data-trace-entry-key^="tool:"]')).toHaveLength(2);
    expect(host.textContent).toContain("chatbot.skills.loaded");
    expect(host.querySelector('[class*="dot_"]')).toBeNull();
  });

  it("returns focus to the activity when a pending skill call becomes its recorded load", () => {
    const skill = call("skill", "load_skill");
    const prior = [call("a1"), result("a1", true)];
    show([...prior, skill], { alwaysExpanded: false });
    const disclosure = header();
    act(() => disclosure.click());
    toolRow("skill")!.focus();
    const loaded = {
      ...message("system_note", []),
      metadata: { extras: { skill_load: { name: "glossary", origin: "agent", load_id: "skill" } } },
    };
    show([...prior, skill, loaded], { alwaysExpanded: false });
    expect(toolRow("skill")).toBeNull();
    expect(document.activeElement).toBe(disclosure);
  });

  it("keeps the header label when a represented task-list call finishes", () => {
    const todo = message("tool_call", [
      {
        type: "tool_call",
        call_id: "todo",
        name: "write_todos",
        args: { todos: [{ content: "Check data", status: "in_progress" }] },
      },
    ]);
    const messages = [reasoning("plan", "List the next steps."), todo];
    show(messages, { alwaysExpanded: false });
    const status = host.querySelector('[aria-live="polite"]')!;
    const label = status.textContent;
    expect(label).not.toBe(en.rework.chatTrace.thinking);
    show([...messages, result("todo", true)], { alwaysExpanded: false });
    expect(status.textContent).toBe(label);
    expect(host.querySelector(glyphs)).not.toBeNull();
    show([...messages, result("todo", true)], { alwaysExpanded: false, replyTextVisible: true });
    expect(host.querySelector(glyphs)).toBeNull();
  });
});
