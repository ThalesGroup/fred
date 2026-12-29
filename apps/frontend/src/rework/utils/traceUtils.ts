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

import type {
  Channel,
  ChatMessage,
  SkillLoadAttribution,
  ToolCallPart,
  ToolFailure,
  ToolResultPart,
  TraceFailureCategory,
  VectorSearchHit,
} from "../../slices/runtime/runtimeOpenApi";
import type { RawSqlResponse } from "../../slices/knowledgeFlow/knowledgeFlowOpenApi";
import type { RawUiPart } from "@rework/types/parts";
import { failedToolCallIds, parseWriteTodosSnapshot } from "./agentTodo";
import { parseDocumentTreeTrace } from "./documentTreeTrace";
import { parseTabularTraceResult, tabularToolKind } from "./tabularTrace";
import { parseWebResearchResult, webResearchTarget, webResearchToolKind } from "./webResearchTrace";
import { DELEGATE_TOOL, parseDelegationResult, type DelegationResult } from "./agentDelegation";

export function skillLoadOf(
  message: ChatMessage,
): Required<
  Pick<
    SkillLoadAttribution,
    "name" | "skill_id" | "space_id" | "space_name" | "origin" | "load_id" | "child" | "builtin" | "partial"
  >
> | null {
  const extras = message.metadata?.extras as Record<string, unknown> | undefined;
  const value = extras?.skill_load;
  if (!value || typeof value !== "object") return null;
  const load = value as Record<string, unknown>;
  return typeof load.name === "string" &&
    typeof load.skill_id === "string" &&
    typeof load.space_id === "string" &&
    typeof load.space_name === "string" &&
    typeof load.load_id === "string" &&
    (load.origin === "user" || load.origin === "agent")
    ? {
        name: load.name,
        skill_id: load.skill_id,
        space_id: load.space_id,
        space_name: load.space_name,
        origin: load.origin,
        load_id: load.load_id,
        child: load.child === true,
        builtin: load.builtin === true,
        partial: load.partial === true,
      }
    : null;
}

export const TRACE_CHANNELS: Channel[] = [
  "plan",
  "thought",
  "observation",
  "tool_call",
  "tool_result",
  "system_note",
  "error",
];
export const FINAL_CHANNELS: Channel[] = ["final"];

// Discriminated union representing one visual row in ThoughtTrace
export type TraceEntry =
  | { kind: "solo"; message: ChatMessage }
  | { kind: "combo"; call: ChatMessage; result?: ChatMessage };

export type TraceStatus = "unavailable" | "pending" | "awaiting_confirmation" | "ok" | "error" | "streaming";

export function isTraceChannel(channel: Channel): boolean {
  return TRACE_CHANNELS.includes(channel);
}

export function isFinalChannel(channel: Channel): boolean {
  return FINAL_CHANNELS.includes(channel);
}

export function isInlineHttpFailure(category?: TraceFailureCategory | null): boolean {
  return category === "http_400" || category === "http_other_4xx";
}

/** Shared failure selection for live conversation and read-only diagnostic replay. */
export function chatFailureMessages(messages: ChatMessage[]) {
  let policyError: ChatMessage | undefined;
  for (const message of messages) {
    if (message.channel === "error" && message.metadata?.content_notice) policyError = message;
  }
  const terminalError = policyError?.metadata?.support_error_ref
    ? policyError
    : messages.find((message) => message.channel === "error" && message.metadata?.support_error_ref);
  return { policyError, terminalError };
}

function toolCallPart(msg: ChatMessage): ToolCallPart | undefined {
  const p = msg.parts?.[0];
  if (p?.type === "tool_call") return p as ToolCallPart;
  return undefined;
}

function toolResultPart(msg: ChatMessage): ToolResultPart | undefined {
  const p = msg.parts?.[0];
  if (p?.type === "tool_result") return p as ToolResultPart;
  return undefined;
}

export function isToolCall(msg: ChatMessage): boolean {
  return msg.channel === "tool_call" && toolCallPart(msg) !== undefined;
}

export function isToolResult(msg: ChatMessage): boolean {
  return msg.channel === "tool_result" && toolResultPart(msg) !== undefined;
}

export function toolCallId(msg: ChatMessage): string {
  return toolCallPart(msg)?.call_id ?? "";
}

export function toolResultId(msg: ChatMessage): string {
  return toolResultPart(msg)?.call_id ?? "";
}

export function toolName(msg: ChatMessage): string {
  return toolCallPart(msg)?.name ?? "";
}

// Maps known provider identifiers (from mcp__<provider>__ prefix) to display names.
// Providers not listed here fall back to title-cased provider string.
const PROVIDER_DISPLAY: Record<string, string> = {
  github: "GitHub",
  gitlab: "GitLab",
  jira: "Jira",
  confluence: "Confluence",
  slack: "Slack",
  notion: "Notion",
  google: "Google",
  linear: "Linear",
};

// Well-known compound slugs that don't follow the verb-first pattern.
// Also covers raw tool names emitted by specific MCP servers (no server prefix
// because langchain-mcp-adapters defaults to tool_name_prefix=False).
const SLUG_OVERRIDES: Record<string, string> = {
  web_search: "Searching the web",
  search_web: "Searching the web",
  browse_web: "Browsing the web",
  // tavily-mcp v0.2.x reports its tool as "tavily-search"
  "tavily-search": "Searching the web",
  tavily_search: "Searching the web",
  fill_ppt_template: "Generating the PowerPoint",
};

// Group names match the MCP mounts and Fred tool sources.
const TOOL_LABEL_GROUPS: Record<string, readonly string[]> = {
  "mcp.text": ["search_documents"],
  "mcp.prometheusOps": [
    "prometheus_query",
    "prometheus_query_range",
    "prometheus_series",
    "prometheus_metrics",
    "prometheus_metrics_catalog",
    "prometheus_metadata",
    "prometheus_labels",
    "prometheus_label_values",
    "prometheus_targets",
  ],
  "capabilities.documentAccess": ["list_document_tree"],
  "capabilities.documents": [
    "read_image",
    "read_document",
    "summarize_document",
    "extract_from_document",
    "find_similar_passages",
  ],
  "capabilities.writableDocument": ["open_writable_document", "write_document"],
  "capabilities.memory": ["memory_remember", "memory_edit", "memory_forget"],
  "capabilities.teamWiki": [
    "wiki_list_pages",
    "wiki_search",
    "wiki_read_page",
    "wiki_read_file",
    "wiki_edit_page",
    "wiki_create_page",
    "wiki_propose_file",
    "wiki_submit_proposal",
    // Retired names, kept so earlier conversations still group their calls.
    "wiki_propose_page_text",
    "wiki_propose_page",
  ],
  "capabilities.htmlArtifact": ["render_html_artifact"],
  "capabilities.geo": ["geo_render_points"],
  "capabilities.chart": ["chart_render"],
  "capabilities.pptFiller": ["list_images_in_folder", "fill_ppt_template", "build_presentation"],
  "capabilities.wordTemplate": [
    "select_template",
    "read_template",
    "edit_document",
    "remove_unused_template_parts",
    "undo_last_edit",
  ],
  "capabilities.platformOps": ["postgres_list_tables", "postgres_run_query"],
  "capabilities.processAuthoring": ["read_process", "edit_process"],
  "capabilities.projectProcess": [
    "read_process_state",
    "read_process_element",
    "file_deliverable",
    "propose_deliverable_link",
    "propose_process_change",
  ],
  "capabilities.documentOrganization": ["list_folder", "create_folder", "save_to_folder"],
  skills: ["load_skill", "read_skill_file"],
  deep: [
    "ls",
    "read_file",
    "write_file",
    "edit_file",
    "glob",
    "grep",
    "execute",
    "concat_files",
    "list_conversation_files",
    "task",
    "write_todos",
  ],
};

const TOOL_LABEL_KEY_BY_NAME = new Map(
  Object.entries(TOOL_LABEL_GROUPS).flatMap(([group, names]) =>
    names.map((name) => [name, `rework.chatTrace.toolLabels.${group}.${name}`] as const),
  ),
);

function knownToolLabelKey(rawName: string): string | null {
  if (rawName.startsWith("mcp__") && !rawName.startsWith("mcp__knowledge_flow__")) return null;
  const slug =
    rawName === "geo.render_points" || rawName === "chart.render" ? rawName.replace(".", "_") : toolSlug(rawName);
  return TOOL_LABEL_KEY_BY_NAME.get(slug) ?? null;
}

// Action verb stems → gerund display form.
const GERUNDS: Record<string, string> = {
  search: "Searching",
  find: "Finding",
  get: "Getting",
  fetch: "Fetching",
  read: "Reading",
  list: "Listing",
  create: "Creating",
  update: "Updating",
  delete: "Deleting",
  add: "Adding",
  remove: "Removing",
  send: "Sending",
  post: "Posting",
  run: "Running",
  execute: "Executing",
  query: "Querying",
  browse: "Browsing",
  write: "Writing",
};

function toTitleCase(s: string): string {
  return s ? s.charAt(0).toUpperCase() + s.slice(1).toLowerCase() : s;
}

/**
 * Bare tool slug of a raw tool name: MCP prefix and provider dropped, trailing
 * numeric suffix stripped. `mcp__knowledge_flow__query_tabular_documents_2` → `query_tabular_documents`.
 */
export function toolSlug(rawName: string): string {
  let slug = rawName;
  if (slug.startsWith("mcp__")) {
    const parts = slug.split("__");
    slug = parts.length >= 3 ? parts.slice(2).join("_") : parts.slice(1).join("_");
  }
  return slug.replace(/_\d+$/, "");
}

/**
 * Converts a raw tool name into a human-friendly label.
 *
 * Examples:
 *   mcp__tavily__web_search   → "Searching the web"
 *   mcp__github__search_issues → "Searching GitHub issues"
 *   mcp__jira__create_ticket   → "Creating Jira ticket"
 *   my_custom_tool_3           → "My Custom Tool"
 */
export function humanizeToolName(rawName: string): string {
  if (!rawName) return "Tool";

  let provider = "";

  if (rawName.startsWith("mcp__")) {
    const parts = rawName.split("__");
    if (parts.length >= 3) provider = parts[1].toLowerCase();
  }

  const slug = toolSlug(rawName);

  // Explicit overrides for well-known compound slugs
  if (SLUG_OVERRIDES[slug]) return SLUG_OVERRIDES[slug];

  const providerLabel = PROVIDER_DISPLAY[provider] ?? "";
  const words = slug.split("_").filter(Boolean);

  if (words.length === 0) return providerLabel || toTitleCase(rawName) || "Tool";

  // Verb at start: search_issues → "Searching [Provider] issues"
  const firstWord = words[0].toLowerCase();
  const startGerund = GERUNDS[firstWord];
  if (startGerund) {
    const obj = words.slice(1).join(" ").toLowerCase();
    if (providerLabel && obj) return `${startGerund} ${providerLabel} ${obj}`;
    if (providerLabel) return `${startGerund} ${providerLabel}`;
    if (obj) return `${startGerund} ${obj}`;
    return startGerund;
  }

  // Verb at end: code_search → "Searching code" (fallback after SLUG_OVERRIDES)
  const lastWord = words[words.length - 1].toLowerCase();
  const endGerund = GERUNDS[lastWord];
  if (endGerund && words.length > 1) {
    const obj = words.slice(0, -1).join(" ").toLowerCase();
    if (providerLabel && obj) return `${endGerund} ${providerLabel} ${obj}`;
    if (providerLabel) return `${endGerund} ${providerLabel}`;
    if (obj) return `${endGerund} ${obj}`;
    return endGerund;
  }

  // Fallback: title-case each word, append provider in parens if known
  const humanWords = words.map(toTitleCase).join(" ");
  return providerLabel ? `${humanWords} (${providerLabel})` : humanWords;
}

export function toolArgs(msg: ChatMessage): Record<string, unknown> {
  return toolCallPart(msg)?.args ?? {};
}

/** The typed failure this result recorded; `null` means the call succeeded. */
export function toolResultFailure(result: ChatMessage): ToolFailure | null {
  return toolResultPart(result)?.failure ?? null;
}

export function toolResultOk(result: ChatMessage): boolean {
  return toolResultFailure(result) === null;
}

export function toolResultLatencyMs(result: ChatMessage): number | null {
  return toolResultPart(result)?.latency_ms ?? null;
}

export function toolResultContent(result: ChatMessage): string {
  return toolResultPart(result)?.content ?? "";
}

/** Preview the authorized text this call returned, never a fresh file read. */
function skillFilePathOf(entry: TraceEntry): { name: string; path: string; excerpt?: true } | null {
  if (entry.kind !== "combo") return null;
  const args = toolArgs(entry.call);
  if (toolName(entry.call) === "read_skill_file") {
    return typeof args.skill_id === "string" && typeof args.path === "string"
      ? { name: args.skill_id, path: args.path }
      : null;
  }
  if (toolName(entry.call) !== "read_file" || typeof args.file_path !== "string") return null;
  // Match native validate_path: normalize redundant separators and dot segments,
  // while refusing traversal and backslashes before normalization.
  if (/[\\\u0000]/.test(args.file_path) || args.file_path.split("/").includes("..")) return null;
  const path =
    "/" +
    args.file_path
      .split("/")
      .filter((part) => part && part !== ".")
      .join("/");
  const match = /^\/skills\/([a-z0-9]+(?:-[a-z0-9]+)*)\/(.+)$/.exec(path);
  if (!match || match[2] === "SKILL.md") return null;
  return { name: match[1], path: match[2], excerpt: true };
}

export function skillFileReadOf(
  entry: TraceEntry,
): { name: string; path: string; content: string; excerpt?: true } | null {
  if (entry.kind !== "combo" || !entry.result) return null;
  const result = toolResultPart(entry.result);
  const file = skillFilePathOf(entry);
  return result && !result.failure && file ? { ...file, content: result.content } : null;
}

export function textOf(msg: ChatMessage): string {
  return (msg.parts ?? [])
    .filter((p) => p.type === "text")
    .map((p) => (p as { type: "text"; text: string }).text)
    .join("");
}

// The closed set of message-body part kinds (`ChatMessage.parts` proper).
// Everything OUTSIDE this set is a chat part riding in from `ui_parts`
// (link, geo, capability parts, kinds this build has never heard of) and
// must be RETAINED raw (#1977) — the part-renderer registry decides at
// render time what it can draw and silently skips the rest.
const MESSAGE_PART_TYPES: ReadonlySet<string> = new Set([
  "text",
  "code",
  "image_url",
  "tool_call",
  "tool_result",
  "hitl_request",
  "hitl_response",
]);

/** Key-order-independent identity, so the same part from two carriers matches. */
export function canonicalPart(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalPart).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalPart(v)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

const isUiPart = (p: { type?: unknown } | undefined): boolean =>
  typeof p?.type === "string" && !MESSAGE_PART_TYPES.has(p.type);

/**
 * All chat parts (ui_parts) carried on a message, unknown kinds included.
 *
 * Two carriers: a streamed message holds them inline in `parts`, a stored one on
 * `metadata.ui_parts`. Full rationale: RUNTIME-EXECUTION-CONTRACT.md §8.59.
 */
export function uiPartsOf(msg: ChatMessage): RawUiPart[] {
  const inline = (msg.parts ?? []).filter(isUiPart) as unknown as RawUiPart[];
  const stored = ((msg.metadata?.ui_parts ?? []) as unknown as RawUiPart[]).filter(isUiPart);
  // The common cases by far, and the only ones a session ever hits today: a turn
  // is either streaming or replayed, never both. Skips the canonical keying.
  if (stored.length === 0) return inline;
  if (inline.length === 0) return stored;

  const seen = new Set(inline.map(canonicalPart));
  return [...inline, ...stored.filter((p) => !seen.has(canonicalPart(p)))];
}

export function formatLatencyMs(ms: number | null): string {
  if (ms === null) return "";
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

// Recognized, curated tool-result content shapes. A tool result whose content
// doesn't match one of these stays redacted in the drawer (raw content from an
// unrecognized tool must not be shown to end users) — these two are common and
// specifically useful enough to justify a dedicated, richer view.
export type SqlQueryResult = Pick<RawSqlResponse, "sql_query" | "error" | "message" | "truncated"> & {
  rows: Record<string, unknown>[];
};

export type RagSearchResult = {
  query: string;
  hits: VectorSearchHit[];
};

/** Parses a tool result's content string as a JSON object, or null if it isn't one. */
export function parseToolResultContent(result: ChatMessage): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(toolResultContent(result));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function asSqlQueryResult(data: Record<string, unknown> | null): SqlQueryResult | null {
  if (data && typeof data.sql_query === "string" && Array.isArray(data.rows)) {
    const result = data as unknown as SqlQueryResult;
    return typeof result.error === "string" ? { ...result, error: userFacingSqlError(result.error) } : result;
  }
  return null;
}

/** Reduce a DuckDB diagnostic to the first actionable error for end users.
 *
 * The model still receives the complete diagnostic. The trace drawer omits
 * engine categories, candidate dumps, source excerpts and caret markers because
 * the submitted SQL is already displayed directly above the response.
 */
function userFacingSqlError(error: string): string {
  const firstLine = error.split(/\r?\n/, 1)[0]?.trim() ?? "";
  const withoutRequestPrefix = firstLine.replace(/^Invalid SQL query:\s*/i, "");
  const summary = withoutRequestPrefix.replace(/^(?:Binder|Parser|Catalog|Conversion|Invalid Input) Error:\s*/i, "");
  return summary || firstLine;
}

/** Build the curated SQL failure view from the paired call/result messages.
 *
 * Only `query_tabular_documents` is allowed to reveal one argument in the trace: the SQL is
 * already shown by the success view, and the failed result text crossed Fred's
 * typed error trust boundary before reaching the frontend. Transport details
 * such as HTTP status stay outside this payload.
 */
export function asFailedSqlQueryResult(entry: TraceEntry): SqlQueryResult | null {
  if (
    entry.kind !== "combo" ||
    !entry.result ||
    toolResultFailure(entry.result)?.code !== "invalid_arguments" ||
    toolSlug(toolName(entry.call)) !== "query_tabular_documents"
  ) {
    return null;
  }
  const sql = toolCallPart(entry.call)?.args?.sql;
  const error = toolResultContent(entry.result).trim();
  if (typeof sql !== "string" || !sql.trim() || !error) return null;
  return { sql_query: sql, rows: [], error: userFacingSqlError(error) };
}

export function asRagSearchResult(data: Record<string, unknown> | null): RagSearchResult | null {
  if (data && typeof data.query === "string" && Array.isArray(data.hits)) {
    return data as unknown as RagSearchResult;
  }
  return null;
}

// summarize_document / list_document_tree (first-party document capabilities, not
// third-party MCP tools) return their content as plain prose/tree text, not a JSON
// envelope — there's no shape to sniff, so these two are recognized by tool name
// instead of by parsed-content shape. Still a curated allowlist, not a blanket
// "show raw text for any tool" rule.
export function isSummarizeDocumentTool(name: string): boolean {
  return name === "summarize_document";
}

export function isDocumentTreeTool(name: string): boolean {
  return name === "list_document_tree";
}

/** A document or folder as an authorized result earlier in the trace named it. */
export type TraceDocumentRef = {
  kind: "document" | "folder";
  name: string;
  /** Path of the containing folder, when the result gave one. */
  folder: string | null;
};

function documentRefIn(tool: string, result: ChatMessage, id: string): TraceDocumentRef | null {
  const content = toolResultContent(result);
  if (tabularToolKind(tool)) {
    const tabular = parseTabularTraceResult(tool, content);
    const documents =
      tabular?.kind === "documents" || tabular?.kind === "schemas" || tabular?.kind === "descriptions"
        ? tabular.documents
        : [];
    const name = documents.find((document) => document.document_uid === id)?.document_name;
    return name ? { kind: "document", name, folder: null } : null;
  }
  if (isDocumentTreeTool(tool)) {
    const tree = parseDocumentTreeTrace(content);
    const path = tree?.folderPaths.get(id);
    if (path !== undefined) {
      const separator = path.lastIndexOf("/");
      return separator < 0
        ? { kind: "folder", name: path, folder: null }
        : { kind: "folder", name: path.slice(separator + 1), folder: path.slice(0, separator) };
    }
    for (const folder of tree?.folders ?? []) {
      const name = folder.documents.find((document) => document.uid === id)?.name;
      if (name) return { kind: "document", name, folder: folder.path || null };
    }
    return null;
  }
  const hit = asRagSearchResult(parseToolResultContent(result))?.hits.find((item) => item.uid === id);
  const name = hit?.file_name || hit?.title;
  return name ? { kind: "document", name, folder: null } : null;
}

/**
 * Resolve a document or folder id from the authorized tabular listings, document
 * trees and search hits before this call in the conversation; the nearest one
 * wins. The id itself is never displayed.
 */
export function resolveTraceDocument(
  entries: TraceEntry[],
  id: string,
  beforeCallId: string,
  messages: ChatMessage[] = [],
): TraceDocumentRef | null {
  const beforeIndex = entries.findIndex((entry) => entry.kind === "combo" && toolCallId(entry.call) === beforeCallId);
  const before = entries[beforeIndex];
  if (before?.kind !== "combo") return null;
  for (let index = beforeIndex - 1; index >= 0; index--) {
    const entry = entries[index];
    if (entry.kind !== "combo" || !entry.result || !toolResultOk(entry.result)) continue;
    if (entry.call.session_id !== before.call.session_id) continue;
    const ref = documentRefIn(toolName(entry.call), entry.result, id);
    if (ref) return ref;
  }
  const attachment = messages
    .filter(
      (message) =>
        message.session_id === before.call.session_id &&
        message.role === "user" &&
        message.timestamp <= before.call.timestamp &&
        (message.exchange_id !== before.call.exchange_id || message.rank < before.call.rank),
    )
    .flatMap((message) => message.metadata?.extras?.attachments ?? [])
    .find(
      (item) =>
        item &&
        typeof item === "object" &&
        ("document_id" in item ? item.document_id === id : "attachment_id" in item && item.attachment_id === id),
    );
  return attachment && typeof attachment === "object" && "name" in attachment && typeof attachment.name === "string"
    ? { kind: "document", name: attachment.name, folder: null }
    : null;
}

export function isReadDocumentTool(name: string): boolean {
  return name === "read_document" || name === "read_image";
}

/** The document or folder a read_document call targeted, when the conversation named it. */
export function readDocumentTarget(
  entry: Extract<TraceEntry, { kind: "combo" }>,
  entries: TraceEntry[],
  messages: ChatMessage[] = [],
): TraceDocumentRef | null {
  if (!toolInputsVisible(entry)) return null;
  const extras = entry.result?.metadata?.extras;
  if (toolName(entry.call) === "read_image" && extras && "image_reference" in extras) {
    const reference: unknown = extras.image_reference;
    return entry.result &&
      toolResultOk(entry.result) &&
      reference &&
      typeof reference === "object" &&
      "name" in reference &&
      typeof reference.name === "string"
      ? { kind: "document", name: reference.name, folder: null }
      : null;
  }
  const uid = toolArgs(entry.call).document_uid;
  return isReadDocumentTool(toolName(entry.call)) && typeof uid === "string"
    ? resolveTraceDocument(entries, uid, toolCallId(entry.call), messages)
    : null;
}

// The conversation filesystem tools: Deep's workspace tools (without `execute`),
// concat_files and the delivered-file tools. Each maps the arguments its view
// shows to their fact label; the first names the call's subject.
const CONVERSATION_FILE_ARGS = new Map<string, Record<string, string>>([
  ["ls", { path: "folder" }],
  ["read_file", { file_path: "file" }],
  ["write_file", { file_path: "file" }],
  ["edit_file", { file_path: "file" }],
  ["glob", { pattern: "pattern", path: "folder" }],
  ["grep", { pattern: "text", path: "folder", glob: "files" }],
  ["concat_files", { output_path: "output", paths: "inputs" }],
  ["read_conversation_file", { workspace_path: "file" }],
  ["publish_conversation_file", { path: "delivered", workspace_path: "source" }],
  ["list_conversation_files", {}],
]);

export type ConversationFileFact = { label: string; values: string[] } | { label: "size"; bytes: number };

/** What a conversation filesystem call acted on, from its arguments only:
 * paths, patterns and simple facts, never the file text. Null for other tools. */
export function conversationFileFacts(entry: Extract<TraceEntry, { kind: "combo" }>): ConversationFileFact[] | null {
  const name = toolName(entry.call);
  const shown = CONVERSATION_FILE_ARGS.get(name);
  if (!shown) return null;
  const args = toolArgs(entry.call);
  const facts: ConversationFileFact[] = [];
  for (const [key, label] of Object.entries(shown)) {
    const values = [args[key]].flat().filter((value): value is string => typeof value === "string" && !!value.trim());
    if (values.length) facts.push({ label, values });
  }
  const { content, offset, limit } = args;
  if (name === "write_file" && typeof content === "string") {
    facts.push({ label: "size", bytes: new TextEncoder().encode(content).length });
  }
  if (name === "read_file" && (typeof offset === "number" || typeof limit === "number")) {
    const from = (typeof offset === "number" ? offset : 0) + 1;
    facts.push({ label: "lines", values: [`${from}–${typeof limit === "number" ? from + limit - 1 : ""}`] });
  }
  return facts;
}

// Deep offloads a large tool result to a file named by its call id, under its
// artifacts root: `/.deep` on Fred's conversation filesystem, `/` otherwise.
const STORED_TOOL_RESULT = /^(?:\/\.deep)?\/large_tool_results\/./;

/** How the trace names a path, `short` keeping its last segment. A stored tool
 * result is named by a phrase, never by its call id. */
export function displayedFilePath(path: string, translate: TraceTranslate, short = false): string {
  if (STORED_TOOL_RESULT.test(path)) return translate("rework.chatTrace.conversationFile.storedResult");
  return short ? (path.split("/").filter(Boolean).pop() ?? "") : path;
}

/** The file or folder name, or the pattern, a conversation filesystem call acted on. */
function conversationFileSubject(entry: Extract<TraceEntry, { kind: "combo" }>, translate: TraceTranslate) {
  const [subject] = conversationFileFacts(entry) ?? [];
  if (!subject || "bytes" in subject) return null;
  const [value] = subject.values;
  return subject.label === "pattern" || subject.label === "text" ? value : displayedFilePath(value, translate, true);
}

export type ThoughtExtras = {
  thought_id?: string;
  phase?: string;
  title?: string | null;
  conclusion?: string | null;
  duration_ms?: number | null;
  streaming_delta?: boolean;
  source?: string | null;
};

export function thoughtExtras(msg: ChatMessage): ThoughtExtras {
  return (msg.metadata?.extras as ThoughtExtras | undefined) ?? {};
}

export const PHASE_LABELS: Record<string, string> = {
  planning: "Planning",
  tool_use: "Tool use",
  observation: "Observation",
  reflection: "Reflection",
  synthesis: "Synthesis",
};

// Raw phase key (e.g. "planning") of a thought entry — used to colour the badge.
// Returns null for non-thought entries.
export function phaseKeyForEntry(entry: TraceEntry): string | null {
  if (entry.kind !== "solo" || entry.message.channel !== "thought") return null;
  return thoughtExtras(entry.message).phase ?? null;
}

// "model_native" | "authored" | null — where the reasoning came from.
export function sourceForEntry(entry: TraceEntry): string | null {
  if (entry.kind !== "solo") return null;
  return thoughtExtras(entry.message).source ?? null;
}

// Full accumulated reasoning / note text of a solo entry (for markdown rendering).
export function detailTextForEntry(entry: TraceEntry): string {
  if (entry.kind !== "solo") return "";
  return textOf(entry.message);
}

/**
 * Flattens markdown to plain text for a one-glance preview.
 *
 * Reasoning text is markdown, and models emphasise heavily — a clamped preview
 * rendered raw shows literal `**Chiffre d'Affaires**` to the user. Previews are
 * clamped to two lines, so running them through the real markdown renderer
 * would be both heavy and pointless (block layout inside a clamped line box);
 * the full markdown is one click away in the detail drawer.
 *
 * Single `_` emphasis is deliberately NOT stripped: it would mangle the
 * snake_case identifiers that reasoning text is full of.
 */
export function plainPreviewText(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s{0,3}>\s?/gm, "")
    .replace(/^\s{0,3}[-*+]\s+/gm, "")
    .replace(/(\*\*\*|___)(.+?)\1/g, "$2")
    .replace(/(\*\*|__)(.+?)\1/g, "$2")
    .replace(/\*(.+?)\*/g, "$1")
    .replace(/~~(.+?)~~/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

// Stable identity for a trace entry. The detail drawer stores this key (not the
// entry object) so it can re-resolve the entry against the live message list and
// stream reasoning deltas in real time instead of showing a frozen snapshot.
export function traceEntryKey(entry: TraceEntry): string {
  if (entry.kind === "combo") return `tool:${toolCallId(entry.call)}`;
  const msg = entry.message;
  const id = thoughtExtras(msg).thought_id;
  return id ? `thought:${id}` : `msg:${msg.exchange_id}:${msg.rank}`;
}

// Re-resolve a previously-selected entry from the current messages (null if gone).
export function findTraceEntry(messages: ChatMessage[], key: string): TraceEntry | null {
  for (const entry of groupTraceEntries(messages)) {
    if (traceEntryKey(entry) === key) return entry;
  }
  return null;
}

export type TraceTranslate = (key: string, values?: Record<string, unknown>) => string;

/** A recorded result establishes that the proposed inputs left approval. */
export function toolInputsVisible(entry: TraceEntry): boolean {
  return entry.kind === "combo" && !!entry.result && toolResultFailure(entry.result)?.code !== "not_approved";
}

/** What the process assistant's edit changed, as the tool reports it: one change
 * in full, several by count and kind. Null for any other call or a refused edit. */
export function processEditSummary(entry: TraceEntry, translate: TraceTranslate): string | null {
  if (entry.kind !== "combo" || !entry.result || toolName(entry.call) !== "edit_process") return null;
  if (!toolResultOk(entry.result)) return null;
  const reported = parseToolResultContent(entry.result)?.changes as
    | { changes?: { kind: string; target: string; position: string | null }[]; more?: number }
    | undefined;
  const changes = Array.isArray(reported?.changes) ? reported.changes : [];
  if (changes.length === 0) return null;
  const kind = (key: string) => translate(`rework.processes.changeKinds.${key}`, { defaultValue: key });
  const count = changes.length + (reported?.more ?? 0);
  if (count === 1) {
    const [change] = changes;
    // A rename reads as a sentence: "Activité 1.1 renommée en « … »".
    if (change.position && (change.kind === "activity_renamed" || change.kind === "phase_renamed")) {
      return translate(`rework.chatTrace.processEdit.${change.kind}At`, {
        position: change.position,
        name: change.target,
      });
    }
    return translate(
      change.position ? "rework.chatTrace.processEdit.changeAt" : "rework.chatTrace.processEdit.change",
      {
        kind: kind(change.kind),
        position: change.position,
        name: change.target,
      },
    );
  }
  const kinds = [...new Set(changes.map((change) => kind(change.kind).toLowerCase()))];
  return translate("rework.chatTrace.processEdit.many", { count, kinds: kinds.join(", ") });
}

// Primary label shown in the row (channel-based). `entries` lets a document
// read name its target from earlier results in the conversation.
export function entryLabel(entry: TraceEntry, translate?: TraceTranslate, entries?: TraceEntry[]): string {
  const channel = entry.kind === "combo" ? entry.call.channel : entry.message.channel;
  switch (channel) {
    case "thought": {
      const msg = entry.kind === "solo" ? entry.message : null;
      const extras = msg ? thoughtExtras(msg) : {};
      const phase = extras.phase ? (PHASE_LABELS[extras.phase] ?? extras.phase) : null;
      return phase ?? "Thought";
    }
    case "plan":
      return "Plan";
    case "observation":
      return "Observation";
    case "tool_call": {
      if (entry.kind !== "combo") return "Tool call";
      if (toolName(entry.call) === "ask_user" && translate) {
        return translate("rework.chatTrace.toolLabels.platform.askUser");
      }
      if (skillFilePathOf(entry) && translate) {
        return translate("rework.chatTrace.toolLabels.platform.readSkillFile");
      }
      if (toolName(entry.call) === DELEGATE_TOOL && translate) {
        if (!entry.result) return translate("rework.chatTrace.delegation.asking");
        const delegation = delegationOf(entry);
        // Refused before any agent ran (invalid arguments, no delegation result).
        if (!delegation) return translate("rework.chatTrace.delegation.notAsked");
        const name = delegation.agentName;
        return name
          ? translate("rework.chatTrace.delegation.asked", { name })
          : translate("rework.chatTrace.delegation.askedUnnamed");
      }
      if (toolSlug(toolName(entry.call)) === "query_tabular_documents" && translate) {
        return translate("rework.chatTrace.toolLabels.mcp.tabular.readQuery");
      }
      const webKind = webResearchToolKind(toolName(entry.call));
      if (webKind && translate) return translate(`rework.chatTrace.toolLabels.capabilities.webResearch.${webKind}`);
      const tabularKind = tabularToolKind(toolName(entry.call));
      if (tabularKind && translate) return translate(`rework.chatTrace.toolLabels.mcp.tabular.${tabularKind}`);
      const canShowInputs = toolInputsVisible(entry);
      const target = canShowInputs && translate && entries ? readDocumentTarget(entry, entries) : null;
      if (target && translate) {
        return translate(
          `rework.chatTrace.readDocument.${toolName(entry.call) === "read_image" ? "image" : target.kind}Label`,
          { name: target.name },
        );
      }
      const file = canShowInputs && translate ? conversationFileSubject(entry, translate) : null;
      if (file && translate) {
        return translate(`rework.chatTrace.conversationFile.labels.${toolName(entry.call)}`, { name: file });
      }
      const knownKey = knownToolLabelKey(toolName(entry.call));
      if (knownKey && translate) return translate(knownKey);
      const displayName = toolCallPart(entry.call)?.display_name;
      if (typeof displayName === "string" && displayName.trim()) return displayName;
      return humanizeToolName(toolName(entry.call)) || "Tool";
    }
    case "tool_result":
      return "Tool result";
    case "system_note":
      return entry.kind === "solo" && skillLoadOf(entry.message) && translate
        ? translate(skillLoadOf(entry.message)?.partial ? "chatbot.skills.partiallyLoaded" : "chatbot.skills.loaded")
        : "System";
    case "error":
      return translate ? translate("rework.chatTrace.turnErrorLabel") : "Error";
    default:
      return channel;
  }
}

/** The result of an agent-to-agent `delegate` call, once it has one. */
export function delegationOf(entry: TraceEntry): DelegationResult | null {
  if (entry.kind !== "combo" || !entry.result || toolName(entry.call) !== DELEGATE_TOOL) return null;
  const result = parseDelegationResult(toolResultContent(entry.result));
  const snapshot = toolResultPart(entry.result)?.delegation_snapshot;
  return result && snapshot ? { ...result, snapshot } : result;
}

// Short preview text shown inline in the row
export function primaryTextForEntry(entry: TraceEntry): string {
  if (entry.kind === "combo" && !toolInputsVisible(entry)) return "";
  const skillFile = skillFilePathOf(entry);
  if (skillFile) {
    return skillFile.path;
  }
  if (entry.kind === "solo") {
    // Error rows keep the line short (a localized indication rendered by the
    // row); the raw message is browsable in the trace drawer, not dumped inline.
    if (entry.message.channel === "error") return "";
    if (entry.message.channel === "thought") {
      const extras = thoughtExtras(entry.message);
      return extras.title || textOf(entry.message);
    }
    return textOf(entry.message);
  }
  // combo: raw tool names and arguments stay hidden, except web research whose
  // query or public URL is the user-facing subject of the step.
  const webKind = webResearchToolKind(toolName(entry.call));
  return webKind ? webResearchTarget(webKind, toolArgs(entry.call)) : "";
}

// Secondary text shown below primary (e.g., thought conclusion, tool latency)
export function secondaryTextForEntry(entry: TraceEntry): string {
  if (entry.kind === "solo" && entry.message.channel === "thought") {
    const extras = thoughtExtras(entry.message);
    if (extras.conclusion) return extras.conclusion;
    if (extras.duration_ms != null) return formatLatencyMs(extras.duration_ms);
  }
  if (entry.kind === "combo" && entry.result) {
    // Show only the execution latency — never raw result content (which is often
    // a JSON payload from an external API and must not be exposed to end users).
    return formatLatencyMs(toolResultLatencyMs(entry.result));
  }
  return "";
}

/**
 * `pendingToolCallIds` are the `call_id`s of every tool call currently gated
 * behind ONE unanswered HITL confirmation prompt (#2177: a single prompt can
 * cover several calls at once — e.g. summarizing every document in a folder
 * — so this is a list, not one id). The backend streams a tool call's
 * `ToolCallRuntimeEvent` the moment the model proposes it — a separate,
 * earlier graph step than the HITL gate that pauses for approval — so a
 * gated call always arrives with no result yet, indistinguishable from one
 * already executing unless the caller tells us which call_ids are actually
 * still waiting on the human.
 */
export function inactiveHitlStatus(entry: TraceEntry): "unavailable" | "unknown" | undefined {
  if (entry.kind !== "combo" || entry.result) return undefined;
  const value = entry.call.metadata?.extras?.hitl_resume_status;
  return value === "unavailable" || value === "unknown" ? value : undefined;
}

export function statusForEntry(entry: TraceEntry, pendingToolCallIds?: readonly string[] | null): TraceStatus {
  if (entry.kind === "solo") {
    const extras = entry.message.metadata?.extras as { streaming_delta?: boolean } | undefined;
    if (extras?.streaming_delta) return "streaming";
    if (entry.message.channel === "error") return "error";
    return "ok";
  }
  // combo
  if (!entry.result) {
    if (inactiveHitlStatus(entry)) return "unavailable";
    if (pendingToolCallIds?.includes(toolCallId(entry.call))) return "awaiting_confirmation";
    return "pending";
  }
  return toolResultOk(entry.result) ? "ok" : "error";
}

/**
 * True for a runtime refusal or optimistic browser cancellation by the person.
 * Unavailable approval in a delegated call is not a decision by the person.
 */
export function isCancelledByUser(entry: TraceEntry): boolean {
  const failure = entry.kind === "combo" && entry.result ? toolResultFailure(entry.result) : null;
  return failure?.code === "not_approved" && failure.reason !== "approval_unavailable";
}

// A "tool_use" thought is a synthetic bookkeeping block the runtime opens/closes
// around every tool call purely to bracket it in time (see react_runtime.py).
// Its conclusion is always the hardcoded literal "Done"/"Error" and its title is
// just "Calling <tool>" — both fully redundant with the paired combo entry, which
// already shows the humanized tool label, the status dot, and (now) the real
// latency. Rendering it as a second row produced duplicate, information-free
// entries (the repeated "Done" rows). Filter it out entirely.
function isRedundantToolUseThought(m: ChatMessage): boolean {
  return m.channel === "thought" && thoughtExtras(m).phase === "tool_use";
}

// Groups trace-channel messages from one exchange into TraceEntry[]
// Pairs tool_call + tool_result by call_id; everything else is solo.
// Deduplicates tool_call messages sharing the same call_id (keeps first occurrence).
export function groupTraceEntries(messages: ChatMessage[]): TraceEntry[] {
  const failedCallIds = failedToolCallIds(messages);
  const representedTodoCallIds = new Set<string>();
  for (const message of messages) {
    const snapshot = parseWriteTodosSnapshot(message);
    if (snapshot?.callId && !failedCallIds.has(snapshot.callId)) representedTodoCallIds.add(snapshot.callId);
  }

  const skillLoads = new Set(
    messages.flatMap((message) => {
      const load = skillLoadOf(message);
      return load ? [load.load_id] : [];
    }),
  );
  const seenLoads = new Set<string>();
  const trace = messages.filter((m) => {
    const load = skillLoadOf(m);
    if (load) {
      if (seenLoads.has(load.load_id)) return false;
      seenLoads.add(load.load_id);
    }
    if ((isToolCall(m) && skillLoads.has(toolCallId(m))) || (isToolResult(m) && skillLoads.has(toolResultId(m))))
      return false;
    if (!isTraceChannel(m.channel) || isRedundantToolUseThought(m)) return false;
    const todoSnapshot = parseWriteTodosSnapshot(m);
    if (todoSnapshot && representedTodoCallIds.has(todoSnapshot.callId)) return false;
    return !isToolResult(m) || !representedTodoCallIds.has(toolResultId(m));
  });

  // Remove duplicate tool_call messages for the same call_id (e.g. from stream replay)
  const seenCallIds = new Set<string>();
  const unique = trace.filter((m) => {
    if (isToolCall(m)) {
      const id = toolCallId(m);
      if (!id || seenCallIds.has(id)) return false;
      seenCallIds.add(id);
    }
    return true;
  });

  const resultMap = new Map<string, ChatMessage>();
  for (const m of unique) {
    if (isToolResult(m)) {
      const id = toolResultId(m);
      if (id) resultMap.set(id, m);
    }
  }

  const entries: TraceEntry[] = [];
  const consumedCallIds = new Set<string>();

  for (const m of unique) {
    if (isToolResult(m)) continue; // handled via combo
    if (isToolCall(m)) {
      const callId = toolCallId(m);
      consumedCallIds.add(callId);
      const result = resultMap.get(callId);
      entries.push({ kind: "combo", call: m, result });
    } else {
      entries.push({ kind: "solo", message: m });
    }
  }

  // Orphan tool_results (no matching call — shouldn't happen but be safe)
  for (const m of unique) {
    if (isToolResult(m) && !consumedCallIds.has(toolResultId(m))) {
      entries.push({ kind: "solo", message: m });
    }
  }

  return entries;
}

// Compute total wall-clock latency across all combo entries with results
export function totalLatencyMs(entries: TraceEntry[]): number {
  return entries.reduce((acc, e) => {
    if (e.kind === "combo" && e.result) {
      return acc + (toolResultLatencyMs(e.result) ?? 0);
    }
    return acc;
  }, 0);
}

// ── Trace rows: one chronological sequence ───────────────────────────────────
//
// A turn is reasoning, then a tool, then more reasoning, then another tool. The
// trace shows it in that order: `groupTraceEntries` already returns entries by
// rank, which is stream arrival order, and a thought keeps the rank of its
// `thought_start` — so the sequence below is the real chronology, not a
// reconstruction.
//
// Reasoning and tool steps still render differently (a card vs a numbered row),
// because they remain two different species (#2172) — but they are no longer
// hoisted into two separate lanes, which put every thought above every tool and
// reported an order that never happened.

/** A tool call paired with its result (or still awaiting one). */
export type ToolEntry = Extract<TraceEntry, { kind: "combo" }>;

/** One row of the trace. `index` is the 1-based activity step number — null for
 *  reasoning, ordinary notes and errors, which are sequenced but are not steps.
 *  `reasoningText` is the row's display text, null on a step row. `restated`
 *  marks a reasoning row with nothing new: every sentence was said earlier. */
export type TraceRow = {
  entry: TraceEntry;
  lane: "reasoning" | "step";
  index: number | null;
  reasoningText: string | null;
  /** `reasoningText` with the block's markdown kept, for a view that renders it. */
  reasoningMarkdown: string | null;
  restated: boolean;
};

/** Word overlap from which a sentence counts as already said. 0.75 confused
 *  sentences differing by a single noun ("…page Italie" / "…page Espagne"). */
const RESTATEMENT_OVERLAP = 0.8;
/** Share of a list item's words already said for it to count as a near repeat
 *  (a retouched item). Prose needs all its words said — a reordered sentence —
 *  since one unsaid word may be the new fact ("…page Espagne"). */
const NEAR_OVERLAP = 0.6;
/** Share of an intro's (":") words already said for it to be carried along with
 *  the list it opens. */
const INTRO_OVERLAP = 0.4;
/** Share of a dropped lead, in characters, that must be real repeats. Keeps a
 *  run of mere near repeats — a recap in new words — on the row. */
const MIN_SAID_SHARE = 0.4;

/** Negation words ("n" and "t" are what "n'existe" and "don't" split into).
 *  A negated sentence shares nearly all its words with the claim it reverses. */
const NEGATIONS = new Set([
  "no",
  "not",
  "never",
  "none",
  "nothing",
  "cannot",
  "without",
  "t",
  "ne",
  "n",
  "pas",
  "aucun",
  "aucune",
  "jamais",
  "rien",
  "sans",
]);

/** `facts` (negation, numbers) must match exactly: overlap alone would call
 *  "3 pages left" and "2 pages left" the same sentence. */
type ReasoningSegment = {
  text: string;
  words: ReadonlySet<string>;
  facts: string;
  listItem: boolean;
  /** A code block, compared like a sentence but never part of a flattened preview. */
  code: boolean;
  /** Last line, in the block's markdown, of the paragraph, item or code block this came from. */
  blockEnd: number;
};

// A line opening its own block; any other line is a soft wrap of its paragraph.
const BLOCK_START = /^\s*([-*+]\s|\d+[.)]\s|#{1,6}\s|>|\|)/;
const LIST_MARKER = /^\s*([-*+]|\d+[.)])\s+/;
const HEADING = /^\s{0,3}#{1,6}\s/;

/**
 * A reasoning block cut into paragraphs, list items, headings and whole
 * sentences, each flattened to plain text. Whole sentences only — see
 * {@link isSentenceEnd} — so dropping a segment never opens a row mid-sentence.
 */
const canWrapInto = (block: { text: string; code: boolean }) => !block.code && !HEADING.test(block.text);

function reasoningSegments(markdown: string): ReasoningSegment[] {
  // Blocks keep the line they end on, so a cut can be mapped back onto the
  // original markdown (see `restatedMarkdown`). A code fence is one block.
  const blocks: { text: string; endLine: number; code: boolean }[] = [];
  let fence: string[] | null = null;
  markdown.split("\n").forEach((line, index) => {
    const isFence = /^\s*```/.test(line);
    if (fence) {
      if (isFence) {
        blocks.push({ text: fence.join("\n"), endLine: index, code: true });
        fence = null;
      } else fence.push(line);
      return;
    }
    if (isFence) fence = [];
    // A heading or code block ends at its own line; the next one never wraps into it.
    else if (!line.trim() || BLOCK_START.test(line) || blocks.length === 0 || !canWrapInto(blocks[blocks.length - 1])) {
      blocks.push({ text: line, endLine: index, code: false });
    } else {
      const previous = blocks[blocks.length - 1];
      blocks[blocks.length - 1] = { ...previous, text: `${previous.text} ${line.trim()}`, endLine: index };
    }
  });
  // A fence still open is a code block still streaming.
  if (fence)
    blocks.push({ text: (fence as string[]).join("\n"), endLine: markdown.split("\n").length - 1, code: true });

  const segments: ReasoningSegment[] = [];
  const push = (text: string, listItem: boolean, blockEnd: number, code = false) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    // An item's own number is not a fact: a renumbered item is still a repeat.
    const raw = rawWords(trimmed.replace(LIST_MARKER, ""));
    const numbers = raw.filter((word) => /\d/.test(word)).sort();
    const facts = `${raw.some((word) => NEGATIONS.has(word)) ? "!" : ""}${numbers.join(",")}`;
    segments.push({ text: trimmed, words: new Set(meaningfulWords(raw)), facts, listItem, code, blockEnd });
  };
  for (const block of blocks) {
    if (block.code) {
      push(block.text, false, block.endLine, true);
      continue;
    }
    const listItem = LIST_MARKER.test(block.text);
    const text = plainPreviewText(block.text);
    let start = 0;
    for (let i = 0; i < text.length; i++) {
      if (!isSentenceEnd(text, i)) continue;
      push(text.slice(start, i + 1), listItem, block.endLine);
      start = i + 1;
    }
    push(text.slice(start), listItem, block.endLine);
  }
  return segments;
}

/**
 * The markdown left once the first `lead` segments are dropped. Whole blocks
 * after the cut keep their original markdown (lists, emphasis, code); only the
 * rest of a paragraph cut mid-way comes back as flattened sentences.
 */
function restatedMarkdown(markdown: string, segments: ReasoningSegment[], lead: number): string {
  if (lead === 0) return markdown;
  if (lead >= segments.length) return "";
  const cutBlock = segments[lead - 1].blockEnd;
  const rest = segments.slice(lead);
  const sameBlock = rest
    .filter((segment) => segment.blockEnd === cutBlock && !segment.code)
    .map((segment) => segment.text);
  const after = markdown
    .split("\n")
    .slice(cutBlock + 1)
    .join("\n");
  return [sameBlock.join(" "), after]
    .map((part) => part.trim())
    .filter(Boolean)
    .join("\n\n");
}

// Case- and accent-insensitive, so "demande" and "a demandé" compare equal.
function rawWords(text: string): string[] {
  return (
    text
      .normalize("NFKD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? []
  );
}

/** Function words a rephrasing adds or drops freely ("sur" → "autour de"). Listed
 *  rather than inferred from length: "EU", "dev" or "CSV" are short facts. */
const FUNCTION_WORDS = new Set([
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "but",
  "by",
  "for",
  "has",
  "have",
  "in",
  "is",
  "it",
  "its",
  "of",
  "on",
  "or",
  "so",
  "the",
  "to",
  "was",
  "will",
  "au",
  "aux",
  "ce",
  "ces",
  "de",
  "des",
  "du",
  "en",
  "est",
  "et",
  "il",
  "je",
  "la",
  "le",
  "les",
  "ma",
  "me",
  "mes",
  "mon",
  "ne",
  "ont",
  "ou",
  "par",
  "qu",
  "que",
  "qui",
  "sa",
  "se",
  "ses",
  "son",
  "sont",
  "sur",
  "un",
  "une",
  "about",
  "after",
  "also",
  "around",
  "because",
  "before",
  "from",
  "into",
  "that",
  "their",
  "then",
  "there",
  "these",
  "this",
  "those",
  "very",
  "which",
  "while",
  "with",
  "ainsi",
  "alors",
  "aussi",
  "autour",
  "avec",
  "cela",
  "cette",
  "comme",
  "dans",
  "depuis",
  "donc",
  "dont",
  "elle",
  "elles",
  "entre",
  "leur",
  "leurs",
  "mais",
  "nous",
  "pour",
  "puis",
  "selon",
  "tres",
  "vers",
  "vous",
]);

// A crude stem: "résume" and "résumant" are the same word to a reader, "staging"
// and "production" are not. Five letters keep short distinct words apart.
function stemOf(word: string): string {
  return word.slice(0, 5);
}

// One-letter words ("a", "l'") carry nothing a rephrasing would keep; digits do.
function meaningfulWords(raw: string[]): string[] {
  return raw.filter((word) => word.length > 1 || /\d/.test(word));
}

/**
 * How far `segment` restates the sentences `said` earlier in the turn.
 *
 * Reasoning models restate their context at every round, and rarely verbatim —
 * "L'utilisateur demande…" comes back as "L'utilisateur a demandé…" — so
 * sentences are compared by word overlap, not character by character. "said" is
 * a repeat (Jaccard, same facts); "near" and "related" only resemble one, and
 * are dropped solely inside a lead of real repeats — see {@link restatedLead}.
 * `unfinished` is the sentence still streaming, cut mid-word: it is judged on the
 * words it has finished, or a restatement flashes into the row before it matches.
 *
 * A word the turn has never used — not even inflected, see {@link stemOf} — is
 * new information, whatever the overlap: in a long sentence one swapped word
 * ("production" → "staging") stays above the threshold. Prose carrying one is new;
 * a list item only drops to "near", since retouched items routinely add words.
 * Intros (":") are exempt — they introduce, they carry no fact.
 */
function restatementOf(
  segment: ReasoningSegment,
  said: readonly ReasoningSegment[],
  saidStems: ReadonlySet<string>,
  unfinished: boolean,
): "said" | "near" | "related" | "new" {
  if (segment.words.size === 0) return "said";
  if (unfinished) {
    const finished = meaningfulWords(rawWords(segment.text.replace(LIST_MARKER, ""))).slice(0, -1);
    return said.some((earlier) => finished.every((word) => earlier.words.has(word))) ? "said" : "new";
  }
  const intro = segment.text.endsWith(":");
  const novel = [...segment.words].some((word) => !FUNCTION_WORDS.has(word) && !saidStems.has(stemOf(word)));
  if (novel && !segment.listItem && !intro) return "new";
  let coverage = 0;
  for (const earlier of said) {
    if (earlier.facts !== segment.facts) continue;
    let shared = 0;
    for (const word of segment.words) if (earlier.words.has(word)) shared++;
    coverage = Math.max(coverage, shared / segment.words.size);
    if (shared / (segment.words.size + earlier.words.size - shared) >= RESTATEMENT_OVERLAP && !novel) return "said";
  }
  // A new word in a sentence or intro nearly identical to an earlier one is a swap
  // ("staging deploy:" → "production deploy:"); in a loosely reworded intro it is
  // just the rewording.
  if (novel && coverage >= RESTATEMENT_OVERLAP) return intro ? "new" : "near";
  const near = segment.listItem ? coverage >= NEAR_OVERLAP : coverage === 1;
  if (near && segment.words.size > 1) return "near";
  return coverage >= INTRO_OVERLAP ? "related" : "new";
}

/**
 * Abbreviations that end in `.` and are commonly followed by a capitalised word,
 * where {@link isSentenceEnd}'s other rules would not catch them. Lowercase,
 * internal dots kept ("e.g"), trailing dot dropped.
 *
 * Short on purpose: an abbreviation followed by a lowercase word or a digit
 * ("e.g. the audit log", "Fig. 2") is already rejected without being listed, so
 * only the ones that read like the start of a sentence need naming.
 */
const SENTENCE_ABBREVIATIONS = new Set([
  "cf",
  "e.g",
  "eg",
  "i.e",
  "ie",
  "vs",
  "fig",
  "no",
  "dr",
  "mr",
  "mrs",
  "ms",
  "st",
  "al",
  "m",
  "mme",
]);

/**
 * Whether `text[i]` ends a sentence.
 *
 * A `.` alone is not enough. Reasoning text is full of "e.g. ", "cf. ", "Fig. 2",
 * "No. 3" and numbered lists ("1. Read the file"), and cutting on one of those
 * opens a row mid-sentence — the mangled line this module exists to avoid. Three
 * rules, each covering a shape the others miss:
 *
 * - a new sentence begins on a capital, which rejects "e.g. the audit log";
 * - a list marker is all digits, which rejects "1. Read the file";
 * - the rest are named in {@link SENTENCE_ABBREVIATIONS}.
 *
 * Deliberately asymmetric: a missed boundary only keeps a restated sentence, a
 * wrong one mutilates a line.
 */
function isSentenceEnd(text: string, i: number): boolean {
  const ch = text[i];
  if (ch !== "." && ch !== "!" && ch !== "?") return false;
  // Must be followed by whitespace or the end of the text.
  if (i + 1 >= text.length) return true;
  if (!/\s/.test(text[i + 1])) return false;

  // What follows has to look like a new sentence: a capital letter, or nothing.
  let j = i + 1;
  while (j < text.length && /\s/.test(text[j])) j++;
  if (j < text.length && !/\p{Lu}/u.test(text[j])) return false;
  if (ch !== ".") return true;

  let start = i;
  while (start > 0 && /[\p{L}\p{N}.]/u.test(text[start - 1])) start--;
  const word = text.slice(start, i).toLowerCase();
  if (/^\d+$/.test(word)) return false;
  return !SENTENCE_ABBREVIATIONS.has(word);
}

function isStepEntry(entry: TraceEntry): boolean {
  // Orphan tool_results (call never seen) land here too: they are tool activity.
  return entry.kind === "combo" || entry.message.channel === "tool_result" || skillLoadOf(entry.message) !== null;
}

function isReasoningEntry(entry: TraceEntry): boolean {
  if (entry.kind !== "solo") return false;
  const channel = entry.message.channel;
  return channel === "thought" || channel === "plan" || channel === "observation";
}

// Flattened preview and segments, keyed on the message object itself.
//
// `toThreadMessages` rebuilds every exchange's `traceMessages` array on each SSE
// frame, so this fold re-runs for every OPEN trace in the conversation on every
// token — and a turn that streamed in this session stays open. The message
// objects inside those arrays are the same ones, though: only the block still
// streaming is rebuilt, and it is the only one that misses.
type ReasoningText = { markdown: string; preview: string; segments: ReasoningSegment[] };
const reasoningTextCache = new WeakMap<ChatMessage, ReasoningText>();

function reasoningTextFor(message: ChatMessage): ReasoningText {
  const cached = reasoningTextCache.get(message);
  if (cached) return cached;
  const markdown = textOf(message);
  const computed = { markdown, preview: plainPreviewText(markdown), segments: reasoningSegments(markdown) };
  reasoningTextCache.set(message, computed);
  return computed;
}

// How many leading segments of a block were already said, valid while the blocks
// before it are the same objects. Matching is quadratic in the turn's sentences,
// so on each streamed frame only the block still streaming pays for it.
const restatedLeadCache = new WeakMap<ChatMessage, { earlier: ChatMessage[]; lead: number }>();

function restatedLead(
  message: ChatMessage,
  segments: ReasoningSegment[],
  earlier: ChatMessage[],
  said: readonly ReasoningSegment[],
  streaming: boolean,
): number {
  const cached = restatedLeadCache.get(message);
  if (cached && cached.earlier.length === earlier.length && cached.earlier.every((m, i) => m === earlier[i])) {
    return cached.lead;
  }
  // The longest lead of repeats and near repeats, mostly real repeats, so a
  // retouched item or a reordered sentence no longer shields the verbatim ones
  // after it. An intro (":") is carried along if said, or if it resembles an
  // earlier sentence and opens a list — a rephrased "the user asked me to:" — but
  // never ends the lead: that would open the row on the list it introduces.
  const saidStems = new Set(said.flatMap((segment) => [...segment.words].map(stemOf)));
  let lead = 0;
  let saidLength = 0;
  let nearLength = 0;
  for (let i = 0; said.length > 0 && i < segments.length; i++) {
    const { text } = segments[i];
    const unfinished = streaming && i === segments.length - 1 && !/[.!?]$/.test(text);
    const kind = restatementOf(segments[i], said, saidStems, unfinished);
    if (text.endsWith(":")) {
      if (kind === "new" || (kind !== "said" && !segments[i + 1]?.listItem)) break;
      continue;
    }
    if (kind === "new" || kind === "related") break;
    if (kind === "said") saidLength += text.length;
    else nearLength += text.length;
    if (saidLength >= MIN_SAID_SHARE * (saidLength + nearLength)) lead = i + 1;
  }
  // Never open the row mid-list: a list with a new item keeps its earlier items and intro.
  const inList = (i: number) => segments[i].listItem || segments[i].text.endsWith(":");
  while (lead > 0 && lead < segments.length && segments[lead].listItem && inList(lead - 1)) lead--;
  // A streaming block arrives as a new object each delta, so it never hits the cache.
  if (!streaming) restatedLeadCache.set(message, { earlier: [...earlier], lead });
  return lead;
}

/** The trace as one chronological list, each row tagged with how it renders. */
export function traceRows(entries: TraceEntry[]): TraceRow[] {
  let stepIndex = 0;
  // Every sentence of the turn so far: a row drops the restatement of ANY earlier
  // block, not only the previous one. Only the leading run goes, never a sentence
  // in the middle, and the full markdown stays in the detail drawer.
  const said: ReasoningSegment[] = [];
  const earlier: ChatMessage[] = [];

  return entries.map((entry) => {
    if (isReasoningEntry(entry) && entry.kind === "solo") {
      const { markdown, preview, segments } = reasoningTextFor(entry.message);
      const streaming = statusForEntry(entry) === "streaming";
      const lead = restatedLead(entry.message, segments, earlier, said, streaming);
      said.push(...segments);
      earlier.push(entry.message);

      const nothingNew = segments.length > 0 && lead === segments.length;
      const rest = segments.slice(lead);
      const prose =
        lead === 0
          ? preview
          : rest
              .filter((segment) => !segment.code)
              .map((segment) => segment.text)
              .join(" ");
      // A block whose only new part is code previews the code's first line, not an empty row.
      const reasoningText = prose || (rest.find((segment) => segment.code)?.text.split("\n")[0] ?? "");
      // A block still streaming may yet add something, so it is not called a restatement.
      return {
        entry,
        lane: "reasoning" as const,
        index: null,
        reasoningText,
        reasoningMarkdown: restatedMarkdown(markdown, segments, lead),
        restated: nothingNew && !streaming,
      };
    }
    const step = { entry, lane: "step" as const, reasoningText: null, reasoningMarkdown: null, restated: false };
    if (isStepEntry(entry)) return { ...step, index: ++stepIndex };
    // Ordinary system_note / error — sequenced with the steps, but unnumbered.
    return { ...step, index: null };
  });
}

/**
 * Safe result metadata distinguishes repeated calls without exposing raw arguments.
 * Returns null for unrecognized, running, or failed results.
 */
export function toolDiscriminator(
  entry: TraceEntry,
): { kind: "rows" | "sources" | "documents" | "tables" | "matches"; count: number; partial?: boolean } | null {
  if (entry.kind !== "combo" || !entry.result || !toolResultOk(entry.result)) return null;
  const tabular = parseTabularTraceResult(toolName(entry.call), toolResultContent(entry.result));
  if (tabular?.kind === "documents") return { kind: "documents", count: tabular.documents.length };
  if (tabular?.kind === "schemas" || tabular?.kind === "descriptions") {
    let count = 0;
    for (const document of tabular.documents) count += document.tables.length;
    return { kind: "tables", count };
  }
  if (tabular?.kind === "search") {
    return {
      kind: "matches",
      count: tabular.matches.length,
      partial: tabular.tablesTruncated || tabular.matches.some((match) => match.row_truncated),
    };
  }
  if (tabularToolKind(toolName(entry.call))) return null;
  if (webResearchToolKind(toolName(entry.call))) {
    const web = parseWebResearchResult(toolResultContent(entry.result));
    return web?.kind === "pages" ? { kind: "sources", count: web.pages.length } : null;
  }
  const data = parseToolResultContent(entry.result);
  const sql = asSqlQueryResult(data);
  if (sql) return sql.error ? null : { kind: "rows", count: sql.rows.length };
  const rag = asRagSearchResult(data);
  if (rag) return { kind: "sources", count: rag.hits.length };
  return null;
}

export type TraceSummary = {
  /** Reasoning wall-clock, or null when no reasoning block reported one. */
  reasoningMs: number | null;
  /** Number of tool executions in this turn. */
  toolCount: number;
  /** Sum of tool execution latencies. */
  toolMs: number;
  /** Something is still streaming, awaiting a result, or awaiting confirmation. */
  running: boolean;
  /** At least one tool call is paused behind an unanswered HITL prompt. */
  awaitingConfirmation: boolean;
};

/**
 * Structured summary for the trace header. Returns data, not a string, so the
 * component formats it through i18n.
 *
 * `reasoningMs` is the SUM of the reasoning blocks' durations. It used to be
 * their MAX, because one model-native block spanned the whole turn and bracketed
 * the tool calls, so summing double-counted the same wall-clock. The runtime now
 * closes that block at every tool round, making the blocks disjoint — a max
 * would report only the longest stretch and hide the rest of the thinking.
 * Authored blocks are disjoint too, since `context.thinking()` is entered and
 * left in sequence; nesting two would inflate this figure, and there is no way
 * to tell from a `duration_ms` alone, so it is left as a known limit of the
 * header rather than guessed at.
 *
 * `pendingToolCallIds` — see {@link statusForEntry}.
 */
export function traceSummary(entries: TraceEntry[], pendingToolCallIds?: readonly string[] | null): TraceSummary {
  // Classifies entries directly rather than going through `traceRows`: the
  // header needs lanes and durations, never display text, and this runs on
  // every streamed delta — flattening markdown and diffing preambles here
  // would put that cost on the per-token path for nothing.
  let reasoningMs: number | null = null;
  for (const entry of entries) {
    if (!isReasoningEntry(entry) || entry.kind !== "solo") continue;
    const duration = thoughtExtras(entry.message).duration_ms;
    if (duration != null) reasoningMs = (reasoningMs ?? 0) + duration;
  }

  const toolCount = entries.filter((e) => e.kind === "combo").length;
  const statuses = entries.map((e) => statusForEntry(e, pendingToolCallIds));
  const running = statuses.some((s) => s === "streaming" || s === "pending" || s === "awaiting_confirmation");
  const awaitingConfirmation = statuses.some((s) => s === "awaiting_confirmation");

  return { reasoningMs, toolCount, toolMs: totalLatencyMs(entries), running, awaitingConfirmation };
}
