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

import { createRef, type ComponentProps, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@rework/core/hooks/backgroundTurns", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@rework/core/hooks/backgroundTurns")>()),
  useTurnContextCompacting: vi.fn(() => false),
}));
vi.mock("@shared/organisms/ChatMessagesArea/ChatMessagesArea", () => ({
  ChatMessagesArea: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("@shared/organisms/UserTurn/UserTurn", () => ({
  UserTurn: ({ attachments, imagePreviews, sessionAttachmentIds }: ComponentProps<typeof UserTurn>) => (
    <span
      data-preview-requests={attachments?.flatMap(({ attachment_id }) => {
        const preview = imagePreviews?.get(attachment_id);
        return preview ? [`${preview.sessionId}/${preview.documentUid}`] : [];
      })}
      data-inventory-ids={sessionAttachmentIds ? Array.from(sessionAttachmentIds).join(",") : undefined}
    />
  ),
}));
vi.mock("@shared/organisms/AssistantTurn/AssistantTurn", () => ({
  AssistantTurn: ({ traceMessages, pendingToolCallIds }: ComponentProps<typeof AssistantTurn>) => (
    <span
      data-trace-ranks={traceMessages.map((message) => message.rank).join(",")}
      data-pending-tools={pendingToolCallIds?.join(",")}
    />
  ),
}));
vi.mock("@shared/molecules/HitlPrompt/HitlPrompt.tsx", () => ({
  HitlPrompt: (props: {
    readonly?: boolean;
    event: { payload: { question?: string } };
    maxChatInputChars?: number;
    freeTextValue?: string;
    onAnswer: unknown;
    onFreeTextChange?: unknown;
  }) => (
    <div
      data-readonly={props.readonly}
      data-question={props.event.payload.question}
      data-limit={props.maxChatInputChars}
      data-free-text={props.freeTextValue}
      data-has-answer-handler={typeof props.onAnswer === "function"}
      data-has-change-handler={typeof props.onFreeTextChange === "function"}
    />
  ),
}));

import { useTurnContextCompacting } from "@rework/core/hooks/backgroundTurns";
import { ConversationThread } from "./ConversationThread";
import { toThreadMessages } from "../toThreadMessages";
import type { AssistantTurn } from "@shared/organisms/AssistantTurn/AssistantTurn";
import type { UserTurn } from "@shared/organisms/UserTurn/UserTurn";

it.each(["manual", "automatic"] as const)("labels an in-flight %s compaction in the conversation", (kind) => {
  const manual = kind === "manual";
  vi.mocked(useTurnContextCompacting).mockReturnValueOnce(!manual);
  const html = renderToStaticMarkup(
    <ConversationThread
      messages={[]}
      sessionId="session"
      pendingHitl={null}
      isLoading={false}
      isStreaming={false}
      manualCompacting={manual}
      scrollContainerRef={createRef<HTMLDivElement>()}
      onHitlAnswer={() => {}}
      hitlFreeText=""
      onHitlFreeTextChange={() => {}}
    />,
  );
  expect(html).toContain(`chatbot.contextUsage.${kind}Progress`);
  expect(html).toContain('data-in-progress="true"');
  expect(html).not.toContain("chatbot.contextUsage.manualNotice");
  expect(html).not.toContain("chatbot.contextUsage.automaticNotice");
});

it("shows the automatic and manual compaction notices on either side of the forkable reply", () => {
  const exchange = { session_id: "session", exchange_id: "exchange", timestamp: new Date().toISOString() };
  const messages = toThreadMessages(
    [
      {
        ...exchange,
        rank: 4,
        role: "system",
        channel: "system_note",
        parts: [],
        metadata: { context_compaction: "automatic" },
      },
      {
        ...exchange,
        rank: 5,
        role: "assistant",
        channel: "final",
        parts: [{ type: "text", text: "Here is the answer." }],
        metadata: { context_compacted_after: true },
      },
    ],
    false,
  );
  expect(messages).toHaveLength(1);
  expect(messages[0]).toMatchObject({ forkExchangeId: "exchange", traceMessages: [], historyRanks: [5] });

  const html = renderToStaticMarkup(
    <ConversationThread
      messages={messages}
      sessionId="session"
      pendingHitl={null}
      isLoading={false}
      isStreaming={false}
      scrollContainerRef={createRef<HTMLDivElement>()}
      onHitlAnswer={() => {}}
      hitlFreeText=""
      onHitlFreeTextChange={() => {}}
    />,
  );
  const automatic = html.indexOf("chatbot.contextUsage.automaticNotice");
  const reply = html.indexOf("data-trace-ranks");
  const manual = html.indexOf("chatbot.contextUsage.manualNotice");
  expect(automatic).toBeGreaterThanOrEqual(0);
  expect(reply).toBeGreaterThan(automatic);
  expect(manual).toBeGreaterThan(reply);
  expect(html.match(/data-in-progress="false"/g)).toHaveLength(2);
});

it("links only images on the sent turn to previews in the current inventory", () => {
  const sent = [
    { attachment_id: "chart", name: "chart.PNG", mime: "application/octet-stream" },
    { attachment_id: "notes", name: "notes.pdf", mime: "application/pdf" },
    { attachment_id: "removed", name: "removed.png", mime: "image/png" },
  ];
  const messages = toThreadMessages(
    [
      {
        session_id: "session",
        exchange_id: "exchange",
        rank: 0,
        timestamp: new Date().toISOString(),
        role: "user",
        channel: "final",
        parts: [{ type: "text", text: "Review these files" }],
        metadata: { extras: { attachments: sent } },
      },
    ],
    false,
  );
  const html = renderToStaticMarkup(
    <ConversationThread
      messages={messages}
      sessionId="session"
      hasAttachmentInventory
      sessionAttachments={[
        { attachmentId: "chart", name: "chart.PNG", documentUid: "image-preview", summaryMd: "" },
        { attachmentId: "notes", name: "notes.pdf", documentUid: "text-document", summaryMd: "" },
        { attachmentId: "other", name: "other.png", documentUid: "other-image", summaryMd: "" },
      ]}
      pendingHitl={null}
      isLoading={false}
      isStreaming={false}
      scrollContainerRef={createRef<HTMLDivElement>()}
      onHitlAnswer={() => {}}
      hitlFreeText=""
      onHitlFreeTextChange={() => {}}
    />,
  );
  expect(html).toContain('data-preview-requests="session/image-preview"');
  expect(html).toContain('data-inventory-ids="chart,notes,other"');
});

it("renders a persisted content policy notice with document context as one accessible alert", () => {
  const messages = toThreadMessages(
    [
      {
        session_id: "session",
        exchange_id: "exchange",
        rank: 0,
        timestamp: new Date().toISOString(),
        role: "system",
        channel: "error",
        parts: [{ type: "text", text: "earlier technical error" }],
        metadata: { support_error_ref: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" },
      },
      {
        session_id: "session",
        exchange_id: "exchange",
        rank: 1,
        timestamp: new Date().toISOString(),
        role: "system",
        channel: "error",
        parts: [{ type: "text", text: "technical sandbox detail" }],
        metadata: {
          content_notice: { code: "content_policy_blocked", kind: "prompt_blocked", categories: ["self_harm"] },
          content_context: {
            evaluated_inputs: ["tool_results"],
            related_document_uids: ["access-guide", "office-guide"],
          },
        },
      },
    ],
    false,
  );
  const html = renderToStaticMarkup(
    <ConversationThread
      messages={messages}
      pendingHitl={null}
      isLoading={false}
      isStreaming={false}
      scrollContainerRef={createRef<HTMLDivElement>()}
      onHitlAnswer={() => {}}
      hitlFreeText=""
      onHitlFreeTextChange={() => {}}
    />,
  );
  expect(html.match(/role="alert"/g)).toHaveLength(1);
  expect(html).toContain("rework.contentPolicy.prompt_blocked.title");
  expect(html).toContain("rework.contentPolicy.context.possibleCause");
  expect(html).not.toContain("<details");
  expect(html).not.toContain("access-guide");
  expect(html).toContain('data-trace-ranks="0"');
  expect(html).not.toContain("technical sandbox detail");
});

it.each([
  ["http_400", true],
  ["internal_or_unknown", false],
] as const)("renders the inline technical alert for a %s error only when expected", (category, inline) => {
  const messages = toThreadMessages(
    [
      {
        session_id: "session",
        exchange_id: "exchange",
        rank: 0,
        timestamp: new Date().toISOString(),
        role: "system",
        channel: "error",
        parts: [{ type: "text", text: "The turn failed." }],
        metadata: { trace_failure_category: category, support_error_ref: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" },
      },
    ],
    false,
  );
  const html = renderToStaticMarkup(
    <ConversationThread
      messages={messages}
      pendingHitl={null}
      isLoading={false}
      isStreaming={false}
      scrollContainerRef={createRef<HTMLDivElement>()}
      onHitlAnswer={() => {}}
      hitlFreeText=""
      onHitlFreeTextChange={() => {}}
    />,
  );
  expect(html.includes("rework.contentPolicy.technical.title")).toBe(inline);
});

describe("ConversationThread HITL input policy wiring", () => {
  it("forwards the runtime limit and controlled draft to the active HITL prompt", () => {
    const html = renderToStaticMarkup(
      <ConversationThread
        messages={[]}
        pendingHitl={{
          type: "awaiting_human",
          session_id: "session-1",
          exchange_id: "exchange-1",
          payload: { free_text: true },
        }}
        isLoading={false}
        isStreaming={false}
        scrollContainerRef={createRef<HTMLDivElement>()}
        onHitlAnswer={() => undefined}
        maxChatInputChars={5}
        hitlFreeText="full draft"
        onHitlFreeTextChange={() => undefined}
      />,
    );

    expect(html).toContain('data-limit="5"');
    expect(html).toContain('data-free-text="full draft"');
    expect(html).toContain('data-has-answer-handler="true"');
    expect(html).toContain('data-has-change-handler="true"');
  });
  it("renders every unanswered question as a frozen card after agent deletion", () => {
    const events = ["First question", "Second question"].map((question, index) => ({
      type: "awaiting_human" as const,
      session_id: "saved",
      exchange_id: "exchange",
      payload: { stage: "agent_question" as const, question, occurrence_id: `question-${index}`, free_text: true },
    }));
    const html = renderToStaticMarkup(
      <ConversationThread
        readOnly
        messages={[]}
        pendingHitl={events[0]}
        pendingHitlTabs={events}
        isLoading={false}
        isStreaming={false}
        scrollContainerRef={createRef<HTMLDivElement>()}
        onHitlAnswer={() => {}}
        hitlFreeText=""
        onHitlFreeTextChange={() => {}}
      />,
    );
    expect(html.match(/data-readonly="true"/g)).toHaveLength(2);
    expect(html).toContain("First question");
    expect(html).toContain("Second question");
    expect(html).not.toContain('data-has-change-handler="true"');
  });

  it("forwards every pending question's tool occurrence to the trace", () => {
    const events = ["first", "second"].map((id) => ({
      session_id: "session",
      exchange_id: "turn",
      payload: { stage: "agent_question" as const, occurrence_id: id },
    }));
    const html = renderToStaticMarkup(
      <ConversationThread
        messages={[
          { id: "turn", role: "assistant", text: "", traceMessages: [], isStreaming: false, sources: [], uiParts: [] },
        ]}
        pendingHitl={events[0]}
        pendingHitlTabs={events}
        isLoading={false}
        isStreaming={false}
        scrollContainerRef={createRef<HTMLDivElement>()}
        onHitlAnswer={() => {}}
        hitlFreeText=""
        onHitlFreeTextChange={() => {}}
      />,
    );
    expect(html).toContain('data-pending-tools="first,second"');
  });
});
