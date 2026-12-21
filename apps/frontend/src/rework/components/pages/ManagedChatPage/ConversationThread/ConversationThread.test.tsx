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
  AssistantTurn: ({
    traceMessages,
    pendingToolCallIds,
    searchMatch,
    searchMatchProgressRank,
    workDisclosure,
    activityCards,
  }: ComponentProps<typeof AssistantTurn>) => (
    <span
      data-trace-ranks={traceMessages.map((message) => message.rank).join(",")}
      data-pending-tools={pendingToolCallIds?.join(",")}
      data-final-search-match={searchMatch ? "true" : undefined}
      data-progress-search-rank={searchMatchProgressRank}
      data-work-collapsed={workDisclosure?.collapsed}
      data-activity-card-ranks={activityCards?.map((card) => card.rank).join(",")}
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

import { ConversationThread } from "./ConversationThread";
import { toThreadMessages } from "../toThreadMessages";
import { ASSISTANT_PROGRESS_THOUGHT_TITLE } from "@rework/utils/assistantProgress";
import type { AssistantTurn } from "@shared/organisms/AssistantTurn/AssistantTurn";
import type { UserTurn } from "@shared/organisms/UserTurn/UserTurn";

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
          {
            id: "previous",
            role: "assistant",
            text: "",
            traceMessages: [],
            isStreaming: false,
            sources: [],
            uiParts: [],
          },
          {
            id: "turn:assistant",
            workGroupId: "turn",
            role: "assistant",
            text: "",
            traceMessages: [],
            isStreaming: false,
            sources: [],
            uiParts: [],
          },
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
    expect(html.match(/data-pending-tools="first,second"/g)).toHaveLength(1);
  });
});

it("routes a progress search hit to its prose instead of the final answer", () => {
  const messages = toThreadMessages(
    [
      {
        session_id: "session",
        exchange_id: "exchange",
        rank: 1,
        timestamp: "2026-12-18T10:00:00Z",
        role: "assistant",
        channel: "thought",
        parts: [{ type: "text", text: "I found the document." }],
        metadata: {
          extras: {
            title: ASSISTANT_PROGRESS_THOUGHT_TITLE,
            source: "model_native",
            phase: "planning",
            thought_id: "progress",
          },
        },
      },
      {
        session_id: "session",
        exchange_id: "exchange",
        rank: 2,
        timestamp: "2026-12-18T10:00:00Z",
        role: "system",
        channel: "hitl_request",
        parts: [
          {
            type: "hitl_request",
            stage: "tool_approval",
            question: "Proceed?",
            choices: [{ id: "proceed", label: "Proceed" }],
            interrupt_id: "approval",
          },
        ],
      },
      {
        session_id: "session",
        exchange_id: "exchange",
        rank: 3,
        timestamp: "2026-12-18T10:00:00Z",
        role: "user",
        channel: "hitl_response",
        parts: [{ type: "hitl_response", choice_id: "proceed" }],
      },
      {
        session_id: "session",
        exchange_id: "exchange",
        rank: 4,
        timestamp: "2026-12-18T10:00:00Z",
        role: "assistant",
        channel: "final",
        parts: [{ type: "text", text: "Final reply." }],
      },
    ],
    false,
  );
  const render = (rank: number) =>
    renderToStaticMarkup(
      <ConversationThread
        messages={messages}
        searchMatch={{ rank, key: "search" }}
        pendingHitl={null}
        isLoading={false}
        isStreaming={false}
        scrollContainerRef={createRef<HTMLDivElement>()}
        onHitlAnswer={() => {}}
        hitlFreeText=""
        onHitlFreeTextChange={() => {}}
      />,
    );
  expect(render(1)).toContain('data-progress-search-rank="1"');
  expect(render(1)).toContain('data-work-collapsed="false"');
  expect(render(1)).not.toContain('data-final-search-match="true"');
  expect(render(4)).toContain('data-final-search-match="true"');
  expect(render(4)).not.toContain("data-progress-search-rank");
  expect(render(3)).toContain('data-work-collapsed="false"');
  expect(render(4)).toContain('data-work-collapsed="true"');
  expect(render(4)).toContain('data-activity-card-ranks="2,3"');
  expect(render(4)).not.toContain('data-question="Proceed?"');
});
