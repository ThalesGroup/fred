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

import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let actor = "alice";
vi.mock("../../../../../security/KeycloakService", () => ({ KeyCloakService: { GetSessionIdentity: () => actor } }));
vi.mock("./ConversationSearchDialog", () => ({
  ConversationSearchDialog: ({ spaceId }: { spaceId: string }) => <div data-search-space={spaceId} />,
}));
const defaultSession = {
  session_id: "saved",
  agent_instance_id: "agent-1",
  title: "Preserved conversation",
  agent_display_name: "Preserved assistant",
  agent_deleted: false,
};
let sessions: (typeof defaultSession)[] | undefined;
let loading = false;
let error: { status: number } | undefined;
const readSessions = vi.hoisted(() => vi.fn());
vi.mock("../../../../../hooks/useFrontendProperties", () => ({
  useFrontendProperties: () => ({ agentsNicknameSingular: "" }),
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
const navigate = vi.hoisted(() => vi.fn());
const deleteConversation = vi.hoisted(() => vi.fn());
const location = { pathname: "/team/team-1/managed-chat/agent-1", search: "?session=saved" };
vi.mock("react-router-dom", () => ({ useNavigate: () => navigate, useLocation: () => location }));
vi.mock("@core/hooks/useDeleteConversation", () => ({ useDeleteConversation: () => deleteConversation }));
vi.mock("@shared/molecules/ConfirmationDialog/ConfirmationDialogProvider", () => ({
  useConfirmationDialog: () => ({ showConfirmationDialog: vi.fn() }),
}));
vi.mock("../../../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  useListSessionsQuery: (args: unknown, options: unknown) => {
    readSessions(args, options);
    return { currentData: sessions, isFetching: loading, error, isError: !!error, refetch: vi.fn() };
  },
  useDeleteSessionMutation: () => [vi.fn()],
}));
vi.mock("./ChatListItem/ChatListItem.tsx", () => ({
  ChatListItem: (props: {
    href: string;
    label: string;
    agentName?: string;
    agentTooltipName?: string;
    agentDeleted?: boolean;
    onDelete: React.MouseEventHandler;
  }) => (
    <a href={props.href} data-agent-deleted={props.agentDeleted} data-agent-tooltip-name={props.agentTooltipName}>
      {props.label} - {props.agentName}
      <button onClick={props.onDelete}>Delete</button>
    </a>
  ),
}));
import ChatList from "./ChatList";

beforeEach(() => {
  actor = "alice";
  sessions = [{ ...defaultSession }];
  loading = false;
  error = undefined;
  readSessions.mockClear();
});

it("uses the canonical space and keeps a deleted agent's saved conversation navigable", () => {
  sessions = [{ ...defaultSession, agent_deleted: true }];
  const html = renderToStaticMarkup(<ChatList teamId="team-1" spaceId="space-1" />);
  expect(readSessions).toHaveBeenCalledWith({ spaceId: "space-1" }, expect.objectContaining({ skip: false }));
  expect(html).toContain("Preserved conversation");
  expect(html).toContain("Preserved assistant");
  expect(html).toContain('data-agent-deleted="true"');
  expect(html).toContain("/team/team-1/managed-chat/agent-1?session=saved");
});

it("uses the live name and deletion fact returned with the current session", () => {
  sessions = [{ ...defaultSession, agent_display_name: "Current assistant" }];
  const html = renderToStaticMarkup(<ChatList teamId="team-2" spaceId="space-2" />);
  expect(html).toContain("Current assistant");
  expect(html).not.toContain('data-agent-deleted="true"');
});

it("shows loading rather than inferring deletion from an unresolved read", () => {
  sessions = undefined;
  loading = true;
  const html = renderToStaticMarkup(<ChatList teamId="team-1" spaceId="space-1" />);
  expect(html).toContain("rework.sidebar.chatList.loading");
  expect(html).not.toContain('data-agent-deleted="true"');
});

it("keeps the list without a loading row during a refetch", () => {
  loading = true;
  const html = renderToStaticMarkup(<ChatList teamId="team-1" spaceId="space-1" />);
  expect(html).toContain("Preserved conversation");
  expect(html).not.toContain("rework.sidebar.chatList.loading");
});

it("keeps the list through a failed poll", () => {
  error = { status: 503 };
  const html = renderToStaticMarkup(<ChatList teamId="team-1" spaceId="space-1" />);
  expect(html).toContain("Preserved conversation");
  expect(html).not.toContain("chatbot.historyUnavailable");
});

it("shows the unavailable state when a failed read left no data", () => {
  sessions = undefined;
  error = { status: 503 };
  const html = renderToStaticMarkup(<ChatList teamId="team-1" spaceId="space-1" />);
  expect(html).toContain("chatbot.historyUnavailable");
});

it("hides retained session metadata after a refused read", () => {
  sessions = [{ ...defaultSession, agent_deleted: true }];
  error = { status: 403 };
  const html = renderToStaticMarkup(<ChatList teamId="team-1" spaceId="space-1" />);
  expect(html).not.toContain("Preserved conversation");
  expect(html).not.toContain("Preserved assistant");
  expect(html).not.toContain('data-agent-deleted="true"');
  expect(html).toContain("chatbot.historyUnavailable");
});

it("does not use a legacy team id as authority when the space is unresolved", () => {
  const html = renderToStaticMarkup(<ChatList teamId="team-1" />);
  expect(readSessions).toHaveBeenCalledWith({ spaceId: "" }, expect.objectContaining({ skip: true }));
  expect(html).not.toContain("Preserved conversation");
});

it("groups by agent identity while preserving distinct live and deleted names", () => {
  sessions = [
    { ...defaultSession, title: "Deleted conversation", agent_display_name: "Same name", agent_deleted: true },
    {
      ...defaultSession,
      session_id: "other",
      agent_instance_id: "live",
      title: "Live conversation",
      agent_display_name: "Same name",
    },
  ];
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  try {
    act(() => root.render(<ChatList teamId="team-1" spaceId="space-1" />));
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
  }
});

it.each(["saved", "other"])("navigates after deletion only for the selected session (%s)", (selected) => {
  location.search = `?session=${selected}`;
  navigate.mockClear();
  deleteConversation.mockClear();
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() => root.render(<ChatList teamId="team-1" spaceId="space-1" />));
  act(() => container.querySelector<HTMLButtonElement>("a button")!.click());
  expect(deleteConversation).toHaveBeenCalledWith("saved", "agent-1", "Preserved conversation", expect.any(Function));
  expect(navigate).not.toHaveBeenCalled();
  act(() => deleteConversation.mock.calls[0][3]());
  expect(navigate).toHaveBeenCalledTimes(selected === "saved" ? 1 : 0);
  act(() => root.unmount());
});

it("places search after grouping and clears its dialog when space or person changes", () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  const open = () => host.querySelector<HTMLButtonElement>('[data-tour="conversation-search"]')!;
  try {
    act(() => root.render(<ChatList teamId="team-1" spaceId="space-1" />));
    const buttons = [...host.querySelectorAll("button[aria-label]")];
    expect(buttons.indexOf(open())).toBe(
      buttons.findIndex((button) => button.getAttribute("aria-label") === "rework.sidebar.chatList.groupByAgent") + 1,
    );
    act(() => open().click());
    expect(host.querySelector("[data-search-space]")?.getAttribute("data-search-space")).toBe("space-1");
    act(() => root.render(<ChatList teamId="team-2" spaceId="space-2" />));
    expect(host.querySelector("[data-search-space]")).toBeNull();
    act(() => open().click());
    actor = "bob";
    act(() => root.render(<ChatList teamId="team-2" spaceId="space-2" />));
    expect(host.querySelector("[data-search-space]")).toBeNull();
    act(() => root.render(<ChatList teamId="unresolved" />));
    expect(open()).toBeNull();
  } finally {
    act(() => root.unmount());
  }
});
