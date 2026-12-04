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
import type { ManagedAgentInstanceSummary } from "../../../../slices/controlPlane/controlPlaneOpenApi";
import { callableAgentCandidates, connectorNames, readCallableAgents, toggleCallableAgent } from "./callableAgents";

function instance(overrides: Partial<ManagedAgentInstanceSummary>): ManagedAgentInstanceSummary {
  return {
    agent_instance_id: "a",
    display_name: "Agent",
    source_runtime_id: "fred-agents",
    status: "enabled",
    selected_capability_names: {},
    ...overrides,
  } as ManagedAgentInstanceSummary;
}

const INSTANCES = [
  instance({ agent_instance_id: "self", display_name: "Writer" }),
  instance({ agent_instance_id: "legal", display_name: "Legal", selected_capability_names: { c1: "Jira" } }),
  instance({ agent_instance_id: "off", display_name: "Disabled", status: "disabled" }),
  instance({ agent_instance_id: "remote", display_name: "Remote", source_runtime_id: "other-pod" }),
];

describe("callableAgentCandidates", () => {
  it("keeps only active agents of the same runtime, never the agent itself", () => {
    const ids = callableAgentCandidates(INSTANCES, { selfId: "self", runtimeId: "fred-agents" }).map(
      (candidate) => candidate.agent_instance_id,
    );
    expect(ids).toEqual(["legal"]);
  });

  it("offers every active agent while one is being created", () => {
    const ids = callableAgentCandidates(INSTANCES, { runtimeId: "fred-agents" }).map(
      (candidate) => candidate.agent_instance_id,
    );
    expect(ids).toEqual(["self", "legal"]);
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
    expect(connectorNames(INSTANCES[1])).toEqual(["Jira"]);
    expect(connectorNames(undefined)).toEqual([]);
  });
});
