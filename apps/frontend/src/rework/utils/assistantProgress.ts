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

// The runtime reserves this title for confirmed, user-facing pre-tool prose.
export const ASSISTANT_PROGRESS_THOUGHT_TITLE = "Assistant progress";

export function isAssistantProgressThought(message: ChatMessage): boolean {
  const extras = message.metadata?.extras;
  return (
    message.role === "assistant" &&
    message.channel === "thought" &&
    extras?.source === "model_native" &&
    extras.phase === "planning" &&
    extras.title === ASSISTANT_PROGRESS_THOUGHT_TITLE
  );
}

export function isCompletedAssistantProgress(message: ChatMessage): boolean {
  return (
    isAssistantProgressThought(message) &&
    message.metadata?.extras?.streaming_delta !== true &&
    message.parts.some((part) => part.type === "text" && part.text.trim().length > 0)
  );
}

export const hasStreamingDeltaFlag = (message: ChatMessage) =>
  message.role === "assistant" && message.channel === "final" && message.metadata?.extras?.streaming_delta === true;
