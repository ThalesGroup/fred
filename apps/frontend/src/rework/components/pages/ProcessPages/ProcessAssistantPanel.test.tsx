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
  ManagedChatContent: (props: { agentInstanceId: string; embedded: { header: React.ReactNode } }) => {
    state.chat(props);
    return (
      <div data-testid="chat">
        {props.embedded.header}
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

async function render(entry = "/process") {
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={[entry]}>
        <ProcessAssistantPanel spaceId="team-1" processId="p-1" onClose={() => {}} onBusyChange={() => {}} />
        <Location />
      </MemoryRouter>,
    ),
  );
}

it("resumes the draft's latest conversation", async () => {
  state.assistant = { currentData: { agent, session_id: "s-latest" } };
  await render();
  expect(search).toBe("?session=s-latest");
  expect(state.create).not.toHaveBeenCalled();
  expect(container.querySelector('[data-testid="chat"]')?.textContent).toContain("assistant-1");
});

it("starts a conversation when the draft has none", async () => {
  state.assistant = { currentData: { agent, session_id: null } };
  state.create.mockReturnValue({ unwrap: () => Promise.resolve({ session_id: "s-new" }) });
  await render();
  expect(state.create).toHaveBeenCalledWith({
    spaceId: "team-1",
    createProcessConversationRequest: { process_id: "p-1" },
  });
  expect(search).toBe("?session=s-new");
});

it("says when the assistant is unavailable", async () => {
  state.assistant = { isError: true };
  await render();
  expect(container.textContent).toContain("rework.processes.assistant.unavailable");
  expect(container.querySelector('[data-testid="chat"]')).toBeNull();
});
