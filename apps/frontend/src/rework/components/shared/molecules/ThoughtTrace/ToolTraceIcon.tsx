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

import Icon from "@shared/atoms/Icon/Icon";
import { tabularToolKind } from "@rework/utils/tabularTrace";
import { toolName, toolLabelSlug, skillLoadOf, type TraceEntry } from "@rework/utils/traceUtils";
import { webResearchToolKind } from "@rework/utils/webResearchTrace";

const paths = {
  read: "M6 3h8l4 4v14H6z M14 3v5h4 M9 12h6 M9 16h6",
  search: "M15 15l5 5 M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0z",
  create: "M12 5v14 M5 12h14",
  edit: "M4 20l5-1L21 7l-4-4L5 15z M14 6l4 4",
  execute: "M3 5h18v14H3z M7 9l4 3-4 3 M13 16h4",
  message: "M3 4h18v13H8l-5 4z M8 9h8 M8 12h5",
  other: "M14 6l4 4 3-3a7 7 0 0 1-9 8l-6 6-3-3 6-6a7 7 0 0 1 8-9z",
} as const;

type ToolIcon = keyof typeof paths | "image";

const specificIcons = new Map<string, ToolIcon>(
  Object.entries<ToolIcon>({
    create_technical_diagram: "edit",
    fill_ppt_template: "edit",
    render_html_artifact: "edit",
    open_writable_document: "edit",
    geo_render_points: "edit",
    chart_render: "edit",
    concat_files: "edit",
    read_image: "image",
    get_visual_evidence_artifact: "image",
    list_images_in_folder: "image",
    list_presentation_images: "image",
    similarity_search: "search",
    knowledge_similarity_search: "search",
    knowledge_search: "search",
    list_document_tree: "search",
    read_query: "read",
    postgres_list_tables: "read",
    postgres_run_query: "read",
    load_skill: "read",
    ask_user: "message",
    write_todos: "edit",
    ls: "search",
  }),
);

function iconForTool(name: string): ToolIcon {
  const webKind = webResearchToolKind(name);
  if (webKind) return webKind === "fetchUrl" ? "read" : "search";
  const tabularKind = tabularToolKind(name);
  if (tabularKind) return tabularKind === "search" || tabularKind === "documents" ? "search" : "read";
  const normalized = toolLabelSlug(name);
  const specific = specificIcons.get(normalized);
  if (specific) return specific;
  const slug = normalized.replace(/^(wiki|traces)_/, "");
  if (/^(search|find|browse|rerank|list|glob|grep|resolve)(_|$)/.test(slug)) return "search";
  if (/^(read|get|summarize|extract|open|inspect|download|prometheus|os)(_|$)/.test(slug)) return "read";
  if (
    /^(create|build|render|generate)_(file|document|spreadsheet|workbook|presentation|excel|powerpoint|word|pdf)(_|$)/.test(
      slug,
    )
  )
    return "edit";
  if (/^(create|build|render|generate|upload)(_|$)/.test(slug)) return "create";
  if (/^(write|edit|update|delete|remove|undo|publish|share|unshare)(_|$)/.test(slug)) return "edit";
  if (/^(run|execute|task)(_|$)/.test(slug)) return "execute";
  return "other";
}

/** Decorative outline for the action, independent of its execution status. */
export function ToolTraceIcon({ entry }: { entry: TraceEntry }) {
  if (entry.kind === "solo" && entry.message.channel === "error") {
    return <Icon category="outlined" type="error_outline" />;
  }
  const type =
    entry.kind === "combo" ? iconForTool(toolName(entry.call)) : skillLoadOf(entry.message) ? "read" : "other";
  if (type === "image") return <Icon category="outlined" type="image" />;
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 24 24"
      width="1em"
      height="1em"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[type]} />
    </svg>
  );
}
