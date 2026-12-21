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

import { describe, expect, it } from "vitest";
import type { ChatMessage } from "../../../../../slices/runtime/runtimeOpenApi";
import { fullReasoning, fullReasoningMarkdown } from "./fullReasoning";
import { toThreadMessages } from "@rework/components/pages/ManagedChatPage/toThreadMessages";
import { ASSISTANT_PROGRESS_THOUGHT_TITLE } from "@rework/utils/assistantProgress";
import { traceEntryKey, toolStatusKey } from "@rework/utils/traceUtils";

let rank = 0;
function msg(exchange: string, overrides: Partial<ChatMessage>): ChatMessage {
  return {
    session_id: "s1",
    exchange_id: exchange,
    rank: rank++,
    timestamp: "2026-01-01T00:00:00.000Z",
    role: "assistant",
    channel: "final",
    parts: [],
    ...overrides,
  };
}

const question = (exchange: string, text: string) =>
  msg(exchange, { role: "user", channel: "final", parts: [{ type: "text", text }] });
const thought = (exchange: string, text: string, extras: Record<string, unknown> = {}) =>
  msg(exchange, {
    channel: "thought",
    parts: [{ type: "text", text }],
    metadata: { extras: { thought_id: `t${rank}`, ...extras } },
  });
const call = (exchange: string, id: string, name: string) =>
  msg(exchange, { channel: "tool_call", parts: [{ type: "tool_call", call_id: id, name, args: {} }] });
const result = (exchange: string, id: string) =>
  msg(exchange, {
    channel: "tool_result",
    role: "tool",
    parts: [{ type: "tool_result", call_id: id, ok: true, content: "{}" }],
  });
const answer = (exchange: string, text: string) => msg(exchange, { parts: [{ type: "text", text }] });
const flow = (messages: ChatMessage[], hideRestatements = false, scope?: string, streaming = false) =>
  fullReasoning(toThreadMessages(messages, streaming), hideRestatements, scope);

describe("fullReasoning", () => {
  it("returns no turn for a conversation without reasoning", () => {
    expect(flow([question("e1", "Hi"), answer("e1", "Hello")])).toEqual([]);
  });

  it("groups every turn's reasoning under its question, in order", () => {
    const turns = flow([
      question("e1", "List the files"),
      thought("e1", "I will list them."),
      answer("e1", "Here they are."),
      question("e2", "Summarise one"),
      thought("e2", "Picking the first file."),
    ]);

    expect(turns.map((turn) => turn.question)).toEqual(["List the files", "Summarise one"]);
    expect(turns.map((turn) => turn.steps.map((step) => step.kind === "reasoning" && step.text))).toEqual([
      ["I will list them."],
      ["Picking the first file."],
    ]);
  });

  // The chain of thought trims a block of what earlier blocks said; this view
  // is the untouched record.
  it("keeps every block whole, restatements included", () => {
    const restated = "The user wants a summary. I will list the files.";
    const turns = flow([
      question("e1", "Go"),
      thought("e1", restated),
      thought("e1", `${restated} Now reading the first one.`),
    ]);

    expect(turns[0].steps).toMatchObject([
      { kind: "reasoning", text: restated },
      { kind: "reasoning", text: `${restated} Now reading the first one.` },
    ]);
  });

  it("retains individual tool calls in chronological order, including leading and trailing calls", () => {
    const turns = flow([
      question("e1", "Go"),
      call("e1", "c0", "list_document_tree"),
      result("e1", "c0"),
      thought("e1", "First block."),
      call("e1", "c1", "list_document_tree"),
      result("e1", "c1"),
      call("e1", "c2", "summarize_document"),
      thought("e1", "Second block."),
      call("e1", "c3", "write_document"),
    ]);
    expect(turns[0].steps.map((step) => step.kind)).toEqual(["tool", "reasoning", "tool", "tool", "reasoning", "tool"]);
    expect(turns[0].steps.filter((step) => step.kind === "tool").map((step) => traceEntryKey(step.entry))).toEqual([
      "tool:c0",
      "tool:c1",
      "tool:c2",
      "tool:c3",
    ]);
  });

  it("scopes the reasoning to its own activity, with parallel calls and late results in place", () => {
    const first = thought("e1", "Read both files together.");
    const retry = thought("e1", "Retry the first document.");
    const second = thought("e1", "Write the workbook.");
    const progress = (text: string) =>
      thought("e1", text, {
        title: ASSISTANT_PROGRESS_THOUGHT_TITLE,
        source: "model_native",
        phase: "planning",
      });
    const messages = [
      question("e1", "Go"),
      first,
      call("e1", "c1", "read_document"),
      call("e1", "c2", "read_document"),
      retry,
      call("e1", "c3", "read_document"),
      progress("I found the sales data."),
      second,
      call("e1", "c4", "create_spreadsheet"),
      result("e1", "c1"),
      result("e1", "c2"),
      result("e1", "c3"),
      result("e1", "c4"),
      answer("e1", "Done"),
    ].map((message, rank) => ({ ...message, rank }));
    const [activity] = flow(messages, false, traceEntryKey({ kind: "solo", message: retry }));
    expect(activity.question).toBe("");
    expect(activity.steps.map((step) => (step.kind === "reasoning" ? step.text : step.key))).toEqual([
      "Read both files together.",
      "tool:c1",
      "tool:c2",
      "Retry the first document.",
      "tool:c3",
    ]);
    expect(
      activity.steps.filter((step) => step.kind === "tool").map((step) => toolStatusKey(step.entry, activity.turnOpen)),
    ).toEqual(["success", "success", "success"]);
    expect(
      flow(messages, false, traceEntryKey({ kind: "solo", message: second }))[0].steps.map((step) => step.kind),
    ).toEqual(["reasoning", "tool"]);
    expect(
      flow(messages)[0]
        .steps.filter((step) => step.kind === "reasoning")
        .map((step) => step.text),
    ).toEqual(["Read both files together.", "Retry the first document.", "Write the workbook."]);
  });

  it("carries a block's duration, and keeps a streaming block that has no text yet", () => {
    const turns = flow([
      question("e1", "Go"),
      thought("e1", "Done thinking.", { duration_ms: 1200 }),
      thought("e1", "", { streaming_delta: true }),
      thought("e1", ""),
    ]);

    expect(turns[0].steps).toMatchObject([
      { kind: "reasoning", durationMs: 1200, streaming: false },
      { kind: "reasoning", text: "", streaming: true },
    ]);
  });
});

describe("fullReasoning — restatements hidden", () => {
  const restated = "The user wants a summary. I will list the files.";
  const conversation = () => [
    question("e1", "Go"),
    thought("e1", restated),
    thought("e1", `${restated}\n\n- **Read** the first file`),
    thought("e1", restated),
  ];

  it("trims each block of what the turn already said, markdown kept", () => {
    const [turn] = flow(conversation(), true);
    expect(turn.steps).toMatchObject([
      { kind: "reasoning", text: restated, restated: false },
      { kind: "reasoning", text: "- **Read** the first file", restated: false },
      { kind: "reasoning", text: "", restated: true },
    ]);
  });

  it("marks a restated block in the copied markdown", () => {
    const markdown = fullReasoningMarkdown(flow(conversation(), true), "Restated", (key) => key);
    expect(markdown).toBe(["## Go", restated, "- **Read** the first file", "_Restated_"].join("\n\n"));
  });

  it("leaves every block whole while the toggle is off", () => {
    const [turn] = flow(conversation());
    expect(
      turn.steps.every((step) => step.kind === "reasoning" && !step.restated && step.text.startsWith(restated)),
    ).toBe(true);
  });
});

describe("fullReasoningMarkdown", () => {
  it("renders each turn as a heading followed by its blocks and tool outcomes", () => {
    const turns = flow([
      question("e1", "List\nthe files"),
      thought("e1", "First block."),
      call("e1", "c1", "list_document_tree"),
      thought("e1", "Second block."),
      question("e2", "Next"),
      thought("e2", "Third block."),
    ]);

    expect(fullReasoningMarkdown(turns, "Restated", (key) => key)).toBe(
      [
        "## List the files",
        "First block.",
        "_rework.chatTrace.toolLabels.capabilities.documentAccess.list_document_tree · rework.chatTrace.toolStatus.interrupted_",
        "Second block.",
        "## Next",
        "Third block.",
      ].join("\n\n"),
    );
  });
});
