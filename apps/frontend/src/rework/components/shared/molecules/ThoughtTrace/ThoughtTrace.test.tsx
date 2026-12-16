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
import type { ChatMessage, ToolFailure } from "../../../../../slices/runtime/runtimeOpenApi";
import { groupTraceEntries } from "@rework/utils/traceUtils";
import { documentReadTraceSteps } from "@rework/utils/toolDetailProjection";
import { toThreadMessages } from "../../../pages/ManagedChatPage/toThreadMessages";
import { TraceDrawerProvider } from "./traceDrawerContext";
import { ThoughtTrace } from "./ThoughtTrace";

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
  msg({
    channel: "tool_call",
    parts: [{ type: "tool_call", call_id: "c1", name: "query_tabular_documents", args: {} }],
  }),
  msg({
    channel: "tool_result",
    role: "tool",
    parts: [
      {
        type: "tool_result",
        call_id: "c1",
        content: JSON.stringify({ sql_query: "SELECT 1", rows: [{ a: 1 }, { a: 2 }] }),
        latency_ms: 258,
      },
    ],
  }),
  msg({
    channel: "tool_call",
    parts: [{ type: "tool_call", call_id: "c2", name: "query_tabular_documents", args: {} }],
  }),
  msg({
    channel: "tool_result",
    role: "tool",
    parts: [{ type: "tool_result", call_id: "c2", content: "opaque", latency_ms: 310 }],
  }),
];

function render(messages: ChatMessage[], done: boolean, pendingToolCallIds?: readonly string[] | null): string {
  return renderToStaticMarkup(<ThoughtTrace messages={messages} done={done} pendingToolCallIds={pendingToolCallIds} />);
}

describe("ThoughtTrace", () => {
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
    // Its marker is the lightbulb glyph, and it carries no phase label: the row
    // shows the reasoning itself, not a name for the kind of reasoning it is.
    expect(html).toContain('data-icon="lightbulb"');
    expect(html).not.toContain("rework.chatTrace.phase.");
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
    expect(label.endsWith("…")).toBe(true);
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
      metadata: {
        extras: {
          skill_load: {
            skill_id: "meeting-minutes",
            space_id: "local",
            space_name: "",
            name: "meeting-minutes",
            origin,
            load_id: "load",
            child,
          },
        },
      },
    });
    const html = render([load, load, ...TRACE], false);
    expect([...html.matchAll(/>([123])</g)].map((match) => match[1])).toEqual(["1", "2", "3"]);
    expect(html.indexOf(">1<")).toBeLessThan(html.indexOf(">chatbot.skills.loaded<"));
    expect(html.indexOf(">chatbot.skills.loaded<")).toBeLessThan(html.indexOf(">2<"));
    expect(html).toContain(`chatbot.skills.origin${origin === "user" ? "User" : child ? "Child" : "Agent"}`);
  });

  describe("a declined call", () => {
    const call = msg({
      channel: "tool_call",
      parts: [{ type: "tool_call", call_id: "c3", name: "summarize_document", args: {} }],
    });
    const result = (failure: ToolFailure, extras?: Record<string, unknown>) =>
      msg({
        channel: "tool_result",
        role: "tool",
        parts: [{ type: "tool_result", call_id: "c3", failure, content: "Tool execution was not approved." }],
        ...(extras ? { metadata: { extras } } : {}),
      });
    // The runtime's refusal carries only the code; the browser's optimistic one also the flag.
    const runtimeRefusal = result({ code: "not_approved" });
    const browserCancel = result({ code: "not_approved" }, { cancelled_by_user: true });

    it("is not counted as a failure, so a finished trace stays collapsed", () => {
      expect(render([call, runtimeRefusal], true)).not.toContain("summarize_document");
      // A genuine failure keeps its call visible in the collapsed trace.
      expect(render([call, result({ code: "unexpected" })], true)).toContain("summarize_document");
    });

    it("shows the runtime refusal exactly like a browser cancellation", () => {
      const html = render([call, runtimeRefusal], false);
      expect(html).toContain("rework.chatTrace.cancelledByUser");
      expect(html).not.toContain("rework.chatTrace.failure.not_approved");
      expect(html).toBe(render([call, browserCancel], false));
    });

    it("keeps unavailable approval visible after the turn finishes", () => {
      const message = "This action needs approval that the delegated agent cannot get.";
      const html = render([call, result({ code: "not_approved", reason: "approval_unavailable", message })], true);
      expect(html).toContain("summarize_document");
      expect(html).toContain(message);
      expect(html).not.toContain("rework.chatTrace.cancelledByUser");
    });
  });

  describe("an execution error", () => {
    const error = (text: string, marked: boolean) =>
      msg({
        channel: "error",
        parts: [{ type: "text", text }],
        ...(marked ? { metadata: { extras: { platform_written: true } } } : {}),
      });

    it.each([
      "Le fournisseur du modèle est injoignable (modèle gpt-4o, HTTP 503). Réessayez dans un instant.",
      "The model provider could not be reached. Please try again in a moment.",
    ])("shows the platform's sentence verbatim: %s", (sentence) => {
      const html = render([error(sentence, true)], false);
      expect(html).toContain(sentence.replace(/'/g, "&#x27;"));
      expect(html).not.toContain("rework.chatTrace.failure.unexpected");
    });

    it("hides the raw provider dump of an older row", () => {
      const html = render([error("openai.APIError: 500 {'error': 'upstream secret'}", false)], false);
      expect(html).toContain("rework.chatTrace.failure.unexpected");
      expect(html).not.toContain("upstream secret");
    });
  });

  it("collapses to the summary line alone once the turn is done", () => {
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
        extras: {
          skill_load: {
            skill_id: "graph",
            space_id: "local",
            space_name: "",
            name: "graph",
            origin: "agent",
            load_id: "partial",
            partial: true,
          },
        },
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
    expect(html).toContain("rework.chatTrace.awaitingConfirmation");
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

describe("recorded document row subjects", () => {
  const filename = "Saved consultation with a long original filename.pdf";
  const user = msg({
    role: "user",
    rank: 0,
    metadata: { extras: { attachments: [{ attachment_id: "private-document-id", name: filename }] } },
  });
  const call = msg({
    rank: 1,
    channel: "tool_call",
    parts: [
      { type: "tool_call", call_id: "read", name: "read_document", args: { document_uid: "private-document-id" } },
    ],
  });
  const result = msg({
    rank: 2,
    role: "tool",
    channel: "tool_result",
    parts: [
      {
        type: "tool_result",
        call_id: "read",
        content:
          "abc\n\n[More text remains — chars 0–3 of 10 read. Call this tool again with offset=3 to continue reading.]",
      },
    ],
  });
  const renderRead = (messages: ChatMessage[], history = [user], partialHistory = false) =>
    renderToStaticMarkup(
      <TraceDrawerProvider value={{ messages: history }}>
        <ThoughtTrace messages={messages} alwaysExpanded done partialHistory={partialHistory} />
      </TraceDrawerProvider>,
    );

  it("puts the action and cue before the saved attachment name with its full title", () => {
    const html = renderRead([call, result]);
    expect(html).toContain(`title="${filename}"`);
    expect(html).toContain("rework.chatTrace.readDocument.start");
    expect(html.indexOf("rework.chatTrace.readDocument.start")).toBeLessThan(html.indexOf(`title="${filename}"`));
    expect(html).not.toContain("private-document-id");
    expect(html).not.toContain("·");
    expect(renderRead([call, result], [user], true)).toContain("rework.chatTrace.readDocument.passage");
  });

  it("retains same-turn progression across steering segments, live and saved", () => {
    const history = [
      user,
      call,
      result,
      msg({ role: "user", rank: 3, parts: [{ type: "text", text: "Read that again" }] }),
      msg({
        rank: 4,
        parts: [{ type: "text", text: "Checking again" }],
        metadata: { extras: { steered_reply_for: ["steer"] } },
      }),
      {
        ...call,
        rank: 5,
        parts: [
          {
            type: "tool_call" as const,
            call_id: "reread",
            name: "read_document",
            args: { document_uid: "private-document-id" },
          },
        ],
      },
      { ...result, rank: 6, parts: [{ ...result.parts[0], call_id: "reread" }] },
    ];
    for (const saved of [history, JSON.parse(JSON.stringify(history)) as ChatMessage[]]) {
      const entries = groupTraceEntries(saved);
      const segments = toThreadMessages(saved, false).filter((row) => row.traceMessages.length);
      expect(segments).toHaveLength(2);
      const html = renderToStaticMarkup(
        <TraceDrawerProvider value={{ entries, messages: saved, readSteps: documentReadTraceSteps(entries) }}>
          {segments.map((row) => (
            <ThoughtTrace key={row.id} messages={row.traceMessages} alwaysExpanded done />
          ))}
        </TraceDrawerProvider>,
      );
      expect(html).toContain("rework.chatTrace.readDocument.readAgain");
    }
  });

  it("keeps proposed inputs hidden, but retains a known name after an approved failure", () => {
    expect(renderRead([call])).not.toContain(filename);
    for (const code of ["not_approved", "unexpected"] as const) {
      const failed = {
        ...result,
        parts: [{ type: "tool_result" as const, call_id: "read", content: "", failure: { code } }],
      };
      const html = renderRead([call, failed]);
      expect(html.includes(filename)).toBe(code !== "not_approved");
      expect(html).not.toContain("rework.chatTrace.readDocument.start");
    }
  });

  it("does not borrow a later attachment or one from another conversation", () => {
    const later = { ...user, rank: 3 };
    const other = { ...user, session_id: "other" };
    for (const history of [[], [later], [other]]) {
      const html = renderRead([call, result], history);
      expect(html).not.toContain(filename);
      expect(html).not.toContain("private-document-id");
      expect(html).toContain("rework.chatTrace.toolLabels.capabilities.documents.read_document");
    }
  });
});
