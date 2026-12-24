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

/// <reference lib="es2021.intl" />

import type { TFunction } from "i18next";
import { tabularToolKind } from "./tabularTrace";
import { unconfirmedOfficeFormat } from "./toolDetailProjection";
import {
  humanizeToolName,
  isReasoningEntry,
  skillLoadOf,
  toolLabelSlug,
  toolName,
  toolStatusKey,
  type TraceEntry,
} from "./traceUtils";
import { webResearchToolKind } from "./webResearchTrace";

type ActionKind =
  | "search"
  | "read"
  | "extract"
  | "create"
  | "write"
  | "edit"
  | "delete"
  | "upload"
  | "publish"
  | "execute"
  | "message"
  | "image"
  | "load"
  | "other";
type Subject =
  | "sources"
  | "web"
  | "documents"
  | "information"
  | "passages"
  | "files"
  | "images"
  | "data"
  | "diagrams"
  | "charts"
  | "maps"
  | "tasks"
  | "skills"
  | "resources"
  | "commands"
  | "clarifications";
type FileFormat = "Excel" | "PowerPoint" | "Word" | "HTML" | "PDF";

interface ToolAction {
  kind: ActionKind;
  subject?: Subject;
  format?: FileFormat;
  summary?: string;
}

type ToolIconKind =
  | Exclude<ActionKind, "write" | "load" | "extract" | "delete" | "upload" | "publish">
  | "language"
  | "newsmode"
  | "menu_book"
  | "text_snippet";

const specificActions = new Map<string, ToolAction>(
  Object.entries<ToolAction>({
    create_technical_diagram: { kind: "create", subject: "diagrams" },
    edit_technical_diagram: { kind: "edit", subject: "diagrams" },
    fill_ppt_template: { kind: "create", subject: "files", format: "PowerPoint" },
    render_html_artifact: { kind: "create", subject: "files", format: "HTML" },
    open_writable_document: { kind: "edit", subject: "documents" },
    write_document: { kind: "write", subject: "documents" },
    write_report: { kind: "write", subject: "documents" },
    edit_document: { kind: "edit", subject: "files", format: "Word" },
    remove_unused_template_parts: { kind: "edit", subject: "files", format: "Word" },
    undo_last_edit: { kind: "edit", subject: "files", format: "Word" },
    geo_render_points: { kind: "create", subject: "maps" },
    chart_render: { kind: "create", subject: "charts" },
    concat_files: { kind: "write", subject: "files" },
    read_image: { kind: "image", subject: "images" },
    get_visual_evidence_artifact: { kind: "image", subject: "images" },
    list_images_in_folder: { kind: "image", subject: "images" },
    list_presentation_images: { kind: "image", subject: "images" },
    extract_from_document: { kind: "extract", subject: "information" },
    get_document_chunks_ordered: { kind: "read", subject: "passages" },
    find_similar_passages: { kind: "search", subject: "passages" },
    select_template: { kind: "other", summary: "selectedTemplate" },
    read_template: { kind: "read", subject: "documents" },
    wiki_list_pages: { kind: "search", subject: "documents" },
    wiki_read_page: { kind: "read", subject: "documents" },
    wiki_create_page: { kind: "create", subject: "documents", summary: "proposedWikiChanges" },
    wiki_edit_page: { kind: "edit", subject: "documents", summary: "proposedWikiChanges" },
    wiki_publish_proposal: { kind: "publish", subject: "documents" },
    wiki_propose_page: { kind: "edit", subject: "documents", summary: "proposedWikiChanges" },
    wiki_propose_page_text: { kind: "edit", subject: "documents", summary: "proposedWikiChanges" },
    similarity_search: { kind: "search", subject: "sources" },
    knowledge_similarity_search: { kind: "search", subject: "sources" },
    knowledge_search: { kind: "search", subject: "sources" },
    list_document_tree: { kind: "search", subject: "documents" },
    read_query: { kind: "read", subject: "data" },
    postgres_list_tables: { kind: "read", subject: "data" },
    postgres_run_query: { kind: "read", subject: "data" },
    load_skill: { kind: "load", subject: "skills" },
    ask_user: { kind: "message", subject: "clarifications" },
    write_todos: { kind: "edit", subject: "tasks" },
    ls: { kind: "search", subject: "files" },
    create_resource: { kind: "create", subject: "resources" },
    update_resource: { kind: "edit", subject: "resources" },
    delete_resource: { kind: "delete", subject: "resources" },
    create_tag: { kind: "create", subject: "resources" },
    update_tag: { kind: "edit", subject: "resources" },
    share_tag: { kind: "edit", summary: "sharedLibrary" },
    unshare_tag: { kind: "edit", summary: "unsharedLibrary" },
    task: { kind: "execute", summary: "delegatedWork" },
    stat_file_or_directory: { kind: "other", summary: "checkedFile" },
    test_post_success: { kind: "other", summary: "checkedService" },
    delete_tag: { kind: "delete", subject: "resources" },
    delete: { kind: "delete", subject: "files" },
    "tavily-search": { kind: "search", subject: "web" },
    tavily_search: { kind: "search", subject: "web" },
    search_web: { kind: "search", subject: "web" },
    browse_web: { kind: "search", subject: "web" },
  }),
);

const fileFormats: Partial<Record<string, FileFormat>> = {
  spreadsheet: "Excel",
  workbook: "Excel",
  excel: "Excel",
  presentation: "PowerPoint",
  powerpoint: "PowerPoint",
  word: "Word",
  html: "HTML",
  pdf: "PDF",
};

function toolAction(name: string, normalized = toolLabelSlug(name)): ToolAction {
  const webKind = webResearchToolKind(name) ?? webResearchToolKind(normalized);
  if (webKind) return { kind: webKind === "fetchUrl" ? "read" : "search", subject: "web" };
  const tabularKind = tabularToolKind(name);
  if (tabularKind === "documents") return { kind: "search", subject: "documents" };
  if (tabularKind === "markdown") return { kind: "read", subject: "documents" };
  if (tabularKind) return { kind: tabularKind === "search" ? "search" : "read", subject: "data" };
  const specific = specificActions.get(normalized);
  if (specific) return specific;

  const slug = normalized.replace(/^(wiki|traces)_/, "");
  const subject = /(?:^|_)files?(?:_|$)/.test(slug)
    ? "files"
    : /(?:^|_)documents?(?:_|$)/.test(slug)
      ? "documents"
      : undefined;
  if (/^(search|find|browse|rerank|list|glob|grep|resolve)(_|$)/.test(slug))
    return { kind: "search", subject: subject ?? "sources" };
  if (/^extract(_|$)/.test(slug)) return { kind: "extract", subject: "information" };
  if (/^(read|get|summarize|open|inspect|download|prometheus|os)(_|$)/.test(slug))
    return { kind: "read", subject: subject ?? "data" };
  const fileCreation =
    /^(create|build|render|generate)_(file|document|spreadsheet|workbook|presentation|excel|powerpoint|word|html|pdf)(_|$)/.exec(
      slug,
    );
  if (fileCreation) return { kind: "create", subject: "files", format: fileFormats[fileCreation[2]] };
  if (/^(create|build|render|generate)(_|$)/.test(slug)) return { kind: "create" };
  if (/^upload(_|$)/.test(slug)) return { kind: "upload", subject };
  if (/^write(_|$)/.test(slug)) return { kind: "write", subject };
  if (/^(delete|remove)(_|$)/.test(slug)) return { kind: "delete", subject };
  if (/^publish(_|$)/.test(slug)) return { kind: "publish", subject };
  if (/^(edit|update|undo|share|unshare)(_|$)/.test(slug)) return { kind: "edit", subject };
  if (/^task(_|$)/.test(slug)) return { kind: "execute" };
  if (/^(run|execute)(_|$)/.test(slug)) return { kind: "execute", subject: "commands" };
  return { kind: "other" };
}

const fileOutputSubjects = new Set<Subject>(["files", "documents", "diagrams", "charts", "maps"]);

export function toolActionIcon(name: string): ToolIconKind {
  const { kind, subject } = toolAction(name);
  if (subject === "web") return kind === "read" ? "newsmode" : "language";
  if (kind === "extract" || subject === "passages") return "text_snippet";
  if (kind === "read" && (subject === "documents" || subject === "files")) return "menu_book";
  if (kind === "load") return "read";
  if (kind === "upload") return "create";
  if (
    kind === "write" ||
    kind === "delete" ||
    kind === "publish" ||
    (kind === "create" && subject && fileOutputSubjects.has(subject))
  )
    return "edit";
  return kind;
}

interface ActionGroup {
  subject: Subject;
  kinds: Set<ActionKind>;
  formats: Set<FileFormat>;
}

const LABEL_PREFIX = "rework.chatTrace.activitySummary";
const contentSubjects = new Set<Subject>([...fileOutputSubjects, "resources"]);
const contentKinds: ActionKind[] = ["create", "write", "edit", "delete", "upload", "publish"];
const retrievalKinds: ActionKind[] = ["search", "read", "extract", "image"];

/** Summarize completed actions without claiming that a failed attempt produced a file. */
export function activitySummaryLabel(entries: readonly TraceEntry[], t: TFunction, locale: string): string {
  const groups = new Map<string, ActionGroup>();
  const otherLabels = new Map<string, ActionKind>();
  let hasUnsuccessfulCall = false;
  for (const entry of entries) {
    if (entry.kind === "combo" && toolStatusKey(entry, false) !== "success") {
      hasUnsuccessfulCall = true;
      continue;
    }
    if (entry.kind === "solo" && !skillLoadOf(entry.message)) continue;
    const name = entry.kind === "combo" ? toolName(entry.call) : "load_skill";
    const slug = toolLabelSlug(name);
    const format = entry.kind === "combo" && entry.result && unconfirmedOfficeFormat(slug, entry.result);
    if (format) {
      otherLabels.set(t(`${LABEL_PREFIX}.workedOnFormat`, { format }), "other");
      continue;
    }
    const action = toolAction(name, slug);
    if (action.summary || !action.subject) {
      const label = action.summary
        ? t(`${LABEL_PREFIX}.${action.summary}`)
        : t(`${LABEL_PREFIX}.usedTool`, { tool: humanizeToolName(name, "name") });
      otherLabels.set(label, action.kind);
      continue;
    }
    const key = action.format ? `formats:${action.kind}` : `subject:${action.subject}`;
    let group = groups.get(key);
    if (!group) {
      group = { subject: action.subject, kinds: new Set(), formats: new Set() };
      groups.set(key, group);
    }
    group.kinds.add(action.kind);
    if (action.format) group.formats.add(action.format);
  }
  const fallbackContent = [...otherLabels].find(([, kind]) => contentKinds.includes(kind))?.[0];
  if (!groups.size) {
    if (fallbackContent) return fallbackContent;
    if (otherLabels.size === 1) return [...otherLabels.keys()][0];
    if (otherLabels.size > 1) return t(`${LABEL_PREFIX}.tools`);
    if (entries.some((entry) => entry.kind === "solo" && entry.message.channel === "error"))
      return t("rework.chatTrace.turnErrorLabel");
    if (hasUnsuccessfulCall) return t(`${LABEL_PREFIX}.toolCalls`);
    if (entries.some(isReasoningEntry)) return t(`${LABEL_PREFIX}.reasoning`);
    return t("rework.chatTrace.details");
  }

  const list = new Intl.ListFormat(locale, { style: "long", type: "conjunction" });
  const actionText = (kinds: ActionKind[]) => list.format(kinds.map((kind) => t(`${LABEL_PREFIX}.actions.${kind}`)));
  const capitalize = (label: string) => label.charAt(0).toLocaleUpperCase(locale) + label.slice(1);
  const formatGroup = (group: ActionGroup, kinds = [...group.kinds].slice(0, 2)) => {
    const subject = group.formats.size
      ? t(`${LABEL_PREFIX}.formattedFiles`, { formats: list.format([...group.formats]) })
      : t(`${LABEL_PREFIX}.subjects.${group.subject}`);
    return capitalize(t(`${LABEL_PREFIX}.phrase`, { actions: actionText(kinds), subject }));
  };

  // Prefer the substantive output or retrieval work over incidental preparation steps.
  const allGroups = [...groups.values()];
  const content = allGroups.filter(
    (group) => contentSubjects.has(group.subject) && contentKinds.some((kind) => group.kinds.has(kind)),
  );
  if (content.length > 0) {
    const creation = content.find((group) => group.kinds.has("create"));
    if (content.length > 1 || content[0].formats.size > 2) {
      return t(creation ? `${LABEL_PREFIX}.creatingDeliverables` : `${LABEL_PREFIX}.editingContent`);
    }
    if (creation) return formatGroup(creation, ["create"]);
    const group = content[0];
    return formatGroup(
      group,
      [...group.kinds].filter((kind) => kind === "read" || contentKinds.includes(kind)).slice(-2),
    );
  }
  if (fallbackContent) return fallbackContent;

  const retrieval = allGroups.filter((group) => retrievalKinds.some((kind) => group.kinds.has(kind)));
  if (retrieval.length === 1) {
    return formatGroup(retrieval[0], retrievalKinds.filter((kind) => retrieval[0].kinds.has(kind)).slice(0, 2));
  }
  if (retrieval.length > 1) {
    const kinds = retrievalKinds.filter((kind) => retrieval.some((group) => group.kinds.has(kind))).slice(0, 2);
    if (kinds.length > 1) return capitalize(t(`${LABEL_PREFIX}.actionsOnly`, { actions: actionText(kinds) }));
    const subject = kinds[0] === "extract" ? "information" : kinds[0] === "image" ? "images" : "sources";
    return capitalize(
      t(`${LABEL_PREFIX}.phrase`, { actions: actionText(kinds), subject: t(`${LABEL_PREFIX}.subjects.${subject}`) }),
    );
  }

  return formatGroup(allGroups.find((group) => !group.kinds.has("load")) ?? allGroups[0]);
}
