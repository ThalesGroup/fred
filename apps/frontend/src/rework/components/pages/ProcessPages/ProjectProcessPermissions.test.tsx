// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

// Only a checkpoint decision is reserved to its deciders, who read why they cannot
// record it; the activities of an unlocked phase and their links stay open to writers.

import type { ReactNode } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) => (values ? `${key}:${Object.values(values).join("|")}` : key),
  }),
}));
vi.mock("../../../../hooks/useFrontendProperties", () => ({
  useFrontendProperties: () => ({ agentIconName: "smart_toy" }),
}));
// The reason a disabled button gives, readable without hovering.
vi.mock("../../shared/atoms/Tooltip/Tooltip", () => ({
  Tooltip: ({ content, text, children }: { content?: ReactNode; text?: string; children?: ReactNode }) => (
    <span data-tip={typeof content === "string" ? content : text}>{children}</span>
  ),
}));
import { ProjectProcessView } from "./ProjectProcessView";
import { DEMO_AGENTS, DEMO_VIEW_STATE, SPEC_EXAMPLE_YAML, inRouter } from "./process.testUtils";
import type { ProcessViewState } from "./processTypes";
import { parseProcessYaml } from "./processYaml";

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const definition = parseProcessYaml(SPEC_EXAMPLE_YAML).definition!;

const render = (state: ProcessViewState, onAction = vi.fn()) => {
  act(() =>
    root.render(
      inRouter(
        <ProjectProcessView
          definition={definition}
          state={state}
          agents={DEMO_AGENTS}
          roleAssignments={{ chef_offre: ["u1"], direction: ["u2"] }}
          onAction={onAction}
          onLinkDeliverable={vi.fn()}
          onUnlinkDeliverable={vi.fn()}
        />,
        // The panel opens on the work in progress, from the address.
        "rediger",
      ),
    ),
  );
  return onAction;
};
const buttons = (label: string) =>
  [...container.querySelectorAll<HTMLButtonElement>("button")].filter((button) => button.textContent?.endsWith(label));
const labelled = (label: string) => [...container.querySelectorAll<HTMLButtonElement>(`button[aria-label="${label}"]`)];
const reason = (button: HTMLButtonElement) => button.closest("[data-tip]")?.getAttribute("data-tip");

it("reserves a checkpoint decision to its deciders, with the role, and leaves activities open", () => {
  const onAction = render({
    ...DEMO_VIEW_STATE,
    checkpoints: {
      ...DEMO_VIEW_STATE.checkpoints,
      revue_offre: {
        status: "pending",
        actions: [],
        missing: [],
        denied: [
          { action: "decide_go", denial: { reason: "decider_required", roles: ["direction"] } },
          { action: "decide_no_go", denial: { reason: "role_required", roles: ["direction"] } },
        ],
      },
    },
  });
  const [finish] = buttons("rework.processes.actions.finish_activity");
  expect(finish.disabled).toBe(false);
  act(() =>
    container
      .querySelector<HTMLButtonElement>(
        'button[aria-label="Revue de l\'offre · rework.processes.checkpoint.state.upcoming"]',
      )
      ?.click(),
  );
  const detail = container.querySelector<HTMLElement>('section[aria-label="Revue de l\'offre"]')!;
  // Who may decide reads the reason in place of a form they could not send.
  expect(detail.textContent).toContain("rework.processes.project.deciderOnly:Direction commerciale");
  expect(
    [...detail.querySelectorAll<HTMLButtonElement>("button")].some(
      (button) => button.textContent === "rework.processes.checkpoint.record",
    ),
  ).toBe(false);
  expect(onAction).not.toHaveBeenCalled();
});

it("never freezes a deliverable link, even once the process is done or stopped", () => {
  for (const status of ["done", "no_go"] as const) {
    render({ ...DEMO_VIEW_STATE, status });
    const links = [
      ...labelled("rework.processes.project.linkDocument"),
      ...labelled("rework.processes.project.unlinkDocument"),
    ];
    expect(links.length).toBeGreaterThan(0);
    for (const button of links) {
      expect(button.disabled).toBe(false);
      // Its tooltip names the action, never a refusal.
      expect(reason(button)).toBe(button.getAttribute("aria-label"));
    }
  }
});
