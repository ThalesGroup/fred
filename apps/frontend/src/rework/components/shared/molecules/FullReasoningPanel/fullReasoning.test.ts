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
    parts: [{ type: "tool_result", call_id: id, content: "{}" }],
  });
const answer = (exchange: string, text: string) => msg(exchange, { parts: [{ type: "text", text }] });

describe("fullReasoning", () => {
  it("returns no turn for a conversation without reasoning", () => {
    expect(fullReasoning([question("e1", "Hi"), answer("e1", "Hello")])).toEqual([]);
  });

  it("groups every turn's reasoning under its question, in order", () => {
    const turns = fullReasoning([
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
    const turns = fullReasoning([
      question("e1", "Go"),
      thought("e1", restated),
      thought("e1", `${restated} Now reading the first one.`),
    ]);

    expect(turns[0].steps).toMatchObject([
      { kind: "reasoning", text: restated },
      { kind: "reasoning", text: `${restated} Now reading the first one.` },
    ]);
  });

  it("collapses the tools run between two blocks into one marker, and only between blocks", () => {
    const turns = fullReasoning([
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

    expect(turns[0].steps.map((step) => step.kind)).toEqual(["reasoning", "tools", "reasoning"]);
    expect(turns[0].steps[1]).toMatchObject({ kind: "tools", labels: ["Listing document tree", "Summarize Document"] });
  });

  it.each(["completed", "pending", "not_approved"] as const)(
    "names a read document from an earlier turn only after execution: %s",
    (state) => {
      const tree = msg("e1", {
        channel: "tool_result",
        role: "tool",
        parts: [
          { type: "tool_result", call_id: "tree", content: JSON.stringify({ uid: "doc-uid", name: "Report.pdf" }) },
        ],
      });
      const read = msg("e2", {
        channel: "tool_call",
        parts: [{ type: "tool_call", call_id: "read", name: "read_document", args: { document_uid: "doc-uid" } }],
      });
      const readResult = result("e2", "read");
      if (state === "not_approved") {
        readResult.parts = [{ type: "tool_result", call_id: "read", content: "", failure: { code: "not_approved" } }];
      }
      const translate = (key: string, values?: Record<string, unknown>) => `${key}:${String(values?.name ?? "")}`;
      const turns = fullReasoning(
        [
          call("e1", "tree", "list_document_tree"),
          tree,
          question("e2", "Go"),
          thought("e2", "First."),
          read,
          ...(state === "pending" ? [] : [readResult]),
          thought("e2", "Second."),
        ],
        false,
        translate,
      );
      expect(turns[0].steps[1]).toMatchObject({
        labels: [
          state === "completed"
            ? "rework.chatTrace.readDocument.documentLabel:Report.pdf"
            : "rework.chatTrace.toolLabels.capabilities.documents.read_document:",
        ],
      });
    },
  );

  it("carries a block's duration, and keeps a streaming block that has no text yet", () => {
    const turns = fullReasoning([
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
    const [turn] = fullReasoning(conversation(), true);
    expect(turn.steps).toMatchObject([
      { kind: "reasoning", text: restated, restated: false },
      { kind: "reasoning", text: "- **Read** the first file", restated: false },
      { kind: "reasoning", text: "", restated: true },
    ]);
  });

  it("marks a restated block in the copied markdown", () => {
    const markdown = fullReasoningMarkdown(fullReasoning(conversation(), true), "Restated");
    expect(markdown).toBe(["## Go", restated, "- **Read** the first file", "_Restated_"].join("\n\n"));
  });

  it("leaves every block whole while the toggle is off", () => {
    const [turn] = fullReasoning(conversation());
    expect(
      turn.steps.every((step) => step.kind === "reasoning" && !step.restated && step.text.startsWith(restated)),
    ).toBe(true);
  });
});

describe("fullReasoningMarkdown", () => {
  it("renders each turn as a heading followed by its blocks and tool markers", () => {
    const turns = fullReasoning([
      question("e1", "List\nthe files"),
      thought("e1", "First block."),
      call("e1", "c1", "list_document_tree"),
      thought("e1", "Second block."),
      question("e2", "Next"),
      thought("e2", "Third block."),
    ]);

    expect(fullReasoningMarkdown(turns, "Restated")).toBe(
      [
        "## List the files",
        "First block.",
        "_→ Listing document tree_",
        "Second block.",
        "## Next",
        "Third block.",
      ].join("\n\n"),
    );
  });
});
