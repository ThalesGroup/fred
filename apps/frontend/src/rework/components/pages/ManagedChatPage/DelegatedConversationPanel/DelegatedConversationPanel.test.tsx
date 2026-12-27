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

import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useTraceDrawer } from "@shared/molecules/ThoughtTrace/traceDrawerContext";
import type { ChatMessage } from "../../../../../slices/runtime/runtimeOpenApi";
import { DelegatedConversationPanel } from "./DelegatedConversationPanel";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  history: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      values ? `${key}(${Object.values(values).map(String).join(",")})` : key,
  }),
}));
vi.mock("../../../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  useGetSessionQuery: mocks.getSession,
}));
vi.mock("../useSessionHistory", () => ({ useSessionHistory: mocks.history }));
vi.mock("@shared/molecules/ChatSidePanel/ChatSidePanel", () => ({
  default: ({ open, title, children }: { open: boolean; title: string; children: ReactNode }) => (
    <aside data-title={title} data-open={open}>
      {children}
    </aside>
  ),
}));
vi.mock("@shared/organisms/UserTurn/UserTurn", () => ({
  UserTurn: ({ text }: { text: string }) => <div data-user>{text}</div>,
}));
vi.mock("@shared/organisms/AssistantTurn/AssistantTurn", () => ({
  AssistantTurn: ({ text, modelLabel, readOnly }: { text: string; modelLabel?: string; readOnly?: boolean }) => (
    <div
      data-assistant
      data-model={modelLabel}
      data-read-only={readOnly}
      data-file-link={useTraceDrawer().linkAliases?.["/source"]}
    >
      {text}
    </div>
  ),
}));

const base = { session_id: "child-1", exchange_id: "x1", timestamp: "2026-01-01T00:00:00.000Z" };
const MESSAGES: ChatMessage[] = [
  { ...base, rank: 0, role: "user", channel: "final", parts: [{ type: "text", text: "Check the clause" }] },
  { ...base, rank: 1, role: "assistant", channel: "final", parts: [{ type: "text", text: "The clause is fine." }] },
];

const TEMPLATE = "Another agent of your space delegates this task to you.\n\nObjective:\nCheck the clause";
const BRIEF_MESSAGES: ChatMessage[] = [
  { ...base, rank: 0, role: "user", channel: "final", parts: [{ type: "text", text: TEMPLATE }] },
  MESSAGES[1],
];

function serve(messages: ChatMessage[]) {
  mocks.getSession.mockReturnValue({
    currentData: { session_id: "child-1", messages_url: "/runtime/sessions/child-1/messages" },
    isError: false,
    isFetching: false,
  });
  let served = false;
  mocks.history.mockImplementation(({ onLoaded, sessionId }) => {
    if (sessionId && !served) {
      served = true;
      onLoaded(messages);
    }
    return { isLoading: false, isUnavailable: false };
  });
}

beforeEach(() => {
  mocks.getSession.mockReset();
  mocks.history.mockReset();
});

describe("DelegatedConversationPanel", () => {
  it("reads the child conversation of the call and replays it under the agent's name", () => {
    mocks.getSession.mockReturnValue({
      currentData: { session_id: "child-1", messages_url: "/runtime/sessions/child-1/messages" },
      isError: false,
      isFetching: false,
    });
    let served = false;
    mocks.history.mockImplementation(({ onLoaded, sessionId }) => {
      // The loader hands back what the runtime served, once, synchronously here.
      if (sessionId && !served) {
        served = true;
        onLoaded(MESSAGES);
      }
      return { isLoading: false, isUnavailable: false };
    });
    const markup = renderToStaticMarkup(
      <DelegatedConversationPanel
        open
        onClose={() => {}}
        spaceId="space"
        childSessionId="child-1"
        agentName="Legal"
        callerName="Sales"
      />,
    );

    expect(mocks.getSession).toHaveBeenCalledWith({ spaceId: "space", sessionId: "child-1" }, { skip: false });
    expect(mocks.history).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: "child-1", messagesUrl: "/runtime/sessions/child-1/messages" }),
    );
    expect(markup).toContain('data-title="rework.delegatedConversation.title(Legal,Sales)"');
    expect(markup).toContain('data-open="true"');
    expect(markup).toContain(">Check the clause</div>");
    expect(markup).toContain(">The clause is fine.</div>");
  });

  it("asks nothing while closed", () => {
    mocks.getSession.mockReturnValue({ currentData: undefined, isError: false, isFetching: false });
    mocks.history.mockReturnValue({ isLoading: false, isUnavailable: false });
    renderToStaticMarkup(
      <DelegatedConversationPanel
        open={false}
        onClose={() => {}}
        spaceId="space"
        childSessionId="child-1"
        agentName={null}
        callerName="Sales"
      />,
    );
    expect(mocks.getSession).toHaveBeenCalledWith({ spaceId: "space", sessionId: "child-1" }, { skip: true });
    expect(mocks.history).toHaveBeenCalledWith(expect.objectContaining({ sessionId: null }));
  });

  it("says when the conversation cannot be shown", () => {
    mocks.getSession.mockReturnValue({ currentData: undefined, isError: true, isFetching: false });
    mocks.history.mockReturnValue({ isLoading: false, isUnavailable: true });
    const markup = renderToStaticMarkup(
      <DelegatedConversationPanel
        open
        onClose={() => {}}
        spaceId="space"
        childSessionId="child-1"
        agentName="Legal"
        callerName="Sales"
      />,
    );
    expect(markup).toContain("rework.delegatedConversation.unavailable");
  });

  it("shows the exact message the other model received", () => {
    serve(BRIEF_MESSAGES);
    const markup = renderToStaticMarkup(
      <DelegatedConversationPanel
        open
        onClose={() => {}}
        spaceId="space"
        childSessionId="child-1"
        agentName="Legal"
        callerName="Sales"
      />,
    );
    expect(markup).toContain("data-user");
    expect(markup).toContain("Another agent of your space");
    expect(markup).toContain(">The clause is fine.</div>");
  });

  it("elides the French title before a vowel", () => {
    serve(BRIEF_MESSAGES);
    const markup = renderToStaticMarkup(
      <DelegatedConversationPanel
        open
        onClose={() => {}}
        spaceId="space"
        childSessionId="child-1"
        agentName="Astra"
        callerName="Sales"
      />,
    );
    expect(markup).toContain('data-title="rework.delegatedConversation.titleElided(Astra,Sales)"');
  });

  it("replays a fork snapshot without requesting its purged child", () => {
    mocks.getSession.mockReturnValue({ isError: true, isFetching: false });
    mocks.history.mockReturnValue({ isLoading: false, isUnavailable: true });
    const markup = renderToStaticMarkup(
      <DelegatedConversationPanel
        open
        onClose={() => {}}
        spaceId="space"
        childSessionId="purged-child"
        agentName="Legal"
        callerName="Sales"
        snapshot={{ status: "copied", messages: MESSAGES.map((message) => ({ ...message, session_id: "fork" })) }}
      />,
    );
    expect(markup).toContain("Check the clause");
    expect(markup).toContain("The clause is fine.");
    expect(markup).not.toContain("rework.delegatedConversation.unavailable");
    expect(mocks.getSession.mock.calls[0][1].skip).toBe(true);
    expect(mocks.history.mock.calls[0][0].sessionId).toBeNull();
  });

  it("keeps model identity, copied links and read-only replies after the source is gone", () => {
    mocks.getSession.mockReturnValue({ isError: true, isFetching: false });
    mocks.history.mockReturnValue({ isLoading: false, isUnavailable: true });
    const reply = (exchange: string, rank: number, model: string): ChatMessage => ({
      ...MESSAGES[1],
      session_id: "fork",
      exchange_id: exchange,
      rank,
      metadata: { model_choice: { source_id: "source", upstream_model_id: model } },
    });
    const markup = renderToStaticMarkup(
      <DelegatedConversationPanel
        open
        onClose={() => {}}
        spaceId="space"
        childSessionId="purged-child"
        agentName="Legal"
        callerName="Sales"
        snapshot={{
          status: "copied",
          messages: [reply("first", 0, "first-model"), reply("second", 1, "second-model")],
          links: { "0": { "/source": "/first-copy" }, "1": { "/source": "/second-copy" } },
        }}
      />,
    );
    expect(markup).toContain('data-model="first-model | source"');
    expect(markup.match(/data-read-only="true"/g)).toHaveLength(2);
    expect(markup).toContain('data-file-link="/first-copy"');
    expect(markup).toContain('data-file-link="/second-copy"');
    expect(mocks.getSession.mock.calls[0][1].skip).toBe(true);
    expect(mocks.history.mock.calls[0][0].sessionId).toBeNull();
  });

  it.each(["partial", "unavailable"] as const)(
    "shows %s archived evidence explicitly without falling back to the source",
    (status) => {
      mocks.getSession.mockReturnValue({ isError: false, isFetching: false });
      mocks.history.mockReturnValue({ isLoading: false, isUnavailable: false });
      const markup = renderToStaticMarkup(
        <DelegatedConversationPanel
          open
          onClose={() => {}}
          spaceId="space"
          childSessionId="old-child"
          agentName="Legal"
          callerName="Sales"
          snapshot={{ status, messages: status === "partial" ? MESSAGES : [] }}
        />,
      );
      expect(markup).toContain(`rework.delegatedConversation.${status}`);
      expect(mocks.history.mock.calls[0][0].sessionId).toBeNull();
    },
  );
});
