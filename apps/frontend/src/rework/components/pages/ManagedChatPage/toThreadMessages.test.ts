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
import embeddedSearchTurn from "../../../../../../../libs/fred-sdk/tests/fixtures/embedded_search_turn.json";
import type { ChatMessage } from "../../../../slices/runtime/runtimeOpenApi";
import { groupTraceEntries, isCancelledByUser, statusForEntry, traceSummary } from "../../../utils/traceUtils";
import type { SessionAttachment } from "@rework/types/attachments";
import {
  attachmentsByMessageTime,
  hitlResponseKey,
  reconstructPendingHitl,
  reconstructPendingHitls,
  toThreadMessages,
  userMessageTimes,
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

describe("model attribution", () => {
  const first = { source_id: "a", upstream_model_id: "shared" };
  const second = { ...first, source_id: "b" };
  function answer(rank: number, metadata: ChatMessage["metadata"]) {
    return msg({ rank, exchange_id: String(rank), parts: [{ type: "text", text: "Reply" }], metadata });
  }

  const offers = [first, second].map((key) => ({
    key,
    source_name: key.source_id === "a" ? "Provider A" : "Provider B",
    metadata: { display_name: "Shared model" },
    candidate: true,
    permitted: true,
    selectable: true,
    reasoning_enabled: false,
    reasoning_efforts: [],
    reasoning_default_on: false,
    diagnostics: [],
  }));

  it("labels the end of each run, including a change of source and a return to the first model", () => {
    const messages = [
      answer(0, { fork_settings: { model_choice: first } }),
      msg({ rank: 1, exchange_id: "2", role: "user", parts: [{ type: "text", text: "Next" }] }),
      answer(2, { model_choice: first, model: "provider alias", token_usage: { total_tokens: 15 } }),
      answer(3, { model_choice: second }),
      answer(4, { model_choice: second }),
      answer(5, { model_choice: first }),
    ];
    const rows = toThreadMessages(messages, false, undefined, undefined, false, undefined, offers);
    expect(rows.map((row) => row.modelLabel)).toEqual([
      undefined,
      undefined,
      "Shared model | Provider A",
      undefined,
      "Shared model | Provider B",
      undefined,
    ]);
    expect(rows[2].tokenUsage?.total_tokens).toBe(15);
  });

  it("recovers a unique catalogue label from a repeated model ID without guessing between providers", () => {
    const id = "deepseek/deepseek-v4.1-flash-1214";
    const catalogue = {
      ...offers[0],
      key: { ...first, upstream_model_id: id },
      metadata: { display_name: "DeepSeek V4.1 Flash" },
      source_name: "Openrouter",
    };
    const messages = [
      answer(0, { model_choice: catalogue.key }),
      answer(1, { model: id + id }),
      answer(2, { model_choice: first }),
      answer(3, { model: "shared" }),
      answer(4, { model: "unknownunknown" }),
    ];
    const rows = toThreadMessages(messages, false, undefined, undefined, false, undefined, [...offers, catalogue]);
    expect(rows.map((row) => row.modelLabel)).toEqual([
      undefined,
      "DeepSeek V4.1 Flash | Openrouter",
      undefined,
      undefined,
      undefined,
    ]);
  });

  it("labels only the last answer of the model just left, even before the next send", () => {
    const messages = [answer(0, { model_choice: first }), answer(1, { model_choice: first })];
    const labels = (selected?: typeof first) =>
      toThreadMessages(messages, false, undefined, undefined, false, undefined, offers, selected).map(
        (row) => row.modelLabel,
      );
    expect(labels()).toEqual([undefined, undefined]);
    expect(labels(first)).toEqual([undefined, undefined]);
    expect(labels(second)).toEqual([undefined, "Shared model | Provider A"]);
    expect(labels(first)).toEqual([undefined, undefined]);
  });

  it("keeps the boundary during streaming and distinguishes models from the same source", () => {
    const other = answer(2, { model_choice: { ...first, upstream_model_id: "other" } });
    const messages = [answer(1, { model_choice: first }), other];
    for (const streaming of [true, false]) {
      const rows = toThreadMessages(
        messages,
        streaming,
        undefined,
        undefined,
        false,
        undefined,
        [],
        other.metadata?.model_choice,
      );
      expect(rows.map((row) => row.modelLabel)).toEqual(["shared | a", undefined]);
    }
  });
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
        parts: [{ type: "tool_result", call_id: "c1", content: "done" }],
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

it("shows a steered user message in the current exchange", () => {
  const rows = toThreadMessages(
    [
      msg({ role: "user", rank: 0, parts: [{ type: "text", text: "Find notes" }] }),
      msg({
        role: "system",
        channel: "system_note",
        rank: 1,
        metadata: {
          extras: {
            skill_load: {
              skill_id: "review",
              space_id: "local",
              space_name: "",
              name: "review",
              origin: "user",
              load_id: "load",
            },
          },
        },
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
        parts: [{ type: "tool_result", call_id: "call-1", content: "Found notes" }],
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
});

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
  it.each([false, true])("carries the mentioned agents to the user turn (optimistic: %s)", (optimistic) => {
    const [turn] = toThreadMessages(
      [
        {
          ...user(),
          metadata: {
            mentions: [
              { kind: "agent", id: "legal" },
              { kind: "wiki_page", id: "p" },
              { kind: "", id: "x" },
            ],
            extras: { optimistic_user: optimistic },
          },
        },
      ],
      optimistic,
    );
    expect(turn.mentions).toEqual([
      { kind: "agent", id: "legal" },
      { kind: "wiki_page", id: "p" },
    ]);
    expect(toThreadMessages([user()], false)[0].mentions).toBeUndefined();
  });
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

  it("never invents a cancellation for a refused agent action: the tool returns its own result", () => {
    const failures = (stage: string) =>
      toThreadMessages(
        [
          hitlRequestMsg("e1", { stage, occurrence_id: "action-1" }, 1),
          hitlResponseMsg("e1", { choice_id: "cancel", occurrence_id: "action-1" }, 2),
          msg({
            exchange_id: "e1",
            rank: 3,
            role: "assistant",
            channel: "final",
            parts: [{ type: "text", text: "ok" }],
          }),
        ],
        false,
      ).flatMap((row) => [
        ...row.traceMessages.flatMap((message) =>
          message.parts.flatMap((part) => (part.type === "tool_result" && part.failure ? [part.failure.code] : [])),
        ),
        ...(row.hitlAnswerSummary?.answerKey ? [row.hitlAnswerSummary.answerKey] : []),
      ]);
    expect(failures("tool_approval").sort()).toEqual(["not_approved", "rework.hitlPrompt.refused"]);
    expect(failures("agent_action")).toEqual([]);
  });

  it("leaves an agent action's outcome to its past card, never to the person's choice", () => {
    const rows = toThreadMessages(
      [
        hitlRequestMsg("e1", { stage: "agent_action", occurrence_id: "action-1" }, 1),
        hitlResponseMsg("e1", { choice_id: "proceed", occurrence_id: "action-1" }, 2),
      ],
      false,
    );
    expect(rows.map((row) => row.role)).toContain("hitl_request");
    expect(rows.some((row) => row.role === "hitl_response")).toBe(false);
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
      { type: "tool_result", call_id: "c1", failure: { code: "not_approved" }, content: "" },
      { type: "tool_result", call_id: "c2", failure: { code: "not_approved" }, content: "" },
    ]);
  });

  it.each([false, true])("preserves existing results without duplication (optimistic: %s)", (optimistic) => {
    const result = msg({
      role: "tool",
      channel: "tool_result",
      rank: 3,
      parts: [
        {
          type: "tool_result",
          call_id: "call-1",
          ...(optimistic ? { failure: { code: "not_approved" as const } } : {}),
          content: "result",
        },
      ],
      metadata: optimistic ? { extras: { cancelled_by_user: true } } : {},
    });
    const assistant = toThreadMessages(
      [hitlRequestMsg("e1"), hitlResponseMsg("e1", { choice_id: "cancel" }, 2), result],
      false,
    ).find((row) => row.role === "assistant")!;
    expect(assistant.traceMessages).toEqual([result]);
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
        parts: [{ type: "tool_result", call_id: "call", content: "answered" }],
      }),
    ];
    const entries = groupTraceEntries(
      toThreadMessages(history, false).find((m) => m.role === "assistant")!.traceMessages,
    );
    expect(statusForEntry(entries[0])).toBe("ok");
  });
});

it("reloads Ralph's shared history with one answer, its tool trace and cited sources", () => {
  const history = embeddedSearchTurn.history as ChatMessage[];
  expect(history.map((message) => message.rank)).toEqual([0, 1, 2, 3]);
  const rows = toThreadMessages(history, false);
  expect(rows.map((row) => row.role)).toEqual(["user", "assistant"]);
  expect(rows[0].text).toBe("manual question");
  expect(rows[1].text).toBe("Answer [Manual, p. 2]");
  expect(rows[1].traceMessages.map((message) => message.channel)).toEqual(["tool_call", "tool_result"]);
  expect(rows[1].sources?.map((source) => source.uid)).toEqual(["doc-1"]);
});

describe("attachments on user messages", () => {
  const turn = (exchange: string, rank: number, timestamp: string, overrides: Partial<ChatMessage> = {}) =>
    msg({
      exchange_id: exchange,
      rank,
      timestamp,
      role: "user",
      parts: [{ type: "text", text: exchange }],
      ...overrides,
    });
  const file = (attachmentId: string, createdAt: string, status: SessionAttachment["status"] = "ready") =>
    ({ attachmentId, name: `${attachmentId}.pdf`, summaryMd: "", createdAt, status }) as SessionAttachment;
  const placed = (messages: ChatMessage[], attachments: SessionAttachment[]) =>
    toThreadMessages(messages, false, attachmentsByMessageTime(userMessageTimes(messages), attachments))
      .filter((row) => row.role === "user")
      .map((row) => row.attachments?.map((attachment) => attachment.attachmentId));
  const twoTurns = [turn("e1", 0, "2026-10-09T10:00:00Z"), turn("e2", 1, "2026-10-09T11:00:00Z")];

  it("puts a file on the first user message at or after its creation", () => {
    expect(placed(twoTurns, [file("early", "2026-10-09T09:00:00Z")])).toEqual([["early"], undefined]);
    expect(placed(twoTurns, [file("same", "2026-10-09T10:00:00Z")])).toEqual([["same"], undefined]);
  });

  it("puts the next file on the next turn", () => {
    expect(placed(twoTurns, [file("first", "2026-10-09T09:00:00Z"), file("next", "2026-10-09T10:30:00Z")])).toEqual([
      ["first"],
      ["next"],
    ]);
  });

  it.each(["ingesting", "uploading", "error"] as const)("leaves out a %s file", (status) => {
    expect(placed(twoTurns, [file("busy", "2026-10-09T09:00:00Z", status)])).toEqual([undefined, undefined]);
  });

  it("drops a deleted file, which the list no longer holds", () => {
    const kept = file("kept", "2026-10-09T09:00:00Z");
    expect(placed(twoTurns, [kept, file("deleted", "2026-10-09T09:30:00Z")])).toEqual([["kept", "deleted"], undefined]);
    expect(placed(twoTurns, [kept])).toEqual([["kept"], undefined]);
  });

  it("puts a file newer than the last message on no turn", () => {
    expect(placed(twoTurns, [file("pending", "2026-10-09T12:00:00Z")])).toEqual([undefined, undefined]);
  });

  it("counts an answer to the agent as no user message", () => {
    const messages = [
      turn("e1", 0, "2026-10-09T10:00:00Z"),
      turn("e1", 1, "2026-10-09T10:30:00Z", { channel: "hitl_response" }),
    ];
    expect(placed(messages, [file("late", "2026-10-09T10:10:00Z")])).toEqual([undefined]);
  });
});

it("offers only a durable final answer while a later exchange is streaming", () => {
  const rows = toThreadMessages(
    [
      msg({ metadata: { forkable: true } }),
      msg({ exchange_id: "later", role: "user" }),
      msg({ exchange_id: "later", channel: "thought" }),
    ],
    true,
  );
  expect(rows.find((row) => row.id === "e1:assistant")).toMatchObject({ forkExchangeId: "e1", isStreaming: false });
  expect(rows.find((row) => row.id === "later:assistant")?.forkExchangeId).toBeUndefined();
  expect(toThreadMessages([msg({ metadata: {} })], false)[0]?.forkExchangeId).toBeUndefined();
  expect(
    toThreadMessages([msg({ channel: "error", metadata: { forkable: true } })], false)[0]?.forkExchangeId,
  ).toBeUndefined();
});

it("retains exact native ranks across multiple Ralph replies, steering and free-text HITL", () => {
  const rows = toThreadMessages(
    [
      msg({ role: "user", rank: 0, parts: [{ type: "text", text: "Start" }] }),
      msg({ rank: 1, parts: [{ type: "text", text: "First reply" }] }),
      msg({ rank: 2, channel: "thought", parts: [{ type: "text", text: "Not searchable" }] }),
      msg({ rank: 3, parts: [{ type: "text", text: "Second reply" }] }),
      msg({ rank: 4, role: "user", parts: [{ type: "text", text: "Steer" }] }),
      msg({
        rank: 5,
        role: "user",
        channel: "hitl_response",
        parts: [{ type: "hitl_response", text: "Friday", occurrence_id: "missing-request" }],
      }),
      msg({ rank: 6, parts: [{ type: "code", code: "print('done')", language: "python" }] }),
    ],
    false,
  );
  expect(rows.map((row) => row.historyRanks)).toEqual([[0], [1, 3], [4], [5], [6]]);
  expect(rows[1].text).toBe("First replySecond reply");
  expect(rows[3].text).toBe("Friday");
  expect(rows[4].text).toContain("~~~python\nprint('done')\n~~~");
});

describe("canonical message attachments", () => {
  const reference = { document_id: "copied", content_id: "content", name: "original-name.png", mime: "image/png" };
  const user = (attachments: unknown) => msg({ role: "user", metadata: { extras: { attachments } } });
  const current: SessionAttachment = {
    attachmentId: "copied",
    documentUid: "copied",
    name: "renamed.png",
    mime: "image/png",
    status: "ready",
    summaryMd: "",
    previewPath: "image-preview.png",
  };
  it("uses remapped persisted references, keeps original names and resolves current preview paths", () => {
    const result = toThreadMessages([user([reference])], false, undefined, [current], true)[0];
    expect(result.attachments).toEqual([
      expect.objectContaining({
        documentUid: "copied",
        name: "original-name.png",
        contentId: "content",
        previewPath: "image-preview.png",
        availability: undefined,
      }),
    ]);
  });
  it("distinguishes confirmed deletion from refresh, auth and network failures", () => {
    expect(toThreadMessages([user([reference])], false, undefined, [], true)[0].attachments?.[0]).toMatchObject({
      name: "original-name.png",
      availability: "deleted",
    });
    expect(
      toThreadMessages([user([reference])], false, undefined, [], false, new Set(["copied"]))[0].attachments?.[0]
        .availability,
    ).toBe("deleted");
    for (const inventory of [undefined, []]) {
      expect(
        toThreadMessages([user([reference])], false, undefined, inventory, false)[0].attachments?.[0],
      ).toMatchObject({ name: "original-name.png", availability: "unavailable" });
    }
  });
  it("does not reinterpret an unavailable fork reference or explicit empty list as temporal attachments", () => {
    const fallback = attachmentsByMessageTime("2026-07-10T00:00:00Z", [
      { ...current, createdAt: "2026-07-09T00:00:00Z" },
    ]);
    expect(toThreadMessages([user([])], false, fallback)[0].attachments).toEqual([]);
    expect(toThreadMessages([msg({ role: "user" })], false, fallback)[0].attachments).toEqual([
      { attachmentId: "copied", name: "renamed.png", summaryMd: "", status: "ready" },
    ]);
    const result = toThreadMessages(
      [user([{ ...reference, document_id: null, content_id: null }])],
      false,
      fallback,
      [],
      true,
    )[0].attachments![0];
    expect(result).toMatchObject({ name: "original-name.png", availability: "unavailable" });
    expect(result.documentUid).toBeUndefined();
  });
});

it("uses tool sources during streaming and the same final collection after reload", () => {
  const source = { uid: "doc", title: "Guide", content: "Repeated wording", score: 0.8 };
  const hits = [1, 2].map((page) => ({ ...source, page }));
  const tool = msg({
    rank: 0,
    role: "tool",
    channel: "tool_result",
    metadata: { sources: hits },
    parts: [{ type: "tool_result", call_id: "search", content: "results" }],
  });
  const final = msg({ rank: 1, metadata: { sources: hits }, parts: [{ type: "text", text: "Answer" }] });
  for (const [messages, streaming] of [
    [[tool], true],
    [[tool, final], false],
    [[final], false],
  ] as const) {
    const turn = toThreadMessages([...messages], streaming).find((row) => row.role === "assistant")!;
    expect(turn.sources).toEqual(hits);
  }
});

it("includes new search passages when streaming resumes after a human pause", () => {
  const first = { uid: "first", title: "First", content: "First passage", score: 0.8 };
  const second = { uid: "second", title: "Second", content: "Second passage", score: 0.9 };
  const pause = msg({
    rank: 0,
    role: "system",
    channel: "system_note",
    metadata: {
      sources: [first],
      extras: { pause_metadata: true },
    },
  });
  const tool = msg({
    rank: 1,
    role: "tool",
    channel: "tool_result",
    metadata: { sources: [first, second] },
    parts: [{ type: "tool_result", call_id: "search-again", content: "More evidence" }],
  });
  const final = msg({ rank: 2, metadata: { sources: [first, second] }, parts: [{ type: "text", text: "Answer" }] });
  for (const [messages, streaming] of [
    [[pause, tool], true],
    [[pause, tool, final], false],
    [[pause, final], false],
  ] as const) {
    const turn = toThreadMessages([...messages], streaming).find((row) => row.role === "assistant")!;
    expect(turn.sources).toEqual([first, second]);
  }
});
