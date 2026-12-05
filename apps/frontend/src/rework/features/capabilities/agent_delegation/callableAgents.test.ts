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

import { describe, expect, it } from "vitest";
import type { AgentProfile } from "../../../../slices/controlPlane/controlPlaneOpenApi";
import {
  callableAgentCandidates,
  connectorNames,
  groupBySpace,
  readCallableAgents,
  toggleCallableAgent,
} from "./callableAgents";

function profile(overrides: Partial<AgentProfile>): AgentProfile {
  return {
    agent_instance_id: "a",
    display_name: "Agent",
    description: null,
    runtime_id: "fred-agents",
    space_id: "project",
    space_name: "Tender",
    space_kind: "project",
    role: "",
    connector_names: [],
    ...overrides,
  };
}

// As Control Plane lists them: the project's agents first, then its team's.
const PROFILES = [
  profile({ agent_instance_id: "self", display_name: "Writer" }),
  profile({ agent_instance_id: "remote", display_name: "Remote", runtime_id: "other-pod" }),
  profile({
    agent_instance_id: "legal",
    display_name: "Legal",
    connector_names: ["Jira"],
    space_id: "team",
    space_name: "Bids",
    space_kind: "team",
  }),
];

describe("callableAgentCandidates", () => {
  it("keeps only agents of the same runtime, never the agent itself", () => {
    const ids = callableAgentCandidates(PROFILES, { selfId: "self", runtimeId: "fred-agents" }).map(
      (candidate) => candidate.agent_instance_id,
    );
    expect(ids).toEqual(["legal"]);
  });

  it("offers every listed agent while one is being created", () => {
    const ids = callableAgentCandidates(PROFILES, { runtimeId: "fred-agents" }).map(
      (candidate) => candidate.agent_instance_id,
    );
    expect(ids).toEqual(["self", "legal"]);
  });
});

describe("groupBySpace", () => {
  it("groups by space, the agent's own space first", () => {
    const groups = groupBySpace(callableAgentCandidates(PROFILES, { runtimeId: "fred-agents" }), "project");
    expect(groups.map((group) => [group.spaceId, group.own, group.agents.length])).toEqual([
      ["project", true, 1],
      ["team", false, 1],
    ]);
    expect(groups[1].spaceName).toBe("Bids");
  });
});

describe("callable agents config", () => {
  it("adds a pick as autonomous and keeps the mode of stored ones", () => {
    const stored = readCallableAgents([
      { agent_instance_id: "legal", invocation_mode: "on_request" },
      { agent_instance_id: "" },
      "junk",
    ]);
    expect(stored).toEqual([{ agent_instance_id: "legal", invocation_mode: "on_request" }]);
    expect(toggleCallableAgent(stored, "hr")).toEqual([
      { agent_instance_id: "legal", invocation_mode: "on_request" },
      { agent_instance_id: "hr", invocation_mode: "autonomous" },
    ]);
    expect(toggleCallableAgent(stored, "legal")).toEqual([]);
  });

  it("lists the connectors an agent reaches", () => {
    expect(connectorNames(PROFILES[2])).toEqual(["Jira"]);
    expect(connectorNames(undefined)).toEqual([]);
  });
});
