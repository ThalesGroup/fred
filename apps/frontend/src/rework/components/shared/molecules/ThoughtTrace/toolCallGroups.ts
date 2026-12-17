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

import type { ChatMessage } from "../../../../../slices/runtime/runtimeOpenApi";
import {
  inactiveHitlStatus,
  isCancelledByUser,
  isToolCall,
  reasoningPreviewForEntry,
  sourceForEntry,
  statusForEntry,
  thoughtExtras,
  toolCallId,
  toolName,
  traceEntryKey,
} from "@rework/utils/traceUtils";
import type { ToolEntry, TraceRow, TraceStatus } from "@rework/utils/traceUtils";

interface ToolAttempt {
  entry: ToolEntry;
  reasoningAfter: TraceRow[];
}

export interface ToolCallGroup {
  attempts: [ToolAttempt, ...ToolAttempt[]];
  latestReasoning?: TraceRow;
  runStart: ChatMessage;
  last: boolean;
}

export type ToolCallStatus =
  | Exclude<TraceStatus, "pending" | "streaming">
  | "running"
  | "cancelled"
  | "interrupted"
  | "unknown";

export type GroupedTraceRow = TraceRow & { toolGroup?: ToolCallGroup; previewFor?: string };

export function latestToolRunCall(messages: readonly ChatMessage[]): ChatMessage | undefined {
  const seenCallIds = new Set<string>();
  let latest: ChatMessage | undefined;
  let latestName: string | undefined;
  for (const message of messages) {
    if (!isToolCall(message)) continue;
    const id = toolCallId(message);
    if (!id || seenCallIds.has(id)) continue;
    seenCallIds.add(id);
    const name = toolName(message);
    // Keep the first call's label and animation through the whole run.
    if (name && name === latestName) continue;
    latest = message;
    latestName = name;
  }
  return latest;
}

export function groupToolCallRows(rows: TraceRow[], messages: ChatMessage[], stepIndex: number): GroupedTraceRow[] {
  // Raw call boundaries include hidden tools and leave transitions on the main timeline.
  const runAtMessage = new Map<ChatMessage, ChatMessage>();
  const seenCallIds = new Set<string>();
  const betweenCalls: ChatMessage[] = [];
  let latestRun: ChatMessage | undefined;
  let previousTool = "";
  for (const message of messages) {
    if (!isToolCall(message)) {
      if (latestRun) betweenCalls.push(message);
      continue;
    }

    const id = toolCallId(message);
    if (!id || seenCallIds.has(id)) continue;
    seenCallIds.add(id);
    const name = toolName(message);
    if (latestRun && name && name === previousTool) {
      for (const entry of betweenCalls) runAtMessage.set(entry, latestRun);
    } else {
      latestRun = message;
    }
    betweenCalls.length = 0;
    previousTool = name;
    runAtMessage.set(message, latestRun);
  }
  // Pending reasoning belongs to the current group until another tool starts.
  if (latestRun) {
    for (const entry of betweenCalls) runAtMessage.set(entry, latestRun);
  }

  const grouped: GroupedTraceRow[] = [];
  let group: ToolCallGroup | undefined;
  for (const row of rows) {
    const { entry } = row;
    const run = runAtMessage.get(entry.kind === "combo" ? entry.call : entry.message);
    if (entry.kind !== "combo") {
      if (row.lane === "reasoning" && group && run === group.runStart) {
        group.attempts[group.attempts.length - 1].reasoningAfter.push(row);
        const { title, conclusion } = thoughtExtras(entry.message);
        const hasContent =
          row.reasoningText ||
          row.restated ||
          conclusion ||
          (title && sourceForEntry(entry) !== "model_native") ||
          reasoningPreviewForEntry(entry);
        // An empty streaming block should not clear a readable preview.
        if (!group.latestReasoning || hasContent) group.latestReasoning = row;
      } else {
        grouped.push(row.index === null ? row : { ...row, index: ++stepIndex });
      }
      continue;
    }
    if (group && run === group.runStart) {
      group.attempts.push({ entry, reasoningAfter: [] });
      continue;
    }

    group = {
      attempts: [{ entry, reasoningAfter: [] }],
      runStart: run ?? entry.call,
      last: run !== undefined && run === latestRun,
    };
    grouped.push({ ...row, index: ++stepIndex, toolGroup: group });
  }
  return grouped.flatMap((row) => {
    const preview = row.toolGroup?.latestReasoning;
    return preview ? [row, { ...preview, previewFor: traceEntryKey(row.entry) }] : [row];
  });
}

export function toolAttemptStatus(
  entry: ToolEntry,
  turnOpen: boolean,
  pendingToolCallIds?: readonly string[] | null,
): ToolCallStatus {
  if (isCancelledByUser(entry)) return "cancelled";
  const status = statusForEntry(entry, pendingToolCallIds);
  if (status === "pending") return turnOpen ? "running" : "interrupted";
  if (status === "unavailable" && inactiveHitlStatus(entry) === "unknown") return "unknown";
  return status === "streaming" ? "running" : status;
}

export function toolGroupStatus(attemptStatuses: ToolCallStatus[], acceptsMoreAttempts: boolean): ToolCallStatus {
  if (attemptStatuses.includes("awaiting_confirmation")) return "awaiting_confirmation";
  if (acceptsMoreAttempts || attemptStatuses.includes("running")) return "running";
  if (attemptStatuses.every((status) => status === "error")) return "error";
  if (attemptStatuses.includes("ok")) return "ok";
  if (attemptStatuses.includes("interrupted")) return "interrupted";
  if (attemptStatuses.includes("cancelled")) return "cancelled";
  return attemptStatuses.includes("unknown") ? "unknown" : "unavailable";
}
