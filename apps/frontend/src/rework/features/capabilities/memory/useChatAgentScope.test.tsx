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

// Memory belongs to the agent: a team agent's chat in a project reaches its
// notes in the team, where Control Plane finds the instance.

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  own: [] as { agent_instance_id: string; space_id: string }[],
  inherited: [] as { agent_instance_id: string; space_id: string }[],
  inheritedSkipped: true,
}));

vi.mock("react-router-dom", () => ({ useParams: () => ({ teamId: "project-1", agentInstanceId: "agent-1" }) }));
vi.mock("../../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  useMySpacesQuery: () => ({ currentData: [{ id: "project-1", kind: "project" }] }),
  useListAgentInstancesQuery: () => ({ currentData: { items: state.own } }),
  useListInheritedAgentInstancesQuery: (_args: unknown, options: { skip: boolean }) => {
    state.inheritedSkipped = options.skip;
    return { currentData: options.skip ? undefined : { items: state.inherited } };
  },
}));

const { useChatAgentScope } = await import("./useChatAgentScope");

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let root: ReturnType<typeof createRoot>;
let scope: ReturnType<typeof useChatAgentScope> | undefined;

function Probe() {
  scope = useChatAgentScope();
  return null;
}

beforeEach(() => {
  root = createRoot(document.createElement("div"));
  scope = undefined;
  state.inheritedSkipped = true;
});
afterEach(() => act(() => root.unmount()));

it("uses the chat's space for one of its own agents", () => {
  state.own = [{ agent_instance_id: "agent-1", space_id: "project-1" }];
  act(() => root.render(<Probe />));
  expect(scope).toEqual({ spaceId: "project-1", agentInstanceId: "agent-1" });
  expect(state.inheritedSkipped).toBe(true);
});

it("uses the team for a team agent opened in a project", () => {
  state.own = [];
  state.inherited = [{ agent_instance_id: "agent-1", space_id: "team-1" }];
  act(() => root.render(<Probe />));
  expect(scope).toEqual({ spaceId: "team-1", agentInstanceId: "agent-1" });
});

it("stays unresolved while the agent is found nowhere", () => {
  state.own = [];
  state.inherited = [];
  act(() => root.render(<Probe />));
  expect(scope).toEqual({ spaceId: undefined, agentInstanceId: "agent-1" });
});
