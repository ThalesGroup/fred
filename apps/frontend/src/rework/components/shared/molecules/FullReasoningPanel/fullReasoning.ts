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

import type { ThreadMessage } from "@rework/types/thread";
import { isTraceTurnOpen, splitAssistantActivity } from "@rework/utils/activitySections";
import { isAssistantProgressThought } from "@rework/utils/assistantProgress";
import {
  detailTextForEntry,
  entryLabel,
  groupTraceEntries,
  isReasoningEntry,
  sourceForEntry,
  statusForEntry,
  thoughtExtras,
  toolStatusKey,
  traceEntryKey,
  traceRows,
  type ToolEntry,
} from "@rework/utils/traceUtils";

export type ReasoningStep =
  | {
      kind: "reasoning";
      key: string;
      text: string;
      title?: string | null;
      conclusion?: string | null;
      durationMs: number | null;
      streaming: boolean;
      restated: boolean;
    }
  | { kind: "tool"; key: string; entry: ToolEntry };

export type ReasoningTurn = { id: string; question: string; turnOpen: boolean; steps: ReasoningStep[] };

/** Use the rendered turns so reconstructed HITL outcomes and steering boundaries match the chat. */
export function fullReasoning(
  thread: readonly ThreadMessage[],
  hideRestatements = false,
  scopeEntryKey?: string,
  pendingToolCallIds?: readonly string[] | null,
): ReasoningTurn[] {
  const turns: ReasoningTurn[] = [];
  let question = "";
  for (const turn of thread) {
    if (turn.role === "user") {
      question = turn.text.trim();
      continue;
    }
    if (turn.role !== "assistant") continue;
    let messages = turn.traceMessages;
    if (scopeEntryKey) {
      const containsSelection = (message: (typeof messages)[number]) =>
        traceEntryKey({ kind: "solo", message }) === scopeEntryKey;
      if (!messages.some(containsSelection)) continue;
      const section = splitAssistantActivity(messages).find((activity) => activity.messages.some(containsSelection));
      if (!section) continue;
      messages = section.messages;
    }
    const entries = groupTraceEntries(messages).filter(
      (entry) => entry.kind === "combo" || !isAssistantProgressThought(entry.message),
    );
    // Full reasoning needs no semantic text reduction unless the user opts in.
    const rows = hideRestatements ? traceRows(entries) : undefined;
    const steps: ReasoningStep[] = [];
    for (const [index, entry] of entries.entries()) {
      const key = traceEntryKey(entry);
      if (entry.kind === "combo") {
        steps.push({ kind: "tool", key, entry });
        continue;
      }
      if (!isReasoningEntry(entry)) continue;
      const extras = thoughtExtras(entry.message);
      const streaming = statusForEntry(entry) === "streaming";
      const restated = rows?.[index].restated ?? false;
      const text = rows ? (rows[index].reasoningMarkdown ?? "") : detailTextForEntry(entry);
      const title = sourceForEntry(entry) === "model_native" ? null : extras.title;
      if (!text && !title && !extras.conclusion && !streaming && !restated) continue;
      steps.push({
        kind: "reasoning",
        key,
        text,
        title,
        conclusion: extras.conclusion,
        durationMs: extras.duration_ms ?? null,
        streaming,
        restated,
      });
    }
    if (steps.some((step) => step.kind === "reasoning")) {
      turns.push({
        id: turn.id,
        question: scopeEntryKey ? "" : question,
        turnOpen: isTraceTurnOpen(turn.traceMessages, turn.isStreaming, pendingToolCallIds),
        steps,
      });
    }
    question = "";
  }
  return turns;
}

/** The copied markdown follows the same chronology and status as the panel. */
export function fullReasoningMarkdown(
  turns: ReasoningTurn[],
  restatedLabel: string,
  translate: (key: string) => string,
  pendingToolCallIds?: readonly string[] | null,
): string {
  return turns
    .map((turn) => {
      const steps = turn.steps.map((step) => {
        if (step.kind === "tool") {
          const status = translate(
            `rework.chatTrace.toolStatus.${toolStatusKey(step.entry, turn.turnOpen, pendingToolCallIds)}`,
          );
          return `_${entryLabel(step.entry, translate)} · ${status}_`;
        }
        return [step.title, step.restated ? `_${restatedLabel}_` : step.text.trim(), step.conclusion]
          .filter(Boolean)
          .join("\n\n");
      });
      const heading = turn.question ? [`## ${turn.question.replace(/\s+/g, " ")}`] : [];
      return [...heading, ...steps].join("\n\n");
    })
    .join("\n\n");
}
