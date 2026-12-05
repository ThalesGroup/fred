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

// Each picked agent shows how it is asked; switching the mode stores it.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("../../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  useListAgentInstancesQuery: () => ({
    currentData: {
      items: [
        {
          agent_instance_id: "legal",
          display_name: "Legal",
          description: "Checks clauses.",
          status: "enabled",
          source_runtime_id: "fred-agents",
          selected_capability_names: {},
        },
        {
          agent_instance_id: "finance",
          display_name: "Finance",
          status: "enabled",
          source_runtime_id: "fred-agents",
          selected_capability_names: {},
        },
      ],
    },
    isFetching: false,
    isError: false,
  }),
}));

import { CallableAgentsField } from "./CallableAgentsField";

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLDivElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

function renderField(onConfigChange = vi.fn()) {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      <CallableAgentsField
        capabilityId="agent_delegation"
        runtimeId="fred-agents"
        teamId="space"
        agentInstanceId="self"
        disabled={false}
        configValues={{ callable_agents: [{ agent_instance_id: "legal", invocation_mode: "autonomous" }] }}
        onConfigChange={onConfigChange}
        assetFiles={{}}
        onAssetFileChange={vi.fn()}
        onBlockingErrorChange={vi.fn()}
      />,
    ),
  );
  return onConfigChange;
}

describe("CallableAgentsField", () => {
  it("shows a mode only for a picked agent and stores the one chosen", () => {
    const onConfigChange = renderField();
    const groups = host!.querySelectorAll('[role="radiogroup"]');
    expect(groups).toHaveLength(1);
    const options = Array.from(groups[0].querySelectorAll("button"));
    expect(options.map((option) => option.textContent)).toEqual([
      "capability.agent_delegation.mode.autonomous",
      "capability.agent_delegation.mode.on_request",
    ]);
    expect(options[0].getAttribute("aria-checked")).toBe("true");
    act(() => options[1].click());
    expect(onConfigChange).toHaveBeenCalledWith("callable_agents", [
      { agent_instance_id: "legal", invocation_mode: "on_request" },
    ]);
  });

  it("shows each agent's description and no connectors line when it has none", () => {
    renderField();
    const rowOf = (name: string) =>
      Array.from(host!.querySelectorAll("label")).find((label) => label.textContent === name)!.parentElement!;
    expect(rowOf("Legal").getAttribute("data-checked")).toBe("true");
    expect(rowOf("Legal").textContent).toContain("Checks clauses.");
    expect(rowOf("Finance").getAttribute("data-checked")).toBe("false");
    expect(host!.textContent).not.toContain("capability.agent_delegation.connectors");
  });
});
