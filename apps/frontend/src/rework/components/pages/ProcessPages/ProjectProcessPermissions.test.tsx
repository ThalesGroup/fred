// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

// The project view shows what the server says a person cannot do as disabled
// buttons with the reason: a role they do not hold, a decided phase, a finished process.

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
import { DEMO_AGENTS, DEMO_VIEW_STATE, SPEC_EXAMPLE_YAML } from "./process.testUtils";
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
      <ProjectProcessView
        definition={definition}
        state={state}
        agents={DEMO_AGENTS}
        roleAssignments={{ chef_offre: ["u1"], direction: ["u2"] }}
        onAction={onAction}
        onLinkDeliverable={vi.fn()}
        onUnlinkDeliverable={vi.fn()}
      />,
    ),
  );
  return onAction;
};
const buttons = (label: string) =>
  [...container.querySelectorAll<HTMLButtonElement>("button")].filter((button) => button.textContent?.endsWith(label));
const reason = (button: HTMLButtonElement) => button.closest("[data-tip]")?.getAttribute("data-tip");

it("shows actions reserved to a role disabled, with the role", () => {
  const onAction = render({
    ...DEMO_VIEW_STATE,
    phases: {
      ...DEMO_VIEW_STATE.phases,
      memoire: {
        status: "in_progress",
        done: 0,
        total: 1,
        actions: [],
        denied: [
          {
            action: "skip_phase",
            denial: { reason: "decider_required", roles: ["direction"], phase: null, checkpoint: null },
          },
        ],
      },
    },
    activities: {
      ...DEMO_VIEW_STATE.activities,
      rediger: {
        ...DEMO_VIEW_STATE.activities.rediger,
        status: "awaiting_validation",
        actions: [],
        denied: [
          {
            action: "reopen_activity",
            denial: { reason: "decider_required", roles: ["chef_offre"], phase: null, checkpoint: null },
          },
          {
            action: "validate_activity",
            denial: { reason: "role_required", roles: ["chef_offre"], phase: null, checkpoint: null },
          },
        ],
      },
    },
  });
  const [validate] = buttons("rework.processes.actions.validate_activity");
  expect(validate.disabled).toBe(true);
  expect(reason(validate)).toBe("rework.processes.project.decidedBy:Chef d'offre");
  const [reopen] = buttons("rework.processes.actions.reopen_activity");
  expect(reopen.disabled).toBe(true);
  expect(reason(reopen)).toBe("rework.processes.project.deciderOnly:Chef d'offre");
  const [skip] = buttons("rework.processes.actions.skip_phase");
  expect(skip.disabled).toBe(true);
  expect(reason(skip)).toBe("rework.processes.project.deciderOnly:Direction commerciale");
  act(() => validate.click());
  expect(onAction).not.toHaveBeenCalled();
});

it("finishes rather than validates when the review is someone else's", () => {
  const onAction = render({
    ...DEMO_VIEW_STATE,
    activities: {
      ...DEMO_VIEW_STATE.activities,
      rediger: {
        ...DEMO_VIEW_STATE.activities.rediger,
        status: "in_progress",
        actions: ["cancel_activity", "finish_activity"],
        denied: [
          {
            action: "validate_activity",
            denial: { reason: "role_required", roles: ["chef_offre"], phase: null, checkpoint: null },
          },
        ],
      },
    },
  });
  const [finish] = buttons("rework.processes.actions.validate_activity");
  expect(finish.disabled).toBe(false);
  act(() => finish.click());
  expect(onAction).toHaveBeenCalledWith({ action: "finish_activity", target: "rediger" });
});

it("freezes the links of a decided phase, with the phase named", () => {
  render({
    ...DEMO_VIEW_STATE,
    deliverables: {
      ...DEMO_VIEW_STATE.deliverables,
      // Required by the Go / No-Go checkpoint after the validated Qualification: its input tile is frozen too.
      synthese_dce: {
        document_id: "doc-1",
        document_name: "Synthese_DCE.docx",
        link_denied: { reason: "phase_decided", phase: "qualification", checkpoint: null, roles: [] },
      },
    },
  });
  const unlink = buttons("rework.processes.project.unlinkDocument");
  expect(unlink.length).toBeGreaterThan(0);
  for (const button of unlink) {
    expect(button.disabled).toBe(true);
    expect(reason(button)).toBe("rework.processes.project.phaseDecided:Qualification Go / No-Go");
  }
  // The memoire deliverable is not frozen: it still links.
  const [link] = buttons("rework.processes.project.linkDocument").filter((button) => !button.disabled);
  expect(link).toBeDefined();
});

it("disables the links of a finished process and the completion of a non-completer", () => {
  const finished = { reason: "process_finished" as const, roles: [], phase: null, checkpoint: null };
  render({
    ...DEMO_VIEW_STATE,
    status: "done",
    deliverables: {
      synthese_dce: { document_id: "doc-1", document_name: "Synthese_DCE.docx", link_denied: finished },
      memoire: { document_id: null, link_denied: finished },
      dce: { document_id: null, link_denied: finished },
    },
  });
  for (const button of [
    ...buttons("rework.processes.project.linkDocument"),
    ...buttons("rework.processes.project.unlinkDocument"),
  ]) {
    expect(button.disabled).toBe(true);
    expect(reason(button)).toBe("rework.processes.project.processFinished");
  }

  // The end card: completing belongs to its role.
  render({
    ...DEMO_VIEW_STATE,
    status: "to_validate",
    current_phase: null,
    completion_denied: { reason: "role_required", roles: ["direction"], phase: null, checkpoint: null },
  });
  act(() => container.querySelector<HTMLButtonElement>('[aria-label^="rework.processes.project.end"]')?.click());
  const [complete] = buttons("rework.processes.actions.complete_process");
  expect(complete.disabled).toBe(true);
  expect(reason(complete)).toBe("rework.processes.project.decidedBy:Direction commerciale");
});
