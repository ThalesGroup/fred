// @vitest-environment happy-dom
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
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ChatMessage } from "src/slices/runtime/runtimeOpenApi";
import type { TraceEntry } from "@rework/utils/traceUtils";
import { TraceDetailDrawer } from "./TraceDetailDrawer";
import { ThoughtTrace } from "../ThoughtTrace";
import { TraceDrawerProvider } from "../traceDrawerContext";
import i18next from "i18next";
import en from "src/locales/en/translation.json";
import fr from "src/locales/fr/translation.json";
import { writeRichClipboard } from "@rework/utils/clipboardUtils";
import * as sqlFormatting from "./formatSqlForDisplay";
import { toolResultContent } from "@rework/utils/traceUtils";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: i18next.t.bind(i18next), i18n: i18next }) }));
vi.mock("../../MarkdownRenderer/MarkdownRenderer", () => ({ MarkdownRenderer: () => null }));
vi.mock("@rework/utils/clipboardUtils", () => ({ writeRichClipboard: vi.fn().mockResolvedValue(true) }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
beforeEach(async () => {
  vi.clearAllMocks();
  await i18next.init({ lng: "en", resources: { en: { translation: en }, fr: { translation: fr } } });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

function toolEntry(
  name: string,
  args: Record<string, unknown>,
  result: Record<string, unknown> | string,
  callId: string,
): Extract<TraceEntry, { kind: "combo" }> {
  const base: ChatMessage = {
    session_id: "session",
    exchange_id: "exchange",
    rank: 1,
    timestamp: "2026-01-01T00:00:00Z",
    role: "assistant",
    channel: "tool_call",
    parts: [],
  };
  return {
    kind: "combo",
    call: { ...base, parts: [{ type: "tool_call", name, call_id: callId, args }] },
    result: {
      ...base,
      role: "tool",
      channel: "tool_result",
      rank: 2,
      parts: [
        {
          type: "tool_result",
          call_id: callId,
          ok: true,
          content: typeof result === "string" ? result : JSON.stringify(result),
          latency_ms: 390,
        },
      ],
    },
  };
}

function queryEntry(rows: Record<string, unknown>[], sql = "SELECT * FROM d_table", callId = sql) {
  return toolEntry("read_query", { sql }, { sql_query: sql, rows, error: null }, callId);
}

it("opens a document search hit by filename when its recorded title is numeric", () => {
  const entry = toolEntry(
    "search_documents",
    { question: "annual figures" },
    {
      query: "annual figures",
      hits: [{ document_uid: "doc-1", file_name: "annual.pdf", title: 2025, content: "Annual totals", score: 1 }],
    },
    "search",
  );
  act(() => root.render(<TraceDetailDrawer entry={entry} onClose={() => {}} />));
  const card = container.querySelector<HTMLElement>('[role="button"][aria-label="Source 1: annual.pdf"]');
  expect(card?.textContent).toContain("annual.pdf");
  act(() => card!.click());
  expect(document.querySelector('[role="dialog"] h2')?.textContent).toBe("annual.pdf");
});

it.each([20, 64])("shows every returned column across ten preview rows with %i columns", (columnCount) => {
  const rows = Array.from({ length: 200 }, (_, row) =>
    Object.fromEntries(
      Array.from({ length: columnCount }, (_, column) => [`column_${column}`, `value_${row}_${column}`]),
    ),
  );
  act(() => root.render(<TraceDetailDrawer entry={queryEntry(rows)} onClose={() => {}} />));
  const preview = JSON.parse(container.querySelectorAll("pre code")[1].textContent ?? "[]");
  expect(preview).toEqual(rows.slice(0, 10));
  expect(container.textContent).not.toContain("value_10_0");
});

it("preserves distinct complete column names when their prefixes match", () => {
  const prefix = "long_column_name_".repeat(8);
  const rows = [{ [`${prefix}first`]: 1, [`${prefix}second`]: 2 }];
  act(() => root.render(<TraceDetailDrawer entry={queryEntry(rows)} onClose={() => {}} />));
  const preview = JSON.parse(container.querySelectorAll("pre code")[1].textContent ?? "[]");
  expect(preview).toEqual(rows);
});

it("opens a wide query with visible SQL and bounded DOM work", () => {
  const rows = Array.from({ length: 200 }, (_, row) =>
    Object.fromEntries(Array.from({ length: 64 }, (_, column) => [`column_${column}`, `value_${row}_${column}`])),
  );
  act(() => root.render(<TraceDetailDrawer entry={queryEntry(rows)} onClose={() => {}} />));
  expect(container.textContent).toContain("SELECT");
  const previewNodeCount = container.querySelectorAll("pre")[1].querySelectorAll("*").length;
  expect(container.textContent).toContain("value_0_0");
  expect(container.textContent).not.toContain("value_10_0");
  expect(container.textContent).toContain("value_0_63");
  act(() => root.render(<TraceDetailDrawer entry={queryEntry(rows.slice(0, 10))} onClose={() => {}} />));
  expect(container.querySelectorAll("pre")[1].querySelectorAll("*").length).toBe(previewNodeCount);
});

async function copyBlock(index: number) {
  const buttons = [...container.querySelectorAll<HTMLButtonElement>("button")].filter(
    (button) => button.getAttribute("aria-label") === i18next.t("common.copyCode"),
  );
  await act(async () => buttons[index].click());
}

function displayedRows() {
  return JSON.parse(container.querySelectorAll("pre code")[1].textContent ?? "[]");
}

function revealRowsButton() {
  return [...container.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
    /^(Show \d+ more rows?|Afficher \d+ lignes? supplémentaires?)$/.test(button.textContent ?? ""),
  );
}

it.each(["en", "fr"])("reveals ten rows at a time and keeps complete copying in %s", async (language) => {
  await i18next.changeLanguage(language);
  const rows = Array.from({ length: 25 }, (_, id) =>
    Object.fromEntries(Array.from({ length: 20 }, (_, column) => [`column_${column}`, `row_${id}_${column}`])),
  );
  const entry = queryEntry(rows);
  act(() => root.render(<TraceDetailDrawer entry={entry} onClose={() => {}} />));
  expect(displayedRows()).toEqual(rows.slice(0, 10));
  expect(revealRowsButton()?.textContent).toBe(
    language === "fr" ? "Afficher 10 lignes supplémentaires" : "Show 10 more rows",
  );
  await copyBlock(1);
  expect(writeRichClipboard).toHaveBeenLastCalledWith("", toolResultContent(entry.result));
  act(() => revealRowsButton()!.click());
  expect(displayedRows()).toEqual(rows.slice(0, 20));
  expect(container.textContent).toContain(language === "fr" ? "20 lignes sur 25" : "20 rows out of 25");
  expect(revealRowsButton()?.textContent).toBe(
    language === "fr" ? "Afficher 5 lignes supplémentaires" : "Show 5 more rows",
  );
  act(() => revealRowsButton()!.click());
  expect(displayedRows()).toEqual(rows);
  expect(revealRowsButton()).toBeUndefined();
  await copyBlock(1);
  expect(writeRichClipboard).toHaveBeenLastCalledWith("", toolResultContent(entry.result));
});

it.each(["en", "fr"])("labels the last single row correctly in %s", async (language) => {
  await i18next.changeLanguage(language);
  const rows = Array.from({ length: 11 }, (_, id) => ({ id }));
  act(() => root.render(<TraceDetailDrawer entry={queryEntry(rows)} onClose={() => {}} />));
  expect(revealRowsButton()?.textContent).toBe(
    language === "fr" ? "Afficher 1 ligne supplémentaire" : "Show 1 more row",
  );
  act(() => revealRowsButton()!.click());
  expect(displayedRows()).toEqual(rows);
  expect(revealRowsButton()).toBeUndefined();
});

it.each([0, 1, 10])("shows all %i recorded rows without a reveal action", (count) => {
  const rows = Array.from({ length: count }, (_, id) => ({ id }));
  act(() => root.render(<TraceDetailDrawer entry={queryEntry(rows)} onClose={() => {}} />));
  expect(displayedRows()).toEqual(rows);
  expect(revealRowsButton()).toBeUndefined();
});

it("preserves expansion while streaming but resets for another call with identical SQL and on reopening", () => {
  const rows = Array.from({ length: 25 }, (_, id) => ({ id }));
  const first = queryEntry(rows);
  const second = queryEntry(rows, undefined, "other-call");
  const render = (entry: TraceEntry | null, messages: ChatMessage[] = []) =>
    act(() => root.render(<TraceDetailDrawer entry={entry} messages={messages} onClose={() => {}} />));
  render(first);
  act(() => revealRowsButton()!.click());
  const response = container.querySelectorAll("pre")[1];
  render(first, [{ ...first.call, channel: "thought", parts: [{ type: "text", text: "streaming" }] }]);
  expect(displayedRows()).toHaveLength(20);
  expect(container.querySelectorAll("pre")[1]).toBe(response);
  render(second);
  expect(displayedRows()).toHaveLength(10);
  act(() => revealRowsButton()!.click());
  render(null);
  render(second);
  expect(displayedRows()).toHaveLength(10);
});

it("retains the tool-owned truncation notice after revealing every recorded row", () => {
  const rows = Array.from({ length: 11 }, (_, id) => ({ id }));
  const entry = queryEntry(rows);
  const notice = "Output was truncated because the character budget was reached.";
  entry.result!.parts = [
    {
      type: "tool_result",
      call_id: "SELECT * FROM d_table",
      ok: true,
      content: JSON.stringify({ sql_query: "SELECT * FROM d_table", rows, message: notice }),
    },
  ];
  act(() => root.render(<TraceDetailDrawer entry={entry} onClose={() => {}} />));
  expect(container.textContent).toContain(notice);
  act(() => revealRowsButton()!.click());
  expect(displayedRows()).toEqual(rows);
  expect(revealRowsButton()).toBeUndefined();
  expect(container.textContent).toContain(notice);
});

it("retains the previous JSON syntax colors in the response preview", () => {
  act(() =>
    root.render(<TraceDetailDrawer entry={queryEntry([{ label: "Project Alpha", amount: 123 }])} onClose={() => {}} />),
  );
  const response = container.querySelectorAll("pre code")[1];
  const tokens = [...(response?.querySelectorAll<HTMLElement>("span[style]") ?? [])];
  const property = tokens.find((token) => token.textContent === '"label"');
  const value = tokens.find((token) => token.textContent === '"Project Alpha"');
  expect(property?.textContent).toContain("label");
  expect(value?.textContent).toContain("Project Alpha");
  expect(property?.style.color).toBeTruthy();
  expect(value?.style.color).toBeTruthy();
  expect(property?.style.color).not.toBe(value?.style.color);
});

it("bounds long cells and nested values while copying the entire recorded response", async () => {
  const entry = queryEntry([
    { description: "long-cell-".repeat(2000), nested: { payload: "nested-".repeat(2000) }, amount: 0, missing: null },
  ]);
  act(() => root.render(<TraceDetailDrawer entry={entry} onClose={() => {}} />));
  expect(container.textContent.length).toBeLessThan(3000);
  expect(container.textContent).toContain("some values shortened");
  expect(container.textContent).not.toContain("nested-".repeat(10));
  await copyBlock(1);
  expect(writeRichClipboard).toHaveBeenLastCalledWith("", toolResultContent(entry.result));
});

it("shows long SQL in full with syntax colors and copies the complete original", async () => {
  const format = vi.spyOn(sqlFormatting, "formatSqlForDisplay");
  const sql = "SELECT " + "column_name, ".repeat(2000) + "last_column FROM d_table";
  act(() => root.render(<TraceDetailDrawer entry={queryEntry([], sql)} onClose={() => {}} />));
  const query = container.querySelector("pre code")!;
  expect(query.textContent?.replace(/\s/g, "")).toBe(sql.replace(/\s/g, ""));
  expect(query.textContent).toContain("last_column");
  expect(query.textContent).toContain("d_table");
  expect(query.querySelectorAll("span[style]").length).toBeGreaterThan(0);
  expect(format).toHaveBeenCalledTimes(1);
  expect(container.textContent).not.toMatch(/Long query preview|Aperçu d'une requête longue/);
  await copyBlock(0);
  expect(writeRichClipboard).toHaveBeenLastCalledWith("", sql);
});

it("preserves the selected query through streaming updates, switching and reopening", () => {
  const format = vi.spyOn(sqlFormatting, "formatSqlForDisplay");
  const first = queryEntry([{ first_value: "first" }], "SELECT first_value FROM first_table");
  const second = queryEntry([{ second_value: "second" }], "SELECT second_value FROM second_table");
  const render = (entry: TraceEntry | null, messages: ChatMessage[] = []) =>
    act(() => root.render(<TraceDetailDrawer entry={entry} messages={messages} onClose={() => {}} />));
  render(first);
  const queryNode = container.querySelector("pre");
  render(first, [{ ...first.call, channel: "thought", parts: [{ type: "text", text: "streaming update" }] }]);
  expect(format).toHaveBeenCalledTimes(1);
  expect(container.querySelector("pre")).toBe(queryNode);
  render(second);
  expect(container.textContent).toContain("second_table");
  expect(container.textContent).not.toContain("first_table");
  render(null);
  render(first);
  expect(container.textContent).toContain("first_table");
  expect(container.textContent).not.toContain("second_table");
});

it("shows failed SQL beyond the diagnostic argument budget without truncating the query", async () => {
  const sql = "SELECT " + "column_name, ".repeat(2000) + "last_column FROM d_table";
  const entry = queryEntry([], sql);
  entry.result!.parts = [
    { type: "tool_result", call_id: sql, ok: false, content: "Exactly one SQL statement is allowed" },
  ];
  act(() => root.render(<TraceDetailDrawer entry={entry} onClose={() => {}} />));
  const query = container.querySelector("pre code")!;
  expect(query.textContent?.replace(/\s/g, "")).toBe(sql.replace(/\s/g, ""));
  expect(container.textContent).not.toContain("[truncated]");
  expect(container.querySelector("[data-status='failure']")).not.toBeNull();
  await copyBlock(0);
  expect(writeRichClipboard).toHaveBeenLastCalledWith("", sql);
});

it.each(["en", "fr"])("does not invent token counts from the payload in %s", async (language) => {
  await i18next.changeLanguage(language);
  act(() => root.render(<TraceDetailDrawer entry={queryEntry([{ amount: 123 }])} onClose={() => {}} />));
  const header = container.querySelector("aside")?.firstElementChild?.firstElementChild;
  expect(header?.textContent).not.toContain("~");
  expect(header?.textContent).not.toMatch(/tokens|indisponible|unavailable/i);
  expect(header?.textContent).toContain("390ms");
});

it("keeps running and failure status without guessing token usage", () => {
  const entry = queryEntry([]);
  act(() => root.render(<TraceDetailDrawer entry={{ ...entry, result: undefined }} onClose={() => {}} />));
  expect(container.querySelector("[data-status='running']")).not.toBeNull();
  const result = {
    ...entry.result,
    parts: [{ type: "tool_result" as const, call_id: "SELECT * FROM d_table", content: "", ok: false, latency_ms: 1 }],
  };
  act(() => root.render(<TraceDetailDrawer entry={{ ...entry, result }} onClose={() => {}} />));
  expect(container.textContent).not.toContain("~0 tokens");
  expect(container.querySelector("[data-status='failure']")).not.toBeNull();
});

it.each(["en", "fr"])(
  "retains one compact preview sentence without model token attribution in %s",
  async (language) => {
    await i18next.changeLanguage(language);
    const entry = queryEntry(
      Array.from({ length: 200 }, () => Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`column${i}`, i]))),
    );
    entry.call.metadata = { model_call_usage: { input_tokens: 20077, output_tokens: 644, tool_call_count: 2 } };
    entry.result!.metadata = { model_call_usage: { input_tokens: 103991, output_tokens: 2956 } };
    act(() => root.render(<TraceDetailDrawer entry={entry} onClose={() => {}} />));
    const header = container.querySelector("aside")?.firstElementChild?.firstElementChild;
    expect(header?.textContent).not.toMatch(/tokens|103.?991|2.?956/i);
    expect(container.textContent).not.toMatch(/Mesures API|API measurements/);
    const notices = [...container.querySelectorAll("p")].filter((p) =>
      p.textContent?.includes(language === "fr" ? "Aperçu de" : "Preview of"),
    );
    expect(notices).toHaveLength(1);
    expect(notices[0].textContent).toContain(language === "fr" ? "10 lignes sur 200" : "10 rows out of 200");
    expect(notices[0].textContent).toContain(
      language === "fr" ? "réponse enregistrée complète" : "complete recorded response",
    );
    expect(notices[0].textContent?.match(/\./g)).toHaveLength(1);
  },
);

it("does not present model zero or missing usage as a tool token count", () => {
  const entry = queryEntry([]);
  entry.result!.metadata = { model_call_usage: { input_tokens: 0 } };
  act(() => root.render(<TraceDetailDrawer entry={entry} onClose={() => {}} />));
  const header = container.querySelector("aside")?.firstElementChild?.firstElementChild;
  expect(header?.textContent).not.toMatch(/tokens|unavailable/i);
  expect(container.querySelector("[data-status='success']")).not.toBeNull();
});

it("keeps global API usage out of one-row tool details during streaming and reload", () => {
  const entry = queryEntry([{ id: 7, valeur: "site", regle_enfreinte: "REG-019" }]);
  entry.call.metadata = { model_call_usage: { input_tokens: 58774, output_tokens: 228 } };
  const final: ChatMessage = {
    ...entry.call,
    rank: 4,
    channel: "final",
    parts: [{ type: "text", text: "done" }],
    metadata: { model_call_usage: { input_tokens: 59260, output_tokens: 12426, tool_call_count: 0 } },
  };
  const render = (selected: TraceEntry, messages: ChatMessage[]) =>
    act(() => root.render(<TraceDetailDrawer entry={selected} messages={messages} onClose={() => {}} />));
  const assertToolScope = () => {
    const header = container.querySelector("aside")?.firstElementChild?.firstElementChild;
    expect(header?.textContent?.replace(/[\s,]/g, "")).not.toMatch(/59260|12426|58774|tokens|unavailable/i);
    expect(container.textContent).not.toContain("API measurements for the LLM exchange");
    expect(header?.textContent).toContain("390ms");
    expect(container.textContent).toContain("REG-019");
  };
  render(entry, [entry.call, entry.result!]);
  assertToolScope();
  const query = container.querySelector("pre");
  const messages = [entry.call, entry.result!, final];
  render(entry, messages);
  assertToolScope();
  expect(container.querySelector("pre")).toBe(query);
  render(JSON.parse(JSON.stringify(entry)), JSON.parse(JSON.stringify(messages)));
  assertToolScope();
});

it("does not expose full-context usage on failed or unknown tools", () => {
  const entry = queryEntry([]);
  entry.result!.metadata = { model_call_usage: { input_tokens: 59260, output_tokens: 12426 } };
  entry.result!.parts = [{ type: "tool_result", call_id: "c", content: "", ok: false }];
  act(() => root.render(<TraceDetailDrawer entry={entry} onClose={() => {}} />));
  expect(container.querySelector("[data-status='failure']")).not.toBeNull();
  expect(container.querySelector("aside")?.firstElementChild?.textContent).not.toMatch(/tokens|59.?260/i);
  entry.call.parts = [{ type: "tool_call", name: "custom_tool", call_id: "c", args: {} }];
  act(() => root.render(<TraceDetailDrawer entry={{ ...entry, call: { ...entry.call } }} onClose={() => {}} />));
  expect(container.querySelector("aside")?.firstElementChild?.textContent).not.toMatch(/tokens|59.?260/i);
});

it.each(["inline", "stored"] as const)("shows the actual workbook in a %s tool result", (mode) => {
  const entry = toolEntry(
    "create_spreadsheet",
    { sheets: [{ name: "Sales" }], access_token: "request-secret" },
    {},
    "xlsx",
  );
  const part = { type: "spreadsheet_preview", file_name: "Sales.xlsx", version: 2, xlsx_download_url: "signed-secret" };
  if (mode === "inline") entry.result!.parts.push(part as unknown as ChatMessage["parts"][number]);
  else {
    entry.result!.parts = [
      {
        type: "tool_result",
        call_id: "xlsx",
        ok: true,
        content: "The Excel file 'Sales.xlsx' has a download button in the chat; do not write a download link.",
      },
    ];
  }

  act(() => root.render(<TraceDetailDrawer entry={entry} onClose={() => {}} />));
  expect(container.textContent).toContain("Sales.xlsx");
  expect(container.textContent).not.toContain("sheets");
  expect(container.querySelector("details")).toBeNull();
  expect(container.textContent).not.toContain("secret");
  expect(container.querySelector("pre")).toBeNull();
});

it("shows a known document name and the recorded excerpt without model instructions", () => {
  const entry = toolEntry(
    "read_document",
    { document_uid: "internal-id", offset: 20 },
    "The service is available Monday to Friday." +
      "\n\n[More text remains — chars 20–61 of 200 read. You have NOT seen the whole " +
      "document yet; do not present this page as the complete document. You may call this tool again with " +
      "offset=61 to continue reading.]",
    "read",
  );
  entry.call.rank = 3;
  entry.result!.rank = 4;
  const userMessage: ChatMessage = {
    ...entry.call,
    rank: 1,
    role: "user",
    channel: "final",
    parts: [],
    metadata: { extras: { attachments: [{ attachment_id: "internal-id", name: "Service charter.pdf" }] } },
  };
  act(() =>
    root.render(
      <TraceDetailDrawer entry={entry} messages={[userMessage, entry.call, entry.result!]} onClose={() => {}} />,
    ),
  );
  expect(container.textContent).toContain("Service charter.pdf");
  expect(container.textContent).toContain("available Monday to Friday");
  expect(container.textContent).toContain("read_range20-61");
  expect(container.textContent).toContain("total_chars200");
  expect(container.textContent).toContain("next_offset61");
  expect(container.textContent).not.toMatch(/internal-id|call this tool again/);
});

it("shows the file name in the request when the attachment ID differs from the read UID", () => {
  const entry = toolEntry("read_document", { document_uid: "ingested-doc", max_chars: 100 }, "Notes", "read");
  const userMessage: ChatMessage = {
    ...entry.call,
    rank: 0,
    role: "user",
    channel: "final",
    parts: [],
    metadata: { extras: { attachments: [{ attachment_id: "upload-id", name: "Notes.txt" }] } },
  };
  const attachmentNames = new Map([["ingested-doc", "Notes.txt"]]);

  act(() =>
    root.render(
      <TraceDrawerProvider value={{ openTrace: () => {}, attachmentNames }}>
        <TraceDetailDrawer entry={entry} messages={[userMessage, entry.call, entry.result!]} onClose={() => {}} />
      </TraceDrawerProvider>,
    ),
  );

  const request = container.querySelector('section[aria-label="Request"]');
  expect(request?.textContent).toContain("file_nameNotes.txt");
  expect(container.textContent).not.toContain("ingested-doc");
});

it("resolves a visible corpus read with no recorded file name in the trace and request", async () => {
  const other = toolEntry(
    "custom_report",
    {},
    { hits: [{ document_uid: "corpus-doc", file_name: "Unrelated.txt" }] },
    "report",
  );
  const entry = toolEntry("read_document", { document_uid: "corpus-doc" }, "Notes", "read");
  entry.call.rank = 3;
  entry.result!.rank = 4;
  const history = [other.call, other.result!, entry.call, entry.result!];
  const loadCorpusDocumentName = vi.fn().mockResolvedValue("Corpus notes.pdf");
  const traceContext = { openTrace: () => {}, conversationMessages: history, loadCorpusDocumentName };
  let makeRowVisible: (() => void) | undefined;
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(notify: (records: { isIntersecting: boolean }[]) => void) {
        makeRowVisible = () => notify([{ isIntersecting: true }]);
      }
      observe() {}
      disconnect() {}
    },
  );

  const render = (messages: ChatMessage[], showDrawer = false) =>
    root.render(
      <TraceDrawerProvider value={traceContext}>
        <ThoughtTrace messages={messages} alwaysExpanded />
        {showDrawer && <TraceDetailDrawer entry={entry} messages={history} onClose={() => {}} />}
      </TraceDrawerProvider>,
    );
  const messages = [entry.call, entry.result!];

  try {
    act(() => render([entry.call]));
    expect(makeRowVisible).toBeUndefined();
    act(() => render(messages));
    expect(loadCorpusDocumentName).not.toHaveBeenCalled();
    await act(async () => makeRowVisible!());
    expect(loadCorpusDocumentName).toHaveBeenCalledExactlyOnceWith("corpus-doc");
    expect(container.querySelector('[aria-label*="Reading a document: Corpus notes.pdf"]')).not.toBeNull();

    await act(async () => render(messages, true));
    expect(container.querySelector('section[aria-label="Request"]')?.textContent).toContain(
      "file_nameCorpus notes.pdf",
    );
    expect(container.textContent).not.toContain("corpus-doc");
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each([
  { origin: "with its call", ref: "document_similarity", withCall: true },
  { origin: "from an orphan similarity result", ref: "document_similarity", withCall: false },
  { origin: "from an orphan document access result", ref: "document_access", withCall: false },
])("resolves a document name $origin", ({ ref, withCall }) => {
  const search = toolEntry(
    "find_similar_passages",
    {},
    {
      tool_ref: ref,
      is_error: false,
      blocks: [{ kind: "json", data: { hits: [{ uid: "doc-1", file_name: "Reporting.pdf" }] } }],
    },
    "search",
  );
  const entry = toolEntry(
    "read_document",
    { document_uid: "doc-1" },
    "Monthly totals\n\n[End of document (14 chars total).]",
    "read",
  );
  entry.call.rank = 3;
  entry.result!.rank = 4;
  act(() =>
    root.render(
      <TraceDetailDrawer
        entry={entry}
        messages={[...(withCall ? [search.call] : []), search.result!, entry.call, entry.result!]}
        onClose={() => {}}
      />,
    ),
  );
  expect(container.textContent).toContain("Reporting.pdf");
  expect(container.textContent).not.toContain("doc-1");
});

it("reports the end of a read without a continuation position, including an exhausted offset", () => {
  const render = (offset: number | string, page: string) => {
    const entry = toolEntry("read_document", { offset }, page + "\n\n[End of document (30 chars total).]", "read");
    act(() => root.render(<TraceDetailDrawer entry={entry} onClose={() => {}} />));
  };
  render("24", "A👍 ok.");
  expect(container.textContent).toContain("read_range24-30");
  expect(container.textContent).toContain("End of document reached.");
  expect(container.textContent).toContain("A👍 ok.");
  expect(container.textContent).not.toContain("next_offset");
  render(100, "");
  expect(container.textContent).toContain("total_chars30");
  expect(container.textContent).not.toMatch(/100-30|Preview/);
});

it.each(["react", "graph"])("shows extracted matches and a partial processing notice in a %s trace", (runtime) => {
  const text =
    "- Final review: 30 June\n- Handover: 1 July" +
    "\n\n[Document extraction: 2 matching items in 7 processed text chunks.]" +
    "\n\n[Note: the document exceeded the processing cap and was read head+tail; some middle content may be omitted.]";
  const entry = toolEntry(
    "extract_from_document",
    { what_to_extract: "List the deadlines." },
    runtime === "graph"
      ? {
          tool_ref: "extract_from_document",
          is_error: false,
          blocks: [{ kind: "text", text, data: { document_uid: "internal-id" } }],
        }
      : text,
    "extract",
  );
  act(() => root.render(<TraceDetailDrawer entry={entry} onClose={() => {}} />));
  expect(container.textContent).toContain("List the deadlines.");
  expect(container.textContent).toContain("item_count2");
  expect(container.textContent).toContain("chunks_processed7");
  expect(container.textContent).toContain("Some middle content may have been skipped");
  expect(container.textContent).toContain("Final review: 30 June");
  expect(container.textContent).not.toMatch(/head\+tail|\[Document extraction:/);
});

it("keeps legacy extraction outcomes readable without treating unrecognized text as extracted matches", () => {
  const render = (result: string) => {
    const entry = toolEntry("extract_from_document", {}, result, "extract");
    act(() => root.render(<TraceDetailDrawer entry={entry} onClose={() => {}} />));
  };
  render("No items matching 'deadlines' were found in the processed text.");
  expect(container.textContent).toContain("found no items matching the request");
  render("- arbitrary private content");
  expect(container.textContent).not.toContain("arbitrary private content");
  expect(container.textContent).not.toContain("Preview");
});

it("previews positional PostgreSQL rows and reports the database limits", () => {
  const entry = toolEntry(
    "postgres_run_query",
    { sql: "SELECT name, label, api_key, notes FROM sites" },
    {
      columns: ["name", "name", "api_key", "notes"],
      rows: Array.from({ length: 12 }, (_, index) => [`Lyon ${index}`, "West", "secret-value", null]),
      row_count: 12,
      row_limit_hit: true,
      rows_dropped: 98,
      truncated_cells: 1,
    },
    "postgres",
  );
  act(() => root.render(<TraceDetailDrawer entry={entry} onClose={() => {}} />));
  expect(container.textContent).toContain("SELECT name, label, api_key, notes FROM sites");
  expect([...container.querySelectorAll("th")].map((cell) => cell.textContent)).toEqual([
    "name",
    "name",
    "api_key",
    "notes",
  ]);
  expect([...container.querySelectorAll("tbody tr:first-child td")].map((cell) => cell.textContent)).toEqual([
    "Lyon 0",
    "West",
    "[...]",
    "NULL",
  ]);
  expect(container.querySelectorAll("tbody tr")).toHaveLength(10);
  expect(container.textContent).not.toMatch(/secret-value|Lyon 10/);
  expect(container.textContent).toContain("row_limit_hittrue");
  expect(container.textContent).toContain("rows_dropped98");
  expect(container.textContent).toContain("truncated_cells1");
  expect(container.textContent).toContain("Preview of 10 rows out of 12.");
});

it("shows PostgreSQL table estimates and their returned column types", () => {
  const entry = toolEntry(
    "postgres_list_tables",
    {},
    "public.sites (~3): name text\npublic.measurements (~842): site text, kwh numeric" +
      "\n…[6 more tables omitted — query pg_class/pg_attribute directly for the rest]",
    "catalog",
  );
  act(() => root.render(<TraceDetailDrawer entry={entry} onClose={() => {}} />));
  expect(container.textContent).toContain("approx_rows");
  expect(container.textContent).toContain("public.measurements842site text, kwh numeric");
  expect(container.textContent).toContain("tables_omitted6");
  expect(container.textContent).not.toContain("query pg_class");
});

it.each(["react", "graph"])(
  "keeps PostgreSQL large integers and special float values exact in a %s trace",
  (runtime) => {
    const nan = runtime === "graph" ? '"NaN"' : "NaN";
    const result =
      `{"columns":["total","ratio","label","signed_zero"],"rows":[[9007199254740993,${nan},` +
      '"literal \\"9007199254740993\\"",-0.0]],' +
      '"row_count":1,"row_limit_hit":false,"rows_dropped":0,"truncated_cells":0}';
    const entry = toolEntry(
      "postgres_run_query",
      { sql: "SELECT total, ratio, label FROM metrics" },
      runtime === "graph"
        ? `{"tool_ref":"platform_postgres","is_error":false,"blocks":[{"kind":"json","data":${result}}]}`
        : result,
      "postgres-formats",
    );
    act(() => root.render(<TraceDetailDrawer entry={entry} onClose={() => {}} />));
    expect([...container.querySelectorAll("td")].map((cell) => cell.textContent)).toEqual([
      "9007199254740993",
      "NaN",
      'literal "9007199254740993"',
      "-0.0",
    ]);
  },
);

it("distinguishes no matching rows from an output where PostgreSQL omitted every row", () => {
  const render = (omitted: number) => {
    const entry = toolEntry(
      "postgres_run_query",
      { sql: "SELECT * FROM sites" },
      { columns: ["name"], rows: [], row_count: 0, row_limit_hit: false, rows_dropped: omitted },
      "postgres-empty",
    );
    act(() => root.render(<TraceDetailDrawer entry={entry} onClose={() => {}} />));
  };
  render(0);
  expect(container.textContent).toContain("The query returned no rows.");
  render(1);
  expect(container.textContent).toContain("rows_dropped1");
  expect(container.textContent).not.toContain("The query returned no rows.");
});

it.each(["en", "fr"])(
  "shows unfamiliar tool fields verbatim and keeps credentials and failures private in %s",
  async (language) => {
    await i18next.changeLanguage(language);
    const entry = toolEntry(
      "mcp__calendar__new_calendar_tool",
      { time_zone: "Europe/Paris", include_recurring: false, calendars: ["Services"], accessToken: "private request" },
      {
        meetings_found: 0,
        active_organizer: null,
        appointment_rules: { workday: "Monday", __name__: "Business calendar", credentials: "nested private result" },
        secret: "private result",
        http_body: '{"access_token":"private JSON credential","status":"accepted"}',
        artifact_href: "/fs/download/private-test-href",
        artifact_url: "/knowledge-flow/v1/markdown/doc-123/artifact/page.png",
        ok: false,
        status: "success",
      },
      "mcp",
    );
    const render = (entry: TraceEntry) =>
      act(() => root.render(<TraceDetailDrawer entry={entry} onClose={() => {}} />));
    render({ ...entry, result: undefined });
    expect(container.textContent).toContain("time_zoneEurope/Paris");
    expect(container.textContent).toContain("include_recurringfalse");
    render(entry);
    expect(container.textContent).toContain("meetings_found0");
    expect(container.textContent).toContain("active_organizernull");
    expect(container.textContent).toContain("okfalse");
    expect(container.textContent).toContain('"status":"accepted"');
    expect(container.querySelector("details")).toBeNull();
    expect(container.textContent).not.toMatch(/appointment_rules|calendars|Monday|Business calendar/);
    expect(container.textContent).not.toMatch(/private|accessToken|credentials|statussuccess/);
    expect(container.textContent).not.toMatch(/artifact_url|artifact_href|doc-123/);
    entry.result = {
      ...entry.result!,
      parts: [{ type: "tool_result", call_id: "mcp", ok: false, content: "private error" }],
    };
    render(entry);
    expect(container.textContent).toContain("time_zoneEurope/Paris");
    expect(container.textContent).not.toMatch(/private|meetings_found/);
    expect(container.querySelector("pre")).toBeNull();
  },
);

it("reveals more fields on demand in a wide tool result", () => {
  const entry = toolEntry(
    "new_tool",
    {},
    Object.fromEntries(Array.from({ length: 20 }, (_, index) => [`field_${index}`, index])),
    "wide",
  );
  act(() => root.render(<TraceDetailDrawer entry={entry} onClose={() => {}} />));
  expect(container.querySelectorAll("dt")).toHaveLength(12);
  const more = [...container.querySelectorAll("button")].find((button) => button.textContent === "Show 8 more items");
  act(() => more!.click());
  expect(container.querySelectorAll("dt")).toHaveLength(20);
  expect(container.textContent).toContain("field_1919");
  expect(document.activeElement).toBe(container.querySelector('section[aria-label="Result"]'));
});

it.each(["react", "graph"])("shows native similarity hits and the empty state in a %s trace", (runtime) => {
  const result = {
    anchor: "Monthly reporting",
    hits: [{ uid: "doc-1", file_name: "Reporting.pdf", content: "The reporting team meets monthly.", score: 0.9 }],
  };
  const trace = (value: typeof result) =>
    runtime === "graph"
      ? {
          tool_ref: "find_similar_passages",
          is_error: false,
          blocks: [
            { kind: "json", data: value },
            { kind: "text", text: "", data: { document_uids: ["private-scope"] } },
          ],
        }
      : value;
  const entry = toolEntry("find_similar_passages", {}, trace(result), "similarity");
  act(() => root.render(<TraceDetailDrawer entry={entry} onClose={() => {}} />));
  expect(container.textContent).toContain("Monthly reporting");
  expect(container.textContent).toContain("Reporting.pdf");
  expect(container.textContent).not.toMatch(/private-scope|tool_ref|document_uids/);
  act(() =>
    root.render(
      <TraceDetailDrawer
        entry={toolEntry("find_similar_passages", {}, trace({ ...result, hits: [] }), "empty")}
        onClose={() => {}}
      />,
    ),
  );
  expect(container.textContent).toContain("No passages were returned");
});

it("keeps an unrecognized result body private when its tool shares a built-in name", () => {
  const entry = toolEntry("read_document", {}, { password: "private-token" }, "mcp");
  act(() => root.render(<TraceDetailDrawer entry={entry} onClose={() => {}} />));
  expect(container.textContent).not.toContain("private-token");
  expect(container.textContent).not.toContain("Preview");
});

it("shows ten recorded slides and reveals the rest after a conversation reload", () => {
  const titles = [
    "Budget review",
    "Travel costs",
    "Next steps",
    ...Array.from({ length: 9 }, (_, i) => `Appendix ${i + 1}`),
  ];
  const output = `Delivered: 'Budget.pptx', ${titles.length} slides. A preview opens beside the chat.`;
  const entry = toolEntry(
    "build_presentation",
    { file_name: "Budget", audience: "Finance committee", slides: [{ title: "Budget review" }] },
    output,
    "ppt",
  );
  const summary = titles.map((title, index) => ({
    title,
    number: index + 1,
    part: 1,
    parts: 1,
    kind: "bullets",
    template: "Bullet list",
    notes: index === 1 ? [{ code: "text_shortened" }] : [],
  }));
  const preview = {
    type: "ppt_preview",
    capability_id: "ppt_builder",
    file_name: "Budget.pptx",
    pdf_download_url: "/fs/download/private",
    summary,
  };
  const reply: ChatMessage = {
    ...entry.call,
    rank: 6,
    channel: "final",
    parts: [{ type: "text", text: "The presentation is ready" }],
    metadata: { ui_parts: [preview] as unknown as NonNullable<ChatMessage["metadata"]>["ui_parts"] },
  };
  const render = (messages: ChatMessage[]) =>
    act(() => root.render(<TraceDetailDrawer entry={entry} messages={messages} onClose={() => {}} />));
  render([entry.call, entry.result!, reply]);
  expect(container.textContent).toContain("Budget.pptx");
  expect(container.textContent).toContain("Finance committee");
  expect(container.textContent).toContain("slide_count12");
  expect(container.textContent).toContain("Travel costs");
  expect(container.textContent).toContain("Some text was shortened to fit.");
  expect(container.textContent).not.toContain("/fs/download/");
  expect(container.textContent).not.toContain("10 of 12 slides shown");
  expect(container.textContent).not.toContain("Appendix 8");
  expect(container.querySelectorAll("ol > li")).toHaveLength(10);
  const more = [...container.querySelectorAll("button")].find((button) => button.textContent === "Show 2 more items");
  expect(more).toBeDefined();
  act(() => more!.click());
  expect(container.querySelectorAll("ol > li")).toHaveLength(12);
  expect(container.textContent).toContain("Appendix 9");
  expect(container.textContent).not.toContain("Show 2 more items");
  expect(document.activeElement).toBe(container.querySelector('section[aria-label="Preview"]'));

  const second = toolEntry(
    "build_presentation",
    {},
    {
      tool_ref: "ppt_builder_build",
      is_error: false,
      blocks: [{ kind: "text", text: output }],
    },
    "second-ppt",
  );
  render([entry.call, entry.result!, { ...second.call, rank: 3 }, { ...second.result!, rank: 4 }, reply]);
  expect(container.textContent).toContain("slide_count12");
  expect(container.textContent).not.toContain("Travel costs");
});

it("shows PowerPoint planning and revision outcomes and their recorded request fields", () => {
  const render = (result: string) => {
    const entry = toolEntry(
      "build_presentation",
      { changes: { op: "edit", slide: 1, field: "title", value: "Plan" }, message: "Stick to the schedule." },
      result,
      "ppt",
    );
    act(() => root.render(<TraceDetailDrawer entry={entry} onClose={() => {}} />));
  };
  render("Plan proposed: nothing was built yet.");
  expect(container.textContent).toContain("The tool proposed a presentation outline.");
  expect(container.textContent).not.toContain("changes");
  expect(container.textContent).toContain("messageStick to the schedule.");
  render("Some images could not be loaded. No deck was built: some slides need a revision.");
  expect(container.textContent).toContain("The presentation still needs to be built.");
  expect(container.textContent).not.toContain("The PowerPoint file is available");
});

it("shows a top-level result array and keeps large recorded integers precise without a tool mapping", () => {
  const entry = toolEntry("new_list_tool", {}, '[9007199254740993, "second"]', "array");
  act(() => root.render(<TraceDetailDrawer entry={entry} onClose={() => {}} />));
  expect(container.textContent).toContain("09007199254740993");
  expect(container.textContent).toContain("1second");
});

it("shows only the first line of top-level scalars and lists matching request and result fields once", () => {
  const short = "📊".repeat(160);
  const entry = toolEntry(
    "new_tool",
    { title: "Report", single_line: short, multiline: "first line\nsecond line", list: [1, 2] },
    {
      title: "Report",
      result_count: 7,
      description: "x".repeat(300_000),
      multiline: "first line\nresult line",
      nested: { count: 10 },
    },
    "large",
  );
  act(() => root.render(<TraceDetailDrawer entry={entry} onClose={() => {}} />));
  expect(container.textContent).toContain(short);
  expect(container.textContent).toContain("result_count7");
  expect(container.textContent).toContain("first line...");
  expect(container.textContent).toContain("description" + "x".repeat(160) + "...");
  expect(container.textContent).not.toMatch(/second line|result line|list|nested/);
  expect(container.textContent).not.toContain("x".repeat(161));
  const keys = [...container.querySelectorAll("dt")];
  const [title] = keys.filter((key) => key.textContent === "title");
  expect(title.closest("section")?.querySelector("h3")?.textContent).toBe("Result");
  expect(container.textContent?.match(/titleReport/g)).toHaveLength(1);
  expect(keys.filter((key) => key.textContent === "multiline")).toHaveLength(2);
  expect(container.querySelector("details")).toBeNull();
});

it("only skips the argument shown on the trace row when using the generic web result view", () => {
  const url = "https://example.test/first";
  const entry = toolEntry("fetch_url", { url }, { url, related_url: "https://example.test/second" }, "web-fallback");
  act(() => root.render(<TraceDetailDrawer entry={entry} onClose={() => {}} />));
  expect([...container.querySelectorAll("dt")].map((key) => key.textContent)).toEqual(["related_url"]);
  expect(container.textContent).not.toContain("example.test");
});
