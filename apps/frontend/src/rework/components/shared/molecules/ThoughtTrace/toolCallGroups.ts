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
  statusForEntry,
  toolCallId,
  toolName,
} from "@rework/utils/traceUtils";
import type { ToolEntry, TraceRow, TraceStatus } from "@rework/utils/traceUtils";

export interface ToolCallGroup {
  attempts: [ToolEntry, ...ToolEntry[]];
  last: boolean;
}

export type ToolCallStatus =
  | Exclude<TraceStatus, "pending" | "streaming">
  | "running"
  | "cancelled"
  | "interrupted"
  | "unknown";

export type GroupedTraceRow = TraceRow & { toolGroup?: ToolCallGroup };

export function groupToolCallRows(rows: TraceRow[], messages: ChatMessage[], stepIndex: number): GroupedTraceRow[] {
  // Calls rendered elsewhere, such as task-list updates, still end a group.
  const runByCallId = new Map<string, number>();
  let latestRun = 0;
  let previousTool = "";
  for (const message of messages) {
    if (!isToolCall(message)) continue;
    const id = toolCallId(message);
    if (!id || runByCallId.has(id)) continue;
    const name = toolName(message);
    if (!name || name !== previousTool) latestRun++;
    previousTool = name;
    runByCallId.set(id, latestRun);
  }

  const grouped: GroupedTraceRow[] = [];
  let group: ToolCallGroup | undefined;
  let groupRun: number | undefined;
  for (const row of rows) {
    const { entry } = row;
    if (entry.kind !== "combo") {
      grouped.push(row.index === null ? row : { ...row, index: ++stepIndex });
      continue;
    }

    const run = runByCallId.get(toolCallId(entry.call));
    if (group && run !== undefined && run === groupRun) {
      group.attempts.push(entry);
      continue;
    }
    group = { attempts: [entry], last: run === latestRun };
    groupRun = run;
    grouped.push({ ...row, index: ++stepIndex, toolGroup: group });
  }
  return grouped;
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
