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

// ThoughtTrace: one chronological sequence. Reasoning still renders differently
// from a tool step (#2172), but the two now alternate in arrival order rather
// than being stacked into a reasoning lane above a tool lane.

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "../../../../../slices/runtime/runtimeOpenApi";
import { ThoughtTrace } from "./ThoughtTrace";
import { TraceDrawerProvider } from "./traceDrawerContext";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => (key === "rework.chatTrace.toolLabels.mcp.tabular.readQuery" ? "Reading data" : key),
  }),
}));

vi.mock("@shared/atoms/Icon/Icon", () => ({
  default: ({ type }: { type: string }) => <span data-icon={type} />,
}));

function msg(overrides: Partial<ChatMessage>): ChatMessage {
  return {
    session_id: "s1",
    exchange_id: "e1",
    rank: 0,
    timestamp: "2026-01-01T00:00:00.000Z",
    role: "assistant",
    channel: "final",
    parts: [],
    ...overrides,
  };
}

/** The screenshot case: one model-native reasoning block, then two identical tool calls. */
const REASONING: ChatMessage = msg({
  channel: "thought",
  parts: [{ type: "text", text: "I should list the tabular documents first" }],
  metadata: {
    extras: {
      thought_id: "t1",
      phase: "planning",
      title: "Model reasoning",
      source: "model_native",
      duration_ms: 16400,
    },
  },
});

const TRACE: ChatMessage[] = [
  REASONING,
  msg({ channel: "tool_call", parts: [{ type: "tool_call", call_id: "c1", name: "read_query", args: {} }] }),
  msg({
    channel: "tool_result",
    role: "tool",
    parts: [
      {
        type: "tool_result",
        call_id: "c1",
        ok: true,
        content: JSON.stringify({ sql_query: "SELECT 1", rows: [{ a: 1 }, { a: 2 }] }),
        latency_ms: 258,
      },
    ],
  }),
  msg({ channel: "tool_call", parts: [{ type: "tool_call", call_id: "c2", name: "read_query", args: {} }] }),
  msg({
    channel: "tool_result",
    role: "tool",
    parts: [{ type: "tool_result", call_id: "c2", ok: true, content: "opaque", latency_ms: 310 }],
  }),
];

function render(messages: ChatMessage[], done: boolean, pendingToolCallIds?: readonly string[] | null): string {
  return renderToStaticMarkup(
    <ThoughtTrace messages={messages} done={done} pendingToolCallIds={pendingToolCallIds} alwaysExpanded={!done} />,
  );
}

describe("ThoughtTrace", () => {
  it("distinguishes paginated reads using the passages already returned in the turn", () => {
    const more = (start: number, end: number, total = 10) =>
      `\n\n[More text remains \u2014 chars ${start}\u2013${end} of ${total} read. You have NOT seen the ` +
      `whole document yet; do not present this page as the complete document. You may call this tool again with offset=${end} to continue reading.]`;
    const read = (
      callId: string,
      rank: number,
      content: string,
      { offset = 0, documentUid = "doc-1", resultRank = rank + 1, ok = true } = {},
    ) => [
      msg({
        rank,
        channel: "tool_call",
        parts: [
          { type: "tool_call", call_id: callId, name: "read_document", args: { document_uid: documentUid, offset } },
        ],
      }),
      msg({
        rank: resultRank,
        channel: "tool_result",
        role: "tool",
        parts: [{ type: "tool_result", call_id: callId, ok, content }],
      }),
    ];
    const beginning = "ABC" + more(0, 3);
    const middle = JSON.stringify({
      tool_ref: "read_document",
      is_error: false,
      blocks: [{ kind: "text", text: "DEF" + more(3, 6) }],
    });
    const whole = "ABCD\n\n[End of document (4 chars total).]";
    const [firstCall, firstResult] = read("parallel-first", 21, beginning, { documentUid: "doc-4", resultRank: 24 });
    const [secondCall, secondResult] = read("parallel-second", 22, beginning, { documentUid: "doc-4", resultRank: 23 });
    const messages = [
      ...read("first", 1, beginning),
      ...read("middle", 3, middle, { offset: 3 }),
      ...read("another-file", 5, middle, { offset: 3, documentUid: "doc-2" }),
      ...read("repeated", 7, "DEF" + more(3, 6, 11), { offset: 3 }),
      ...read("changed-text", 9, "XYZ" + more(3, 6), { offset: 3 }),
      ...read("last", 11, "A\u{1F44D}\n\n[End of document (10 chars total).]", { offset: 8 }),
      ...read("whole", 13, whole, { documentUid: "doc-3" }),
      ...read("whole-again", 15, whole, { documentUid: "doc-3" }),
      ...read("failed", 17, beginning, { ok: false }),
      firstCall,
      secondCall,
      secondResult,
      firstResult,
      ...read("after-parallel", 25, beginning, { documentUid: "doc-4" }),
      ...read("before-retry", 27, beginning, { documentUid: "doc-5", ok: false }),
      ...read("retry", 29, beginning, { documentUid: "doc-5" }),
    ];
    const attachmentNames = new Map([
      ["doc-1", "Service charter.pdf"],
      ["doc-3", "Short memo.pdf"],
    ]);
    const renderReads = (messages: ChatMessage[], partialHistory = false) =>
      renderToStaticMarkup(
        <TraceDrawerProvider value={{ openTrace: () => {}, attachmentNames }}>
          <ThoughtTrace messages={messages} partialHistory={partialHistory} alwaysExpanded />
        </TraceDrawerProvider>,
      );
    const readSteps = (html: string) =>
      [...html.matchAll(/role="button"[^>]*aria-label="([^"]+)"/g)].map(
        ([, label]) => label.match(/documentReadStep\.(\w+)/)?.[1],
      );
    const html = renderReads(messages);
    expect(readSteps(html)).toEqual([
      "start",
      "otherPassage",
      "passage",
      "readAgain",
      "otherPassage",
      "otherPassage",
      undefined,
      undefined,
      undefined,
      "start",
      "passage",
      "readAgain",
      undefined,
      "start",
    ]);
    expect(readSteps(renderReads([firstCall, secondCall, secondResult]))).toEqual([undefined, "passage"]);
    expect(readSteps(renderReads(messages.slice(0, 8), true))).toEqual(["passage", "passage", "passage", "readAgain"]);
    expect(html).toMatch(
      /read_document<\/span><span[^>]*>rework\.chatTrace\.documentReadStep\.start<\/span><\/span><span[^>]*>Service charter\.pdf<\/span>/,
    );
    expect(html).toMatch(/read_document<\/span><span[^>]*>Short memo\.pdf<\/span>/);
    expect(html).not.toMatch(/More text remains|offset=|doc-1|<line /);
  });

  it("reveals the targeted saved reply in a previously collapsed trace", () => {
    const replies = {
      c2: {
        question: "Which date?",
        answer: "Next Friday",
        comment: null,
        skipped: false,
        choiceId: null,
        choices: [],
        historyRank: 7,
      },
    };
    const trace = <ThoughtTrace messages={TRACE} done hitlAnswerSummariesByCallId={replies} />;
    expect(renderToStaticMarkup(trace)).not.toContain("Next Friday");
    const html = renderToStaticMarkup(
      <ThoughtTrace
        messages={TRACE}
        done
        hitlAnswerSummariesByCallId={replies}
        searchMatchCall={{ callId: "c2", key: "nav" }}
      />,
    );
    expect(html).toContain('aria-expanded="true"');
    expect(html).toMatch(/data-chat-search-match=""[^>]*>.*Next Friday/);
  });

  it("renders nothing when the turn has no trace", () => {
    expect(render([], true)).toBe("");
  });

  it("renders reasoning as its own row, not as a tool step row", () => {
    const html = render(TRACE, false);
    // Only the two tool steps are step rows; the reasoning row is a <button>.
    expect(html.match(/role="button"/g)).toHaveLength(2);
    // Its marker is the neurology glyph, and it carries no phase label: the row
    // shows the reasoning itself, not a name for the kind of reasoning it is.
    expect(html).toContain('data-icon="neurology"');
    expect(html).not.toContain("rework.chatTrace.phase.");
  });

  it("uses an icon-free reasoning row in chat, including before the first reasoning text", () => {
    const empty = msg({
      channel: "thought",
      parts: [{ type: "text", text: "" }],
      metadata: { extras: { thought_id: "empty", source: "model_native", streaming_delta: true } },
    });
    const html = renderToStaticMarkup(<ThoughtTrace messages={[empty, ...TRACE]} alwaysExpanded groupToolAttempts />);
    expect(html).not.toContain('data-icon="neurology"');
    expect(html).toContain('aria-label="rework.chatTrace.thinking"');
    expect(html).toContain(">rework.chatTrace.thinking</span>");
    expect(html).toContain("I should list the tabular documents first");
    expect(html).toContain("16.4s");
  });

  it("names each reasoning row by its own text, so successive rounds are distinguishable", () => {
    const html = render(TRACE, false);
    expect(html).toContain('aria-label="I should list the tabular documents first"');
    // The generic label survives only for a block that has streamed nothing yet.
    const empty = msg({
      channel: "thought",
      parts: [{ type: "text", text: "" }],
      metadata: { extras: { thought_id: "t0", phase: "planning", source: "model_native" } },
    });
    expect(render([empty], false)).toContain('aria-label="rework.chatTrace.openReasoning"');
  });

  it("shows a compact label for a reasoning round with nothing new", () => {
    const again = msg({ ...REASONING, rank: 3, metadata: { extras: { thought_id: "t2", source: "model_native" } } });
    const html = render([REASONING, again], false);
    expect(html.match(/I should list the tabular documents first/g)).toHaveLength(2); // row 1: preview + aria-label
    expect(html).toContain('aria-label="rework.chatTrace.restatedReasoning"');
  });

  // The thread is an aria-live region, so the name is read out — and re-read on
  // every delta while the block streams. Bounded to roughly the three lines the
  // row actually shows; the rest is one click away in the drawer.
  it("bounds a long reasoning row's accessible name", () => {
    const long = msg({
      channel: "thought",
      parts: [{ type: "text", text: "sentence ".repeat(400) }],
      metadata: { extras: { thought_id: "t9", phase: "planning", source: "model_native" } },
    });
    // The root element carries an aria-label of its own; the row's is the long one.
    const labels = [...render([long], false).matchAll(/aria-label="([^"]*)"/g)].map((m) => m[1]);
    const label = labels.reduce((a, b) => (b.length > a.length ? b : a), "");
    expect(label.length).toBeLessThan(280);
    expect(label.endsWith("...")).toBe(true);
  });

  it("keeps reasoning and tool steps in the order they happened", () => {
    const second = msg({
      channel: "thought",
      rank: 5,
      parts: [{ type: "text", text: "the first query came back empty" }],
      metadata: { extras: { thought_id: "t2", phase: "reflection", source: "model_native" } },
    });
    // Reasoning, tool, reasoning, tool — as streamed. The old two-lane split
    // hoisted both thoughts above both tools, an order that never occurred.
    const html = render([...TRACE.slice(0, 3), second, ...TRACE.slice(3)], false);

    // Matched on the rendered text node (leading `>`), not the aria-label that
    // now repeats the same words.
    const order = [...html.matchAll(/>I should list|>the first query|>1<|>2</g)].map((m) => m[0]);
    expect(order).toEqual([">I should list", ">1<", ">the first query", ">2<"]);
  });

  it("numbers the two identical tool calls so they can be told apart", () => {
    const html = render(TRACE, false);
    expect(html).toContain(">1<");
    expect(html).toContain(">2<");
    // …and the recognized result shape adds a curated volume discriminator.
    expect(html).toContain("rework.chatTrace.rows");
  });

  it("shows real execution latency per step", () => {
    const html = render(TRACE, false);
    expect(html).toContain("258ms");
    expect(html).toContain("310ms");
  });

  it.each([
    { origin: "user", child: false },
    { origin: "user", child: true },
    { origin: "agent", child: false },
    { origin: "agent", child: true },
  ])("numbers the $origin skill load before the tool steps (child: $child)", ({ origin, child }) => {
    const load = msg({
      role: "system",
      channel: "system_note",
      metadata: { extras: { skill_load: { name: "meeting-minutes", origin, load_id: "load", child } } },
    });
    const html = render([load, load, ...TRACE], false);
    expect([...html.matchAll(/>([123])</g)].map((match) => match[1])).toEqual(["1", "2", "3"]);
    expect(html.indexOf(">1<")).toBeLessThan(html.indexOf(">chatbot.skills.loaded<"));
    expect(html.indexOf(">chatbot.skills.loaded<")).toBeLessThan(html.indexOf(">2<"));
    expect(html).toContain(`chatbot.skills.origin${origin === "user" ? "User" : child ? "Child" : "Agent"}`);
  });

  it("shows a duration summary on a finished turn that has not been opened", () => {
    const html = render(TRACE, true);
    expect(html).not.toContain("rework.chatTrace.phase.planning");
    expect(html).not.toContain("258ms");
    expect(html).toContain("rework.chatTrace.summaryReasoning");
  });

  it("exposes a partial skill read in both its visible and accessible labels", () => {
    const load = msg({
      role: "system",
      channel: "system_note",
      metadata: {
        extras: { skill_load: { name: "graph", origin: "agent", load_id: "partial", partial: true } },
      },
    });
    const html = render([load], false);
    expect(html).toContain(">chatbot.skills.partiallyLoaded<");
    expect(html).toContain('aria-label="1. chatbot.skills.partiallyLoaded:');
    expect(html).not.toContain("chatbot.skills.loaded");
  });

  // A HITL-gated tool call streams as a `tool_call` with no result, exactly
  // like a genuinely in-flight one, well before the human answers the
  // "Confirm tool execution" prompt (the backend commits the model's
  // tool_calls in a step earlier than the HITL gate's own interrupt()) — the
  // row and header must not read "running" while the prompt is still
  // unanswered.
  const PENDING_TOOL_CALL: ChatMessage = msg({
    channel: "tool_call",
    parts: [{ type: "tool_call", call_id: "c3", name: "summarize_document", args: {} }],
  });

  it("renders a HITL-gated call as awaiting confirmation, not as a running step", () => {
    const html = render([PENDING_TOOL_CALL], false, ["c3"]);
    expect(html).toContain("rework.chatTrace.toolStatus.awaitingConfirmation");
    expect(html).toContain('aria-label="awaiting_confirmation"');
    expect(html).not.toContain("rework.chatTrace.running");
    expect(html).not.toContain('aria-label="pending"');
  });

  it("still renders a call as plain running when a DIFFERENT call is the one awaiting confirmation", () => {
    const html = render([PENDING_TOOL_CALL], false, ["some-other-call-id"]);
    expect(html).toContain("rework.chatTrace.running");
    expect(html).toContain('aria-label="pending"');
    expect(html).not.toContain("rework.chatTrace.awaitingConfirmation");
  });

  it("renders a call as plain running when no call is pending confirmation at all", () => {
    const html = render([PENDING_TOOL_CALL], false, null);
    expect(html).toContain("rework.chatTrace.running");
    expect(html).not.toContain("rework.chatTrace.awaitingConfirmation");
  });

  // #2177: a single HITL prompt can gate several document summaries at once
  // (e.g. "summarize this whole folder") — every one of them must read as
  // awaiting confirmation simultaneously, not just the first.
  it("renders EVERY call in a batched HITL prompt as awaiting confirmation, not just one", () => {
    const batch: ChatMessage[] = [
      msg({
        channel: "tool_call",
        parts: [{ type: "tool_call", call_id: "b1", name: "summarize_document", args: {} }],
      }),
      msg({
        channel: "tool_call",
        parts: [{ type: "tool_call", call_id: "b2", name: "summarize_document", args: {} }],
      }),
    ];
    const html = render(batch, false, ["b1", "b2"]);
    expect(html.match(/aria-label="awaiting_confirmation"/g)).toHaveLength(2);
    expect(html).not.toContain('aria-label="pending"');
  });
});
