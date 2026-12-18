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

// The card offers every agent of the space by default; "specific agents"
// summarizes the picks, and the grouped picker opens in a dialog whose choice
// applies on confirm only.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("../../../../hooks/useFrontendProperties", () => ({
  useFrontendProperties: () => ({ agentIconName: "smart_toy" }),
}));
// Own space first, then the project's team, as Control Plane lists them.
const AGENTS = [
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
];
const query = vi.hoisted(() => ({
  current: { currentData: undefined as unknown, isFetching: false, isError: false },
}));
vi.mock("../../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  useListCallableAgentsQuery: () => query.current,
}));

import { CallableAgentsField } from "./CallableAgentsField";

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLDivElement | null = null;

beforeEach(() => {
  query.current = { currentData: AGENTS, isFetching: false, isError: false };
});

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

const LEGAL = { agent_instance_id: "legal", invocation_mode: "autonomous" };

function renderField(onConfigChange = vi.fn(), picks: unknown[] = [LEGAL], scope: string | null = "selected") {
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
        configValues={{ ...(scope === null ? {} : { scope }), callable_agents: picks }}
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

const scopeOptions = () =>
  Array.from(host!.querySelectorAll('[role="radiogroup"] button')).filter((option) => !dialog()?.contains(option));

describe("CallableAgentsField", () => {
  it("offers every agent of the space by default, with no picks to summarize", () => {
    renderField(vi.fn(), [], null);
    expect(scopeOptions().map((option) => option.textContent)).toEqual([
      "capability.agent_delegation.scope.all",
      "capability.agent_delegation.scope.selected",
    ]);
    expect(scopeOptions()[0].getAttribute("aria-checked")).toBe("true");
    expect(host!.textContent).not.toContain("capability.agent_delegation.summary");
    expect(button("capability.agent_delegation.edit")).toBeUndefined();
  });

  it("switches to specific agents only once the picks are confirmed", () => {
    const onConfigChange = renderField(vi.fn(), [LEGAL], "all");
    act(() => (scopeOptions()[1] as HTMLButtonElement).click());
    expect(dialog()).not.toBeNull();
    act(() => button("common.cancel").click());
    expect(onConfigChange).not.toHaveBeenCalled();
    act(() => (scopeOptions()[1] as HTMLButtonElement).click());
    act(() => button("capability.agent_delegation.apply").click());
    expect(onConfigChange).toHaveBeenCalledWith("callable_agents", [LEGAL]);
    expect(onConfigChange).toHaveBeenCalledWith("scope", "selected");
  });

  it("goes back to every agent of the space and keeps the picks", () => {
    const onConfigChange = renderField();
    act(() => (scopeOptions()[0] as HTMLButtonElement).click());
    expect(onConfigChange).toHaveBeenCalledWith("scope", "all");
    expect(onConfigChange).not.toHaveBeenCalledWith("callable_agents", expect.anything());
  });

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

  it("says nothing about the limit below it", () => {
    renderField();
    openPicker();
    expect(dialog()!.textContent).not.toContain("capability.agent_delegation.limitReached");
  });

  it("says why the other boxes are disabled once the limit is reached", () => {
    // Legal plus 19 picks no longer callable: 20, the maximum.
    const stale = Array.from({ length: 19 }, (_, i) => ({
      agent_instance_id: `gone-${i}`,
      invocation_mode: "autonomous",
    }));
    renderField(vi.fn(), [LEGAL, ...stale]);
    openPicker();
    expect(dialog()!.querySelector('[role="status"]')?.textContent).toBe("capability.agent_delegation.limitReached");
    const finance = Array.from(dialog()!.querySelectorAll("label")).find((label) => label.textContent === "Finance")!;
    expect((document.getElementById(finance.htmlFor) as HTMLInputElement).disabled).toBe(true);
  });

  it("counts unavailable picks apart and keeps them distinguishable in the dialog", () => {
    renderField(vi.fn(), [LEGAL, { agent_instance_id: "5f0f81aa-0000", invocation_mode: "autonomous" }]);
    const summary = host!.querySelector("[class*=count]")!.textContent;
    expect(summary).toBe("capability.agent_delegation.summary.count · capability.agent_delegation.summary.unavailable");
    expect(host!.textContent).toContain("Legal");
    openPicker();
    const section = Array.from(dialog()!.querySelectorAll("section")).pop()!;
    expect(section.textContent).toContain("capability.agent_delegation.groups.unavailable");
    expect(section.textContent).toContain("capability.agent_delegation.unavailableHint");
    expect(section.querySelector("label[class*=name]")!.textContent).toBe(
      "capability.agent_delegation.unavailableAgent · 5f0f81",
    );
  });

  it("shows the load error with stored picks and never calls them unavailable", () => {
    query.current = { currentData: undefined, isFetching: false, isError: true };
    renderField(vi.fn(), [LEGAL, { agent_instance_id: "gone", invocation_mode: "autonomous" }]);
    expect(host!.querySelector("[class*=count]")!.textContent).toBe("capability.agent_delegation.summary.count");
    openPicker();
    expect(dialog()!.querySelector('[role="alert"]')?.textContent).toBe("capability.agent_delegation.loadFailed");
    expect(dialog()!.textContent).not.toContain("capability.agent_delegation.groups.unavailable");
  });

  it("says it is loading rather than listing every pick as unavailable", () => {
    query.current = { currentData: undefined, isFetching: true, isError: false };
    renderField();
    openPicker();
    expect(dialog()!.textContent).toContain("capability.agent_delegation.loading");
    expect(dialog()!.textContent).not.toContain("capability.agent_delegation.unavailableAgent");
  });
});
