// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import type { ChatMessage } from "../../slices/runtime/runtimeOpenApi";
import {
  resolveTraceDocument,
  isReadDocumentTool,
  toolArgs,
  traceEntryKey,
  toolCallId,
  toolName,
  toolResultContent,
  toolResultFailure,
  toolInputsVisible,
  toolResultOk,
  toolSlug,
  uiPartsOf,
  type TraceEntry,
} from "./traceUtils";

type ToolEntry = Extract<TraceEntry, { kind: "combo" }>;
export type ToolFact = { label: string; value: string | number | boolean | null };

// Only business fields owned by tools shipped in Weaver. An external MCP with a
// matching suffix does not inherit these permissions. Content/code, scope IDs,
// credentials and provider diagnostics are deliberately absent.
const REQUEST_FIELDS: Record<string, readonly string[]> = {
  search_documents: ["query", "top_k"],
  list_document_tree: [],
  read_document: ["offset", "max_chars"],
  summarize_document: [],
  extract_from_document: ["what_to_extract"],
  find_similar_passages: ["query", "top_k"],
  list_tabular_documents: [],
  describe_tabular_documents: ["table_names"],
  query_tabular_documents: ["sql", "max_rows"],
  search_tabular_values: ["keyword", "max_rows_per_table", "max_matching_tables"],
  web_search: ["query"],
  fetch_url: [],
  write_document: ["title"],
  render_html_artifact: ["title"],
  create_spreadsheet: ["file_name", "language"],
  list_images_in_folder: ["folder"],
  fill_ppt_template: ["file_name", "title"],
  build_presentation: ["file_name", "title"],
  select_template: ["label"],
  read_template: ["part"],
  edit_document: ["changes_template"],
  remove_unused_template_parts: [],
  undo_last_edit: ["collaborator_asked"],
  memory_remember: ["text"],
  memory_edit: ["text"],
  memory_forget: [],
  wiki_list_pages: ["offset", "wiki"],
  wiki_search: ["query", "type", "tag", "offset", "wiki"],
  wiki_read_page: ["path", "offset", "wiki"],
  wiki_read_file: ["path", "offset", "wiki"],
  wiki_edit_page: ["path", "wiki"],
  wiki_create_page: ["title", "parent_path", "wiki"],
  wiki_propose_file: ["title", "parent_path", "wiki"],
  wiki_submit_proposal: [],
  load_skill: [],
  read_skill_file: ["path"],
  execute: [],
  task: ["subagent_type"],
  delegate: ["agent_name"],
  write_todos: [],
  ask_user: [],
  read_conversation_file: ["workspace_path"],
  publish_conversation_file: ["workspace_path", "path"],
};

export function detailToolName(name: string): string {
  if (name.startsWith("mcp__") && !name.startsWith("mcp__knowledge_flow__")) return "";
  const slug = toolSlug(name);
  return Object.prototype.hasOwnProperty.call(REQUEST_FIELDS, slug) ? slug : "";
}

/** A bounded plain-text preview, never a link or rendered provider payload. */
export function toolPreview(text: string, limit = 1200): string {
  const redacted = (limit === Infinity ? text : text.slice(0, 20_001))
    .replace(/\b(?:[a-z][a-z\d+.-]*:\/\/|data:)[^\s'"<>]+/gi, "[...]")
    .replace(/\/fs\/download[/?][^\s'"<>]+/gi, "[...]")
    .replace(/\b(Bearer|Basic)\s+[^\s'"<>]+/gi, "$1 [...]")
    .replace(
      /\b(password|passwd|(?:client[_-]?)?secret|credentials?|(?:api|private)[_-]?key|(?:access|refresh|session|bearer)[_-]?token|authorization)["']?\s*[:=]\s*(?:"[^"\r\n]*(?:"|$)|'[^'\r\n]*(?:'|$)|[^\s,;}]+)/gi,
      "$1=[...]",
    )
    .trim();
  return redacted.length > limit || (text.length > 20_001 && limit !== Infinity)
    ? redacted.slice(0, limit).trimEnd() + "..."
    : redacted;
}

function fields(source: Record<string, unknown>, keys: readonly string[]): ToolFact[] {
  return keys.flatMap((label): ToolFact[] => {
    const value = source[label];
    if (typeof value === "string" && value.trim())
      return [{ label, value: toolPreview(value, label === "sql" ? Infinity : 1200) }];
    if (typeof value === "number" && Number.isFinite(value)) return [{ label, value }];
    if (value === null) return [{ label, value: null }];
    if (typeof value === "boolean") return [{ label, value }];
    if (Array.isArray(value) && value.length && value.slice(0, 12).every((item) => typeof item === "string"))
      return [{ label, value: toolPreview(value.slice(0, 12).join(", ")) + (value.length > 12 ? "..." : "") }];
    return [];
  });
}

export function toolRequestFacts(entry: ToolEntry): ToolFact[] {
  // A call alone is not proof of approval. Never reveal proposed inputs while
  // pending, including saved traces where no active approval card is available.
  if (!toolInputsVisible(entry)) return [];
  const name = detailToolName(toolName(entry.call));
  const args = toolArgs(entry.call);
  const facts = fields(args, REQUEST_FIELDS[name] ?? []);
  // Retain the diagnostic allowlist: malformed identifiers help repair native
  // calls. They are never inferred from provider failure bodies.
  if (name && toolResultFailure(entry.result)) {
    const diagnostics: Record<string, string[]> = {
      describe_tabular_documents: ["document_uids"],
      query_tabular_documents: ["dataset_uids"],
      search_tabular_values: ["dataset_uids"],
      read_conversation_file: ["document_id"],
      publish_conversation_file: ["expected_content_id", "request_key"],
    };
    facts.push(...fields(args, diagnostics[name] ?? []));
  }
  for (const [key, label] of [
    ["operations", "operation_count"],
    ["edits", "operation_count"],
    ["sheets", "sheet_count"],
    ["todos", "task_count"],
  ]) {
    if (name && Array.isArray(args[key])) facts.push({ label, value: args[key].length });
  }
  return facts;
}

// These suffixes are emitted by document_tool_result and the wiki's _ok.
// Strip only their exact trailing form, with bounded work, before reading footers.
function withoutToolCitation(content: string): string {
  const tail = content.slice(-8192);
  return (
    content.slice(0, content.length - tail.length) +
    tail
      .replace(/\n\nSource reference \(use this exact link; never display internal identifiers\): \{[^\n]*\}$/, "")
      .replace(
        /\n\n\[Canonical citation URL: [^\n]+\nUse this exact URL when citing this source\. It is relative to Fred; do not invent a host or rebuild the path from the title\.\]$/,
        "",
      )
  );
}

/** Graph traces wrap the same producer text/JSON in ToolInvocationResult blocks.
 * Private metadata and error blocks never become presentation content. */
export function decodeToolDetail(content: string): { content: string; data: Record<string, unknown> | null } {
  content = withoutToolCitation(content);
  try {
    const parsed: unknown = JSON.parse(content);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { content, data: null };
    const data = parsed as Record<string, unknown>;
    if (typeof data.tool_ref === "string" && Array.isArray(data.blocks) && typeof data.is_error === "boolean") {
      if (data.is_error) return { content: "", data: null };
      const blocks = data.blocks.filter((block) => block && (block.kind === "text" || block.kind === "json"));
      if (blocks.length !== 1) return { content: "", data: null };
      const block = blocks[0];
      const value = block.kind === "text" ? block.text : JSON.stringify(block.data);
      // Only one envelope; no recursive walk of provider objects.
      if (typeof value !== "string") return { content: "", data: null };
      let payload: unknown;
      try {
        payload = JSON.parse(value);
      } catch {
        payload = null;
      }
      return {
        content: withoutToolCitation(value),
        data:
          payload && typeof payload === "object" && !Array.isArray(payload)
            ? (payload as Record<string, unknown>)
            : null,
      };
    }
    return { content, data };
  } catch {
    return { content, data: null };
  }
}

function documentReadPage(content: string) {
  const page =
    /\n\n\[More text remains — chars (\d+)–(\d+) of (\d+) read\.[\s\S]*offset=(\d+) to continue reading\.\]$/.exec(
      content.slice(-500),
    );
  const last = /\n\n\[End of document \((\d+) chars total\)\.\]$/.exec(content.slice(-100));
  const footer = page ?? last;
  if (!footer) return null;
  const body = content.slice(0, -footer[0].length);
  const total = Number(page?.[3] ?? last?.[1]);
  const start = page ? Number(page[1]) : total - [...body].length;
  const end = page ? Number(page[2]) : total;
  if (![start, end, total].every(Number.isSafeInteger) || start < 0 || start > end || end > total) return null;
  return { body, start, end, total, nextOffset: page ? Number(page[4]) : undefined };
}

export type DocumentReadTraceStep = "start" | "passage" | "otherPassage" | "readAgain";

/** Only earlier completed reads in this turn establish progression, even when calls overlap. */
export function documentReadTraceSteps(entries: TraceEntry[], partialHistory = false) {
  const steps = new Map<string, DocumentReadTraceStep>();
  const firstResults = new Map<string, number>();
  const passages = new Map<string, Map<string, number>>();
  for (const entry of entries) {
    if (entry.kind !== "combo" || !isReadDocumentTool(toolName(entry.call))) continue;
    const uid = toolArgs(entry.call).document_uid;
    if (typeof uid !== "string" || !uid) continue;
    const key = JSON.stringify([entry.call.session_id, entry.call.exchange_id, uid]);
    const first = firstResults.get(key);
    if (!entry.result) {
      if (first === undefined) firstResults.set(key, Infinity);
      continue;
    }
    if (!toolResultOk(entry.result)) continue;
    const raw = toolResultContent(entry.result);
    const page = raw.length <= 256_000 ? documentReadPage(decodeToolDetail(raw).content) : null;
    if (!page || page.start >= page.end) continue;
    const { body, start, end, total } = page;
    const range = JSON.stringify([key, start, end]);
    const results = passages.get(range) ?? new Map<string, number>();
    const previous = results.get(body);
    if (start > 0 || end < total) {
      const step =
        previous !== undefined && previous < entry.call.rank
          ? "readAgain"
          : (first ?? Infinity) < entry.call.rank
            ? "otherPassage"
            : !partialHistory && first === undefined && start === 0
              ? "start"
              : "passage";
      steps.set(traceEntryKey(entry), step);
    }
    results.set(body, Math.min(previous ?? Infinity, entry.result.rank));
    passages.set(range, results);
    firstResults.set(key, Math.min(first ?? Infinity, entry.result.rank));
  }
  return steps;
}

const OUTPUT_FIELDS = ["file_name", "title", "version", "slide_count", "sheet_count", "item_count", "chunks_processed"];

export function projectToolDetail(entry: ToolEntry, entries: TraceEntry[], messages: ChatMessage[] = []) {
  const name = detailToolName(toolName(entry.call));
  const request = toolRequestFacts(entry);
  const result: ToolFact[] = [];
  let excerpt: string | undefined;
  let notice: string | undefined;
  if (!entry.result || !toolResultOk(entry.result) || !name) return { request, result, excerpt, notice };
  const args = toolArgs(entry.call);
  if (typeof args.document_uid === "string") {
    const target = resolveTraceDocument(entries, args.document_uid, toolCallId(entry.call), messages);
    if (target?.name) request.unshift({ label: "file_name", value: toolPreview(target.name) });
    if (target?.folder) request.push({ label: "folder", value: toolPreview(target.folder) });
  }
  const raw = toolResultContent(entry.result);
  const content = raw.length <= 256_000 ? decodeToolDetail(raw).content : "";
  // Do not parse unbounded results merely to show a few metadata fields.
  if (content.length <= 256_000) {
    try {
      const payload: unknown = JSON.parse(content);
      if (name === "list_images_in_folder" && Array.isArray(payload))
        result.push({ label: "image_count", value: payload.length });
      if (payload && typeof payload === "object" && !Array.isArray(payload))
        result.push(...fields(payload as Record<string, unknown>, OUTPUT_FIELDS));
    } catch {
      /* Prose is handled only by the explicit producer contracts below. */
    }
  }
  for (const part of uiPartsOf(entry.result)) {
    result.push(...fields(part, OUTPUT_FIELDS));
    if (part.type === "memory_note" && ["remembered", "edited", "forgotten"].includes(String(part.action)))
      notice = `memory_${part.action}`;
    if (part.type === "ppt_preview" && Array.isArray(part.summary))
      result.push({ label: "slide_count", value: part.summary.length });
  }
  if (name === "load_skill") {
    const skill = /^Loaded platform skill: (.+?) \(/.exec(content.slice(0, 1000));
    if (skill) result.push({ label: "skill_name", value: toolPreview(skill[1]) });
  }
  if (name === "read_document") {
    const page = documentReadPage(content);
    if (page) {
      excerpt = toolPreview(page.body);
      result.push({ label: "total_chars", value: page.total });
      if (page.nextOffset !== undefined)
        result.push(
          { label: "read_range", value: `${page.start}-${page.end}` },
          { label: "next_offset", value: page.nextOffset },
        );
      else notice = "endOfDocument";
    } else if (content.trim() === "[The document has no readable text content.]") notice = "emptyDocument";
  }
  if (name === "extract_from_document") {
    const footer = /\n\n\[Document extraction: (\d+) matching items in (\d+) processed text chunks\.\]/.exec(content);
    if (footer) {
      result.push(
        { label: "item_count", value: Number(footer[1]) },
        { label: "chunks_processed", value: Number(footer[2]) },
      );
      if (Number(footer[1])) excerpt = toolPreview(content.slice(0, footer.index));
      else notice = "emptyExtraction";
    } else if (/^No items matching [^\n]+ were found in the processed text\./.test(content)) notice = "emptyExtraction";
    if (content.endsWith("was read head+tail; some middle content may be omitted.]")) notice = "extractionLimited";
  }
  if (name === "wiki_read_page" || name === "wiki_read_file") {
    const footer =
      /\n\n\[(?:Read chars \d+-\d+ of \d+\. MORE TEXT REMAINS [^\n]+|End reached \(\d+ chars total\)\.)\]$/.exec(
        content,
      );
    if (footer) excerpt = toolPreview(content.slice(0, footer.index));
  }
  if (name === "execute") {
    const code = /\[Command (?:failed|succeeded) with exit code (-?\d+)\]\s*$/.exec(content.slice(-160));
    if (code) result.push({ label: "exit_code", value: Number(code[1]) });
  }
  // Saved history may keep file UI parts on the reply instead of the tool. Use
  // only the producer's delivery sentence, never another call's final artefacts.
  if (["create_spreadsheet", "build_presentation", "fill_ppt_template"].includes(name)) {
    const file = /^(?:The Excel file |The presentation |Delivered: )'([^\n]+?)'/.exec(content.slice(0, 1000));
    if (file) result.push({ label: "file_name", value: toolPreview(file[1]) });
    const count = /^Delivered: '[^\n]+?', (\d+) slides\.|^The presentation '[^\n]+?' \((\d+) slides\)/.exec(
      content.slice(0, 1000),
    );
    if (count) result.push({ label: "slide_count", value: Number(count[1] ?? count[2]) });
    if (content.startsWith("Plan proposed: nothing was built yet.")) notice = "presentationPlan";
    else if (
      content.startsWith("No deck was built: unchanged") ||
      content.startsWith("No deck was built: nothing changed.")
    )
      notice = "presentationUnchanged";
    else if (/^No deck was built(?: yet)?:/.test(content)) notice = "presentationPending";
  }
  const unique = [...new Map(result.map((fact) => [fact.label, fact])).values()];
  return {
    request: request.filter(
      (fact) => !unique.some((other) => other.label === fact.label && other.value === fact.value),
    ),
    result: unique,
    excerpt,
    notice,
  };
}
