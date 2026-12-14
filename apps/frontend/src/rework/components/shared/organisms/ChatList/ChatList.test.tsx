// @vitest-environment happy-dom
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

import { act, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { abortTurn } from "@core/hooks/backgroundTurns";

vi.mock("@core/hooks/backgroundTurns", { spy: true });

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const defaultSessions = [
  {
    session_id: "saved",
    agent_instance_id: "agent-1",
    title: "Preserved conversation",
    agent_display_name: "Preserved assistant",
  },
];
let sessions = defaultSessions;
let agents: { agent_instance_id: string; display_name: string }[] | undefined;
let success = true;
let error = false;
const removeSession = vi.fn();
const searchConversations = vi.fn();
const refreshConsent = vi.fn();
let consent: { grant_id: string; cutoff: { turn_number: number } } | undefined;
vi.mock("../../../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  useGetTraceConsentQuery: () => ({
    currentData: { consent },
    isSuccess: true,
    refetch: refreshConsent,
  }),
}));
vi.mock("../../../../../hooks/useFrontendProperties", () => ({
  useFrontendProperties: () => ({ agentsNicknameSingular: "", agentIconName: "smart_toy" }),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: { count?: number }) => (values?.count == null ? key : `${key} ${values.count}`),
    i18n: { language: "en" },
  }),
}));
vi.mock("react-router-dom", () => ({
  useNavigate: () => vi.fn(),
  Link: ({ to, ...props }: ComponentProps<"a"> & { to: string }) => <a href={to} {...props} />,
}));
vi.mock("@shared/molecules/ConfirmationDialog/ConfirmationDialogProvider", () => ({
  useConfirmationDialog: () => ({ showConfirmationDialog: vi.fn() }),
}));
vi.mock("../../../../../slices/controlPlane/controlPlaneOpenApi", () => ({
  useGetTeamSessionsControlPlaneV1TeamsTeamIdSessionsGetQuery: () => ({
    currentData: sessions,
    isLoading: false,
  }),
  useGetTeamAgentInstancesControlPlaneV1TeamsTeamIdAgentInstancesGetQuery: () => ({
    currentData: agents,
    isSuccess: success,
    isError: error,
    refetch: vi.fn(),
  }),
  useDeleteTeamSessionControlPlaneV1TeamsTeamIdSessionsSessionIdDeleteMutation: () => [removeSession, {}],
  useSearchConversationsMutation: () => [searchConversations, {}],
}));
vi.mock("./ChatListItem/ChatListItem.tsx", () => ({
  ChatListItem: (props: {
    href: string;
    label: string;
    agentName?: string;
    agentTooltipName?: string;
    agentDeleted?: boolean;
  }) => (
    <a href={props.href} data-agent-deleted={props.agentDeleted} data-agent-tooltip-name={props.agentTooltipName}>
      {props.label} - {props.agentName}
    </a>
  ),
}));
import ChatList from "./ChatList";
import { ConversationSearchDialog } from "./ConversationSearchDialog";
import { DeleteChatDialog } from "./DeleteChatDialog";
import type { ConversationSearchResponse } from "../../../../../slices/controlPlane/controlPlaneOpenApi";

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

describe("ChatList deleted agents", () => {
  it("keeps the saved conversation navigable and labels a confirmed deleted agent", () => {
    agents = [];
    success = true;
    error = false;
    const html = renderToStaticMarkup(<ChatList teamId="team-1" canSearch />);
    expect(html).toContain("Preserved conversation");
    expect(html).toContain("Preserved assistant");
    expect(html).toContain('data-agent-deleted="true"');
    expect(html).toContain("/team/team-1/managed-chat/agent-1?session=saved");
  });
  it.each([
    [undefined, false, false],
    [[], false, true],
  ] as const)("does not label unresolved or failed catalog reads as deletion (%s)", (data, resolved, failed) => {
    agents = data;
    success = resolved;
    error = failed;
    const html = renderToStaticMarkup(<ChatList teamId="team-1" canSearch />);
    expect(html).toContain("Preserved assistant");
    expect(html).not.toContain('data-agent-deleted="true"');
  });
  it("returns to a live agent label once the next team's catalog resolves", () => {
    agents = [{ agent_instance_id: "agent-1", display_name: "Assistant" }];
    success = true;
    error = false;
    const html = renderToStaticMarkup(<ChatList teamId="team-2" canSearch />);
    expect(html).toContain("Assistant");
    expect(html).not.toContain('data-agent-deleted="true"');
  });
});

it("groups by agent identity while preserving distinct live and deleted names", () => {
  agents = [{ agent_instance_id: "live", display_name: "Same name" }];
  success = true;
  error = false;
  sessions = [
    {
      session_id: "saved",
      agent_instance_id: "agent-1",
      title: "Deleted conversation",
      agent_display_name: "Same name",
    },
    { session_id: "other", agent_instance_id: "live", title: "Live conversation", agent_display_name: "Old live name" },
  ];
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  try {
    act(() => root.render(<ChatList teamId="team-1" canSearch />));
    act(() =>
      container.querySelector<HTMLButtonElement>('button[aria-label="rework.sidebar.chatList.groupByAgent"]')!.click(),
    );
    const headers = container.querySelectorAll('[class*="groupHeader"]');
    expect(headers).toHaveLength(2);
    expect([...headers].map((header) => header.textContent)).toEqual([
      "Same name chatbot.deletedAgentSuffix",
      "Same name",
    ]);
    expect(container.querySelectorAll('[class*="groupHeader"][data-agent-deleted="true"]')).toHaveLength(1);
    expect(container.querySelector('a[data-agent-deleted="true"]')?.getAttribute("data-agent-tooltip-name")).toBe(
      "Same name",
    );
    expect(container.textContent).toContain("Deleted conversation");
    expect(container.textContent).toContain("Live conversation");
  } finally {
    act(() => root.unmount());
    container.remove();
    sessions = defaultSessions;
  }
});

it("searches the active space, opens matching chats, and drops results on space change", async () => {
  vi.useFakeTimers();
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const firstCursor = { created_at: "2026-12-11T09:00:00Z", session_id: "first" };
  const resultPage = {
    results: [
      {
        session_id: "match-1",
        agent_instance_id: "agent-1",
        agent_display_name: "Historical assistant",
        title: "Found chat",
        role: "user",
        excerpt: "Échéance [A] puis échéance [a] et échéance A.",
        message_rank: 0,
        message_timestamp: "2026-12-10T07:25:00Z",
        matching_messages: 3,
      },
    ],
  };
  const abort = vi.fn();
  agents = [];
  searchConversations
    .mockReset()
    .mockReturnValueOnce({ unwrap: () => Promise.resolve({ results: [], next_page: firstCursor }), abort })
    .mockReturnValueOnce({ unwrap: () => Promise.resolve(resultPage), abort });
  let finishLateSearch: (page: typeof resultPage) => void = () => undefined;
  searchConversations.mockReturnValueOnce({
    unwrap: () =>
      new Promise<typeof resultPage>((resolve) => {
        finishLateSearch = resolve;
      }),
    abort,
  });
  const button = () => container.querySelector<HTMLButtonElement>('[data-tour="conversation-search"]')!;
  try {
    act(() => root.render(<ChatList teamId="personal-alice" canSearch />));
    act(() => button().click());
    await enterSearch("échéance [a]");
    await act(async () => vi.runOnlyPendingTimersAsync());
    expect(searchConversations).toHaveBeenNthCalledWith(1, {
      teamId: "personal-alice",
      conversationSearchRequest: { query: "échéance [a]", limit: 5 },
    });
    expect(searchConversations).toHaveBeenNthCalledWith(2, {
      teamId: "personal-alice",
      conversationSearchRequest: { query: "échéance [a]", before: firstCursor, limit: 5 },
    });
    const target = searchDialog()!.querySelector("a");
    expect(target?.getAttribute("href")).toBe("/team/personal-alice/managed-chat/agent-1?session=match-1&message=0");
    expect([...target!.querySelectorAll("strong")].map((match) => match.textContent)).toEqual([
      "Historical assistant",
      "Échéance [A]",
      "échéance [a]",
    ]);
    expect(target?.querySelector("time")?.dateTime).toBe("2026-12-10T07:25:00Z");
    expect(searchDialog()!.textContent).toContain("rework.sidebar.chatList.search.messageCount 3");
    act(() => target?.click());
    expect(searchDialog()).toBeNull();

    act(() => button().click());
    await enterSearch("Second");
    act(() => root.render(<ChatList teamId="team-2" canSearch />));
    expect(abort).toHaveBeenCalledOnce();
    await act(async () => finishLateSearch(resultPage));
    expect(searchDialog()).toBeNull();
    act(() => button().click());
    expect(searchDialog()?.textContent).not.toContain("Found chat");
    act(() => root.render(<ChatList teamId="team-2" canSearch={false} />));
    expect(searchDialog()).toBeNull();
    expect(button()).toBeNull();
  } finally {
    act(() => root.unmount());
    container.remove();
    document.getElementById("modal-portal")?.remove();
    vi.useRealTimers();
  }
});

const historyPage = (start: number, count: number, hasMore: boolean): ConversationSearchResponse => ({
  results: Array.from({ length: count }, (_, index) => ({
    session_id: `match-${start + index}`,
    agent_instance_id: "agent-1",
    title: `Chat ${start + index}`,
    role: "assistant",
    excerpt: "Voiture électrique",
    matching_messages: 2,
  })),
  next_page: hasMore ? { created_at: "2026-12-11T08:00:00Z", session_id: `cursor-${start}` } : undefined,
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
    act(() => root.render(<ConversationSearchDialog teamId="team-1" agentsById={new Map()} onClose={vi.fn()} />));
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
    expect(document.activeElement?.getAttribute("href")).toBe("/team/team-1/managed-chat/agent-1?session=match-6");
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
      Array.from({ length: 17 }, (_, index) => `/team/team-1/managed-chat/agent-1?session=match-${index + 1}`),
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
    act(() => root.render(<ConversationSearchDialog teamId="team-1" agentsById={new Map()} onClose={vi.fn()} />));
    await enterSearch("voiture");
    await act(async () => vi.runOnlyPendingTimersAsync());
    act(() => action("more")!.click());
    expect(searchDialog()!.querySelectorAll("li a")).toHaveLength(7);
    expect(searchDialog()!.textContent).toContain("rework.sidebar.chatList.search.addedCount 2");

    act(() => action("retry")!.click());
    await act(async () => vi.runOnlyPendingTimersAsync());
    expect(searchConversations).toHaveBeenLastCalledWith({
      teamId: "team-1",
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
    act(() => root.render(<ConversationSearchDialog teamId="team-1" agentsById={new Map()} onClose={vi.fn()} />));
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
    expect(searchDialog()!.querySelectorAll("button")).toHaveLength(1);
  } finally {
    act(() => root.unmount());
    container.remove();
    document.getElementById("modal-portal")?.remove();
    vi.useRealTimers();
  }
});

it.each([
  { label: "keep", option: 1, expected: "first-grant" },
  { label: "everyone", option: 0, expected: "first-grant" },
  { label: "confirm", option: undefined, expected: "unshared" },
])("requires a new choice when consent changes after choosing $label", async ({ label, option, expected }) => {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const onDeleted = vi.fn();
  const close = vi.fn();
  const render = () =>
    root.render(
      <DeleteChatDialog
        teamId="team-1"
        sessionId="saved"
        agentInstanceId="agent-1"
        label="Chat"
        onClose={close}
        onDeleted={onDeleted}
      />,
    );
  consent = option === undefined ? undefined : { grant_id: "first-grant", cutoff: { turn_number: 1 } };
  removeSession.mockClear().mockReturnValue({ unwrap: () => Promise.reject({ status: 409 }) });
  refreshConsent.mockClear();
  vi.mocked(abortTurn).mockClear();
  try {
    act(render);
    const radios = () => [...document.querySelectorAll<HTMLInputElement>('[role="alertdialog"] input[type="radio"]')];
    if (option !== undefined) act(() => radios()[option].click());
    const confirm = [...document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')].find(
      (button) => button.textContent === label,
    );
    await act(async () => confirm?.click());
    expect(abortTurn).not.toHaveBeenCalled();
    expect(removeSession).toHaveBeenCalledWith({
      teamId: "team-1",
      sessionId: "saved",
      keepSharedDiagnostics: label === "keep",
      expectedTraceGrantId: expected,
    });
    expect(refreshConsent).toHaveBeenCalledOnce();
    expect(onDeleted).not.toHaveBeenCalled();
    expect(document.querySelector("[role='alert']")?.textContent).toBe("consentChanged");
    consent = { grant_id: "second-grant", cutoff: { turn_number: 2 } };
    act(render);
    expect(radios().every((radio) => !radio.checked)).toBe(true);
  } finally {
    act(() => root.unmount());
    container.remove();
  }
});
