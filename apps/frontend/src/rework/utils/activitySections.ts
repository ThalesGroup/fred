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
import { isAssistantProgressThought, isCompletedAssistantProgress } from "@rework/utils/assistantProgress";
import { isToolCall, isToolResult, toolCallId, toolResultId, traceEntryKey } from "@rework/utils/traceUtils";

interface ActivitySection {
  key: string;
  messages: ChatMessage[];
  progressAfter?: ChatMessage;
}

export function splitAssistantActivity(messages: ChatMessage[]): ActivitySection[] {
  if (!messages.some(isAssistantProgressThought)) return [{ key: "initial", messages }];

  let section: ActivitySection = { key: "initial", messages: [] };
  const sections = [section];
  const messageSections: { message: ChatMessage; section: ActivitySection }[] = [];
  const callSections = new Map<string, ActivitySection>();
  const seenProgress = new Set<string>();

  for (const message of messages) {
    if (isAssistantProgressThought(message)) {
      // The provisional assistant text remains visible until the progress block closes.
      if (!isCompletedAssistantProgress(message)) continue;
      const key = traceEntryKey({ kind: "solo", message });
      if (seenProgress.has(key)) continue;
      seenProgress.add(key);
      section.progressAfter = message;
      section = { key, messages: [] };
      sections.push(section);
      continue;
    }
    if (isToolCall(message)) {
      const callId = toolCallId(message);
      if (callId && !callSections.has(callId)) callSections.set(callId, section);
    }
    messageSections.push({ message, section });
  }

  // A late or reconstructed tool result belongs with its original call.
  for (const { message, section: originalSection } of messageSections) {
    const callId = isToolCall(message)
      ? toolCallId(message)
      : isToolResult(message)
        ? toolResultId(message)
        : undefined;
    const owner = (callId ? callSections.get(callId) : undefined) ?? originalSection;
    owner.messages.push(message);
  }
  return sections;
}

export function isTraceTurnOpen(
  messages: readonly ChatMessage[],
  streaming: boolean,
  pendingToolCallIds?: readonly string[] | null,
): boolean {
  if (streaming) return true;
  if (!pendingToolCallIds?.length) return false;
  const pending = new Set(pendingToolCallIds);
  return messages.some((message) => pending.has(toolCallId(message)));
}
