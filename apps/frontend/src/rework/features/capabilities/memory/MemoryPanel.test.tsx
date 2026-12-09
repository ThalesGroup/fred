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

// Members see the agent's active notes from the chat, read-only.

import type { PropsWithChildren } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  notes: [] as unknown[],
  proposals: [] as unknown[],
  args: [] as unknown[],
  editor: false,
  chatSpaceId: "space",
  sessionId: "session",
  ownerSpaceId: "space" as string | undefined,
  decide: vi.fn(),
  sessionError: undefined as { status: number } | undefined,
  refetchSession: vi.fn(),
  refetchMemory: vi.fn(),
}));

vi.mock("react-router-dom", () => ({
  useParams: () => ({ teamId: state.chatSpaceId, agentInstanceId: "agent" }),
  useSearchParams: () => [new URLSearchParams(state.sessionId ? { session: state.sessionId } : {})],
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string, options?: { user?: string }) => `${key}${options?.user ?? ""}` }),
}));
vi.mock("@shared/molecules/ChatSidePanel/ChatSidePanel", () => ({
  default: ({ open, children }: PropsWithChildren<{ open: boolean }>) => (open ? <div>{children}</div> : null),
}));
vi.mock("@core/hooks/useSpaceAccess", () => ({ useSpaceAccess: () => ({ offered: state.editor }) }));
vi.mock("@shared/molecules/Toast/ToastProvider", () => ({ useToast: () => ({ showError: vi.fn() }) }));
vi.mock("../../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  useMySpacesQuery: () => ({ currentData: [{ id: state.chatSpaceId, kind: "project" }] }),
  useGetSessionQuery: () => ({
    currentData: state.ownerSpaceId
      ? {
          space_id: state.chatSpaceId,
          agent_instance_id: "agent",
          agent_space_id: state.ownerSpaceId,
        }
      : undefined,
    error: state.sessionError,
    isError: Boolean(state.sessionError),
    refetch: state.refetchSession,
  }),
  useDecideAgentMemoryProposalMutation: () => [state.decide],
  useAgentMemoryQuery: (...args: unknown[]) => {
    state.args = args;
    return {
      currentData: { notes: state.notes, proposals: state.proposals },
      isLoading: false,
      isError: false,
      refetch: state.refetchMemory,
    };
  },
}));

const { MemoryPanel } = await import("./MemoryPanel");

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

const note = (id: string, content: string, forgottenAt: string | null = null) => ({
  note_id: id,
  content,
  created_by: "u-1",
  created_by_name: "Alice",
  created_at: "2026-12-07T10:00:00Z",
  revises_note_id: null,
  forgotten_at: forgottenAt,
});

const render = (open = true, draftAgentSpaceId?: string) =>
  act(() => root.render(<MemoryPanel open={open} onClose={vi.fn()} draftAgentSpaceId={draftAgentSpaceId} />));

beforeEach(() => {
  state.chatSpaceId = "space";
  state.sessionId = "session";
  state.ownerSpaceId = "space";
  state.editor = false;
  state.proposals = [];
  state.decide.mockReset();
  state.sessionError = undefined;
  state.refetchSession.mockReset();
  state.refetchMemory.mockReset();
  container = document.createElement("div");
  root = createRoot(container);
});
afterEach(() => act(() => root.unmount()));

it("lists the active notes only, with their author and no actions", () => {
  state.notes = [note("n1", "Short reports"), note("n2", "Old choice", "2026-12-07T11:00:00Z")];
  render();
  const items = [...container.querySelectorAll("li")];
  expect(items.map((item) => item.textContent)).toEqual([expect.stringContaining("Short reports")]);
  expect(items[0].textContent).toContain("capability.memory.manage.addedByAlice");
  expect(container.querySelector("button")).toBeNull();
});

it("says the memory is empty", () => {
  state.notes = [];
  render();
  expect(container.textContent).toBe("capability.memory.manage.titlecapability.memory.manage.empty");
});

it("does not fetch the memory while closed", () => {
  render(false);
  expect(state.args[1]).toMatchObject({ skip: true });
});

const pendingProposal = {
  proposal_id: "p1",
  kind: "remember",
  note_id: null,
  content: "Weekly report on Monday",
  proposed_by: "u-3",
  proposed_by_name: "Carol",
  proposed_at: "2026-12-07T10:00:00Z",
  decision: null,
};

it("shows pending proposals first, under their own title, marked as pending", () => {
  state.notes = [note("n1", "Short reports")];
  state.proposals = [
    pendingProposal,
    { proposal_id: "p0", kind: "remember", content: "Decided already", decision: "rejected" },
  ];
  render();
  const lists = [...container.querySelectorAll("ul")];
  expect(lists[0].getAttribute("aria-label")).toBe("capability.memory.proposal.pendingAria");
  expect(lists[0].querySelectorAll("li")).toHaveLength(1);
  expect(lists[0].textContent).toContain("Weekly report on Monday");
  expect(lists[0].textContent).toContain("capability.memory.proposal.pending");
  expect(container.textContent).toContain("capability.memory.proposal.panelTitle");
  expect(container.textContent).not.toContain("Decided already");
  // A member only sees the proposal waiting.
  expect(container.querySelector("button")).toBeNull();
  state.proposals = [];
});

it("lets an editor approve or reject a proposal from the panel", async () => {
  state.editor = true;
  state.proposals = [pendingProposal];
  state.decide.mockReturnValue({ unwrap: () => Promise.resolve() });
  render();
  const approve = container.querySelector<HTMLButtonElement>('[data-note-action="approve"]')!;
  await act(async () => approve.click());
  expect(state.decide).toHaveBeenCalledWith({
    spaceId: "space",
    agentInstanceId: "agent",
    proposalId: "p1",
    decideAgentMemoryProposalRequest: { decision: "approved" },
  });
  state.editor = false;
  state.proposals = [];
});

it("reads the inherited owner's memory without editor actions from the project", () => {
  state.chatSpaceId = "project";
  state.editor = true;
  state.proposals = [pendingProposal];
  state.notes = [note("n1", "Shared team fact")];
  render();
  expect(state.args[0]).toEqual({ spaceId: "space", agentInstanceId: "agent", includeForgotten: true });
  expect(container.textContent).toContain("Shared team fact");
  expect(container.textContent).toContain("capability.memory.readOnly");
  expect(container.querySelector("button")).toBeNull();
  expect(state.decide).not.toHaveBeenCalled();
});

it("waits for the canonical owner instead of fetching the conversation space", () => {
  state.chatSpaceId = "project";
  state.ownerSpaceId = undefined;
  render();
  expect(state.args[1]).toMatchObject({ skip: true });
  expect(container.querySelector("button")).toBeNull();
});

it.each(["space", "project"])("opens memory before the first message from %s", (chatSpaceId) => {
  state.sessionId = "";
  state.chatSpaceId = chatSpaceId;
  state.ownerSpaceId = undefined;
  state.editor = true;
  state.notes = [note("n1", "Shared team fact")];
  state.proposals = [pendingProposal];
  render(true, "space");
  expect(state.args[0]).toEqual({ spaceId: "space", agentInstanceId: "agent", includeForgotten: true });
  expect(state.args[1]).toMatchObject({ skip: false });
  expect(container.textContent).toContain("Shared team fact");
  expect(Boolean(container.querySelector("button"))).toBe(chatSpaceId === "space");
});

it.each([401, 403, 404])("shows a failed load after session refusal %s and retries the session", async (status) => {
  state.notes = [note("n1", "Cached memory")];
  render();
  state.sessionError = { status };
  render();
  expect(state.args[1]).toMatchObject({ skip: true });
  expect(container.textContent).toContain("capability.memory.manage.loadFailed");
  expect(container.textContent).not.toContain("capability.memory.manage.loading");
  expect(container.textContent).not.toContain("Cached memory");
  expect(state.refetchSession).not.toHaveBeenCalled();
  await act(async () => container.querySelector("button")!.click());
  expect(state.refetchSession).toHaveBeenCalledOnce();
  expect(state.refetchMemory).not.toHaveBeenCalled();
});

it("shows a failed load when the initial session request fails without cached data", async () => {
  state.ownerSpaceId = undefined;
  state.sessionError = { status: 500 };
  render();
  expect(container.textContent).toContain("capability.memory.manage.loadFailed");
  expect(container.textContent).not.toContain("capability.memory.manage.loading");
  await act(async () => container.querySelector("button")!.click());
  expect(state.refetchSession).toHaveBeenCalledOnce();
  expect(state.refetchMemory).not.toHaveBeenCalled();
});
