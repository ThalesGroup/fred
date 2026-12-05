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

// The card summarizes the picks; the grouped picker opens in a dialog whose
// choice applies on confirm only.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("../../../../hooks/useFrontendProperties", () => ({
  useFrontendProperties: () => ({ agentIconName: "smart_toy" }),
}));
vi.mock("../../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  // Own space first, then the project's team, as Control Plane lists them.
  useListCallableAgentsQuery: () => ({
    currentData: [
      {
        agent_instance_id: "finance",
        display_name: "Finance",
        description: null,
        runtime_id: "fred-agents",
        space_id: "project",
        space_name: "Tender",
        space_kind: "project",
        role: "",
        connector_names: [],
      },
      {
        agent_instance_id: "legal",
        display_name: "Legal",
        description: "Checks clauses.",
        runtime_id: "fred-agents",
        space_id: "team",
        space_name: "Bids",
        space_kind: "team",
        role: "Contract review",
        connector_names: [],
      },
    ],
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
        teamId="project"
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

const button = (label: string) =>
  Array.from(document.querySelectorAll("button")).find((candidate) => candidate.textContent === label)!;
const dialog = () => document.querySelector('[role="dialog"]');

function openPicker() {
  const trigger = button("capability.agent_delegation.edit");
  act(() => {
    trigger.focus();
    trigger.click();
  });
  return trigger;
}

describe("CallableAgentsField", () => {
  it("summarizes the picks on the card and opens the picker in a dialog", () => {
    renderField();
    expect(host!.textContent).toContain("capability.agent_delegation.summary.count");
    expect(host!.textContent).toContain("Legal");
    expect(dialog()).toBeNull();
    openPicker();
    expect(dialog()).not.toBeNull();
    expect(dialog()!.contains(document.activeElement)).toBe(true);
  });

  it("groups the candidates by space, this project first, then its team", () => {
    renderField();
    openPicker();
    expect(Array.from(dialog()!.querySelectorAll("section")).map((section) => section.textContent)).toEqual([
      expect.stringContaining("capability.agent_delegation.groups.project"),
      expect.stringContaining("capability.agent_delegation.groups.team"),
    ]);
    const rowOf = (name: string) =>
      Array.from(dialog()!.querySelectorAll("label")).find((label) => label.textContent === name)!.parentElement!;
    expect(rowOf("Legal").getAttribute("data-checked")).toBe("true");
    expect(rowOf("Legal").textContent).toContain("Checks clauses.");
    // The icon its card shows, guessed from what it does.
    expect(rowOf("Legal").querySelector("[class*=icon]")?.textContent).toBe("gavel");
    expect(rowOf("Finance").querySelector("[class*=icon]")?.textContent).toBe("payments");
    expect(rowOf("Finance").getAttribute("data-checked")).toBe("false");
    expect(dialog()!.textContent).not.toContain("capability.agent_delegation.connectors");
  });

  it("stores the mode chosen only once the dialog is confirmed", () => {
    const onConfigChange = renderField();
    openPicker();
    // Every row lays its mode out, so checking one does not change its height;
    // only a picked agent's mode is shown.
    const shown = dialog()!.querySelectorAll('[data-hidden="false"] [role="radiogroup"]');
    expect(shown).toHaveLength(1);
    expect(dialog()!.querySelectorAll('[data-hidden="true"] [role="radiogroup"]')).toHaveLength(1);
    const options = Array.from(shown[0].querySelectorAll("button"));
    expect(options.map((option) => option.textContent)).toEqual([
      "capability.agent_delegation.mode.autonomous",
      "capability.agent_delegation.mode.on_request",
    ]);
    expect(options[0].getAttribute("aria-checked")).toBe("true");
    act(() => options[1].click());
    expect(onConfigChange).not.toHaveBeenCalled();
    act(() => button("capability.agent_delegation.apply").click());
    expect(onConfigChange).toHaveBeenCalledWith("callable_agents", [
      { agent_instance_id: "legal", invocation_mode: "on_request" },
    ]);
    expect(dialog()).toBeNull();
  });

  it("drops the edits on cancel and gives focus back to the button", () => {
    const onConfigChange = renderField();
    const trigger = openPicker();
    const finance = Array.from(dialog()!.querySelectorAll("label")).find((label) => label.textContent === "Finance")!;
    act(() => (document.getElementById(finance.htmlFor) as HTMLInputElement).click());
    act(() => button("common.cancel").click());
    expect(onConfigChange).not.toHaveBeenCalled();
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
});
