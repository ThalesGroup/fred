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

// Memory belongs to the session's agent, independently of its current catalogue visibility.

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  sessionId: "session-1",
  draftAgentSpaceId: undefined as string | undefined,
  session: undefined as
    | {
        space_id: string;
        agent_instance_id: string;
        agent_space_id: string | null;
        agent_disabled?: boolean;
        parent_session_id?: string | null;
      }
    | undefined,
  error: undefined as { status: number } | undefined,
  query: vi.fn(),
  refetch: vi.fn(),
}));

vi.mock("react-router-dom", () => ({
  useParams: () => ({ teamId: "project-1", agentInstanceId: "agent-1" }),
  useSearchParams: () => [new URLSearchParams(state.sessionId ? { session: state.sessionId } : {})],
}));
vi.mock("../../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  useMySpacesQuery: () => ({ currentData: [{ id: "project-1", kind: "project" }] }),
  useGetSessionQuery: (args: unknown, options: { skip: boolean }) => {
    state.query(args, options);
    return { currentData: state.session, error: state.error, isError: Boolean(state.error), refetch: state.refetch };
  },
}));

const { useChatAgentScope } = await import("./useChatAgentScope");

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let root: ReturnType<typeof createRoot>;
let scope: ReturnType<typeof useChatAgentScope> | undefined;

function Probe() {
  scope = useChatAgentScope(state.draftAgentSpaceId);
  return null;
}

beforeEach(() => {
  root = createRoot(document.createElement("div"));
  scope = undefined;
  state.draftAgentSpaceId = undefined;
  state.sessionId = "session-1";
  state.session = { space_id: "project-1", agent_instance_id: "agent-1", agent_space_id: "team-1" };
  state.error = undefined;
  state.query.mockClear();
});
afterEach(() => act(() => root.unmount()));

it("uses the session's own agent space", () => {
  state.session!.agent_space_id = "project-1";
  act(() => root.render(<Probe />));
  expect(scope).toMatchObject({ spaceId: "project-1", agentInstanceId: "agent-1", readOnly: false });
});

it("keeps the team memory scope when the inherited agent is disabled", () => {
  act(() => root.render(<Probe />));
  state.session = { ...state.session!, agent_disabled: true };
  act(() => root.render(<Probe />));
  expect(scope).toMatchObject({ spaceId: "team-1", agentInstanceId: "agent-1", readOnly: true });
  expect(state.query).toHaveBeenLastCalledWith(
    { spaceId: "project-1", sessionId: "session-1" },
    expect.objectContaining({ skip: false }),
  );
});

it.each([401, 403, 404])("removes the scope on session refusal %s even with cached data", (status) => {
  state.error = { status };
  state.draftAgentSpaceId = "project-1";
  act(() => root.render(<Probe />));
  expect(scope?.spaceId).toBeUndefined();
  expect(scope?.readOnly).toBe(true);
});

it.each(["space_id", "agent_instance_id"] as const)("rejects a session with a mismatched %s", (field) => {
  state.session![field] = "another";
  act(() => root.render(<Probe />));
  expect(scope?.spaceId).toBeUndefined();
  expect(scope?.readOnly).toBe(true);
});

it("has no catalogue fallback before the session is available", () => {
  state.session = undefined;
  state.draftAgentSpaceId = "project-1";
  act(() => root.render(<Probe />));
  expect(scope?.spaceId).toBeUndefined();
  expect(scope?.readOnly).toBe(true);
});

it("removes the outgoing card's scope when changing sessions", () => {
  act(() => root.render(<Probe />));
  state.sessionId = "session-2";
  act(() => root.render(<Probe />));
  expect(scope?.spaceId).toBeUndefined();
  expect(scope?.readOnly).toBe(true);
  expect(state.query).toHaveBeenLastCalledWith(
    { spaceId: "project-1", sessionId: "" },
    expect.objectContaining({ skip: true }),
  );
});

it("keeps a delegated conversation read-only even in the agent's owning space", () => {
  state.session = { ...state.session!, agent_space_id: "project-1", parent_session_id: "parent-1" };
  act(() => root.render(<Probe />));
  expect(scope).toMatchObject({ spaceId: "project-1", agentInstanceId: "agent-1", readOnly: true });
});

it.each([
  ["project-1", false],
  ["team-1", true],
] as const)("uses the explicit draft owner %s only before a session exists", (spaceId, readOnly) => {
  state.sessionId = "";
  state.session = undefined;
  state.draftAgentSpaceId = spaceId;
  act(() => root.render(<Probe />));
  expect(scope).toMatchObject({ spaceId, agentInstanceId: "agent-1", readOnly });
  expect(state.query).toHaveBeenLastCalledWith(
    { spaceId: "project-1", sessionId: "" },
    expect.objectContaining({ skip: true }),
  );
});
