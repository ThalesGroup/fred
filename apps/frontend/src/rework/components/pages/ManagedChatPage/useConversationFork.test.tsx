// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ThreadMessage } from "@rework/types/thread";
import { useConversationFork } from "./useConversationFork";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
  anchors: ["checkpoint"],
  create: vi.fn(),
  navigate: vi.fn(),
  refetch: vi.fn(),
  showError: vi.fn(),
}));
vi.mock("react-router-dom", () => ({
  useLocation: () => ({ key: "source-visit" }),
  useNavigate: () => mocks.navigate,
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@core/hooks/useBackgroundTurnNotifications", () => ({
  conversationHref: (_teamId: string, _agentId: string, sessionId: string) => `?session=${sessionId}`,
}));
vi.mock("@core/hooks/crossSessionRefresh", () => ({ useRefetchOnWindowFocus: () => {} }));
vi.mock("@shared/molecules/Toast/ToastProvider", () => ({ useToast: () => ({ showError: mocks.showError }) }));
vi.mock("../../../../slices/controlPlane/controlPlaneOpenApi", () => ({
  useCreateConversationForkMutation: () => [mocks.create],
  useListConversationForkAnchorsQuery: () => ({ currentData: mocks.anchors, refetch: mocks.refetch }),
  useRetryConversationForkMutation: () => [vi.fn(), { isLoading: false }],
}));

describe("useConversationFork navigation", () => {
  let root: Root;
  let api: ReturnType<typeof useConversationFork>;
  const reply = (id: string, isStreaming = false): ThreadMessage => ({
    id,
    role: "assistant",
    forkExchangeId: id,
    text: "Reply",
    isStreaming,
    traceMessages: [],
    sources: [],
    uiParts: [],
  });
  const first = reply("checkpoint");
  function SourceChat({
    messages = [first],
    running = false,
    session = "source",
  }: {
    messages?: ThreadMessage[];
    running?: boolean;
    session?: string;
  }) {
    api = useConversationFork("team", session, false, messages, running);
    return null;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.anchors = ["checkpoint"];
    window.history.replaceState(null, "", "/chat?session=source");
    root = createRoot(document.createElement("div"));
    act(() => root.render(<SourceChat />));
  });

  afterEach(() => {
    act(() => root.unmount());
    vi.useRealTimers();
    window.history.replaceState(null, "", "/");
  });

  it("runs /fork against the exact last reply", async () => {
    mocks.anchors = ["last", "checkpoint"];
    act(() => root.render(<SourceChat messages={[first, reply("last")]} />));
    mocks.create.mockReturnValueOnce({ unwrap: async () => ({ session_id: "branch", agent_instance_id: "agent" }) });
    await act(async () => api.forkLatest());
    expect(mocks.create).toHaveBeenCalledWith(
      expect.objectContaining({
        createConversationForkRequest: expect.objectContaining({ exchange_id: "last" }),
      }),
    );
    expect(mocks.navigate).toHaveBeenCalledWith("?session=branch");
  });

  it("waits for pending input and the final reply's checkpoint, then forks once", async () => {
    vi.useFakeTimers();
    const pending: ThreadMessage = { ...first, role: "user", steeringState: "pending", forkExchangeId: undefined };
    act(() => root.render(<SourceChat running messages={[first, reply("middle", true), pending]} />));
    act(() => api.forkLatest());
    expect(api.queued).toBe(true);
    mocks.anchors = ["checkpoint", "middle"];
    act(() =>
      root.render(<SourceChat messages={[first, reply("middle"), { ...pending, steeringSubmitting: true }]} />),
    );
    act(() => {
      vi.advanceTimersByTime(6000);
    });
    expect(api.queued).toBe(true);
    act(() => root.render(<SourceChat messages={[first, reply("middle"), pending]} />));
    act(() => root.render(<SourceChat running messages={[first, reply("middle"), reply("last", true)]} />));
    act(() => {
      vi.advanceTimersByTime(6000);
    });
    act(() => root.render(<SourceChat messages={[first, reply("middle"), reply("last")]} />));
    act(() => {
      vi.advanceTimersByTime(600);
    });
    expect(mocks.refetch).toHaveBeenCalled();
    expect(mocks.create).not.toHaveBeenCalled();
    mocks.anchors = ["checkpoint", "middle", "last"];
    mocks.create.mockReturnValueOnce({ unwrap: async () => ({ session_id: "branch", agent_instance_id: "agent" }) });
    await act(async () => root.render(<SourceChat messages={[first, reply("middle"), reply("last")]} />));
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(mocks.create.mock.calls[0][0].createConversationForkRequest.exchange_id).toBe("last");
    expect(mocks.showError).not.toHaveBeenCalled();
    expect(api.queued).toBe(false);
  });

  it("distinguishes a final reply from an earlier reply in the same exchange", async () => {
    const interim = { ...reply("shared"), id: "shared:assistant" };
    const final = { ...reply("shared"), id: "shared:after-steer-reply:3:assistant" };
    act(() => root.render(<SourceChat running messages={[first, interim]} />));
    act(() => api.forkLatest());
    mocks.anchors = ["checkpoint", "shared"];
    mocks.create.mockReturnValueOnce({ unwrap: async () => ({ session_id: "branch", agent_instance_id: "agent" }) });
    await act(async () => root.render(<SourceChat messages={[first, interim, final]} />));
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(mocks.create.mock.calls[0][0].createConversationForkRequest.exchange_id).toBe("shared");
  });

  it.each(["cancel", "leave", "failed"])("drops the queued command on %s without using an earlier reply", (reason) => {
    act(() => root.render(<SourceChat running messages={[first, reply("next", true)]} />));
    act(() => api.forkLatest());
    if (reason === "cancel") act(() => api.cancelQueuedFork());
    mocks.anchors = ["checkpoint", "next"];
    act(() =>
      root.render(
        <SourceChat
          session={reason === "leave" ? "other" : "source"}
          messages={reason === "failed" ? [first] : [first, reply("next")]}
        />,
      ),
    );
    expect(api.queued).toBe(false);
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("reports an unavailable checkpoint instead of silently forking an older answer", () => {
    vi.useFakeTimers();
    act(() => root.render(<SourceChat messages={[first, reply("unsupported")]} />));
    act(() => api.forkLatest());
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(mocks.showError).toHaveBeenCalledWith({ summary: "chatbot.fork.noReply" });
    expect(mocks.create).not.toHaveBeenCalled();
    expect(api.queued).toBe(false);
  });

  it("opens the new branch when the sender is still viewing the source", async () => {
    mocks.create.mockReturnValueOnce({
      unwrap: () => Promise.resolve({ session_id: "new-fork", agent_instance_id: "agent" }),
    });
    await act(() => api.fork("checkpoint"));
    expect(mocks.navigate).toHaveBeenCalledWith("?session=new-fork");
  });

  it("keeps the conversation already selected in the browser when the fork response arrives", async () => {
    type Target = { session_id: string; agent_instance_id: string };
    let resolve!: (target: Target) => void;
    const request = new Promise<Target>((done) => {
      resolve = done;
    });
    mocks.create.mockReturnValueOnce({ unwrap: () => request });
    let remaining: Promise<void> | undefined;
    act(() => {
      remaining = api.fork("checkpoint");
    });
    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ sessionId: "source" }));
    expect(api.busy).toBe(true);

    window.history.pushState(null, "", "/chat?session=other");
    act(() => root.render(<SourceChat session="other" />));
    expect(api.busy).toBe(false);
    mocks.create.mockReturnValueOnce({
      unwrap: async () => ({ session_id: "other-branch", agent_instance_id: "agent" }),
    });
    await act(() => api.fork("checkpoint"));
    expect(mocks.navigate).toHaveBeenCalledExactlyOnceWith("?session=other-branch");
    mocks.navigate.mockClear();
    await act(async () => {
      resolve({ session_id: "new-fork", agent_instance_id: "agent" });
      await remaining;
    });
    expect(mocks.navigate).not.toHaveBeenCalled();
  });

  it("ignores a click from the outgoing chat after the URL changes", async () => {
    window.history.pushState(null, "", "/chat?session=other");
    await act(() => api.fork("checkpoint"));
    expect(mocks.create).not.toHaveBeenCalled();
  });
});
