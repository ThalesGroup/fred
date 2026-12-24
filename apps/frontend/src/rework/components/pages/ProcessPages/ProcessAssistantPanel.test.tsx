// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const state = vi.hoisted(() => ({
  assistant: {} as { currentData?: unknown; isError?: boolean },
  create: vi.fn(),
  chat: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("../../../../security/KeycloakService", () => ({
  KeyCloakService: { GetSessionIdentity: () => "alice" },
}));
vi.mock("../../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  useMySpacesQuery: () => ({ currentData: [{ id: "team-1", kind: "team", name: "Team" }], isFetching: false }),
  useProcessAssistantGetQuery: () => state.assistant,
  useProcessAssistantCreateConversationMutation: () => [state.create, { isLoading: false }],
}));
vi.mock("../ManagedChatPage/ManagedChatPage", () => ({
  ManagedChatContent: (props: { agentInstanceId: string }) => {
    // The chat reads the history of the conversation in the address.
    state.chat({ ...props, search: useLocation().search });
    return (
      <div data-testid="chat">
        <textarea aria-label="composer" />
        {props.agentInstanceId}
      </div>
    );
  },
}));

import { ProcessAssistantPanel } from "./ProcessAssistantPanel";

let container: HTMLDivElement;
let root: Root;
let search = "";
function Location() {
  search = useLocation().search;
  return null;
}
beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  state.create.mockReset();
  state.chat.mockReset();
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const agent = { agent_instance_id: "assistant-1" };

async function render(open = true, entry = "/process", primary = false) {
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={[entry]}>
        <ProcessAssistantPanel
          spaceId="team-1"
          processId="p-1"
          open={open}
          primary={primary}
          onClose={() => {}}
          onBusyChange={() => {}}
        />
        <Location />
      </MemoryRouter>,
    ),
  );
}

it("offers editable examples in the main workspace and keeps the chat when the flow appears", async () => {
  state.assistant = { currentData: { agent, session_id: null } };
  await render(true, "/process", true);
  const chat = container.querySelector('[data-testid="chat"]');
  expect(chat).not.toBeNull();
  expect(container.querySelector('[role="separator"]')).toBeNull();
  expect(state.chat.mock.lastCall![0].embedded.starterPrompts).toHaveLength(4);
  expect(state.create).not.toHaveBeenCalled();
  await render();
  expect(container.querySelector('[data-testid="chat"]')).toBe(chat);
  expect(container.querySelector('[role="separator"]')).not.toBeNull();
  expect(state.chat.mock.lastCall![0].embedded.starterPrompts).toBeUndefined();
});

it("resumes the draft's latest conversation", async () => {
  state.assistant = { currentData: { agent, session_id: "s-latest" } };
  await render();
  expect(search).toBe("?session=s-latest");
  expect(state.create).not.toHaveBeenCalled();
  expect(container.querySelector('[data-testid="chat"]')?.textContent).toContain("assistant-1");
});

it("opens the conversation with the first message, as the chat page does", async () => {
  state.assistant = { currentData: { agent, session_id: null } };
  state.create.mockReturnValue({ unwrap: () => Promise.resolve({ session_id: "s-new" }) });
  await render();
  // No conversation exists before a message: the chat shows its empty state.
  expect(search).toBe("");
  expect(state.create).not.toHaveBeenCalled();
  const { embedded } = state.chat.mock.lastCall![0] as { embedded: { createSession: (sid: string) => unknown } };
  await embedded.createSession("s-new");
  expect(state.create).toHaveBeenCalledWith({
    spaceId: "team-1",
    createProcessConversationRequest: { session_id: "s-new", process_id: "p-1" },
  });
});

it("never hands the chat a conversation the draft does not store", async () => {
  // An earlier visit left a conversation in the address; the draft has none.
  state.assistant = { currentData: { agent, session_id: null } };
  await render(true, "/process?session=s-stale");
  expect(search).toBe("");
  expect(state.chat).toHaveBeenCalled();
  expect(state.chat.mock.calls.every(([props]) => props.search === "")).toBe(true);
  expect(container.textContent).not.toContain("unavailable");
});

it("folds without losing the conversation and takes the focus when it unfolds", async () => {
  state.assistant = { currentData: { agent, session_id: "s-latest" } };
  await render(false);
  const panel = container.querySelector("aside")!;
  expect(panel.hidden).toBe(true);
  await render(true);
  expect(panel.hidden).toBe(false);
  expect(state.chat).toHaveBeenCalled();
  expect(document.activeElement).toBe(container.querySelector("textarea"));
});

it("says when the assistant is unavailable", async () => {
  state.assistant = { isError: true };
  await render();
  expect(container.textContent).toContain("rework.processes.assistant.unavailable");
  expect(container.querySelector('[data-testid="chat"]')).toBeNull();
});

it("leaves on unmount without reporting the turn as finished", async () => {
  state.assistant = { currentData: { agent, session_id: "s-latest" } };
  const onBusyChange = vi.fn();
  const onLeave = vi.fn();
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={["/process"]}>
        <ProcessAssistantPanel spaceId="team-1" open onClose={() => {}} onBusyChange={onBusyChange} onLeave={onLeave} />
      </MemoryRouter>,
    ),
  );
  // A turn is running when the editor closes.
  const { embedded } = state.chat.mock.lastCall![0] as { embedded: { onBusyChange: (busy: boolean) => void } };
  act(() => embedded.onBusyChange(true));
  act(() => root.unmount());
  expect(onLeave).toHaveBeenCalledTimes(1);
  // A finished turn would reload the draft into a closed editor.
  expect(onBusyChange).not.toHaveBeenCalledWith(false);
  root = createRoot(container);
});
