// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { act, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vitest";
import type { ConversationSearchResponse } from "../../../../../slices/controlPlane/controlPlaneOpenApi";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const searchConversations = vi.hoisted(() => vi.fn());
let actor = "alice";
vi.mock("../../../../../security/KeycloakService", () => ({ KeyCloakService: { GetSessionIdentity: () => actor } }));
vi.mock("../../../../../slices/controlPlane/controlPlaneApi", () => ({
  sessionQueryArgs: (args: object) => ({ ...args, __cpSessionIdentity: actor }),
}));
vi.mock("../../../../../slices/controlPlane/controlPlaneOpenApi", () => ({
  useSearchSessionsMutation: () => [searchConversations],
}));
vi.mock("../../../../../hooks/useFrontendProperties", () => ({
  useFrontendProperties: () => ({ agentsNicknameSingular: "assistant", agentIconName: "smart_toy" }),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: { count?: number }) => (values?.count == null ? key : `${key} ${values.count}`),
    i18n: { language: "en" },
  }),
}));
vi.mock("react-router-dom", () => ({
  Link: ({ to, ...props }: ComponentProps<"a"> & { to: string }) => <a href={to} {...props} />,
}));
import { ConversationSearchDialog } from "./ConversationSearchDialog";
beforeEach(() => {
  actor = "alice";
});
const searchDialog = () => document.querySelector<HTMLElement>('[role="dialog"]');

async function enterSearch(value: string) {
  const input = searchDialog()!.querySelector<HTMLInputElement>("input")!;
  expect(document.activeElement).toBe(input);
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => vi.runOnlyPendingTimersAsync());
}

const historyPage = (start: number, count: number, hasMore: boolean): ConversationSearchResponse => ({
  results: Array.from({ length: count }, (_, index) => ({
    session_id: `match-${start + index}`,
    agent_instance_id: "agent-1",
    title: `Chat ${start + index}`,
    role: "assistant",
    excerpt: "Voiture électrique",
    matching_messages: 2,
    message_rank: start + index,
    message_timestamp: "2026-12-10T07:25:00Z",
    agent_display_name: "Assistant",
  })),
  next_page: hasMore ? { created_at: "2026-12-11T08:00:00Z", session_id: `cursor-${start}` } : null,
  timed_out: false,
  history_unavailable: false,
});

it("keeps one group ready with one backend request before each expansion", async () => {
  vi.useFakeTimers();
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const pages = [historyPage(1, 5, true), historyPage(6, 5, true), historyPage(11, 5, true), historyPage(16, 2, false)];
  searchConversations.mockReset();
  for (const page of pages) {
    searchConversations.mockReturnValueOnce({ unwrap: () => Promise.resolve(page), abort: vi.fn() });
  }
  const action = (name: string) =>
    [...searchDialog()!.querySelectorAll<HTMLButtonElement>("button")].find(
      (item) => item.textContent === `rework.sidebar.chatList.search.${name}`,
    );
  const visibleLinks = () => [...searchDialog()!.querySelectorAll("li a")].map((item) => item.getAttribute("href"));
  try {
    act(() => root.render(<ConversationSearchDialog spaceId="team-1" onClose={vi.fn()} />));
    expect(searchDialog()!.textContent).toContain("rework.sidebar.chatList.search.hint");
    await enterSearch("voiture");
    expect(visibleLinks()).toHaveLength(5);
    expect(searchConversations).toHaveBeenCalledTimes(1);
    expect(action("more")).toBeUndefined();
    expect(searchDialog()!.textContent).toContain("rework.sidebar.chatList.search.loadingMore");
    await act(async () => vi.runOnlyPendingTimersAsync());
    expect(visibleLinks()).toHaveLength(5);
    expect(searchConversations).toHaveBeenCalledTimes(2);
    expect(searchDialog()!.querySelector('[aria-live="polite"]')?.textContent).toContain(
      "rework.sidebar.chatList.search.matchCount 5",
    );

    act(() => action("more")!.click());
    expect(visibleLinks()).toHaveLength(10);
    expect(document.activeElement?.getAttribute("href")).toBe(
      "/team/team-1/managed-chat/agent-1?session=match-6&message=6",
    );
    expect(searchDialog()!.textContent).toContain("rework.sidebar.chatList.search.addedCount 5");
    expect(action("more")).toBeUndefined();
    await act(async () => vi.runOnlyPendingTimersAsync());
    expect(searchConversations).toHaveBeenCalledTimes(3);
    expect(searchDialog()!.textContent).not.toContain("rework.sidebar.chatList.search.end");

    act(() => action("more")!.click());
    expect(visibleLinks()).toHaveLength(15);
    await act(async () => vi.runOnlyPendingTimersAsync());
    await act(async () => action("more")!.click());
    expect(visibleLinks()).toEqual(
      Array.from(
        { length: 17 },
        (_, index) => `/team/team-1/managed-chat/agent-1?session=match-${index + 1}&message=${index + 1}`,
      ),
    );
    expect(searchConversations).toHaveBeenCalledTimes(pages.length);
    expect(searchConversations.mock.calls.slice(1).map(([args]) => args.conversationSearchRequest.before)).toEqual(
      pages.slice(0, -1).map((page) => page.next_page),
    );
    expect(searchDialog()!.textContent).toContain("rework.sidebar.chatList.search.messageCount 34");
    expect(searchDialog()!.querySelector('[role="status"]')?.textContent).toContain(
      "rework.sidebar.chatList.search.end",
    );
    expect(action("more")).toBeUndefined();
    expect(action("continue")).toBeUndefined();
  } finally {
    act(() => root.unmount());
    container.remove();
    document.getElementById("modal-portal")?.remove();
    vi.useRealTimers();
  }
});

it("reveals the partial lookahead on timeout and prepares five more on retry", async () => {
  vi.useFakeTimers();
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const partial = { ...historyPage(6, 2, true), timed_out: true };
  searchConversations.mockReset();
  for (const page of [historyPage(1, 5, true), partial, historyPage(8, 5, false)]) {
    searchConversations.mockReturnValueOnce({ unwrap: () => Promise.resolve(page), abort: vi.fn() });
  }
  const action = (name: string) =>
    [...searchDialog()!.querySelectorAll<HTMLButtonElement>("button")].find(
      (item) => item.textContent === `rework.sidebar.chatList.search.${name}`,
    );
  try {
    act(() => root.render(<ConversationSearchDialog spaceId="team-1" onClose={vi.fn()} />));
    await enterSearch("voiture");
    await act(async () => vi.runOnlyPendingTimersAsync());
    act(() => action("more")!.click());
    expect(searchDialog()!.querySelectorAll("li a")).toHaveLength(7);
    expect(searchDialog()!.textContent).toContain("rework.sidebar.chatList.search.addedCount 2");

    act(() => action("retry")!.click());
    await act(async () => vi.runOnlyPendingTimersAsync());
    expect(searchConversations).toHaveBeenLastCalledWith({
      __cpSessionIdentity: "alice",
      spaceId: "team-1",
      conversationSearchRequest: { query: "voiture", before: partial.next_page, limit: 5 },
    });
    expect(searchDialog()!.querySelectorAll("li a")).toHaveLength(7);
    act(() => action("more")!.click());
    expect(searchDialog()!.querySelectorAll("li a")).toHaveLength(12);
    expect(searchDialog()!.textContent).toContain("rework.sidebar.chatList.search.end");
  } finally {
    act(() => root.unmount());
    container.remove();
    document.getElementById("modal-portal")?.remove();
    vi.useRealTimers();
  }
});

it("retries a timeout without a cursor and announces an exhausted empty search", async () => {
  vi.useFakeTimers();
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  searchConversations
    .mockReset()
    .mockReturnValueOnce({ unwrap: () => Promise.resolve({ results: [], timed_out: true }), abort: vi.fn() })
    .mockReturnValueOnce({ unwrap: () => Promise.resolve({ results: [] }), abort: vi.fn() });
  try {
    act(() => root.render(<ConversationSearchDialog spaceId="team-1" onClose={vi.fn()} />));
    await enterSearch("voiture");
    expect(searchDialog()!.querySelector('[role="status"]')?.textContent).toContain(
      "rework.sidebar.chatList.search.timeout",
    );
    const retry = [...searchDialog()!.querySelectorAll<HTMLButtonElement>("button")].find(
      (item) => item.textContent === "rework.sidebar.chatList.search.retry",
    );
    act(() => retry!.click());
    await act(async () => vi.runOnlyPendingTimersAsync());
    expect(searchConversations).toHaveBeenCalledTimes(2);
    expect(searchConversations.mock.calls[0]).toEqual(searchConversations.mock.calls[1]);
    expect(searchDialog()!.querySelector('[role="status"]')?.textContent).toContain(
      "rework.sidebar.chatList.search.noMatches",
    );
    expect(searchDialog()!.textContent).not.toContain("rework.sidebar.chatList.search.retry");
  } finally {
    act(() => root.unmount());
    container.remove();
    document.getElementById("modal-portal")?.remove();
    vi.useRealTimers();
  }
});

async function withDialog(run: (root: ReturnType<typeof createRoot>) => Promise<void>) {
  vi.useFakeTimers();
  searchConversations.mockReset();
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  try {
    act(() => root.render(<ConversationSearchDialog spaceId="space-1" onClose={vi.fn()} />));
    await run(root);
  } finally {
    act(() => root.unmount());
    container.remove();
    document.getElementById("modal-portal")?.remove();
    vi.useRealTimers();
  }
}
const action = (name: string) =>
  [...searchDialog()!.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent === `rework.sidebar.chatList.search.${name}`,
  );
const queuePage = (page: ConversationSearchResponse) =>
  searchConversations.mockReturnValueOnce({ unwrap: async () => page, abort: vi.fn() });

it("traverses sparse empty pages, highlights literal Unicode and focuses the exact message link", async () => {
  await withDialog(async () => {
    queuePage(historyPage(0, 0, true));
    queuePage(historyPage(1, 0, true));
    const found = historyPage(2, 1, false);
    found.results[0].excerpt = "Échéance [A] puis échéance [a] et échéance A.";
    queuePage(found);
    await enterSearch("  échéance [a]  ");
    await act(async () => vi.runOnlyPendingTimersAsync());
    await act(async () => vi.runOnlyPendingTimersAsync());
    expect(searchConversations).toHaveBeenCalledTimes(3);
    expect(searchConversations.mock.calls[0][0]).toMatchObject({
      spaceId: "space-1",
      __cpSessionIdentity: "alice",
      conversationSearchRequest: { query: "échéance [a]", limit: 5 },
    });
    const link = searchDialog()!.querySelector("li a")!;
    expect(link.getAttribute("href")).toBe("/team/space-1/managed-chat/agent-1?session=match-2&message=2");
    expect([...link.querySelectorAll("strong")].map((node) => node.textContent)).toEqual([
      "Assistant",
      "Échéance [A]",
      "échéance [a]",
    ]);
    const input = searchDialog()!.querySelector("input")!;
    expect(input.getAttribute("aria-label")).toBe("rework.sidebar.chatList.search.field");
    act(() => input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })));
    expect(document.activeElement).toBe(link);
    expect(searchDialog()!.textContent).toContain("rework.sidebar.chatList.search.messageCount 2");
  });
});

it.each(["unavailable", "503"])(
  "keeps partial matches on %s and retries the unread cursor without a false total",
  async (failure) => {
    await withDialog(async () => {
      const first = historyPage(1, 5, true);
      queuePage(first);
      if (failure === "unavailable")
        queuePage({ ...historyPage(6, 0, true), next_page: first.next_page, history_unavailable: true });
      else
        searchConversations.mockReturnValueOnce({
          unwrap: async () => {
            throw { status: 503 };
          },
          abort: vi.fn(),
        });
      queuePage(historyPage(6, 2, false));
      await enterSearch("voiture");
      await act(async () => vi.runOnlyPendingTimersAsync());
      expect(searchDialog()!.querySelectorAll("li a")).toHaveLength(5);
      expect(searchDialog()!.textContent).not.toContain("search.end");
      expect(searchDialog()!.textContent).not.toContain("search.messageCount");
      act(() => action("retry")!.click());
      await act(async () => vi.runOnlyPendingTimersAsync());
      expect(searchConversations.mock.calls[2][0].conversationSearchRequest.before).toEqual(first.next_page);
      act(() => action("more")!.click());
      expect(searchDialog()!.querySelectorAll("li a")).toHaveLength(7);
      expect(searchDialog()!.textContent).toContain("search.messageCount 14");
    });
  },
);

it.each([401, 403, 404])("removes previously shown matches when the space is refused (%s)", async (status) => {
  await withDialog(async () => {
    queuePage(historyPage(1, 5, true));
    searchConversations.mockReturnValueOnce({
      unwrap: async () => {
        throw { status };
      },
      abort: vi.fn(),
    });
    await enterSearch("voiture");
    await act(async () => vi.runOnlyPendingTimersAsync());
    expect(searchDialog()!.querySelectorAll("li a")).toHaveLength(0);
    expect(searchDialog()!.textContent).toContain("search.scopeUnavailable");
    expect(action("more")).toBeUndefined();
  });
});

it("bounds repeated cursors instead of repeatedly fetching the same empty batch", async () => {
  await withDialog(async () => {
    const page = historyPage(1, 0, true);
    queuePage(page);
    queuePage(page);
    await enterSearch("voiture");
    await act(async () => vi.runOnlyPendingTimersAsync());
    await act(async () => vi.runOnlyPendingTimersAsync());
    expect(searchConversations).toHaveBeenCalledTimes(2);
    expect(searchDialog()!.textContent).toContain("search.timeout");
    expect(searchDialog()!.textContent).not.toContain("search.noMatches");
  });
});

it.each(["query", "clear", "identity", "unmount"])(
  "cancels or ignores an in-flight response after %s changes",
  async (change) => {
    await withDialog(async (root) => {
      let resolve!: (page: ConversationSearchResponse) => void;
      const abort = vi.fn();
      searchConversations.mockReturnValueOnce({
        unwrap: () =>
          new Promise<ConversationSearchResponse>((done) => {
            resolve = done;
          }),
        abort,
      });
      await enterSearch("voiture");
      if (change === "identity") actor = "bob";
      else if (change === "unmount") act(() => root.render(null));
      else {
        const input = searchDialog()!.querySelector("input")!;
        act(() => {
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
            input,
            change === "clear" ? "" : "new query",
          );
          input.dispatchEvent(new Event("input", { bubbles: true }));
        });
      }
      await act(async () => resolve(historyPage(1, 1, false)));
      expect(searchDialog()?.textContent ?? "").not.toContain("Chat 1");
      if (change !== "identity") expect(abort).toHaveBeenCalledOnce();
    });
  },
);
