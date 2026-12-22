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

// ThreadMessage raw-part retention (#1977): the fold must carry EVERY ui_part
// (link, geo, capability kinds, unknown kinds) — pre-folding per kind was
// lossy and is the exact regression this suite pins against.

import { describe, expect, it } from "vitest";
import type { ChatMessage } from "../../../../slices/runtime/runtimeOpenApi";
import {
  groupTraceEntries,
  isCancelledByUser,
  statusForEntry,
  toolActivityRuns,
  traceSummary,
} from "../../../utils/traceUtils";
import {
  hitlResponseKey,
  pendingToolsByExchange,
  reconstructPendingHitl,
  reconstructPendingHitls,
  toThreadMessages,
} from "./toThreadMessages";

function msg(overrides: Partial<ChatMessage>): ChatMessage {
  return {
    exchange_id: "e1",
    session_id: "s1",
    rank: 0,
    timestamp: "2026-07-10T00:00:00Z",
    role: "assistant",
    channel: "final",
    parts: [],
    metadata: {},
    ...overrides,
  } as ChatMessage;
}

const LINK = { type: "link", href: "https://example.test/report.pdf", title: "Report" };
const GEO = { type: "geo", geojson: { type: "FeatureCollection", features: [] } };
const DEMO_CARD = { type: "demo_card", title: "Demo echo", body: "HELLO" };
const UNKNOWN = { type: "part_kind_from_the_future", payload: { x: 1 } };

it("keeps the previous exchange settled during send preflight", () => {
  const previous = msg({ exchange_id: "previous", parts: [{ type: "text", text: "Finished" }] });
  const current = msg({ exchange_id: "current", rank: 1, parts: [{ type: "text", text: "In progress" }] });

  const [beforeStream] = toThreadMessages([previous], true, null, [], null);
  expect(beforeStream.isStreaming).toBe(false);
  const duringStream = toThreadMessages([previous, current], true, null, [], "current");
  expect(duringStream.map((row) => row.isStreaming)).toEqual([false, true]);
});

it("shows a continuation's activity before its first frame", () => {
  const finished = msg({ exchange_id: "previous", parts: [{ type: "text", text: "Finished" }] });
  const pending = msg({
    role: "user",
    exchange_id: "",
    rank: -1,
    parts: [{ type: "text", text: "Change direction" }],
    metadata: { extras: { steered_message_id: "pending", steering_state: "pending" } },
  });
  const rows = toThreadMessages([finished, pending], true, null, [], "continuation");
  expect(rows).toMatchObject([
    { id: "previous:assistant", isStreaming: false },
    { id: "continuation:assistant", isStreaming: true, text: "", traceMessages: [] },
    { steeringState: "pending" },
  ]);
  const firstFrame = msg({ exchange_id: "continuation", rank: 1, parts: [{ type: "text", text: "Continuing" }] });
  const streamed = toThreadMessages([finished, firstFrame, pending], true, null, [], "continuation");
  expect(streamed).toMatchObject([
    { id: "previous:assistant", isStreaming: false },
    { id: rows[1].id, isStreaming: true, text: "Continuing" },
    { id: rows[2].id, steeringState: "pending" },
  ]);
  expect(toThreadMessages([finished, pending], false, null, [], "continuation").map(({ id }) => id)).toEqual([
    rows[0].id,
    rows[2].id,
  ]);
});

it("uses the server exchange ID for a freshly streamed fork candidate", () => {
  const rows = toThreadMessages(
    [
      msg({ role: "user", exchange_id: "optimistic", rank: 0 }),
      msg({ exchange_id: "optimistic", rank: 1, metadata: { extras: { fork_exchange_id: "server" } } }),
    ],
    false,
  );
  expect(rows.find((row) => row.role === "assistant")).toMatchObject({
    id: "optimistic:assistant",
    forkExchangeId: "server",
  });
});

it("marks only copied replies and carries local document IDs across the copied prefix", () => {
  const rows = toThreadMessages(
    [
      msg({
        rank: 1,
        metadata: {
          sources: [{ uid: "old-file", title: "Attachment", content: "Excerpt", score: 1, file_path: "fast_ingest" }],
        },
      }),
      msg({ exchange_id: "checkpoint", rank: 3 }),
      msg({
        exchange_id: "new",
        rank: 5,
        metadata: {
          sources: [
            { uid: "new-file", title: "New attachment", content: "Excerpt", score: 1, file_path: "fast_ingest" },
          ],
        },
      }),
    ],
    false,
    3,
  );

  expect(rows[1]).toMatchObject({ forkExchangeId: "checkpoint", inheritedLocalDocuments: new Set(["old-file"]) });
  expect(rows[2].inheritedLocalDocuments).toBeUndefined();
});

it("keeps a provisional user message at the bottom while tool trace advances", () => {
  const pending = msg({
    role: "user",
    exchange_id: "",
    rank: -1,
    parts: [{ type: "text", text: "Change direction" }],
    metadata: { extras: { steered_message_id: "m1", steering_state: "pending" } },
  });
  const rows = toThreadMessages(
    [
      pending,
      msg({ role: "user", rank: 0, parts: [{ type: "text", text: "Start" }] }),
      msg({
        role: "assistant",
        channel: "tool_call",
        rank: 1,
        parts: [{ type: "tool_call", call_id: "c1", name: "search", args: {} }],
      }),
      msg({
        role: "tool",
        channel: "tool_result",
        rank: 2,
        parts: [{ type: "tool_result", call_id: "c1", ok: true, content: "done" }],
      }),
    ],
    true,
  );
  expect(rows[rows.length - 1]).toMatchObject({ role: "user", text: "Change direction", steeringState: "pending" });
  expect(rows[1].traceMessages).toHaveLength(2);
});

it("keeps a pending message separate from a legacy exchange with an empty ID", () => {
  const rows = toThreadMessages(
    [
      msg({ exchange_id: "", role: "user", rank: 0, parts: [{ type: "text", text: "Earlier" }] }),
      msg({ exchange_id: "", rank: 1, parts: [{ type: "text", text: "Earlier reply" }] }),
      msg({
        exchange_id: "pending:m1",
        role: "user",
        rank: -1,
        parts: [{ type: "text", text: "Update" }],
        metadata: { extras: { steered_message_id: "m1", steering_state: "pending" } },
      }),
    ],
    false,
  );
  expect(rows.map((row) => row.text)).toEqual(["Earlier", "Earlier reply", "Update"]);
  expect(rows[2]).toMatchObject({ role: "user", steeringState: "pending" });
});

it("keeps completion local to display segments when legacy history lacks exchange IDs", () => {
  const rows = toThreadMessages(
    [
      msg({ exchange_id: "", role: "user", rank: 0, parts: [{ type: "text", text: "First request" }] }),
      msg({ exchange_id: "", rank: 1, parts: [{ type: "text", text: "First answer" }] }),
      msg({ exchange_id: "", role: "user", rank: 2, parts: [{ type: "text", text: "Interrupted request" }] }),
      msg({
        exchange_id: "",
        channel: "tool_call",
        rank: 3,
        parts: [{ type: "tool_call", call_id: "interrupted", name: "search", args: {} }],
      }),
      msg({ exchange_id: "", role: "user", rank: 4, parts: [{ type: "text", text: "Last request" }] }),
      msg({ exchange_id: "", rank: 5, parts: [{ type: "text", text: "Last answer" }] }),
    ],
    false,
  );
  expect(rows.filter((row) => row.role === "assistant").map((row) => row.completedReplyRank)).toEqual([1, null, 5]);
});

it("shows a steered user message in the current exchange", () => {
  const rows = toThreadMessages(
    [
      msg({ role: "user", rank: 0, parts: [{ type: "text", text: "Find notes" }] }),
      msg({
        role: "system",
        channel: "system_note",
        rank: 1,
        metadata: { extras: { skill_load: { name: "review", origin: "user", load_id: "load" } } },
      }),
      msg({
        role: "assistant",
        channel: "tool_call",
        rank: 2,
        parts: [{ type: "tool_call", call_id: "call-1", name: "search", args: {} }],
      }),
      msg({
        role: "tool",
        channel: "tool_result",
        rank: 3,
        parts: [{ type: "tool_result", call_id: "call-1", ok: true, content: "Found notes" }],
      }),
      msg({
        role: "user",
        rank: 4,
        parts: [{ type: "text", text: "Focus on October" }],
      }),
      msg({ role: "assistant", rank: 5, parts: [{ type: "text", text: "October notes" }] }),
    ],
    false,
  );

  expect(rows.map((row) => row.role)).toEqual(["user", "assistant", "user", "assistant"]);
  expect(rows[0].skillName).toBe("review");
  expect(
    rows[1].traceMessages.filter((message) => ["tool_call", "tool_result"].includes(message.channel)),
  ).toHaveLength(2);
  expect(rows[2].text).toBe("Focus on October");
  expect(rows[2].skillName).toBeNull();
  expect(rows[2].id).toBe("e1:steer:4:user");
  expect(rows[3].text).toBe("October notes");
  expect(rows.filter((row) => row.role === "assistant").map((row) => row.completedReplyRank)).toEqual([5, 5]);
});

it.each(["error", "length", "content_filter", "tool_calls"] as const)(
  "keeps exchange activity available after a persisted %s reply",
  (finish_reason) => {
    const rows = toThreadMessages(
      [
        msg({ role: "user", rank: 0, parts: [{ type: "text", text: "Find notes" }] }),
        msg({
          channel: "tool_call",
          rank: 1,
          parts: [{ type: "tool_call", call_id: "find", name: "search", args: {} }],
        }),
        msg({
          role: "assistant",
          rank: 2,
          parts: [{ type: "text", text: "Incomplete reply" }],
          metadata: { finish_reason },
        }),
      ],
      false,
    );
    expect(rows.find((row) => row.role === "assistant")?.completedReplyRank).toBeNull();
  },
);

it("keeps an in-progress assistant reply separate from later tool work and final answer", () => {
  const rows = toThreadMessages(
    [
      msg({ role: "user", rank: 0, parts: [{ type: "text", text: "Find notes" }] }),
      msg({ role: "user", rank: 1, parts: [{ type: "text", text: "Where are you?" }] }),
      msg({
        role: "assistant",
        rank: 2,
        parts: [{ type: "text", text: "I am checking the sources." }],
        metadata: { extras: { steered_reply_for: ["m1"] } },
      }),
      msg({
        role: "assistant",
        channel: "tool_call",
        rank: 3,
        parts: [{ type: "tool_call", call_id: "c1", name: "search", args: {} }],
      }),
      msg({ role: "assistant", rank: 4, parts: [{ type: "text", text: "Found it." }] }),
    ],
    false,
  );
  expect(rows.map((row) => [row.role, row.text])).toEqual([
    ["user", "Find notes"],
    ["user", "Where are you?"],
    ["assistant", "I am checking the sources."],
    ["assistant", "Found it."],
  ]);
  expect(rows[3].traceMessages).toHaveLength(1);
});

it("preserves the context token anchor across a steered tool segment", () => {
  const rows = toThreadMessages(
    [
      msg({
        exchange_id: "previous",
        rank: 0,
        metadata: { context_tokens: 100, token_usage: { input_tokens: 100, output_tokens: 5, total_tokens: 105 } },
      }),
      msg({ role: "user", rank: 0, parts: [{ type: "text", text: "Find notes" }] }),
      msg({
        role: "assistant",
        channel: "tool_call",
        rank: 1,
        parts: [{ type: "tool_call", call_id: "call-1", name: "search", args: {} }],
      }),
      msg({ role: "user", rank: 2, parts: [{ type: "text", text: "Focus on October" }] }),
      msg({
        role: "assistant",
        rank: 3,
        parts: [{ type: "text", text: "October notes" }],
        metadata: { context_tokens: 120, token_usage: { input_tokens: 110, output_tokens: 10, total_tokens: 120 } },
      }),
    ],
    false,
  );

  expect(rows[rows.length - 1]?.marginalTokenUsage).toEqual({ input_tokens: 20, output_tokens: 10, total_tokens: 30 });
});

describe("explicit skill selection on user turns", () => {
  const user = () => msg({ role: "user", parts: [{ type: "text", text: "Notes\nAction" }] });
  const load = (origin: "user" | "agent", exchange_id = "e1", child = false) =>
    msg({
      role: "system",
      channel: "system_note",
      exchange_id,
      metadata: { extras: { skill_load: { name: "meeting-minutes", origin, load_id: "load", child } } },
    });

  it("labels a reopened user turn using its user-origin load without a catalog", () => {
    const [turn] = toThreadMessages([user(), load("user")], false);
    expect(turn.skillName).toBe("meeting-minutes");
    expect(turn.text).toBe("Notes\nAction");
  });

  it("labels the optimistic user turn before a load event arrives", () => {
    const [turn] = toThreadMessages(
      [
        {
          ...user(),
          metadata: {
            extras: {
              optimistic_user: true,
              skill_invocation: { name: "review" },
            },
          },
        },
      ],
      true,
    );
    expect(turn.skillName).toBe("review");
  });

  it("uses the actual persisted user selection over an optimistic hint", () => {
    const [turn] = toThreadMessages(
      [
        {
          ...user(),
          metadata: {
            extras: {
              optimistic_user: true,
              skill_invocation: { name: "review" },
            },
          },
        },
        load("user"),
      ],
      false,
    );
    expect(turn.skillName).toBe("meeting-minutes");
  });

  it("does not label ordinary mentions, automatic loads, child loads or a different exchange", () => {
    for (const events of [[], [load("agent")], [load("user", "e1", true)], [load("user", "other")]]) {
      const [turn] = toThreadMessages(
        [{ ...user(), parts: [{ type: "text", text: "/skill meeting-minutes" }] }, ...events],
        false,
      );
      expect(turn.skillName).toBeNull();
    }
  });

  it("labels persisted native Deep selections without fabricating a load", () => {
    const selected = {
      ...user(),
      metadata: { extras: { skill_invocation: { name: "meeting-minutes" } } },
    };
    for (const events of [[], [load("agent")], [load("agent", "e1", true)]]) {
      const [turn] = toThreadMessages([selected, ...events], false);
      expect(turn.skillName).toBe("meeting-minutes");
    }
  });

  it.each([false, true])(
    "projects all persisted/optimistic selections with command metadata (optimistic: %s)",
    (optimistic) => {
      const command = {
        command: "summary",
        draft_text: "Before /summary /review /mermaid after",
        draft_command_offset: 7,
      };
      const [turn] = toThreadMessages(
        [
          {
            ...user(),
            metadata: {
              command,
              extras: {
                optimistic_user: optimistic,
                skill_invocations: [{ name: "review" }, { name: "mermaid" }, { name: "review" }],
              },
            },
          },
        ],
        optimistic,
      );
      expect(turn.skillNames).toEqual(["review", "mermaid"]);
      expect(turn.command).toEqual(command);
    },
  );
  it.each([false, true])("carries the prompt list of a command turn to the thread (optimistic: %s)", (optimistic) => {
    const command = {
      command: "summary",
      prompt_id: "p-summary",
      draft_text: "/summary then /tone",
      draft_command_offset: 0,
      prompts: [
        { command: "summary", prompt_id: "p-summary", draft_offset: 0, text_offset: 0, text_length: 10 },
        { command: "tone", prompt_id: "p-tone", draft_offset: 14, text_offset: 18, text_length: 10 },
      ],
    };
    const [turn] = toThreadMessages(
      [{ ...user(), metadata: { command, extras: { optimistic_user: optimistic } } }],
      optimistic,
    );
    expect(turn.command).toEqual(command);
    expect(turn.command?.prompts).toHaveLength(2);
  });
  it.each([false, true])("carries the turn's attachments to the thread (optimistic: %s)", (optimistic) => {
    const [turn] = toThreadMessages(
      [
        {
          ...user(),
          metadata: {
            extras: {
              optimistic_user: optimistic,
              attachments: [
                { attachment_id: "a-1", name: "brief.pdf", mime: "application/pdf" },
                { attachment_id: "a-2", name: "notes.txt" },
                { name: "no-id.txt" },
              ],
            },
          },
        },
      ],
      optimistic,
    );
    expect(turn.attachments).toEqual([
      { attachment_id: "a-1", name: "brief.pdf", mime: "application/pdf" },
      { attachment_id: "a-2", name: "notes.txt" },
    ]);
  });
  it("leaves attachments undefined on a message stored without them", () => {
    const [turn] = toThreadMessages([user()], false);
    expect(turn.attachments).toBeUndefined();
  });
  it("ignores malformed invocation hints", () => {
    for (const extras of [
      { optimistic_user: true, skill_invocation: { name: 42 } },
      { optimistic_user: true, skill_invocation: "review" },
      { skill_invocation: { name: 42 } },
    ]) {
      const [turn] = toThreadMessages([{ ...user(), metadata: { extras } }], false);
      expect(turn.skillName).toBeNull();
    }
  });
});

it("renders and anchors searchable code parts in user messages and final replies", () => {
  const rows = toThreadMessages(
    [
      msg({ rank: 0, role: "user", parts: [{ type: "code", code: "export const city = 'Paris';" }] }),
      msg({ rank: 1, parts: [{ type: "code", language: "sh", code: "pwd\n~~~" }] }),
      msg({ rank: 2, role: "system", parts: [{ type: "code", code: "internal record" }] }),
    ],
    false,
  );
  expect(rows[0]).toMatchObject({ role: "user", historyRanks: [0], text: "export const city = 'Paris';" });
  expect(rows[1]).toMatchObject({ role: "assistant", historyRanks: [1], text: "\n\n~~~~sh\npwd\n~~~\n~~~~\n\n" });
});

describe("toThreadMessages — raw ui_part retention (#1977)", () => {
  it("keeps link, geo, capability, and unknown parts on the assistant row", () => {
    const messages = [
      msg({ role: "user", channel: "final", parts: [{ type: "text", text: "hi" } as never] }),
      msg({
        parts: [
          { type: "text", text: "done" } as never,
          LINK as never,
          GEO as never,
          DEMO_CARD as never,
          UNKNOWN as never,
        ],
      }),
    ];

    const [, assistant] = toThreadMessages(messages, false);

    expect(assistant.role).toBe("assistant");
    expect(assistant.text).toBe("done");
    expect(assistant.uiParts).toEqual([LINK, GEO, DEMO_CARD, UNKNOWN]);
  });

  it("excludes message-body part kinds from uiParts", () => {
    const messages = [
      msg({
        parts: [
          { type: "text", text: "answer" } as never,
          { type: "tool_call", tool_call_id: "c1" } as never,
          { type: "tool_result", tool_call_id: "c1", content: "ok" } as never,
          LINK as never,
        ],
      }),
    ];

    const [assistant] = toThreadMessages(messages, false);

    expect(assistant.uiParts).toEqual([LINK]);
  });

  it("collects parts across several final messages of one exchange", () => {
    const messages = [msg({ rank: 1, parts: [LINK as never] }), msg({ rank: 2, parts: [DEMO_CARD as never] })];

    const [assistant] = toThreadMessages(messages, false);

    expect(assistant.uiParts).toEqual([LINK, DEMO_CARD]);
  });

  it("leaves user and HITL rows with empty uiParts", () => {
    const messages = [
      msg({ role: "user", parts: [{ type: "text", text: "question" } as never] }),
      msg({
        channel: "hitl_request" as never,
        parts: [{ type: "hitl_request", question: "sure?", choices: [] } as never],
      }),
      // Answered (a hitl_response completes the exchange) — an UNanswered
      // trailing gate is a still-open confirmation, which toThreadMessages
      // deliberately omits from this per-exchange fold (reconstructPendingHitl
      // reconstructs it as the live, interactive prompt instead; see that
      // function's own describe block).
      msg({
        role: "user",
        channel: "hitl_response" as never,
        parts: [{ type: "hitl_response", choice_id: "yes", label: null } as never],
      }),
    ];

    const rows = toThreadMessages(messages, false);
    const user = rows.find((r) => r.role === "user");
    const hitl = rows.find((r) => r.role === "hitl_request");

    expect(user?.uiParts).toEqual([]);
    expect(hitl?.uiParts).toEqual([]);
  });
});

describe("hitlResponseKey", () => {
  it("maps the tool-approval gate's stable choice ids to i18n keys", () => {
    expect(hitlResponseKey("proceed")).toBe("rework.hitlPrompt.accepted");
    expect(hitlResponseKey("cancel")).toBe("rework.hitlPrompt.refused");
  });

  it("returns null for an unrecognized id, so the caller can fall back to raw text", () => {
    expect(hitlResponseKey("some_custom_choice")).toBeNull();
  });
});

// ── reconstructPendingHitl + toThreadMessages' "open gate" handling ──────────
// Reload-mid-confirmation bug: refreshing while a HITL gate was still open
// made the prompt vanish (live-only state) and left the gated tool stuck
// showing "running" with no way to answer it.

function hitlRequestMsg(eid: string, overrides: Record<string, unknown> = {}, rank = 0): ChatMessage {
  return msg({
    exchange_id: eid,
    rank,
    role: "system",
    channel: "hitl_request" as never,
    parts: [
      {
        type: "hitl_request",
        question: "Extract requirements?",
        title: "Confirm",
        stage: "tool_approval",
        choices: [
          { id: "proceed", label: "Accepter" },
          { id: "cancel", label: "Refuser" },
        ],
        free_text: false,
        interrupt_id: "int-1",
        pending_calls: [{ tool_call_id: "call-1", tool_name: "extract_from_document", args_preview: "{}" }],
        ...overrides,
      } as never,
    ],
  });
}

function hitlResponseMsg(eid: string, overrides: Record<string, unknown> = {}, rank = 0): ChatMessage {
  return msg({
    exchange_id: eid,
    rank,
    role: "user",
    channel: "hitl_response" as never,
    parts: [{ type: "hitl_response", choice_id: "proceed", label: null, ...overrides } as never],
  });
}

describe("reconstructPendingHitl", () => {
  it("returns null for no messages", () => {
    expect(reconstructPendingHitl([])).toBeNull();
  });

  it("returns null when the last exchange has no hitl_request", () => {
    const messages = [msg({ exchange_id: "e1", channel: "final", parts: [{ type: "text", text: "hi" } as never] })];
    expect(reconstructPendingHitl(messages)).toBeNull();
  });

  it("returns null when the last exchange's gate was already answered", () => {
    const messages = [hitlRequestMsg("e1"), hitlResponseMsg("e1")];
    expect(reconstructPendingHitl(messages)).toBeNull();
  });

  it("reconstructs unanswered sibling questions in request order", () => {
    const messages = [
      hitlRequestMsg("e1", { stage: "agent_question", occurrence_id: "call-a", question: "Destination?" }, 1),
      hitlRequestMsg("e1", { stage: "agent_question", occurrence_id: "call-b", question: "Budget?" }, 2),
      hitlResponseMsg("e1", { occurrence_id: "call-a" }, 3),
    ];
    expect(reconstructPendingHitls(messages).map((event) => event.payload.occurrence_id)).toEqual(["call-b"]);
    expect(reconstructPendingHitls(messages.slice(0, 2)).map((event) => event.payload.occurrence_id)).toEqual([
      "call-a",
      "call-b",
    ]);
  });

  it("reconstructs a full, resumable event for a still-open trailing gate", () => {
    const messages = [
      msg({ exchange_id: "e0", channel: "final", parts: [{ type: "text", text: "earlier turn" } as never] }),
      hitlRequestMsg("e1"),
    ];

    const event = reconstructPendingHitl(messages);

    expect(event).not.toBeNull();
    expect(event?.exchange_id).toBe("e1");
    expect(event?.payload.question).toBe("Extract requirements?");
    expect(event?.payload.choices).toEqual([
      { id: "proceed", label: "Accepter" },
      { id: "cancel", label: "Refuser" },
    ]);
    // The resume identity — without these, sendHitlResume cannot answer it.
    expect(event?.payload.interrupt_id).toBe("int-1");
    expect(event?.payload.pending_calls).toEqual([
      { tool_call_id: "call-1", tool_name: "extract_from_document", args_preview: "{}" },
    ]);
  });
});

describe("toThreadMessages pause metadata", () => {
  it("deduplicates evidence returned again after a pause", () => {
    const source = { uid: "source-1", title: "Guide", content: "Evidence", score: 1 };
    const pause = msg({
      rank: 1,
      role: "system",
      channel: "system_note",
      metadata: { extras: { pause_metadata: true }, sources: [source], ui_parts: [LINK] },
    });
    const final = msg({
      rank: 3,
      metadata: {
        sources: [{ ...source, score: 0.5 }],
        ui_parts: [{ title: "Report", href: "https://example.test/report.pdf", type: "link" }],
      },
    });

    const assistant = toThreadMessages([pause, hitlRequestMsg("e1", {}, 2), final], false).find(
      (row) => row.role === "assistant",
    );
    expect(assistant?.sources).toEqual([source]);
    expect(assistant?.uiParts).toEqual([LINK]);
  });

  it("retains pre-pause sources, UI parts, and usage after the answer resumes", () => {
    const source = { uid: "source-1", title: "Guide", content: "Evidence", score: 1 } as never;
    const toolCall = msg({
      rank: 1,
      channel: "tool_call",
      parts: [{ type: "tool_call", call_id: "call-1", name: "search", args: {} } as never],
    });
    const pauseMetadata = msg({
      rank: 2,
      role: "system",
      channel: "system_note",
      parts: [],
      metadata: {
        extras: { pause_metadata: true },
        sources: [source],
        ui_parts: [LINK],
        model: "test-model",
        token_usage: { input_tokens: 230, output_tokens: 30, total_tokens: 260 },
        context_tokens: 130,
      },
    });
    const request = hitlRequestMsg("e1", { occurrence_id: "call-1" }, 3);

    const open = toThreadMessages([toolCall, pauseMetadata, request], false).find((row) => row.role === "assistant");
    expect(open?.sources).toEqual([source]);
    expect(open?.uiParts).toEqual([LINK]);
    expect(open?.tokenUsage?.total_tokens).toBe(260);

    const final = msg({
      rank: 5,
      parts: [{ type: "text", text: "Done" } as never],
      metadata: {
        token_usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
        context_tokens: 140,
      },
    });
    const resumed = toThreadMessages(
      [toolCall, pauseMetadata, request, hitlResponseMsg("e1", { occurrence_id: "call-1" }, 4), final],
      false,
    ).find((row) => row.role === "assistant");
    expect(resumed?.text).toBe("Done");
    expect(resumed?.sources).toEqual([source]);
    expect(resumed?.uiParts).toEqual([LINK]);
    expect(resumed?.tokenUsage).toEqual({ input_tokens: 240, output_tokens: 35, total_tokens: 275 });
    expect(resumed?.contextTokens).toBe(140);
  });

  it("reads metadata from a previously persisted HITL request row", () => {
    const source = { uid: "legacy-source", title: "Guide", content: "Evidence", score: 1 } as never;
    const request = {
      ...hitlRequestMsg("e1", { occurrence_id: "legacy-question" }, 1),
      metadata: {
        sources: [source],
        ui_parts: [LINK],
        token_usage: { input_tokens: 100, output_tokens: 20, total_tokens: 120 },
        context_tokens: 100,
      },
    } as ChatMessage;
    const final = msg({
      rank: 2,
      parts: [{ type: "text", text: "Done" } as never],
      metadata: { token_usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 }, context_tokens: 110 },
    });

    const assistant = toThreadMessages([request, final], false).find((row) => row.role === "assistant");
    expect(assistant?.text).toBe("Done");
    expect(assistant?.sources).toEqual([source]);
    expect(assistant?.uiParts).toEqual([LINK]);
    expect(assistant?.tokenUsage?.total_tokens).toBe(135);
  });

  it("adds metadata from a resumed stream even when no new question row is written", () => {
    const request = hitlRequestMsg("e1", { occurrence_id: "sibling" }, 2);
    const firstPause = msg({
      rank: 1,
      role: "system",
      channel: "system_note",
      metadata: { extras: { pause_metadata: true }, token_usage: { total_tokens: 100 } },
    });
    const resumedPause = msg({
      rank: 3,
      role: "system",
      channel: "system_note",
      metadata: { extras: { pause_metadata: true }, token_usage: { total_tokens: 25 } },
    });
    const rows = toThreadMessages([firstPause, request, resumedPause], false);
    const assistant = rows.find((row) => row.role === "assistant");
    expect(rows.filter((row) => row.role === "hitl_request")).toHaveLength(0);
    expect(assistant?.traceMessages).toHaveLength(0);
    expect(assistant?.tokenUsage?.total_tokens).toBe(125);
  });
});

describe("toThreadMessages — open HITL gate rendering", () => {
  it("still renders a readonly card for a PAST answered exchange", () => {
    const messages = [hitlRequestMsg("e1"), hitlResponseMsg("e1"), hitlRequestMsg("e2"), hitlResponseMsg("e2")];
    const rows = toThreadMessages(messages, false);
    expect(rows.filter((r) => r.role === "hitl_request")).toHaveLength(2);
  });

  it("shows the tool approval choice as a user response below its confirmation card", () => {
    const rows = toThreadMessages(
      [hitlRequestMsg("e1", {}, 1), hitlResponseMsg("e1", { choice_id: "cancel" }, 2)],
      false,
    );

    expect(rows.filter((row) => row.role === "hitl_request")).toHaveLength(1);
    expect(rows.filter((row) => row.role === "hitl_response").map((row) => row.text)).toEqual(["cancel"]);
    expect(rows.some((row) => row.activityAnchor)).toBe(false);
  });

  it("recalls the gated tools and the decision on a tool approval reply", () => {
    const single = toThreadMessages(
      [hitlRequestMsg("e1", {}, 1), hitlResponseMsg("e1", { choice_id: "proceed" }, 2)],
      false,
    ).find((row) => row.role === "hitl_response")?.hitlAnswerSummary;
    expect(single?.toolNames).toHaveLength(1);
    expect(single?.answerKey).toBe("rework.hitlPrompt.accepted");

    const batch = toThreadMessages(
      [
        hitlRequestMsg(
          "e1",
          {
            pending_calls: [
              { tool_call_id: "call-1", tool_name: "send_email", args_preview: "{}" },
              { tool_call_id: "call-2", tool_name: "update_ticket", args_preview: "{}" },
            ],
          },
          1,
        ),
        hitlResponseMsg("e1", { choice_id: "cancel" }, 2),
      ],
      false,
    ).find((row) => row.role === "hitl_response")?.hitlAnswerSummary;
    expect(batch?.toolNames).toHaveLength(2);
    expect(batch?.answerKey).toBe("rework.hitlPrompt.refused");
  });

  it("omits the trailing UNANSWERED gate's readonly card (the live prompt renders it instead)", () => {
    const messages = [hitlRequestMsg("e1"), hitlResponseMsg("e1"), hitlRequestMsg("e2")];
    const rows = toThreadMessages(messages, false);
    // Only e1's (answered) card renders; e2's dangling one does not duplicate
    // the interactive prompt `reconstructPendingHitl` reconstructs for it.
    expect(rows.filter((r) => r.role === "hitl_request")).toHaveLength(1);
  });

  it("keeps the active human prompt when an in-thread message is pending", () => {
    const pending = msg({
      role: "user",
      exchange_id: "",
      rank: -1,
      parts: [{ type: "text", text: "One more thing" }],
      metadata: { extras: { steered_message_id: "m1", steering_state: "pending" } },
    });
    const history = [hitlRequestMsg("e2"), pending];
    expect(reconstructPendingHitl(history)?.exchange_id).toBe("e2");
    expect(toThreadMessages(history, false).filter((row) => row.role === "hitl_request")).toHaveLength(0);
  });

  it("pairs several requests and responses by occurrence_id and restores the first unanswered request", () => {
    const messages = [
      hitlRequestMsg("e1", { occurrence_id: "call-1", question: "First?" }, 1),
      hitlRequestMsg("e1", { occurrence_id: "call-2", question: "Second?" }, 2),
      hitlResponseMsg("e1", { occurrence_id: "call-2", choice_id: "cancel" }, 3),
      hitlResponseMsg("e1", { occurrence_id: "call-1", choice_id: "proceed" }, 4),
      hitlRequestMsg("e1", { occurrence_id: "call-3", question: "Third?" }, 5),
    ];

    const pending = reconstructPendingHitl(messages);
    const rows = toThreadMessages(messages, false);

    expect(pending?.payload.occurrence_id).toBe("call-3");
    expect(pending?.payload.question).toBe("Third?");
    expect(rows.filter((row) => row.role === "hitl_request").map((row) => row.text)).toEqual(["First?", "Second?"]);
    expect(rows.filter((row) => row.role === "hitl_response").map((row) => row.text)).toEqual(["proceed", "cancel"]);
  });

  it("keeps position-based pairing for legacy rows without occurrence_id", () => {
    const messages = [
      hitlRequestMsg("e1", { question: "First legacy?" }, 1),
      hitlResponseMsg("e1", { choice_id: "first" }, 2),
      hitlRequestMsg("e1", { question: "Second legacy?" }, 3),
      hitlResponseMsg("e1", { choice_id: "second" }, 4),
    ];

    const rows = toThreadMessages(messages, false);

    expect(rows.filter((row) => row.role === "hitl_response").map((row) => row.text)).toEqual(["first", "second"]);
    expect(reconstructPendingHitl(messages)).toBeNull();
  });

  it("resolves and renders a skipped agent question after reload", () => {
    const messages = [
      hitlRequestMsg("e1", { stage: "agent_question", occurrence_id: "call-skip" }, 1),
      hitlResponseMsg("e1", { occurrence_id: "call-skip", choice_id: null, skipped: true }, 2),
    ];
    expect(reconstructPendingHitl(messages)).toBeNull();
    const response = toThreadMessages(messages, false).find((row) => row.role === "hitl_response");
    expect(response?.hitlSkipped).toBe(true);
  });

  it("renders a selected option with its optional comment", () => {
    const messages = [
      hitlRequestMsg("e1", { stage: "agent_question", occurrence_id: "call-comment" }, 1),
      hitlResponseMsg("e1", { occurrence_id: "call-comment", choice_id: "yes", text: "Please" }, 2),
    ];
    expect(toThreadMessages(messages, false).find((row) => row.role === "hitl_response")?.text).toBe("yes: Please");
  });

  it("attaches an answered agent question to its matching tool call", () => {
    const messages = [
      msg({
        rank: 0,
        channel: "tool_call",
        parts: [{ type: "tool_call", call_id: "call-bread", name: "ask_user", args: {} }],
      }),
      hitlRequestMsg(
        "e1",
        {
          stage: "agent_question",
          occurrence_id: "call-bread",
          question: "Which bread?",
          choices: [{ id: "complet", label: "Pain complet" }],
        },
        1,
      ),
      hitlResponseMsg("e1", { occurrence_id: "call-bread", choice_id: "complet" }, 2),
    ];

    const rows = toThreadMessages(messages, false);
    expect(rows.map((row) => row.role)).toEqual(["assistant"]);
    expect(rows[0].hitlAnswerSummariesByCallId?.["call-bread"]).toMatchObject({
      question: "Which bread?",
      answer: "Pain complet",
      choiceId: "complet",
    });
  });

  it("renders a pure free-text response from its dedicated text field", () => {
    const messages = [
      hitlRequestMsg("e1", { occurrence_id: "call-text", question: "Explain" }, 1),
      hitlResponseMsg("e1", { occurrence_id: "call-text", choice_id: null, text: "Because it is safer" }, 2),
    ];

    const rows = toThreadMessages(messages, false);

    expect(rows.find((row) => row.role === "hitl_response")?.text).toBe("Because it is safer");
  });
});

describe("persisted tool refusals", () => {
  it.each([false, true])("restores every refusal after reload (occurrence IDs: %s)", (withOccurrences) => {
    const messages: ChatMessage[] = [];
    for (let i = 0; i < 5; i++) {
      const callId = `call-${i}`;
      const identity = withOccurrences ? { occurrence_id: `gate-${i}` } : {};
      messages.push(
        msg({
          rank: i * 3,
          channel: "tool_call",
          parts: [{ type: "tool_call", name: "summarize_document", call_id: callId, args: {} }],
        }),
        hitlRequestMsg(
          "e1",
          {
            ...identity,
            pending_calls: [{ tool_call_id: callId, tool_name: "summarize_document", args_preview: "{}" }],
          },
          i * 3 + 1,
        ),
        hitlResponseMsg("e1", { ...identity, choice_id: "cancel" }, i * 3 + 2),
      );
    }
    messages.push(msg({ rank: 15, parts: [{ type: "text", text: "Finished" }] }));
    const before = JSON.stringify(messages);
    const assistant = toThreadMessages(messages, false).find((row) => row.role === "assistant")!;
    const entries = groupTraceEntries(assistant.traceMessages);
    expect(entries).toHaveLength(5);
    expect(entries.every(isCancelledByUser)).toBe(true);
    expect(traceSummary(entries).running).toBe(false);
    expect(assistant.text).toBe("Finished");
    expect(JSON.stringify(messages)).toBe(before);
  });

  it.each([true, false])("stops the wave only for calls in a refused batch (streaming: %s)", (streaming) => {
    const calls = ["call-1", "read", "unrelated"].map((call_id, rank) =>
      msg({ rank, channel: "tool_call", parts: [{ type: "tool_call", name: "tool", call_id, args: {} }] }),
    );
    const request = hitlRequestMsg("e1", {}, 3);
    request.metadata = { extras: { approval_sibling_call_ids: JSON.stringify(["read", "absent"]) } };
    const rows = toThreadMessages([...calls, request, hitlResponseMsg("e1", { choice_id: "cancel" }, 4)], streaming);
    const trace = rows.find((row) => row.role === "assistant")!.traceMessages;
    expect(groupTraceEntries(trace).map(isCancelledByUser)).toEqual([true, true, false]);
    expect([...toolActivityRuns(trace)!.runningCallStarts.keys()]).toEqual(["unrelated"]);
  });

  it("restores the wait on ungated siblings without adding them to the approval prompt", () => {
    const request = hitlRequestMsg("e1");
    request.metadata = { extras: { approval_sibling_call_ids: '["read"]' } };
    const pending = reconstructPendingHitl([request]);
    expect(pending?.payload.pending_calls?.map((call) => call.tool_call_id)).toEqual(["call-1"]);
    expect(pendingToolsByExchange(pending).get("e1")).toEqual(["call-1", "read"]);
    request.metadata = { extras: { approval_sibling_call_ids: "invalid" } };
    expect(pendingToolsByExchange(reconstructPendingHitl([request])).get("e1")).toEqual(["call-1"]);
  });

  it("restores all calls of one refused batch without duplicating IDs", () => {
    const assistant = toThreadMessages(
      [
        hitlRequestMsg("e1", {
          pending_calls: ["c1", "c2", "c1", null].map((tool_call_id) => ({
            tool_call_id,
            tool_name: "summarize_document",
            args_preview: "{}",
          })),
        }),
        hitlResponseMsg("e1", { choice_id: "cancel" }, 1),
      ],
      false,
    ).find((row) => row.role === "assistant")!;
    expect(assistant.traceMessages.flatMap((m) => m.parts)).toEqual([
      { type: "tool_result", call_id: "c1", ok: false, content: "" },
      { type: "tool_result", call_id: "c2", ok: false, content: "" },
    ]);
  });

  it.each([false, true])("preserves existing results without duplication (optimistic: %s)", (optimistic) => {
    const result = msg({
      role: "tool",
      channel: "tool_result",
      rank: 3,
      parts: [{ type: "tool_result", call_id: "call-1", ok: !optimistic, content: "result" }],
      metadata: optimistic ? { extras: { cancelled_by_user: true } } : {},
    });
    const assistant = toThreadMessages(
      [hitlRequestMsg("e1"), hitlResponseMsg("e1", { choice_id: "cancel" }, 2), result],
      false,
    ).find((row) => row.role === "assistant")!;
    expect(assistant.traceMessages).toEqual([result]);
  });

  it("preserves a cancelled approval when the runtime wrote a failed result", () => {
    const call = msg({
      channel: "tool_call",
      parts: [{ type: "tool_call", call_id: "call-1", name: "test_tool", args: {} }],
    });
    const result = msg({
      role: "tool",
      channel: "tool_result",
      rank: 3,
      parts: [{ type: "tool_result", call_id: "call-1", ok: false, content: "Tool execution was not approved." }],
    });
    const assistant = toThreadMessages(
      [call, hitlRequestMsg("e1", {}, 1), hitlResponseMsg("e1", { choice_id: "cancel" }, 2), result],
      false,
    ).find((row) => row.role === "assistant")!;
    const [entry] = groupTraceEntries(assistant.traceMessages);
    expect(isCancelledByUser(entry)).toBe(true);
    expect(entry).toMatchObject({ result: { parts: result.parts } });
    expect(result.metadata?.extras).toBeUndefined();
  });

  it("does not cancel approved or pending calls, or matching IDs in another exchange", () => {
    const messages = [
      hitlRequestMsg("e1"),
      hitlResponseMsg("e1", { choice_id: "cancel" }, 1),
      hitlRequestMsg("e2", {}, 2),
      hitlResponseMsg("e2", {}, 3),
      hitlRequestMsg("e3", {}, 4),
    ];
    const assistants = toThreadMessages(messages, false).filter((row) => row.role === "assistant");
    expect(assistants).toHaveLength(1);
    expect(assistants[0].id).toBe("e1:assistant");
    expect(reconstructPendingHitl(messages)?.payload.pending_calls?.[0].tool_call_id).toBe("call-1");
  });
});

describe("HITL runtime availability", () => {
  const question = (status: "pending" | "unavailable" | "unknown" | undefined, id = "call"): ChatMessage =>
    msg({
      role: "system",
      channel: "hitl_request",
      rank: 2,
      parts: [
        {
          type: "hitl_request",
          stage: "agent_question",
          question: "Choose a style",
          choices: [],
          occurrence_id: id,
          interrupt_id: `pause-${id}`,
          resume_status: status,
        },
      ],
    });
  const call = msg({
    channel: "tool_call",
    rank: 1,
    parts: [{ type: "tool_call", name: "ask_user", call_id: "call", args: {} }],
  });

  it.each(["unavailable", "unknown"] as const)(
    "keeps %s questions readable without live controls or running trace",
    (status) => {
      const history = [call, question(status)];
      expect(reconstructPendingHitls(history)).toEqual([]);
      const thread = toThreadMessages(history, false);
      expect(thread.find((m) => m.role === "hitl_request")).toMatchObject({
        text: "Choose a style",
        hitlResumeStatus: status,
      });
      const entries = groupTraceEntries(thread.find((m) => m.role === "assistant")!.traceMessages);
      expect(statusForEntry(entries[0])).toBe("unavailable");
      expect(traceSummary(entries).running).toBe(false);
      expect(history[0].metadata?.extras?.hitl_resume_status).toBeUndefined();
    },
  );

  it.each([undefined, "pending"] as const)(
    "preserves pending controls for status %s and distinct siblings",
    (status) => {
      expect(
        reconstructPendingHitls([question("unavailable"), question(status, "other")]).map(
          (e) => e.payload.occurrence_id,
        ),
      ).toEqual(["other"]);
    },
  );

  it("gives a real tool result precedence over a stale display annotation", () => {
    const history = [
      call,
      question("unavailable"),
      msg({
        role: "tool",
        channel: "tool_result",
        rank: 3,
        parts: [{ type: "tool_result", call_id: "call", ok: true, content: "answered" }],
      }),
    ];
    const entries = groupTraceEntries(
      toThreadMessages(history, false).find((m) => m.role === "assistant")!.traceMessages,
    );
    expect(statusForEntry(entries[0])).toBe("ok");
  });
});
