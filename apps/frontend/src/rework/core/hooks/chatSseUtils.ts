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

// Pure ChatMessage list helpers used by useChatSse.
// Kept in a separate file so they can be unit-tested without pulling in
// React, RTK Query, or Keycloak dependencies.

import type { ChatMessage } from "../../../slices/runtime/runtimeOpenApi";
import {
  hasStreamingDeltaFlag,
  isAssistantProgressThought,
  isCompletedAssistantProgress,
} from "@rework/utils/assistantProgress";

export const keyOf = (m: ChatMessage) => `${m.session_id}|${m.exchange_id}|${m.rank}|${m.role}|${m.channel}`;

export const exchangeKeyOf = (m: ChatMessage) => `${m.session_id}|${m.exchange_id}`;

export const stableConversationKeyOf = (m: ChatMessage) => `${exchangeKeyOf(m)}|${m.role}|${m.channel}`;

export const isOptimisticUserMessage = (m: ChatMessage) =>
  m.role === "user" &&
  m.channel === "final" &&
  (m.metadata?.extras as { optimistic_user?: unknown } | undefined)?.optimistic_user === true;

// The optimistic tool_result useChatSse injects when a HITL prompt is cancelled,
// before the backend has resolved the gated calls.
export const isOptimisticCancelledToolResult = (m: ChatMessage) =>
  m.channel === "tool_result" &&
  (m.metadata?.extras as { cancelled_by_user?: unknown } | undefined)?.cancelled_by_user === true;

// Mirrors traceUtils.toolResultPart's semantics (channel AND part type) so the
// two accessors cannot disagree about the same message. Mirrored rather than
// imported to keep this module's import graph type-only: traceUtils itself is
// type-only today, but it is the trace-rendering module and is the natural
// place for runtime helpers to accrete, which is exactly what these pure
// list helpers are kept out of. Any change to the tool_result part shape must
// touch both — the shared assertion lives in chatSseUtils.test.ts.
export const toolResultCallId = (m: ChatMessage): string => {
  if (m.channel !== "tool_result") return "";
  const p = m.parts?.[0] as { type?: string; call_id?: string } | undefined;
  return p?.type === "tool_result" ? (p.call_id ?? "") : "";
};

// A replay or a late result belongs to an earlier call, even if a new preamble is streaming.
export const hasToolCall = (messages: ChatMessage[], sessionId: string, exchangeId: string, callId: string) =>
  messages.some(
    (message) =>
      message.session_id === sessionId &&
      message.exchange_id === exchangeId &&
      message.channel === "tool_call" &&
      message.parts.some((part) => part.type === "tool_call" && part.call_id === callId),
  );

export const shouldClearStreamingDeltas = (m: ChatMessage) =>
  exchangeKeyOf(m) &&
  (m.channel === "tool_call" ||
    m.channel === "tool_result" ||
    isCompletedAssistantProgress(m) ||
    (m.role === "assistant" && m.channel === "final" && !hasStreamingDeltaFlag(m)));

export const sortMessages = (arr: ChatMessage[]) =>
  [...arr].sort((a, b) => {
    if (a.rank !== b.rank) return a.rank - b.rank;
    const ta = a.timestamp ?? "";
    const tb = b.timestamp ?? "";
    return ta.localeCompare(tb);
  });

// Replace-or-insert one message, then keep the array sorted by (rank asc, timestamp asc).
// Streaming delta frames accumulate text onto the existing message rather than replacing it.
export const upsertOne = (all: ChatMessage[], m: ChatMessage): ChatMessage[] => {
  const exchangeKey = exchangeKeyOf(m);
  const k = keyOf(m);
  const incomingCallId = toolResultCallId(m);
  const boundaryCallId =
    incomingCallId ||
    (m.channel === "tool_call" ? m.parts.find((part) => part.type === "tool_call")?.call_id : undefined);
  const knownToolCall = boundaryCallId && hasToolCall(all, m.session_id, m.exchange_id, boundaryCallId);
  // Replaying an already committed progress update must not erase the next round's prose.
  const committedProgress =
    isAssistantProgressThought(m) && all.some((x) => keyOf(x) === k && isCompletedAssistantProgress(x));
  if (committedProgress && !isCompletedAssistantProgress(m)) return all;
  const base =
    shouldClearStreamingDeltas(m) && !committedProgress && !knownToolCall
      ? all.filter((x) => !(exchangeKeyOf(x) === exchangeKey && hasStreamingDeltaFlag(x)))
      : all;
  const stableConversationKey = stableConversationKeyOf(m);
  const steeredId = m.metadata?.extras?.steered_message_id;
  const idx = base.findIndex((x) => {
    if (typeof steeredId === "string" && x.metadata?.extras?.steered_message_id === steeredId) return true;
    if (keyOf(x) === k) return true;
    if (
      isOptimisticUserMessage(x) &&
      m.role === "user" &&
      m.channel === "final" &&
      !m.metadata?.extras?.steered_message_id
    ) {
      return stableConversationKeyOf(x) === stableConversationKey;
    }
    // Match optimistic cancellations by call_id because their temporary rank
    // can differ from the authoritative tool result's rank.
    if (isOptimisticCancelledToolResult(x) && !isOptimisticCancelledToolResult(m) && incomingCallId) {
      return exchangeKeyOf(x) === exchangeKey && toolResultCallId(x) === incomingCallId;
    }
    return false;
  });
  if (idx >= 0) {
    const updated = [...base];
    if (hasStreamingDeltaFlag(m)) {
      const existing = updated[idx];
      const deltaText = (m.parts?.[0] as { type: string; text?: string } | undefined)?.text ?? "";
      const existingText = (existing.parts?.[0] as { type: string; text?: string } | undefined)?.text ?? "";
      updated[idx] = {
        ...m,
        parts: [{ type: "text" as const, text: existingText + deltaText }],
      };
    } else {
      updated[idx] = m;
    }
    return sortMessages(updated);
  }
  return sortMessages([...base, m]);
};
