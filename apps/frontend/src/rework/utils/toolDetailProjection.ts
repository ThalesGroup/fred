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
  isToolResult,
  parseToolResultContent,
  toolArgs,
  toolName,
  toolResultContent,
  toolResultOk,
  toolSlug,
  uiPartsOf,
  type TraceEntry,
} from "./traceUtils";

export type DetailFact = { label: string; value: string | number | boolean | string[] };
export type ToolResultTable = {
  label: "queryRows" | "tableCatalog";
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
  excerptLabel?: "extractionPreview";
  table?: ToolResultTable;
  slides?: { items: BuiltSlide[]; total: number };
};
type Field = string | readonly [label: string, path: string, format?: "count" | "size" | "list" | "present"];
type Projection = {
  request?: readonly Field[];
  result?: readonly Field[];
  part?: string;
  toolRef?: string;
  summary?: string;
  details?: (content: string, result: unknown) => ResultDetails | undefined;
};

const PPT_BUILDER_REF = "ppt_builder_build";
const POSTGRES_REF = "platform_postgres";

const projections: Record<string, Projection> = {
  search_documents_using_vectorization: { request: [["query", "question"], "top_k"] },
  knowledge_search: { request: ["query", "top_k"] },
  knowledge_similarity_search: { request: ["anchor", ["documents", "document_uids", "count"], "top_k"] },
  similarity_search: { request: ["anchor", ["documents", "document_uids", "count"], "top_k"] },
  find_similar_passages: { request: ["anchor", ["documents", "document_uids", "count"], "top_k"] },
  list_document_tree: { request: [["folder", "working_directory"], "max_chars"] },
  list_documents_by_label: { request: ["label", "offset", "limit"] },
  summarize_document: { request: ["instruction", "max_chars"] },
  read_query: { request: [["datasets", "dataset_uids", "count"], "max_rows"] },
  describe_tabular_documents: {
    request: [
      ["documents", "document_uids", "count"],
      ["tables", "table_names", "list"],
    ],
  },
  get_tabular_documents_schemas: { request: [["documents", "document_uids", "count"]] },
  search_tabular_values: { request: ["keyword", "max_rows_per_table", "max_matching_tables"] },
  extract_from_document: {
    request: [["instruction", "what_to_extract"]],
    toolRef: "extract_from_document",
    summary: "extractionReady",
    details: documentExtraction,
  },
  read_document: {
    request: ["offset", "max_chars"],
    toolRef: "read_document",
    summary: "documentRead",
    details: documentRead,
  },
  read_image: { summary: "imageOpened" },
  get_document_chunks_ordered: { request: ["limit"], result: [["passages", "", "count"]] },
  get_visual_evidence_artifact: { summary: "visualEvidence" },
  rerank_documents: {
    request: [["query", "question"], "top_k"],
    result: [["passages", "", "count"]],
  },
  test_post_success: { summary: "testResponse" },
  traces_summarize_conversation: { summary: "conversationSummary" },
  open_writable_document: {
    request: ["path", "title"],
    part: "writable_document",
    result: ["title"],
    summary: "documentOpened",
  },
  write_document: {
    request: ["title"],
    part: "writable_document",
    result: ["title"],
    summary: "documentSaved",
  },
  wiki_list_pages: { request: ["offset"] },
  wiki_read_page: { request: [["page", "path"], "offset"], summary: "wikiRead" },
  wiki_edit_page: {
    request: [
      ["page", "path"],
      ["changes", "edits", "count"],
    ],
    summary: "wikiProposal",
  },
  wiki_create_page: { request: ["title", "parent_path"], summary: "wikiProposal" },
  wiki_publish_proposal: { summary: "wikiPublished" },
  wiki_propose_page: { request: ["title", "parent_path"], summary: "wikiProposal" },
  wiki_propose_page_text: { request: [["page", "path"]], summary: "wikiProposal" },
  create_spreadsheet: {
    request: ["file_name", ["sheets", "sheets", "count"], ["changes", "changes", "count"]],
    part: "spreadsheet_preview",
    result: ["file_name", "version"],
    summary: "spreadsheetReady",
  },
  render_html_artifact: { request: ["title"], part: "html_artifact", result: ["title"], summary: "htmlReady" },
  create_technical_diagram: {
    request: [
      ["title", "diagram.title"],
      ["nodes", "diagram.nodes", "count"],
      ["edges", "diagram.edges", "count"],
    ],
    part: "technical_diagram",
    result: ["title"],
    summary: "diagramReady",
  },
  inspect_technical_diagram: {
    request: [["elements", "element_ids", "count"], "offset"],
    result: ["title", ["elements", "elements", "count"]],
    summary: "diagramInspected",
  },
  edit_technical_diagram: {
    request: [["changes", "operations", "count"], "relayout"],
    part: "technical_diagram",
    result: ["title"],
    summary: "diagramUpdated",
  },
  chart_render: {
    request: ["title", "chart_type", ["x_axis", "x_key"], ["y_axis", "y_keys", "list"], ["rows", "rows", "count"]],
    summary: "chartReady",
  },
  geo_render_points: {
    request: ["title", ["points", "points", "count"], ["zone", "connect_as_zone"]],
    summary: "mapReady",
  },
  list_images_in_folder: {
    request: ["folder"],
    result: [
      ["images", "", "count"],
      ["fileNames", "name", "list"],
    ],
  },
  list_presentation_images: {
    request: ["folder"],
    result: [
      ["images", "", "count"],
      ["fileNames", "name", "list"],
    ],
  },
  fill_ppt_template: {
    request: [["file_name", "output_file_name"]],
    part: "ppt_preview",
    toolRef: "ppt_filler_fill",
    result: ["title", "file_name"],
  },
  build_presentation: {
    request: [
      "title",
      "file_name",
      ["file_name", "output_file_name"],
      "audience",
      "main_message",
      ["main_message", "message"],
      ["plannedSlides", "slides", "count"],
      ["changes", "changes", "count"],
    ],
    part: "ppt_preview",
    toolRef: PPT_BUILDER_REF,
    result: ["title", "file_name", ["slides", "summary", "count"], ["slides", "slide_count"]],
  },
  select_template: { request: [["template", "label"]], summary: "templateSelected" },
  read_template: { request: [["sections", "part"]], summary: "templateRead" },
  edit_document: { request: [["changes", "operations", "count"]], summary: "wordEdited" },
  remove_unused_template_parts: { summary: "wordCleaned" },
  undo_last_edit: { summary: "wordRestored" },
  load_skill: { request: [["skill", "name"]], summary: "skillLoaded" },
  read_skill_file: { request: [["skill", "name"], "path"], summary: "skillFileRead" },
  ask_user: { request: ["question"], summary: "answerReceived" },
  ls: {
    request: [["folder", "path"]],
    result: [
      ["files", "", "count"],
      ["fileNames", "", "list"],
    ],
  },
  read_file: { request: [["path", "file_path"], "path", "offset", "limit"], summary: "fileRead" },
  read_file_page: { request: ["path", "offset", "limit"], summary: "fileRead" },
  write_file: { request: [["path", "file_path"], "path"], summary: "fileWritten" },
  edit_file: { request: [["path", "file_path"], "path"], summary: "fileEdited" },
  delete: { request: [["path", "file_path"], "path"], summary: "fileDeleted" },
  delete_file: { request: ["path"], summary: "fileDeleted" },
  upload_file: { request: ["path"], summary: "fileUploaded" },
  download_file: { request: ["path"], summary: "fileDownloaded" },
  stat_file_or_directory: { request: ["path"], result: ["type", "size"] },
  glob: {
    request: ["pattern", ["folder", "path"]],
    result: [
      ["matches", "", "count"],
      ["fileNames", "", "list"],
    ],
  },
  grep: {
    request: ["pattern", ["folder", "path"], "glob"],
    result: [
      ["matches", "", "count"],
      ["fileNames", "path", "list"],
    ],
  },
  execute: { summary: "commandFinished" },
  concat_files: { request: [["files", "paths", "count"], "output_path"], summary: "filesAssembled" },
  task: {
    request: [
      ["delegate", "subagent_type"],
      ["objective", "description"],
    ],
    summary: "delegationFinished",
  },
  write_todos: { request: [["tasks", "todos", "count"]] },
  postgres_list_tables: { summary: "tablesListed", toolRef: POSTGRES_REF, details: postgresCatalog },
  postgres_run_query: {
    request: ["sql"],
    toolRef: POSTGRES_REF,
    result: [["rows", "row_count"], ["columns", "columns", "list"], "row_limit_hit", "rows_dropped"],
    details: (_content, result) => postgresRows(result),
  },
  write_report: {
    request: ["title", ["formats", "render_formats", "list"]],
    result: [
      ["markdown", "md_url", "present"],
      ["html", "html_url", "present"],
      ["pdf", "pdf_url", "present"],
    ],
    summary: "reportReady",
  },
  get_resource_creation_schema: {
    result: [
      ["fields", "properties", "size"],
      ["fields", "", "count"],
    ],
    summary: "schemaLoaded",
  },
  create_resource: {
    request: [
      ["title", "payload.name"],
      ["resource_kind", "payload.kind"],
      ["title", "name"],
      ["resource_kind", "kind"],
    ],
    result: [["title", "name"]],
    summary: "resourceCreated",
  },
  update_resource: {
    request: [
      ["title", "payload.name"],
      ["resource_kind", "payload.kind"],
      ["title", "name"],
      ["resource_kind", "kind"],
    ],
    result: [["title", "name"]],
    summary: "resourceUpdated",
  },
  get_resource: {
    result: [
      ["title", "name"],
      ["resource_kind", "kind"],
    ],
    summary: "resourceLoaded",
  },
  list_resources_by_kind: {
    request: [["resource_kind", "kind"]],
    result: [
      ["resources", "", "count"],
      ["names", "name", "list"],
    ],
  },
  delete_resource: { summary: "resourceDeleted" },
  list_tags: {
    request: ["type", "path_prefix", "offset", "limit"],
    result: [
      ["tags", "", "count"],
      ["names", "name", "list"],
    ],
  },
  get_tag: { result: [["title", "name"], "type"], summary: "tagLoaded" },
  list_tag_members: { result: [["members", "users", "count"]], summary: "membersListed" },
  create_tag: { request: [["title", "tag.name"]], result: [["title", "name"]], summary: "tagCreated" },
  update_tag: { request: [["title", "tag.name"]], result: [["title", "name"]], summary: "tagUpdated" },
  delete_tag: { summary: "tagDeleted" },
  share_tag: { summary: "shareAdded" },
  unshare_tag: { summary: "shareRemoved" },
  resolve_document_scope: { result: [["documents", "document_uids", "count"]], summary: "scopeResolved" },
  get_tag_corpus_type_stats: { result: [["fileTypes", "entries", "count"]], summary: "tagStatsRead" },
  prometheus_query: { request: ["query", "time"], result: [["resultType", "data.resultType"]] },
  prometheus_query_range: {
    request: ["query", "start", "end", "step"],
    result: [["series", "data.result", "count"]],
  },
  prometheus_series: {
    request: [["selectors", "matchers", "list"], "start", "end"],
    result: [["series", "data", "count"]],
  },
  prometheus_metrics: {
    request: [["filter", "search"], "limit"],
    result: [
      ["metrics", "data", "count"],
      ["names", "data", "list"],
    ],
  },
  prometheus_metrics_catalog: {
    request: [["filter", "search"], "limit"],
    result: [
      ["metrics", "data", "count"],
      ["names", "data.name", "list"],
    ],
  },
  prometheus_metadata: { request: ["metric", "limit"], result: [["metrics", "data", "size"]] },
  prometheus_labels: {
    result: [
      ["labels", "data", "count"],
      ["names", "data", "list"],
    ],
  },
  prometheus_label_values: {
    request: [["label", "label_name"], "start", "end"],
    result: [
      ["values", "data", "count"],
      ["valueSample", "data", "list"],
    ],
  },
  prometheus_targets: {
    result: [
      ["activeTargets", "data.activeTargets", "count"],
      ["droppedTargets", "data.droppedTargets", "count"],
    ],
  },
  os_health: { result: [["health", "status"], ["nodes", "number_of_nodes"], "active_shards", "unassigned_shards"] },
  os_pending_tasks: { result: [["tasks", "tasks", "count"]] },
  os_cluster_settings: {
    request: ["include_defaults"],
    result: [
      ["persistent", "persistent", "size"],
      ["transient", "transient", "size"],
    ],
  },
  os_cluster_state: {
    request: ["metric", "index"],
    result: [
      ["nodes", "nodes", "size"],
      ["version", "version"],
    ],
  },
  os_cluster_stats: {
    result: [
      ["health", "status"],
      ["nodes", "nodes.count.total"],
      ["indices", "indices.count"],
      ["documents", "indices.docs.count"],
    ],
  },
  os_allocation_explain: {
    request: ["index", "shard", "primary"],
    result: [
      ["allocation", "can_allocate"],
      ["shardState", "current_state"],
    ],
  },
  os_nodes_stats: {
    request: ["metric"],
    result: [
      ["nodes", "_nodes.total"],
      ["failedNodes", "_nodes.failed"],
    ],
  },
  os_nodes_info: {
    request: ["metric"],
    result: [
      ["nodes", "_nodes.total"],
      ["failedNodes", "_nodes.failed"],
    ],
  },
  os_nodes_hot_threads: { request: ["threads", "interval", "type"], summary: "threadCapture" },
  os_indices: {
    request: ["pattern"],
    result: [
      ["indices", "", "count"],
      ["indexSample", "index", "list"],
    ],
  },
  os_index_stats: {
    request: ["index"],
    result: [
      ["documents", "_all.primaries.docs.count"],
      ["bytes", "_all.total.store.size_in_bytes"],
    ],
  },
  os_index_mapping: { request: ["index"], result: [["indices", "", "size"]] },
  os_index_settings: { request: ["index"], result: [["indices", "", "size"]] },
  os_index_recovery: { request: ["index", "active_only"], result: [["indices", "", "size"]] },
  os_tasks: {
    request: [["filter", "actions"], "detailed"],
    result: [
      ["tasks", "tasks", "count"],
      ["nodes", "nodes", "size"],
    ],
  },
  os_task_get: { request: ["wait_for_completion"], result: ["completed", ["action", "task.action"]] },
  os_shards: { request: ["pattern"], result: [["shards", "", "count"]] },
  os_cat_nodes: { result: [["nodes", "", "count"]] },
  os_cat_allocation: { result: [["allocationRows", "", "count"]] },
  os_cat_thread_pool: { request: [["pattern", "thread_pool_patterns", "list"]], result: [["pools", "", "count"]] },
  os_recovery: { request: ["active_only"], result: [["recoveryRows", "", "count"]] },
  os_diagnostics: {
    result: [["health", "cluster_status"], "unassigned_shards", "replica_issues", "active_primary_shards"],
  },
};

export function detailToolName(rawName: string): string {
  if (rawName.startsWith("mcp__") && !rawName.startsWith("mcp__knowledge_flow__")) return "";
  return toolSlug(rawName).replace(/^(geo|chart|knowledge|traces)\./, "$1_");
}

function get(source: unknown, path: string): unknown {
  if (!path) return source;
  const [key, ...rest] = path.split(".");
  if (Array.isArray(source)) return source.slice(0, 5).map((item) => get(item, path));
  if (typeof source !== "object" || !source || !Object.prototype.hasOwnProperty.call(source, key)) return undefined;
  return get((source as Record<string, unknown>)[key], rest.join("."));
}

function previewText(text: string, limit: number): string {
  const clean = text
    .slice(0, limit + 1)
    .replace(/\b(?:https?:\/\/|data:)[^\s'"<>]+/gi, "[...]")
    .replace(/\bBearer\s+[^\s'"<>]+/gi, "Bearer [...]")
    .replace(/\b(password|secret|api[_-]?key|access[_-]?token)\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s,;}]+)/gi, "$1=[...]")
    .trim();
  return clean.length > limit || text.length > limit ? clean.slice(0, limit).trimEnd() + "..." : clean;
}

function facts(source: unknown, fields: readonly Field[] = []): DetailFact[] {
  const output: DetailFact[] = [];
  for (const field of fields) {
    const [label, path, format] = typeof field === "string" ? [field, field] : field;
    if (output.some((fact) => fact.label === label)) continue;
    const value = get(source, path);
    if (format === "count") {
      if (Array.isArray(value)) output.push({ label, value: value.length });
    } else if (format === "size") {
      if (value && typeof value === "object" && !Array.isArray(value)) {
        output.push({ label, value: Object.keys(value).length });
      }
    } else if (format === "list") {
      const values = Array.isArray(value)
        ? value.slice(0, 5).flatMap((item) => (typeof item === "string" && item.trim() ? [previewText(item, 180)] : []))
        : [];
      if (values.length) output.push({ label, value: values });
    } else if (format === "present") {
      if (typeof value === "string" && value) output.push({ label, value: true });
    } else if (typeof value === "string" && value.trim()) {
      output.push({ label, value: previewText(value, 360) });
    } else if (typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value))) {
      output.push({ label, value });
    }
  }
  return output;
}

const RESULT_LIMIT = 256_000;

export function unwrapToolResult(data: Record<string, unknown> | null, content: string): unknown {
  if (data)
    return Object.keys(data).length === 1 && Object.prototype.hasOwnProperty.call(data, "result") ? data.result : data;
  if (content.length > RESULT_LIMIT || !content.trimStart().startsWith("[")) return undefined;
  try {
    return JSON.parse(content) as unknown;
  } catch {
    return undefined;
  }
}

function recordedPart(message: ChatMessage, type: string): unknown {
  return (
    message.parts.find((part) => part.type === type) ?? message.metadata?.ui_parts?.find((part) => part.type === type)
  );
}

function graphResultBlock(data: Record<string, unknown> | null, toolRef?: string): unknown {
  if (!toolRef || data?.tool_ref !== toolRef || data.is_error !== false) return undefined;
  const blocks = data.blocks;
  return Array.isArray(blocks) && blocks.length === 1 ? blocks[0] : undefined;
}

function graphResultText(block: unknown): string | undefined {
  const text = get(block, "text");
  return get(block, "kind") === "text" && typeof text === "string" ? text : undefined;
}

function sourceDocumentName(call: ChatMessage, messages: ChatMessage[], uid: string): string | undefined {
  for (let index = messages.length - 1; index >= Math.max(0, messages.length - 250); index--) {
    const message = messages[index];
    if (
      message.session_id !== call.session_id ||
      (message.exchange_id === call.exchange_id && message.rank >= call.rank)
    )
      continue;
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
    if (!isToolResult(message) || !toolResultOk(message) || message.exchange_id !== call.exchange_id) continue;
    const content = toolResultContent(message);
    if (content.length > RESULT_LIMIT || !content.includes(uid)) continue;
    const result = parseToolResultContent(message);
    const hits = result?.hits;
    const hit = Array.isArray(hits)
      ? hits.find((item) => (get(item, "document_uid") ?? get(item, "uid")) === uid)
      : null;
    const name = get(hit, "file_name");
    if (typeof name === "string") return name;
    const tree = parseDocumentTreeTrace(content);
    for (const folder of tree?.folders ?? []) {
      const document = folder.documents.find((item) => item.uid === uid);
      if (document) return document.name;
    }
  }
  return undefined;
}

function countedLines(content: string, re: RegExp): string[] {
  return Array.from(content.slice(0, RESULT_LIMIT).matchAll(re), (match) => match[1]);
}

const TABLE_PREVIEW_ROWS = 10;
const TABLE_PREVIEW_COLUMNS = 8;
const SENSITIVE_COLUMN =
  /(?:password|passwd|secret|(?:api|private)[_-]?key|(?:access|refresh|session)[_-]?token|^token|credentials?)$/i;

export function parsePostgresResult(content: string): Record<string, unknown> | null {
  if (content.length > RESULT_LIMIT) return null;
  // Keep the database's spelling before JSON.parse rounds large integers or rejects non-finite floats.
  const json = content.replace(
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
  );
  try {
    const result: unknown = JSON.parse(json);
    return result && typeof result === "object" && !Array.isArray(result) ? (result as Record<string, unknown>) : null;
  } catch {
    return null;
  }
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
    result: facts(result, [["rows", "row_count"], "row_limit_hit", "rows_dropped", "truncated_cells"]).filter(
      ({ label, value }) => label === "rows" || (value !== false && value !== 0),
    ),
    summary:
      rows.length || get(result, "rows_dropped") || get(result, "row_limit_hit") ? undefined : "emptyPostgresRows",
    table: {
      label: "queryRows",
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
  if (content.length > RESULT_LIMIT) return undefined;
  const tables = Array.from(content.matchAll(/^(.+?) \(~(\d+)\): (.*)$/gm));
  const omitted = Number(
    /…\[(\d+) more tables omitted — query pg_class\/pg_attribute directly for the rest\]$/.exec(content)?.[1] ?? 0,
  );
  if (!tables.length && !omitted && content !== "No user tables found in the platform database.") return undefined;
  return {
    result: [
      { label: "tableCount", value: tables.length + omitted },
      ...(omitted ? [{ label: "tablesOmitted", value: omitted }] : []),
    ],
    summary: !tables.length && !omitted ? "emptyPostgresCatalog" : undefined,
    table: tables.length
      ? {
          label: "tableCatalog",
          columns: ["tableName", "estimatedRows", "columnTypes"],
          rows: tables
            .slice(0, TABLE_PREVIEW_ROWS)
            .map(([, name, count, columns]) => [previewText(name, 180), count, previewText(columns, 360)]),
          rowCount: tables.length,
          columnCount: 3,
        }
      : undefined,
  };
}

function additionalFacts(name: string, args: Record<string, unknown>, content: string, result: unknown): DetailFact[] {
  if (name === "prometheus_query") {
    const type = get(result, "data.resultType");
    if (type === "vector" || type === "matrix") return facts(result, [["series", "data.result", "count"]]);
    const sample = get(result, "data.result");
    if ((type === "scalar" || type === "string") && Array.isArray(sample)) {
      return facts({ returnedValue: sample[1] }, ["returnedValue"]);
    }
  }
  if (name === "list_documents_by_label" || name === "wiki_list_pages") {
    const total = /^(?:label="[^\n]*" )?total=(\d+)\b/.exec(content.slice(0, 500))?.[1];
    const empty = /^(No documents found with label |This wiki has no pages yet\.)/.test(content);
    if (!total && !empty) return [];
    const names =
      name === "list_documents_by_label"
        ? countedLines(content, /^([^\n]+) \[[^\]\n]+\]$/gm)
        : countedLines(content, /^- ([^\n]+)$/gm);
    return [
      { label: name === "list_documents_by_label" ? "documents" : "pages", value: Number(total ?? 0) },
      ...(!empty && names.length ? facts(names, [["names", "", "list"]]) : []),
    ];
  }
  if (name === "list_images_in_folder" || name === "list_presentation_images") {
    if (/^The folder '[^\n]+' (?:holds no image|is empty)\./.test(content)) return [{ label: "images", value: 0 }];
  }
  if (name === "wiki_publish_proposal") {
    const path = /^Published: the page (?:at|was created at) '(.+?)'(?: was updated|\.)/.exec(
      content.slice(0, 1000),
    )?.[1];
    return path ? facts({ page: path }, ["page"]) : [];
  }
  if (name === "ls" || name === "glob" || name === "grep") {
    const body = content.slice(0, RESULT_LIMIT).split("\n\n", 1)[0].trim();
    const label = name === "ls" ? "files" : "matches";
    if (/^No (?:files found|matches found)\.?$/.test(body)) return [{ label, value: 0 }];
    if (name === "grep" && !body.startsWith("[")) {
      // The content mode groups matches under file headers. Keep only the paths.
      const mode = args.output_mode;
      const pattern =
        mode === "count" ? /^(\/[^\n]+): \d+$/gm : mode === "content" ? /^(\/[^\n]+):$/gm : /^(\/[^\n]+)$/gm;
      const files = countedLines(body, pattern);
      return files.length
        ? [{ label: "matchedFiles", value: files.length }, ...facts(files, [["fileNames", "", "list"]])]
        : [];
    }
    const files = Array.from(body.matchAll(/(?:^\[|, )(['"])(\/[^\r\n]*?)\1(?=, |\])/g), (match) => match[2]);
    if (files.length) return [{ label, value: files.length }, ...facts(files, [["fileNames", "", "list"]])];
  }
  if (name === "write_todos" && Array.isArray(args.todos)) {
    const done = args.todos.filter((item) => get(item, "status") === "completed").length;
    return [{ label: "completedTasks", value: done }, ...facts(args.todos, [["taskSample", "content", "list"]])];
  }
  if (name === "execute") {
    const code = /\[Command (?:failed|succeeded) with exit code (-?\d+)\]\s*$/.exec(content.slice(-160))?.[1];
    return code === undefined ? [] : [{ label: "exitCode", value: Number(code) }];
  }
  if (name === "inspect_technical_diagram") {
    const diagrams = countedLines(content, /^(.+): diagram_id=[0-9a-f-]+, revision_id=[0-9a-f]+$/gm);
    if (diagrams.length) return facts(diagrams, [["names", "", "list"]]);
    const title = /^([^\n]+) revision_id=[a-f0-9]+ spacing=/.exec(content.slice(0, 500))?.[1];
    if (title)
      return [
        { label: "title", value: previewText(title, 360) },
        { label: "elements", value: countedLines(content, /^({.*})$/gm).length },
      ];
    if (content.endsWith("There are no diagrams in this conversation.")) return [{ label: "diagrams", value: 0 }];
  }
  return [];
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
            presentationPreview: match[1] ? true : match[5] ? false : undefined,
          }
        : undefined;
    }
    case "fill_ppt_template": {
      const match =
        /^The presentation '([^\n]+?)' has been filled(\. A preview| \(the preview could not be generated)?/.exec(text);
      return match
        ? { file_name: match[1], presentationPreview: match[2] ? match[2].startsWith(".") : undefined }
        : undefined;
    }
    case "edit_technical_diagram": {
      const title = /^Prepared ([^\n]+?)\. diagram_id=[0-9a-f-]+, revision_id=[0-9a-f]+\./.exec(text)?.[1];
      return title ? { title } : undefined;
    }
    default:
      return undefined;
  }
}

function storedPresentation(result: ChatMessage, artifact: Record<string, unknown>, messages: ChatMessage[]) {
  if (artifact.presentationPreview !== true) return undefined;
  const previews = [];
  for (const message of messages) {
    if (message.session_id !== result.session_id || message.exchange_id !== result.exchange_id) continue;
    // History groups previews on the reply and may keep only the latest revision of a file.
    if (isToolResult(message) && toolResultOk(message) && message.rank !== result.rank) {
      const raw = toolResultContent(message);
      const graph =
        raw.length <= RESULT_LIMIT && raw.startsWith("{") && raw.includes(`"${PPT_BUILDER_REF}"`)
          ? graphResultBlock(parseToolResultContent(message), PPT_BUILDER_REF)
          : undefined;
      if (historicalArtifact("build_presentation", graphResultText(graph) ?? raw)?.file_name === artifact.file_name)
        return undefined;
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

const SLIDE_PREVIEW_LIMIT = 8;

function presentationSlides(part: unknown): ResultDetails["slides"] {
  const slides = get(part, "summary");
  if (!Array.isArray(slides) || !slides.length) return undefined;
  const items = slides.slice(0, SLIDE_PREVIEW_LIMIT).map((slide): BuiltSlide => {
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
  return { items, total: slides.length };
}

const READ_PAGE_FOOTER =
  /\n\n\[More text remains — chars (\d+)–(\d+) of (\d+) read\. You have NOT seen the whole document yet; do not present this page as the complete document\. You may call this tool again with offset=(\d+) to continue reading\.\]$/;
const READ_END_FOOTER = /\n\n\[End of document \((\d+) chars total\)\.\]$/;
const EMPTY_DOCUMENT = "[The document has no readable text content.]";
const EXTRACTION_FOOTER = /\n\n\[Document extraction: (\d+) matching items in (\d+) processed text chunks\.\]$/;
const EXTRACTION_LIMIT =
  "\n\n[Note: the document exceeded the processing cap and was read head+tail; some middle content may be omitted.]";

function documentRead(content: string): ResultDetails | undefined {
  if (content.length > RESULT_LIMIT) return undefined;
  if (content.trim() === EMPTY_DOCUMENT) {
    return { result: [{ label: "totalChars", value: 0 }], summary: "emptyDocument" };
  }
  const footer = content.slice(-500);
  const page = READ_PAGE_FOOTER.exec(footer);
  const last = page ? null : READ_END_FOOTER.exec(footer);
  if (!page && !last) return undefined;
  const total = Number(page?.[3] ?? last?.[1]);
  const footerLength = (page?.[0] ?? last?.[0] ?? "").length;
  const body = content.slice(0, -footerLength);
  const start = page ? Number(page[1]) : Math.max(0, total - [...body].length);
  const end = page ? Number(page[2]) : total;
  return {
    result: [
      ...(start < end ? [{ label: "readRange", value: `${start}-${end}` }] : []),
      { label: "totalChars", value: total },
      ...(page ? [{ label: "nextOffset", value: Number(page[4]) }] : []),
    ],
    excerpt: previewText(body, 1200),
    summary: page ? undefined : "endOfDocument",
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
          { label: "extractedItems", value: Number(footer[1]) },
          { label: "processedChunks", value: Number(footer[2]) },
        ]
      : [],
    excerpt:
      footer && !empty ? previewText(body.slice(0, Math.min(1201, body.length - footer[0].length)), 1200) : undefined,
    excerptLabel: "extractionPreview",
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

export function projectToolDetail(
  entry: Extract<TraceEntry, { kind: "combo" }>,
  data: Record<string, unknown> | null,
  messages?: ChatMessage[],
): ResultDetails & { request: DetailFact[] } {
  const name = detailToolName(toolName(entry.call));
  const projection = Object.prototype.hasOwnProperty.call(projections, name) ? projections[name] : undefined;
  const args = toolArgs(entry.call);
  const request = facts(args, projection?.request);
  if (name === "build_presentation") {
    for (const [label, field] of [
      ["plannedSlides", "slides"],
      ["changes", "changes"],
    ] as const) {
      if (args[field] && typeof args[field] === "object" && !Array.isArray(args[field]))
        request.push({ label, value: 1 });
    }
  }
  if (name === "fill_ppt_template") {
    const count = Object.keys(args).filter((key) => /^slide_\d+$/.test(key) && args[key] != null).length;
    if (count) request.push({ label: "plannedSlides", value: count });
  }
  if (
    messages &&
    typeof args.document_uid === "string" &&
    ["read_document", "summarize_document", "extract_from_document", "read_image"].includes(name)
  ) {
    const document = sourceDocumentName(entry.call, messages, args.document_uid);
    if (document) request.unshift({ label: "document", value: previewText(document, 360) });
  }
  if (!entry.result || !toolResultOk(entry.result) || !projection) {
    return { request, result: [] };
  }
  const block = graphResultBlock(data, projection.toolRef);
  const content = graphResultText(block) ?? toolResultContent(entry.result);
  const historical = projection.part ? historicalArtifact(name, content) : undefined;
  const part = projection.part ? recordedPart(entry.result, projection.part) : undefined;
  const result = projection.part
    ? (part ?? historical)
    : get(block, "kind") === "json"
      ? get(block, "data")
      : unwrapToolResult(data, content);
  const details = projection.details?.(content, result);
  if (details) return { request, ...details };

  const output = [...facts(result, projection.result), ...additionalFacts(name, args, content, result)];
  let summary = projection.summary;
  let slides: ResultDetails["slides"];
  if (projection.part === "ppt_preview") {
    if (part || historical) summary = "presentationReady";
    const preview = part ? true : historical?.presentationPreview;
    if (typeof preview === "boolean") output.push({ label: "presentationPreview", value: preview });
    if (name === "build_presentation") {
      slides = presentationSlides(
        part ?? (historical && messages && storedPresentation(entry.result, historical, messages)),
      );
      if (content.startsWith("Plan proposed: nothing was built yet.")) summary = "presentationPlan";
      else if (
        content.startsWith("No deck was built: unchanged, deck already delivered as '") ||
        content.startsWith("No deck was built: nothing changed.")
      )
        summary = "presentationUnchanged";
      else summary ??= "presentationPending";
    }
  }
  if (
    name === "traces_summarize_conversation" &&
    content.startsWith("Performance trace summary is not enabled in this environment")
  ) {
    summary = "conversationSummaryUnavailable";
  }
  if (name === "undo_last_edit" && content === "Nothing to undo: no edit was made in this session.")
    summary = "nothingToUndo";
  if (
    name === "remove_unused_template_parts" &&
    content === "Nothing to remove: no unused part of the template is left."
  )
    summary = "nothingToRemove";
  const excerpt = name === "wiki_read_page" ? wikiExcerpt(content) : undefined;
  return {
    request,
    result: output.filter(({ label, value }) => !request.some((fact) => fact.label === label && fact.value === value)),
    excerpt,
    slides,
    summary: excerpt ? undefined : summary,
  };
}
