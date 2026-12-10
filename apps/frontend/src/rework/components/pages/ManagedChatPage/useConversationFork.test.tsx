// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useConversationFork } from "./useConversationFork";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({ create: vi.fn(), navigate: vi.fn(), refetch: vi.fn(), showError: vi.fn() }));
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
  useListConversationForkAnchorsQuery: () => ({ currentData: ["checkpoint"], refetch: mocks.refetch }),
  useRetryConversationForkMutation: () => [vi.fn(), { isLoading: false }],
}));

describe("useConversationFork navigation", () => {
  let root: Root;
  let fork: ReturnType<typeof useConversationFork>["fork"];

  function SourceChat() {
    ({ fork } = useConversationFork(
      "team",
      "source",
      false,
      [
        {
          id: "reply",
          role: "assistant",
          forkExchangeId: "checkpoint",
          text: "Reply",
          isStreaming: false,
          traceMessages: [],
          sources: [],
          uiParts: [],
        },
      ],
      false,
    ));
    return null;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    window.history.replaceState(null, "", "/chat?session=source");
    root = createRoot(document.createElement("div"));
    act(() => root.render(<SourceChat />));
  });

  afterEach(() => {
    act(() => root.unmount());
    window.history.replaceState(null, "", "/");
  });

  it("opens the new branch when the sender is still viewing the source", async () => {
    mocks.create.mockReturnValueOnce({
      unwrap: () => Promise.resolve({ session_id: "new-fork", agent_instance_id: "agent" }),
    });
    await act(() => fork("checkpoint"));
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
      remaining = fork("checkpoint");
    });
    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ sessionId: "source" }));

    // The URL already changed while the chat still has the outgoing render.
    window.history.pushState(null, "", "/chat?session=other");
    await act(async () => {
      resolve({ session_id: "new-fork", agent_instance_id: "agent" });
      await remaining;
    });
    expect(mocks.navigate).not.toHaveBeenCalled();
  });

  it("ignores a click from the outgoing chat after the URL changes", async () => {
    window.history.pushState(null, "", "/chat?session=other");
    await act(() => fork("checkpoint"));
    expect(mocks.create).not.toHaveBeenCalled();
  });
});
