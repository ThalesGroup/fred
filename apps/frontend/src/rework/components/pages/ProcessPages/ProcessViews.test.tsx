// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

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
import { ProcessEditorView } from "./ProcessEditorView";
import { ProjectProcessView } from "./ProjectProcessView";
import { DEMO_AGENTS, DEMO_VIEW_STATE, SPEC_EXAMPLE_YAML } from "./process.testUtils";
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

it("draws phases, parallel group, agent chips and emits a removal", () => {
  const onEdit = vi.fn();
  act(() => root.render(<ProcessEditorView definition={definition} agents={DEMO_AGENTS} onEdit={onEdit} />));
  const text = container.textContent ?? "";
  expect(text).toContain("rework.processes.editor.unordered");
  expect(text).toContain("rework.processes.editor.parallel");
  expect(text).toContain("Juriste marchés publics");
  expect(text).toContain("rework.processes.agent.toCreate");
  expect(text).toContain("rework.teams.agents.originKind.team");
  expect(text).toContain("rework.processes.editor.noAgent");
  const remove = container.querySelector<HTMLButtonElement>(
    'button[aria-label="rework.processes.editor.remove:Analyste AO"]',
  );
  act(() => remove?.click());
  expect(onEdit).toHaveBeenCalledWith({ kind: "remove_agent", activityKey: "analyser_dce", ref: "team/analyste-ao" });
});

it("shows an agent's brief clamped and opens it whole in a dialog", () => {
  const brief = "Relire le CCAP.\nSignaler les pénalités.\nComparer avec nos conditions générales.";
  const withBrief = {
    ...definition,
    agents: definition.agents.map((spec) => (spec.key === "juriste_ccap" ? { ...spec, brief } : spec)),
  };
  // happy-dom lays nothing out: make the two clamped lines overflow.
  const scrollHeight = vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(100);
  try {
    act(() => root.render(<ProcessEditorView definition={withBrief} agents={DEMO_AGENTS} onEdit={vi.fn()} />));
    expect(container.textContent).toContain("Signaler les pénalités.");
    const read = container.querySelector<HTMLButtonElement>('button[aria-label="rework.processes.editor.readBrief"]');
    expect(read).not.toBeNull();
    act(() => read?.click());
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog?.textContent).toContain("Juriste marchés publics");
    expect(dialog?.textContent).toContain(brief);
    expect(dialog?.contains(document.activeElement)).toBe(true);
  } finally {
    scrollHeight.mockRestore();
  }
});

it("shows the current phase's activities and emits an activity action", () => {
  const onAction = vi.fn();
  act(() =>
    root.render(
      <ProjectProcessView
        definition={definition}
        state={DEMO_VIEW_STATE}
        agents={DEMO_AGENTS}
        roleAssignments={{ chef_offre: ["u1"] }}
        onAction={onAction}
      />,
    ),
  );
  const text = container.textContent ?? "";
  expect(text).toContain("Rédiger le mémoire");
  expect(text).not.toContain("Établir le BPU");
  // The end of the process is a milestone circle, labelled with the process status.
  expect(container.querySelector('button[aria-label^="rework.processes.project.end ·"]')).not.toBeNull();
  const validate = [...container.querySelectorAll("button")].find((button) =>
    button.textContent?.endsWith("rework.processes.actions.validate_activity"),
  );
  act(() => validate?.click());
  expect(onAction).toHaveBeenCalledWith({ action: "validate_activity", target: "rediger" });
});

it("links an input from its tile, in the activity's Entrants folder for an expected document", () => {
  const onLinkDeliverable = vi.fn();
  const onUnlinkDeliverable = vi.fn();
  act(() =>
    root.render(
      <ProjectProcessView
        definition={definition}
        state={DEMO_VIEW_STATE}
        agents={DEMO_AGENTS}
        roleAssignments={{ chef_offre: ["u1"] }}
        onAction={vi.fn()}
        onLinkDeliverable={onLinkDeliverable}
        onUnlinkDeliverable={onUnlinkDeliverable}
      />,
    ),
  );
  const inputs = [...container.querySelectorAll("span")].find(
    (span) => span.textContent === "rework.processes.project.inputs",
  )!.parentElement!;
  const button = (label: string) =>
    [...inputs.querySelectorAll("button")].find((item) => item.textContent === `rework.processes.project.${label}`);
  act(() => button("linkDocument")?.click());
  expect(onLinkDeliverable).toHaveBeenCalledWith("dce", "rediger");
  // The upstream deliverable is linked: its tile offers to remove the shared link.
  act(() => button("unlinkDocument")?.click());
  expect(onUnlinkDeliverable).toHaveBeenCalledWith("synthese_dce");
});

it("skips an activity with a reason and opens a linked input", () => {
  const onAction = vi.fn();
  const onOpenDocument = vi.fn();
  const state = {
    ...DEMO_VIEW_STATE,
    activities: {
      ...DEMO_VIEW_STATE.activities,
      rediger: { status: "todo" as const, actions: ["start_activity" as const, "skip_activity" as const] },
    },
  };
  act(() =>
    root.render(
      <ProjectProcessView
        definition={definition}
        state={state}
        agents={DEMO_AGENTS}
        roleAssignments={{ chef_offre: ["u1"] }}
        onAction={onAction}
        onOpenDocument={onOpenDocument}
      />,
    ),
  );
  // The linked upstream deliverable opens; the DCE, not linked yet, has no open action.
  const open = [...container.querySelectorAll("button")].filter(
    (button) => button.textContent === "rework.processes.project.openDocument",
  );
  expect(open).toHaveLength(1);
  act(() => open[0].click());
  expect(onOpenDocument).toHaveBeenCalledWith("doc-1", "Synthese_DCE.docx");
  expect(container.textContent).toContain("rework.processes.project.inputMissing");

  const skip = [...container.querySelectorAll("button")].find(
    (button) => button.textContent === "rework.processes.actions.skip_activity",
  );
  act(() => skip?.click());
  expect(onAction).not.toHaveBeenCalled();
  const dialog = document.querySelector('[role="dialog"]')!;
  const confirm = () =>
    [...dialog.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent === "rework.processes.actions.skip_activity",
    )!;
  expect(confirm().disabled).toBe(true);
  const reason = dialog.querySelector("textarea")!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(reason, "Déjà fait");
    reason.dispatchEvent(new Event("input", { bubbles: true }));
  });
  act(() => confirm().click());
  expect(onAction).toHaveBeenCalledWith({ action: "skip_activity", target: "rediger", comment: "Déjà fait" });
});

it("assigns roles in place and flags a validation whose role has no member", () => {
  const onAssign = vi.fn();
  const onLaunchAgent = vi.fn();
  const agents = {
    ...DEMO_AGENTS,
    "team/redacteur-memoire": { ...DEMO_AGENTS["team/redacteur-memoire"], agent_instance_id: "agent-1" },
  };
  act(() =>
    root.render(
      <ProjectProcessView
        definition={definition}
        state={DEMO_VIEW_STATE}
        agents={agents}
        roleAssignments={{ chef_offre: ["u1"] }}
        personName={(id) => (id === "u1" ? "Camille L." : "Dominique R.")}
        roleEditing={{
          members: [
            { id: "u1", name: "Camille L." },
            { id: "u2", name: "Dominique R." },
          ],
          onAssign,
        }}
        onAction={vi.fn()}
        onLaunchAgent={onLaunchAgent}
      />,
    ),
  );
  const text = container.textContent ?? "";
  // The current phase's gate is decided by `direction`, who has no member.
  expect(text).toContain("rework.processes.roles.noMemberFor:Direction commerciale");
  // Its label in the summary is flagged too.
  expect(container.querySelector('[data-unassigned="true"]')?.textContent).toContain("Direction commerciale");
  // Roles show as labels; the dialog offers one dropdown per role, "Personne" empties it.
  expect(text).toContain("Camille L.");
  act(() => container.querySelector<HTMLButtonElement>('button[aria-label="rework.processes.roles.edit"]')?.click());
  const roleSelect = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((button) =>
    button.textContent?.includes("Camille L."),
  );
  act(() => roleSelect?.click());
  const nobody = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
    (option) => option.textContent === "rework.processes.roles.none",
  );
  act(() => nobody?.click());
  expect(onAssign).toHaveBeenCalledWith("chef_offre", []);
  // The gate waiting for `direction` still offers to add a member.
  expect(
    container.querySelectorAll('button[aria-label="rework.processes.roles.add:Direction commerciale"]').length,
  ).toBe(1);
  const launch = [...container.querySelectorAll("button")].find((button) =>
    button.getAttribute("aria-label")?.startsWith("rework.agentCard.chat · "),
  );
  act(() => launch?.click());
  expect(onLaunchAgent).toHaveBeenCalledWith("rediger", expect.objectContaining({ agent_instance_id: "agent-1" }));
});

it("is read-only without role editing and hides the launch of an agent without instance", () => {
  act(() =>
    root.render(
      <ProjectProcessView
        definition={definition}
        state={DEMO_VIEW_STATE}
        agents={DEMO_AGENTS}
        roleAssignments={{}}
        readOnly
        onAction={vi.fn()}
        onLaunchAgent={vi.fn()}
      />,
    ),
  );
  expect(container.textContent).toContain("rework.processes.roles.noMemberFor:Direction commerciale");
  expect(container.querySelector('button[aria-label^="rework.processes.roles.add"]')).toBeNull();
  expect(container.querySelector('button[aria-label="rework.processes.roles.edit"]')).toBeNull();
  const chats = [...container.querySelectorAll<HTMLButtonElement>("button")].filter((button) =>
    button.getAttribute("aria-label")?.startsWith("rework.agentCard.chat · "),
  );
  expect(chats.every((button) => button.disabled)).toBe(true);
});

it("opens the wiki pages of a phase and an activity, and creates a missing activity page", () => {
  const onOpenWikiPage = vi.fn();
  const onCreateActivityPage = vi.fn();
  const state = {
    ...DEMO_VIEW_STATE,
    phases: { ...DEMO_VIEW_STATE.phases, memoire: { ...DEMO_VIEW_STATE.phases.memoire, wiki_page_id: "page-phase" } },
  };
  act(() =>
    root.render(
      <ProjectProcessView
        definition={definition}
        state={state}
        agents={DEMO_AGENTS}
        roleAssignments={{ chef_offre: ["u1"] }}
        onAction={vi.fn()}
        onOpenWikiPage={onOpenWikiPage}
        onCreateActivityPage={onCreateActivityPage}
      />,
    ),
  );
  const byText = (label: string) =>
    [...container.querySelectorAll<HTMLButtonElement>("button")].filter((button) => button.textContent === label);
  // The phase has its page; the activity "rediger" has none yet.
  expect(byText("rework.processes.project.wikiPage")).toHaveLength(1);
  act(() => byText("rework.processes.project.wikiPage")[0].click());
  expect(onOpenWikiPage).toHaveBeenCalledWith("page-phase");
  act(() => byText("rework.processes.project.createWikiPage")[0].click());
  expect(onCreateActivityPage).toHaveBeenCalledWith("rediger");

  const withPage = {
    ...state,
    activities: { ...state.activities, rediger: { ...state.activities.rediger, wiki_page_id: "page-activity" } },
  };
  act(() =>
    root.render(
      <ProjectProcessView
        definition={definition}
        state={withPage}
        agents={DEMO_AGENTS}
        roleAssignments={{ chef_offre: ["u1"] }}
        readOnly
        onAction={vi.fn()}
        onOpenWikiPage={onOpenWikiPage}
        onCreateActivityPage={onCreateActivityPage}
      />,
    ),
  );
  expect(byText("rework.processes.project.createWikiPage")).toHaveLength(0);
  act(() => byText("rework.processes.project.wikiPage")[1].click());
  expect(onOpenWikiPage).toHaveBeenLastCalledWith("page-activity");
});

it("hides the wiki page creation from a reader", () => {
  act(() =>
    root.render(
      <ProjectProcessView
        definition={definition}
        state={DEMO_VIEW_STATE}
        agents={DEMO_AGENTS}
        roleAssignments={{}}
        readOnly
        onAction={vi.fn()}
        onCreateActivityPage={vi.fn()}
      />,
    ),
  );
  expect(container.textContent).not.toContain("rework.processes.project.createWikiPage");
});
