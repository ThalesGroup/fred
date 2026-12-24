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

import type { ChatMessage } from "src/slices/runtime/runtimeOpenApi";
import type { BuildNote, BuiltSlide } from "@rework/features/capabilities/ppt_filler/types";
import { parseDocumentTreeTrace } from "./documentTreeTrace";
import {
  isToolCall,
  isToolResult,
  toolArgs,
  toolCallId,
  toolName,
  toolResultContent,
  toolResultId,
  toolResultOk,
  toolSlug,
  uiPartsOf,
  type TraceEntry,
} from "./traceUtils";

export type DetailFact = { label: string; value: unknown };
export type ToolResultTable = {
  columns: string[];
  rows: string[][];
  rowCount: number;
  columnCount: number;
};
type ResultDetails = {
  result: DetailFact[];
  summary?: string;
  notice?: string;
  excerpt?: string;
  table?: ToolResultTable;
  slides?: BuiltSlide[];
};
const PPT_BUILDER_REF = "ppt_builder_build";

export function detailToolName(rawName: string): string {
  if (rawName.startsWith("mcp__") && !rawName.startsWith("mcp__knowledge_flow__")) return "";
  return toolSlug(rawName).replace(/^(geo|chart|knowledge|traces)\./, "$1_");
}

function get(source: unknown, key: string): unknown {
  if (typeof source !== "object" || !source || !Object.prototype.hasOwnProperty.call(source, key)) return undefined;
  return (source as Record<string, unknown>)[key];
}

export function previewText(text: string, limit: number): string {
  const clean = text
    .slice(0, limit + 1)
    .replace(/\b(?:[a-z][a-z\d+.-]*:\/\/|data:)[^\s'"<>]+/gi, "[...]")
    .replace(/\/fs\/download[/?][^\s'"<>]+/gi, "[...]")
    .replace(/\b(Bearer|Basic)\s+[^\s'"<>]+/gi, "$1 [...]")
    .replace(
      /\b(password|passwd|(?:client[_-]?)?secret|credentials?|(?:api|private)[_-]?key|(?:access|refresh|session|bearer)[_-]?token|authorization)["']?\s*[:=]\s*(?:"[^"\r\n]*(?:"|$)|'[^'\r\n]*(?:'|$)|[^\s,;}]+)/gi,
      "$1=[...]",
    )
    .trim();
  return clean.length > limit || text.length > limit ? clean.slice(0, limit).trimEnd() + "..." : clean;
}

function hiddenField(key: string): boolean {
  const field = key
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .replace(/([a-z\d])([A-Z])/g, "$1_$2")
    .replace(/[^a-z\d]+/gi, "_")
    .replace(/^_+|_+$/g, "")
    .toLowerCase();
  return (
    key === "__proto__" ||
    key === "_raw" ||
    /^(?:private_|internal_|context$|headers?$|environment$|env$|auth$|token$|command$|(?:team|user|session|exchange|tool_call)_id$)/.test(
      field,
    ) ||
    /(?:^|_)(?:passwords?|passwd|passphrase|secrets?|credentials?|authorization|cookies?|api_key|private_key|(?:access|refresh|session|bearer|auth)_token|(?:artifact|download|signed)_(?:url|href))(?:$|_)/.test(
      field,
    )
  );
}

const TOOL_PREVIEW_LIMIT = 256_000;

export function toolFields(value: unknown): DetailFact[] | undefined {
  if (!value || typeof value !== "object") return undefined;
  const fieldName = get(value, "name") ?? get(value, "key");
  if (typeof fieldName === "string" && hiddenField(fieldName) && get(value, "value") !== undefined) return [];
  return Object.entries(value)
    .filter(([label]) => !hiddenField(label))
    .map(([label, fieldValue]) => ({ label, value: fieldValue }));
}

export function unwrapToolResult(data: Record<string, unknown> | null, content: string): unknown {
  if (data)
    return Object.keys(data).length === 1 && Object.prototype.hasOwnProperty.call(data, "result") ? data.result : data;
  return content.trimStart().startsWith("[") ? parseToolPayload(content) : undefined;
}

function recordedPart(message: ChatMessage, type: string): unknown {
  return (
    message.parts.find((part) => part.type === type) ?? message.metadata?.ui_parts?.find((part) => part.type === type)
  );
}

const DOCUMENT_DISCOVERY_TOOLS = new Set([
  "list_document_tree",
  "search_documents",
  "search_documents_using_vectorization",
  "knowledge_search",
  "knowledge_similarity_search",
  "similarity_search",
  "find_similar_passages",
]);
const DISCOVERY_TOOL_REFS = new Set(["document_access", "document_similarity"]);

// Reuse names from immutable discovery results across streamed message updates.
const discoveryResultNames = new WeakMap<ChatMessage, ReadonlyMap<string, string>>();

function discoveredDocumentName(message: ChatMessage, uid: string, tool?: string): string | undefined {
  if (tool !== undefined && !DOCUMENT_DISCOVERY_TOOLS.has(tool)) return undefined;
  const cached = discoveryResultNames.get(message);
  if (cached) return cached.get(uid);

  const raw = toolResultContent(message);
  if (raw.length > TOOL_PREVIEW_LIMIT || !raw.includes(uid)) return undefined;
  // A replay window may retain a Graph result after losing its paired call.
  const producer = tool ?? detailToolName(/^\s*\{\s*"tool_ref"\s*:\s*"([\w.]+)"/.exec(raw.slice(0, 160))?.[1] ?? "");
  if (!DOCUMENT_DISCOVERY_TOOLS.has(producer) && !DISCOVERY_TOOL_REFS.has(producer)) return undefined;
  const { content, payload, toolRef } = decodeToolResult(raw);
  if (tool === undefined && detailToolName(toolRef ?? "") !== producer) return undefined;
  const names = new Map<string, string>();
  if (producer === "list_document_tree") {
    for (const folder of parseDocumentTreeTrace(content)?.folders ?? []) {
      for (const document of folder.documents) {
        if (!names.has(document.uid)) names.set(document.uid, document.name);
      }
    }
  } else {
    const hits = Array.isArray(payload) ? payload : get(payload, "hits");
    for (const hit of Array.isArray(hits) ? hits : []) {
      const id = get(hit, "document_uid") ?? get(hit, "uid");
      const name = get(hit, "file_name");
      if (typeof id === "string" && typeof name === "string" && !names.has(id)) names.set(id, name);
    }
  }
  discoveryResultNames.set(message, names);
  return names.get(uid);
}

function sourceDocumentName(
  call: ChatMessage,
  messages: readonly ChatMessage[] | undefined,
  uid: string,
  attachmentNames?: ReadonlyMap<string, string>,
): string | undefined {
  const attachmentName = attachmentNames?.get(uid);
  if (attachmentName || !messages) return attachmentName;

  // Both stream and replay supply rank-ordered history. Start the window at the call.
  let first = 0;
  let last = messages.length;
  while (first < last) {
    const middle = Math.floor((first + last) / 2);
    if (messages[middle].rank < call.rank) first = middle + 1;
    else last = middle;
  }
  const start = Math.max(0, first - 250);
  const recordedCalls = new Map<string, Map<string, string>>();
  for (let index = start; index < first; index++) {
    const message = messages[index];
    if (message.session_id !== call.session_id || !isToolCall(message)) continue;
    const calls = recordedCalls.get(message.exchange_id) ?? new Map<string, string>();
    calls.set(toolCallId(message), detailToolName(toolName(message)));
    recordedCalls.set(message.exchange_id, calls);
  }
  for (let index = first - 1; index >= start; index--) {
    const message = messages[index];
    if (message.session_id !== call.session_id) continue;
    if (message.role === "user") {
      const attachments: unknown = message.metadata?.extras?.attachments;
      const attachment = Array.isArray(attachments)
        ? attachments.find((item) => get(item, "attachment_id") === uid)
        : null;
      const name = get(attachment, "name");
      if (typeof name === "string") return name;
    }
    const source = message.metadata?.sources?.find((item) => item.uid === uid);
    if (source?.file_name) return source.file_name;
    if (!isToolResult(message) || !toolResultOk(message)) continue;
    const tool = recordedCalls.get(message.exchange_id)?.get(toolResultId(message));
    const name = discoveredDocumentName(message, uid, tool);
    if (name) return name;
  }
  for (let index = messages.length - 1; index >= Math.max(first, messages.length - 250); index--) {
    const message = messages[index];
    if (message.session_id !== call.session_id) continue;
    const source = message.metadata?.sources?.find((item) => item.uid === uid);
    if (source?.file_name) return source.file_name;
  }
  return undefined;
}

export function readDocumentTraceUid(entry: Extract<TraceEntry, { kind: "combo" }>): string | undefined {
  if (detailToolName(toolName(entry.call)) !== "read_document") return undefined;
  const uid = toolArgs(entry.call).document_uid;
  return typeof uid === "string" && uid ? uid : undefined;
}

/** Use the attachment inventory or recorded evidence to name a read even while it runs. */
export function readDocumentTraceName(
  entry: TraceEntry,
  messages?: readonly ChatMessage[],
  attachmentNames?: ReadonlyMap<string, string>,
): string | undefined {
  if (entry.kind !== "combo") return undefined;
  const uid = readDocumentTraceUid(entry);
  return uid ? sourceDocumentName(entry.call, messages, uid, attachmentNames) : undefined;
}

const TABLE_PREVIEW_ROWS = 10;
const TABLE_PREVIEW_COLUMNS = 8;
const SENSITIVE_COLUMN =
  /(?:password|passwd|secret|(?:api|private)[_-]?key|(?:access|refresh|session)[_-]?token|^token|credentials?)$/i;

function parseToolPayload(content: string): unknown {
  const first = content.trimStart()[0];
  if (!first || !'[{"-0123456789tfnIN'.includes(first)) return undefined;
  try {
    // Keep exact numeric spelling in previews without scanning a large response twice.
    const json =
      content.length <= TOOL_PREVIEW_LIMIT && /\d{16}|NaN|Infinity|-0/.test(content)
        ? content.replace(
            /"(?:[^"\\]|\\.)*"|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|-?Infinity\b|NaN\b)/g,
            (token, numeric?: string) => {
              if (numeric === undefined) return token;
              const value = Number(numeric);
              return !Number.isFinite(value) ||
                Object.is(value, -0) ||
                (Number.isInteger(value) && !Number.isSafeInteger(value))
                ? JSON.stringify(numeric)
                : token;
            },
          )
        : content;
    return JSON.parse(json) as unknown;
  } catch {
    return undefined;
  }
}

export function decodeToolResult(content: string): { content: string; payload: unknown; toolRef?: string } {
  const payload = parseToolPayload(content);
  const blocks = get(payload, "blocks");
  const toolRef = get(payload, "tool_ref");
  if (typeof toolRef !== "string" || !Array.isArray(blocks) || typeof get(payload, "is_error") !== "boolean")
    return { content, payload };
  if (get(payload, "is_error")) return { content: "", payload: undefined };

  // Graph's text blocks may carry private scope metadata without any result text.
  const outputs = blocks.flatMap((block): { text?: string; value: unknown }[] => {
    if (get(block, "kind") === "json") return [{ value: get(block, "data") }];
    const text = get(block, "text");
    return get(block, "kind") === "text" && typeof text === "string" && text.trim()
      ? [{ text, value: parseToolPayload(text) }]
      : [];
  });
  const values = outputs.flatMap(({ value }) => (value === undefined ? [] : [value]));
  return {
    content: outputs.length === 1 ? (outputs[0].text ?? content) : content,
    payload: values.length > 1 ? values : values[0],
    toolRef,
  };
}

function postgresCell(column: string, value: unknown): string {
  if (value === null) return "NULL";
  if (SENSITIVE_COLUMN.test(column)) return "[...]";
  if (typeof value === "string") return previewText(value, 160) || '""';
  return typeof value === "number" || typeof value === "boolean" ? String(value) : "[...]";
}

function postgresRows(result: unknown): ResultDetails | undefined {
  const columns = get(result, "columns");
  const rows = get(result, "rows");
  if (
    !Array.isArray(columns) ||
    !columns.length ||
    !columns.every((column): column is string => typeof column === "string") ||
    !Array.isArray(rows) ||
    !rows.every((row) => Array.isArray(row) && row.length === columns.length) ||
    get(result, "row_count") !== rows.length ||
    typeof get(result, "row_limit_hit") !== "boolean"
  ) {
    return undefined;
  }
  const visibleColumns = columns.slice(0, TABLE_PREVIEW_COLUMNS);
  return {
    result: toolFields(result)?.filter(({ label }) => label !== "rows" && label !== "columns") ?? [],
    summary:
      rows.length || get(result, "rows_dropped") || get(result, "row_limit_hit") ? undefined : "emptyPostgresRows",
    table: {
      columns: visibleColumns.map((column) => previewText(column, 80)),
      rows: rows
        .slice(0, TABLE_PREVIEW_ROWS)
        .map((row) => visibleColumns.map((column, index) => postgresCell(column, row[index]))),
      rowCount: rows.length,
      columnCount: columns.length,
    },
  };
}

function postgresCatalog(content: string): ResultDetails | undefined {
  if (content.length > TOOL_PREVIEW_LIMIT) return undefined;
  const tables = Array.from(content.matchAll(/^(.+?) \(~(\d+)\): (.*)$/gm));
  const omitted = Number(
    /…\[(\d+) more tables omitted — query pg_class\/pg_attribute directly for the rest\]$/.exec(content)?.[1] ?? 0,
  );
  if (!tables.length && !omitted && content !== "No user tables found in the platform database.") return undefined;
  return {
    result: [
      { label: "table_count", value: tables.length + omitted },
      ...(omitted ? [{ label: "tables_omitted", value: omitted }] : []),
    ],
    summary: !tables.length && !omitted ? "emptyPostgresCatalog" : undefined,
    table: tables.length
      ? {
          columns: ["table_name", "approx_rows", "columns"],
          rows: tables
            .slice(0, TABLE_PREVIEW_ROWS)
            .map(([, name, count, columns]) => [previewText(name, 180), count, previewText(columns, 360)]),
          rowCount: tables.length,
          columnCount: 3,
        }
      : undefined,
  };
}

function historicalArtifact(name: string, content: string): Record<string, unknown> | undefined {
  // History stores the generated parts on the reply. The result text still identifies this call's own output.
  const text = content.slice(0, 1000);
  switch (name) {
    case "create_spreadsheet": {
      const file = /^The Excel file '([^\n]+?)' has a download button in the chat/.exec(text)?.[1];
      return file ? { file_name: file } : undefined;
    }
    case "build_presentation": {
      const match =
        /^(?:Delivered: '([^\n]+?)', (\d+) slides\.|The presentation '([^\n]+?)' \((\d+) slides\) is ready( \(no preview)?)/.exec(
          text,
        );
      return match
        ? {
            file_name: match[1] ?? match[3],
            slide_count: Number(match[2] ?? match[4]),
            pdf_preview: match[1] ? true : match[5] ? false : undefined,
          }
        : undefined;
    }
    case "fill_ppt_template": {
      const match =
        /^The presentation '([^\n]+?)' has been filled(\. A preview| \(the preview could not be generated)?/.exec(text);
      return match ? { file_name: match[1], pdf_preview: match[2] ? match[2].startsWith(".") : undefined } : undefined;
    }
    case "edit_technical_diagram": {
      const title = /^Prepared ([^\n]+?)\. diagram_id=[0-9a-f-]+, revision_id=[0-9a-f]+\./.exec(text)?.[1];
      return title ? { title } : undefined;
    }
    default:
      return undefined;
  }
}

function officeResultText(result: ChatMessage): string {
  const raw = toolResultContent(result);
  return raw.startsWith("{") && raw.length <= TOOL_PREVIEW_LIMIT ? decodeToolResult(raw).content : raw;
}

// A successful call can still be a plan or a refused operation. Keep its summary neutral.
export function unconfirmedOfficeFormat(name: string, result: ChatMessage): "PowerPoint" | "Word" | undefined {
  switch (name) {
    case "build_presentation":
    case "fill_ppt_template":
      return recordedPart(result, "ppt_preview") || historicalArtifact(name, officeResultText(result))
        ? undefined
        : "PowerPoint";
    case "select_template":
      return /^Template ".+" selected for this session\./.test(officeResultText(result).slice(0, 1000))
        ? undefined
        : "Word";
    case "read_template":
      return /^Part \S+ \(current state\):/.test(officeResultText(result).slice(0, 100)) ? undefined : "Word";
    case "edit_document":
    case "remove_unused_template_parts":
      return officeResultText(result).startsWith("Applied ") ? undefined : "Word";
    case "undo_last_edit":
      return officeResultText(result).startsWith("Undone:") ? undefined : "Word";
  }
}

function storedPresentation(result: ChatMessage, artifact: Record<string, unknown>, messages: ChatMessage[]) {
  if (artifact.pdf_preview !== true) return undefined;
  const previews = [];
  for (const message of messages) {
    if (message.session_id !== result.session_id || message.exchange_id !== result.exchange_id) continue;
    // History groups previews on the reply and may keep only the latest revision of a file.
    if (isToolResult(message) && toolResultOk(message) && message.rank !== result.rank) {
      const raw = toolResultContent(message);
      const content =
        raw.length <= TOOL_PREVIEW_LIMIT && raw.startsWith("{") && raw.includes(`"${PPT_BUILDER_REF}"`)
          ? decodeToolResult(raw).content
          : raw;
      if (historicalArtifact("build_presentation", content)?.file_name === artifact.file_name) return undefined;
    }
    if (message.role === "assistant" && message.channel === "final" && message.rank > result.rank) {
      previews.push(
        ...uiPartsOf(message).filter(
          (part) =>
            part.type === "ppt_preview" &&
            part.capability_id === "ppt_builder" &&
            part.file_name === artifact.file_name,
        ),
      );
    }
  }
  const summary = previews[0]?.summary;
  return previews.length === 1 && Array.isArray(summary) && summary.length === artifact.slide_count
    ? previews[0]
    : undefined;
}

function presentationSlides(part: unknown): ResultDetails["slides"] {
  const slides = get(part, "summary");
  if (!Array.isArray(slides) || !slides.length) return undefined;
  return slides.map((slide): BuiltSlide => {
    const text = (key: string) => {
      const value = get(slide, key);
      return typeof value === "string" ? previewText(value, 180) : "";
    };
    const number = (key: string, fallback: number) => {
      const value = get(slide, key);
      return typeof value === "number" ? value : fallback;
    };
    const notes = get(slide, "notes");
    return {
      number: number("number", 0),
      part: number("part", 1),
      parts: number("parts", 1),
      title: text("title"),
      kind: text("kind"),
      template: text("template"),
      notes: Array.isArray(notes)
        ? notes
            .slice(0, 8)
            .filter(
              (note): note is BuildNote =>
                typeof note?.code === "string" &&
                (note.kind == null || typeof note.kind === "string") &&
                (note.field == null || typeof note.field === "string") &&
                (note.count == null || typeof note.count === "number"),
            )
        : [],
    };
  });
}

const READ_PAGE_FOOTER =
  /\n\n\[More text remains — chars (\d+)–(\d+) of (\d+) read\. You have NOT seen the whole document yet; do not present this page as the complete document\. You may call this tool again with offset=(\d+) to continue reading\.\]$/;
const READ_END_FOOTER = /\n\n\[End of document \((\d+) chars total\)\.\]$/;
const EMPTY_DOCUMENT = "[The document has no readable text content.]";
const EXTRACTION_FOOTER = /\n\n\[Document extraction: (\d+) matching items in (\d+) processed text chunks\.\]$/;
const EXTRACTION_LIMIT =
  "\n\n[Note: the document exceeded the processing cap and was read head+tail; some middle content may be omitted.]";

function documentReadPage(content: string) {
  const footer = content.slice(-500);
  const page = READ_PAGE_FOOTER.exec(footer);
  const last = page ? null : READ_END_FOOTER.exec(footer);
  if (!page && !last) return undefined;
  const total = Number(page?.[3] ?? last?.[1]);
  const footerLength = (page?.[0] ?? last?.[0] ?? "").length;
  const body = content.slice(0, -footerLength);
  const start = page ? Number(page[1]) : Math.max(0, total - [...body].length);
  const end = page ? Number(page[2]) : total;
  if (end > total || ![start, end, total].every(Number.isSafeInteger)) return undefined;
  return { body, start, end, total, nextOffset: page ? Number(page[4]) : undefined };
}

// Reuse the parsed page as streamed updates rebuild the trace around saved results.
const readPagesByResult = new WeakMap<ChatMessage, ReturnType<typeof documentReadPage>>();

function readPageForResult(result: ChatMessage) {
  if (readPagesByResult.has(result)) return readPagesByResult.get(result);
  const content = toolResultContent(result);
  const page =
    toolResultOk(result) && content.length <= TOOL_PREVIEW_LIMIT
      ? (documentReadPage(content) ?? documentReadPage(decodeToolResult(content).content))
      : undefined;
  readPagesByResult.set(result, page);
  return page;
}

export type DocumentReadTraceStep = "start" | "passage" | "otherPassage" | "readAgain";

export function documentReadTraceSteps(
  entries: readonly TraceEntry[],
  partialHistory = false,
): Map<string, DocumentReadTraceStep> {
  const steps = new Map<string, DocumentReadTraceStep>();
  const firstResultRanks = new Map<string, number>();
  const resultRanksByPassage = new Map<string, Map<string, number>>();

  for (const entry of entries) {
    if (entry.kind !== "combo") continue;
    const uid = readDocumentTraceUid(entry);
    if (!uid) continue;
    const documentKey = JSON.stringify([entry.call.session_id, entry.call.exchange_id, uid]);
    const firstResultRank = firstResultRanks.get(documentKey);
    if (!entry.result) {
      // Reserve an in-flight call's position when a parallel call finishes first.
      if (firstResultRank === undefined) firstResultRanks.set(documentKey, Infinity);
      continue;
    }
    const page = readPageForResult(entry.result);
    if (!page || page.start >= page.end) continue;

    const { body, start, end, total } = page;
    const passageKey = `${documentKey}:${start}-${end}`;
    const resultRanks = resultRanksByPassage.get(passageKey) ?? new Map<string, number>();
    const previousRank = resultRanks.get(body);

    if (start > 0 || end < total) {
      let step: DocumentReadTraceStep = "passage";
      if (previousRank !== undefined && previousRank < entry.call.rank) step = "readAgain";
      else if (!partialHistory) {
        if (firstResultRank === undefined && start === 0) step = "start";
        else if ((firstResultRank ?? Infinity) < entry.call.rank) step = "otherPassage";
      }
      steps.set(toolCallId(entry.call), step);
    }

    resultRanks.set(body, Math.min(previousRank ?? entry.result.rank, entry.result.rank));
    resultRanksByPassage.set(passageKey, resultRanks);
    firstResultRanks.set(documentKey, Math.min(firstResultRank ?? entry.result.rank, entry.result.rank));
  }

  return steps;
}

function documentRead(content: string): ResultDetails | undefined {
  if (content.length > TOOL_PREVIEW_LIMIT) return undefined;
  if (content.trim() === EMPTY_DOCUMENT) {
    return { result: [{ label: "total_chars", value: 0 }], summary: "emptyDocument" };
  }
  const page = documentReadPage(content);
  if (!page) return undefined;
  const { body, start, end, total, nextOffset } = page;
  return {
    result: [
      ...(start < end ? [{ label: "read_range", value: `${start}-${end}` }] : []),
      { label: "total_chars", value: total },
      ...(nextOffset !== undefined ? [{ label: "next_offset", value: nextOffset }] : []),
    ],
    excerpt: previewText(body, 1200),
    summary: nextOffset === undefined ? "endOfDocument" : undefined,
  };
}

function documentExtraction(content: string): ResultDetails | undefined {
  const truncated = content.endsWith(EXTRACTION_LIMIT);
  const body = truncated ? content.slice(0, -EXTRACTION_LIMIT.length) : content;
  const footer = EXTRACTION_FOOTER.exec(body.slice(-200));
  const count = footer ? Number(footer[1]) : undefined;
  const empty = count === 0 || /^No items matching [^\n]+ were found in the processed text\.$/.test(body);
  if (!footer && !truncated && !empty) return undefined;
  return {
    result: footer
      ? [
          { label: "item_count", value: Number(footer[1]) },
          { label: "chunks_processed", value: Number(footer[2]) },
        ]
      : [],
    excerpt:
      footer && !empty ? previewText(body.slice(0, Math.min(1201, body.length - footer[0].length)), 1200) : undefined,
    summary: empty ? "emptyExtraction" : undefined,
    notice: truncated ? "extractionLimited" : undefined,
  };
}

function wikiExcerpt(content: string): string | undefined {
  const end =
    /\n\n\[(?:Read chars \d+-\d+ of \d+\. MORE TEXT REMAINS [^\n]+|End of page reached \(\d+ chars total\)\.)\]$/.exec(
      content,
    );
  return end ? previewText(content.slice(0, end.index).replace(/^# [^\n]+\n\n/, ""), 1200) : undefined;
}

function presentationDetail(
  name: string,
  result: ChatMessage,
  content: string,
  messages?: ChatMessage[],
): ResultDetails | undefined {
  const part = recordedPart(result, "ppt_preview");
  const historical = historicalArtifact(name, content);
  const slides =
    name === "build_presentation"
      ? presentationSlides(part ?? (historical && messages && storedPresentation(result, historical, messages)))
      : undefined;
  const file = get(part, "file_name") ?? historical?.file_name;
  const count = slides?.length ?? historical?.slide_count;
  const preview = part ? true : historical?.pdf_preview;
  const fields = toolFields({ file_name: file, slide_count: count, pdf_preview: preview }) ?? [];
  if (part || historical) return { result: fields.filter(({ value }) => value !== undefined), slides };
  if (content.startsWith("Plan proposed: nothing was built yet.")) return { result: [], summary: "presentationPlan" };
  if (
    content.startsWith("No deck was built: unchanged, deck already delivered as '") ||
    content.startsWith("No deck was built: nothing changed.")
  ) {
    return { result: [], summary: "presentationUnchanged" };
  }
  if (/\bNo deck was built(?: yet)?:/.test(content)) return { result: [], summary: "presentationPending" };
  return undefined;
}

// The image tools answer a JSON list of {name, description?}; a search can put a
// note line for the model before it, or answer only with a no-match note.
function presentationImages(content: string): ResultDetails | undefined {
  const start = content.startsWith("[") ? 0 : content.indexOf("\n[") + 1;
  if (start === 0 && !content.startsWith("[")) {
    return content.startsWith("No image matches '")
      ? { result: [{ label: "image_count", value: 0 }], summary: "noImageMatch" }
      : undefined;
  }
  let images: unknown;
  try {
    images = JSON.parse(content.slice(start));
  } catch {
    return undefined;
  }
  if (!Array.isArray(images) || !images.every((image) => typeof get(image, "name") === "string")) return undefined;
  const described = images.some((image) => typeof get(image, "description") === "string");
  return {
    result: [{ label: "image_count", value: images.length }],
    notice: start > 0 ? "partialImageMatch" : undefined,
    table: images.length
      ? {
          columns: described ? ["name", "description"] : ["name"],
          rows: images.slice(0, TABLE_PREVIEW_ROWS).map((image) => {
            const name = previewText(String(get(image, "name")), 120);
            const description = get(image, "description");
            return described ? [name, typeof description === "string" ? previewText(description, 200) : ""] : [name];
          }),
          rowCount: images.length,
          columnCount: described ? 2 : 1,
        }
      : undefined,
  };
}

function dedicatedResult(
  name: string,
  result: ChatMessage,
  content: string,
  value: unknown,
  messages?: ChatMessage[],
): ResultDetails | undefined {
  switch (name) {
    case "read_document":
      return documentRead(content);
    case "extract_from_document":
      return documentExtraction(content);
    case "wiki_read_page": {
      const excerpt = wikiExcerpt(content);
      return excerpt ? { result: [], excerpt } : undefined;
    }
    case "postgres_run_query":
      return postgresRows(value);
    case "postgres_list_tables":
      return postgresCatalog(content);
    case "search_presentation_images":
    case "list_presentation_images":
      return presentationImages(content);
    case "build_presentation":
    case "fill_ppt_template":
      return presentationDetail(name, result, content, messages);
    case "execute": {
      const code = /\[Command (?:failed|succeeded) with exit code (-?\d+)\]\s*$/.exec(content.slice(-160))?.[1];
      return code === undefined ? undefined : { result: [{ label: "exit_code", value: Number(code) }] };
    }
    default:
      return undefined;
  }
}

function artifactFields(result: ChatMessage): DetailFact[] {
  const artifacts = uiPartsOf(result).flatMap(({ file_name, title, version }) => {
    if (typeof file_name !== "string" && typeof title !== "string") return [];
    return [
      Object.fromEntries(
        Object.entries({ file_name, title, version }).filter(
          ([, value]) => typeof value === "string" || typeof value === "number",
        ),
      ),
    ];
  });
  return artifacts.length > 1 ? [{ label: "artifacts", value: artifacts }] : (toolFields(artifacts[0]) ?? []);
}

export function projectToolDetail(
  entry: Extract<TraceEntry, { kind: "combo" }>,
  decoded: ReturnType<typeof decodeToolResult>,
  messages?: ChatMessage[],
  attachmentNames?: ReadonlyMap<string, string>,
): ResultDetails & { request: DetailFact[] } {
  const name = detailToolName(toolName(entry.call));
  const args = toolArgs(entry.call);
  const request = toolFields(args) ?? [];
  if (
    typeof args.document_uid === "string" &&
    ["read_document", "summarize_document", "extract_from_document", "read_image"].includes(name)
  ) {
    const index = request.findIndex(({ label }) => label === "document_uid");
    const file = sourceDocumentName(entry.call, messages, args.document_uid, attachmentNames);
    if (index >= 0) request.splice(index, 1, ...(file ? [{ label: "file_name", value: file }] : []));
  }
  if (!entry.result || !toolResultOk(entry.result)) return { request, result: [] };

  const { content, payload } = decoded;
  const detail = dedicatedResult(name, entry.result, content, payload, messages);
  if (detail) return { request, ...detail };

  const fields = toolFields(payload) ?? (payload !== undefined ? [{ label: "value", value: payload }] : []);
  const output = fields.filter(
    ({ label, value }) =>
      !((label === "ok" || label === "success") && value === true) && !(label === "status" && value === "success"),
  );
  for (const artifact of artifactFields(entry.result)) {
    if (!output.some(({ label }) => label === artifact.label)) output.push(artifact);
  }
  if (!output.length) output.push(...(toolFields(historicalArtifact(name, content)) ?? []));
  return { request, result: output };
}
