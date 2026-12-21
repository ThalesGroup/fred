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
import { toolActionIcon } from "@rework/utils/toolActivitySummary";
import { toolName, skillLoadOf, type TraceEntry } from "@rework/utils/traceUtils";

const paths = {
  read: "M6 3h8l4 4v14H6z M14 3v5h4 M9 12h6 M9 16h6",
  search: "M15 15l5 5 M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0z",
  create: "M12 5v14 M5 12h14",
  edit: "M4 20l5-1L21 7l-4-4L5 15z M14 6l4 4",
  execute: "M3 5h18v14H3z M7 9l4 3-4 3 M13 16h4",
  message: "M3 4h18v13H8l-5 4z M8 9h8 M8 12h5",
  other: "M14 6l4 4 3-3a7 7 0 0 1-9 8l-6 6-3-3 6-6a7 7 0 0 1 8-9z",
} as const;

/** Decorative outline for the action, independent of its execution status. */
export function ToolTraceIcon({ entry }: { entry: TraceEntry }) {
  if (entry.kind === "solo" && entry.message.channel === "error") {
    return <Icon category="outlined" type="error_outline" />;
  }
  const type =
    entry.kind === "combo" ? toolActionIcon(toolName(entry.call)) : skillLoadOf(entry.message) ? "read" : "other";
  return <ToolActionIcon type={type} />;
}

export function ToolActionIcon({ type }: { type: ReturnType<typeof toolActionIcon> }) {
  if (type === "image" || type === "language" || type === "newsmode" || type === "menu_book" || type === "text_snippet")
    return <Icon category="outlined" type={type} />;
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
