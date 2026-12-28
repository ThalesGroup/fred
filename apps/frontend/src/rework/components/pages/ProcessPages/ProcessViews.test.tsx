// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { act, useState } from "react";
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
import { ProcessAgentCard, ProcessAgentChip, ProcessGuidance } from "./ProcessItem";
import { ProjectProcessView } from "./ProjectProcessView";
import { ProcessRoleLine } from "./ProcessRoleAssign";
import {
  ACTIVITY_CARDS_EXAMPLE_YAML,
  DEMO_AGENTS,
  DEMO_VIEW_STATE,
  inRouter,
  NESTED_CHECKPOINTS_EXAMPLE_YAML,
  NESTED_EXAMPLE_YAML,
  SPEC_EXAMPLE_YAML,
} from "./process.testUtils";
import type { ProcessViewState } from "./processTypes";
import { applyProcessEdit, parseProcessYaml } from "./processYaml";

let container: HTMLDivElement;
const buttonWithText = (label: string) =>
  container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`) ?? undefined;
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
/** The side panel, found from its close button. */
const panel = () =>
  container.querySelector('button[aria-label="rework.processes.project.closeDetail"]')?.closest("section") ?? null;

const field = (selector: "input" | "textarea") =>
  document.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[role="dialog"] ${selector}`)!;
const fill = (selector: "input" | "textarea", value: string) =>
  act(() => {
    const input = field(selector);
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
const button = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>(':is([role="dialog"], [role="alertdialog"]) button')].find(
    (item) => item.textContent === label,
  )!;

it("adds phases and activities from the view, and confirms before removing work", () => {
  const onEdit = vi.fn();
  act(() => root.render(<ProcessEditorView definition={definition} agents={DEMO_AGENTS} onEdit={onEdit} />));
  const click = (key: string) => act(() => buttonWithText(`rework.processes.editor.${key}`)!.click());
  click("addPhase");
  fill("input", "Suivi");
  act(() => button("common.save").click());
  expect(onEdit).toHaveBeenLastCalledWith({
    kind: "add_work",
    parentKey: undefined,
    name: "Suivi",
    description: "",
    parallel: false,
  });
  click("addActivityTo:Chiffrage");
  fill("input", "Validation");
  act(() => button("common.save").click());
  expect(onEdit).toHaveBeenLastCalledWith({
    kind: "add_work",
    parentKey: "chiffrage",
    name: "Validation",
    description: "",
    position: { mode: "after", keys: ["bpu"] },
  });
  click("deleteWork:Analyser le DCE");
  act(() => button("common.cancel").click());
  expect(onEdit).toHaveBeenCalledTimes(2);
  click("deleteWork:Analyser le DCE");
  act(() => button("common.delete").click());
  expect(onEdit).toHaveBeenLastCalledWith({ kind: "remove_work", key: "analyser_dce" });
  click("deleteWork:Qualification Go / No-Go");
  expect(button("common.delete").disabled).toBe(true);
});

it("previews the destination column and lets a new activity follow several selected steps", () => {
  const onEdit = vi.fn();
  const definition = parseProcessYaml(ACTIVITY_CARDS_EXAMPLE_YAML).definition!;
  act(() => root.render(<ProcessEditorView definition={definition} agents={{}} onEdit={onEdit} />));
  act(() => buttonWithText("rework.processes.editor.addActivityTo:Qualify")!.click());
  fill("input", "Review");
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
  const choices = dialog.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
  expect([...choices].map((input) => input.checked)).toEqual([false, true, true]);
  const preview = () => dialog.querySelector('[role="status"]')?.textContent;
  expect(preview()).toContain("rework.processes.editor.afterPreview:Decide, Brief|3");
  act(() => choices[1].click());
  act(() => choices[2].click());
  expect(button("common.save").disabled).toBe(true);
  act(() => choices[0].click());
  act(() => choices[2].click());
  expect(preview()).toContain("rework.processes.editor.afterPreview:Read the tender, Brief|2");
  act(() => button("common.save").click());
  expect(onEdit).toHaveBeenCalledWith(
    expect.objectContaining({ kind: "add_work", position: { mode: "after", keys: ["read", "brief"] } }),
  );
});

it("moves an existing activity with the pencil without changing its title", () => {
  const onEdit = vi.fn();
  const definition = parseProcessYaml(ACTIVITY_CARDS_EXAMPLE_YAML).definition!;
  act(() => root.render(<ProcessEditorView definition={definition} agents={{}} onEdit={onEdit} />));
  act(() => buttonWithText("rework.processes.editor.editStep:Decide")!.click());
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
  expect(dialog.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked).toBe(true);
  expect(button("common.save").disabled).toBe(true);
  act(() => dialog.querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]')!.click());
  const below = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((item) =>
    item.textContent?.includes("rework.processes.editor.belowActivity"),
  )!;
  act(() => below.click());
  expect(dialog.textContent).toContain("rework.processes.editor.belowPreview:Read the tender|1");
  act(() => button("common.save").click());
  expect(onEdit).toHaveBeenCalledWith(
    expect.objectContaining({ kind: "set_step_details", key: "decide", position: { mode: "below", key: "read" } }),
  );
});

it("edits a phase title and description together, with explicit save and cancel", () => {
  const onEdit = vi.fn();
  const phase = definition.phases[0];
  const open = () => act(() => buttonWithText(`rework.processes.editor.editStep:${phase.name}`)!.click());
  act(() => root.render(<ProcessEditorView definition={definition} agents={DEMO_AGENTS} onEdit={onEdit} />));
  open();
  expect(field("input").value).toBe(phase.name);
  expect(field("textarea").value).toBe(phase.description);
  expect(button("common.save").disabled).toBe(true);
  fill("input", "Test");
  act(() => button("common.cancel").click());
  expect(onEdit).not.toHaveBeenCalled();
  open();
  expect(field("input").value).toBe(phase.name);
  fill("input", " ");
  expect(button("common.save").disabled).toBe(true);
  fill("input", "Qualification");
  fill("textarea", "Vérifier le dossier");
  act(() => button("common.save").click());
  expect(onEdit).toHaveBeenCalledExactlyOnceWith({
    kind: "set_step_details",
    key: phase.key,
    name: "Qualification",
    description: "Vérifier le dossier",
  });
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it("offers editing only to writers on phases, activities and checkpoints", () => {
  const render = (readOnly: boolean) =>
    act(() =>
      root.render(
        <ProcessEditorView definition={definition} agents={DEMO_AGENTS} onEdit={vi.fn()} readOnly={readOnly} />,
      ),
    );
  render(false);
  for (const name of ["Qualification Go / No-Go", "Analyser le DCE", "Go / No-Go"]) {
    expect(buttonWithText(`rework.processes.editor.editStep:${name}`)).toBeDefined();
  }
  render(true);
  expect(container.querySelector('[aria-label^="rework.processes.editor.editStep"]')).toBeNull();
  expect(container.querySelector('[aria-label^="rework.processes.editor.deleteWork"]')).toBeNull();
  expect(buttonWithText("rework.processes.editor.addPhase")).toBeUndefined();
});

it("draws phases, parallel group, agent chips and emits a removal", () => {
  const onEdit = vi.fn();
  act(() => root.render(<ProcessEditorView definition={definition} agents={DEMO_AGENTS} onEdit={onEdit} />));
  const text = container.textContent ?? "";
  expect(text).toContain("rework.processes.editor.unordered");
  expect(text).toContain("rework.processes.editor.parallel");
  expect(text).toContain("Juriste marchés publics");
  expect(text).toContain("rework.processes.agent.toCreate");
  expect(text).toContain("rework.teams.agents.originKind.team");
  // An empty block is never drawn: "Déposer" has no advised agent.
  const deposer = container.querySelector('article[aria-label="4.3 Déposer sur la plateforme acheteur"]');
  expect(deposer?.textContent).not.toContain("rework.processes.editor.agents");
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

it("opens the activity in the address, its work in the panel, Skip then Finish, and emits an action", () => {
  const onAction = vi.fn();
  act(() =>
    root.render(
      inRouter(
        <ProjectProcessView
          definition={definition}
          state={DEMO_VIEW_STATE}
          agents={DEMO_AGENTS}
          roleAssignments={{ chef_offre: ["u1"] }}
          onAction={onAction}
        />,
        "rediger",
      ),
    ),
  );
  const text = container.textContent ?? "";
  // The item in the address opens in the panel.
  const panel = container.querySelector<HTMLElement>('section[aria-label="Rédiger le mémoire"]')!;
  expect(panel.textContent).toContain("rework.processes.activityStatus.in_progress");
  // Other activities show only as small cards in the graph, never in the panel.
  expect(panel.textContent).not.toContain("Établir le BPU");
  expect(
    container.querySelector('button[aria-label="3.1 Établir le BPU, rework.processes.activityStatus.done"]'),
  ).not.toBeNull();
  // The end of the process is a milestone circle, labelled with the process status.
  expect(container.querySelector('button[aria-label^="rework.processes.project.end ·"]')).not.toBeNull();
  // Each checkpoint diamond carries its name under it.
  expect(text).toContain("Revue de l'offre");
  // The work sits straight in the panel, which is about it.
  const card = panel;
  // A button's text starts with its icon's name.
  const buttons = [...card.querySelectorAll<HTMLButtonElement>("button")]
    .map((button) => (button.textContent ?? "").replace(/^.*?(?=rework\.processes\.actions\.)/, ""))
    .filter((label) => label.startsWith("rework.processes.actions."));
  expect(buttons).toEqual(["rework.processes.actions.skip_activity", "rework.processes.actions.finish_activity"]);
  const finish = [...card.querySelectorAll("button")].find((button) =>
    button.textContent?.endsWith("rework.processes.actions.finish_activity"),
  );
  act(() => finish?.click());
  expect(onAction).toHaveBeenCalledWith({ action: "finish_activity", target: "rediger" });
});

it("offers only Reopen once an activity is done, and no action row to a reader", () => {
  const onAction = vi.fn();
  const render = (readOnly: boolean) =>
    act(() =>
      root.render(
        inRouter(
          <ProjectProcessView
            definition={definition}
            state={DEMO_VIEW_STATE}
            agents={DEMO_AGENTS}
            roleAssignments={{}}
            readOnly={readOnly}
            onAction={onAction}
          />,
          "bpu",
        ),
      ),
    );
  render(false);
  const panel = () => container.querySelector('section[aria-label="Établir le BPU"]')!;
  const actions = () =>
    [...panel().querySelectorAll("button")].filter((button) =>
      button.textContent?.includes("rework.processes.actions."),
    );
  expect(panel()!.textContent).toContain("rework.processes.activityStatus.done");
  expect(actions().map((button) => button.textContent)).toEqual(["rework.processes.actions.reopen_activity"]);
  act(() => actions()[0].click());
  expect(onAction).toHaveBeenCalledWith({ action: "reopen_activity", target: "bpu" });
  render(true);
  expect(actions()).toHaveLength(0);
});

it("locks a phase until its checkpoint's Go, and says a No-Go stopped the process", () => {
  const onLinkDeliverable = vi.fn();
  const state = {
    ...DEMO_VIEW_STATE,
    status: "no_go" as const,
    checkpoints: {
      ...DEMO_VIEW_STATE.checkpoints,
      go_no_go: { ...DEMO_VIEW_STATE.checkpoints.go_no_go, status: "no_go" as const },
    },
  };
  act(() =>
    root.render(
      inRouter(
        <ProjectProcessView
          definition={definition}
          state={state}
          agents={DEMO_AGENTS}
          roleAssignments={{}}
          onAction={vi.fn()}
          onLinkDeliverable={onLinkDeliverable}
          onUnlinkDeliverable={vi.fn()}
        />,
        "go_no_go",
      ),
    ),
  );
  // The decision that stopped the process opens from the address.
  expect(container.querySelector('section[aria-label="Go / No-Go"]')).not.toBeNull();
  const depot = [...container.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")].find((button) =>
    button.textContent?.includes("Relecture et dépôt"),
  )!;
  // A lock in place of the status, the card dimmed; its name says the decision it
  // waits for.
  expect(depot.querySelector('[role="img"]')).not.toBeNull();
  expect(depot.textContent).not.toContain("rework.processes.phaseStatus");
  expect(depot.getAttribute("aria-label")).toContain("rework.processes.project.locked:Revue de l'offre");
  expect(depot.parentElement!.hasAttribute("data-locked")).toBe(true);
  // Its activities read as locked too: dimmed, a lock at the end of their name.
  const inner = container.querySelector<HTMLButtonElement>('button[aria-label^="4.1 Vérifier les clauses du CCAP, "]')!;
  expect(inner.getAttribute("aria-label")).toBe(
    "4.1 Vérifier les clauses du CCAP, rework.processes.project.locked:Revue de l'offre",
  );
  expect(inner.querySelector('[role="img"]')?.getAttribute("aria-label")).toBe(
    "rework.processes.project.locked:Revue de l'offre",
  );
  expect(inner.parentElement!.hasAttribute("data-locked")).toBe(true);
  // A workable phase is not dimmed.
  const qualification = [...container.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")].find((button) =>
    button.textContent?.includes("Qualification"),
  )!;
  expect(qualification.parentElement!.hasAttribute("data-locked")).toBe(false);
  expect(container.textContent).not.toContain("decisionAwaited");
  expect(container.textContent).toContain("rework.processes.project.stopped");
  expect(container.textContent).toContain("rework.processes.project.stoppedBy:Go / No-Go");
  // Locked work still opens; it is read, never worked on: no link.
  act(() => inner.click());
  const detail = container.querySelector<HTMLElement>('section[aria-label="Vérifier les clauses du CCAP"]')!;
  expect(detail.textContent).toContain("rework.processes.project.opensAfter:Revue de l'offre");
  expect(detail.querySelector('button[aria-label="rework.processes.project.linkDocument"]')).toBeNull();
  // Work that is not locked offers the link.
  act(() => container.querySelector<HTMLButtonElement>('button[aria-label^="1.1 Analyser le DCE, "]')!.click());
  expect(
    container.querySelector(
      'section[aria-label="Analyser le DCE"] button[aria-label="rework.processes.project.unlinkDocument"]',
    ),
  ).not.toBeNull();
  // The process guides: no completion button at its end, and no status on its card.
  act(() =>
    container.querySelector<HTMLButtonElement>('button[aria-label^="rework.processes.project.end ·"]')?.click(),
  );
  expect(container.textContent).not.toContain("complete_process");
  const end = container.querySelector<HTMLElement>('section[aria-label="rework.processes.project.endName"]')!;
  expect(end.textContent).not.toContain("rework.processes.processStatus");
});

it("links an input from its tile, in the activity's inputs folder for an expected document", () => {
  const onLinkDeliverable = vi.fn();
  const onUnlinkDeliverable = vi.fn();
  act(() =>
    root.render(
      inRouter(
        <ProjectProcessView
          definition={definition}
          state={DEMO_VIEW_STATE}
          agents={DEMO_AGENTS}
          roleAssignments={{ chef_offre: ["u1"] }}
          onAction={vi.fn()}
          onLinkDeliverable={onLinkDeliverable}
          onUnlinkDeliverable={onUnlinkDeliverable}
        />,
        "rediger",
      ),
    ),
  );
  const inputs = [...container.querySelectorAll("span")].find(
    (span) => span.textContent === "rework.processes.project.inputs",
  )!.parentElement!;
  const button = (label: string) =>
    inputs.querySelector<HTMLButtonElement>(`button[aria-label="rework.processes.project.${label}"]`);
  act(() => button("linkDocument")?.click());
  expect(onLinkDeliverable).toHaveBeenCalledWith("dce", "rediger");
  // The upstream deliverable is linked: its tile offers to remove the shared link.
  act(() => button("unlinkDocument")?.click());
  expect(onUnlinkDeliverable).toHaveBeenCalledWith("synthese_dce");
});

it("skips an activity without a dialog, never offers Start, and opens a linked input", () => {
  const onAction = vi.fn();
  const onOpenDocument = vi.fn();
  const state = {
    ...DEMO_VIEW_STATE,
    work: {
      ...DEMO_VIEW_STATE.work,
      rediger: {
        ...DEMO_VIEW_STATE.work.rediger,
        status: "todo" as const,
        actions: ["start_activity" as const, "finish_activity" as const, "skip_activity" as const],
      },
    },
  };
  act(() =>
    root.render(
      inRouter(
        <ProjectProcessView
          definition={definition}
          state={state}
          agents={DEMO_AGENTS}
          roleAssignments={{ chef_offre: ["u1"] }}
          onAction={onAction}
          onOpenDocument={onOpenDocument}
        />,
        "rediger",
      ),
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
  expect(container.textContent).toContain("rework.processes.activityStatus.todo");
  expect(container.textContent).not.toContain("rework.processes.actions.start_activity");

  const skip = [...container.querySelectorAll("button")].find((button) =>
    button.textContent?.endsWith("rework.processes.actions.skip_activity"),
  );
  act(() => skip?.click());
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(onAction).toHaveBeenCalledWith({ action: "skip_activity", target: "rediger" });
});

it("opens a linked deliverable from its activity and from the final deliverables", () => {
  const onOpenDocument = vi.fn();
  act(() =>
    root.render(
      inRouter(
        <ProjectProcessView
          definition={definition}
          state={DEMO_VIEW_STATE}
          agents={DEMO_AGENTS}
          roleAssignments={{ chef_offre: ["u1"] }}
          onAction={vi.fn()}
          onOpenDocument={onOpenDocument}
        />,
        "analyser_dce",
      ),
    ),
  );
  const openButtons = () =>
    [...(panel()?.querySelectorAll("button") ?? [])].filter(
      (button) => button.textContent === "rework.processes.project.openDocument",
    );
  // The activity's linked deliverable opens; its expected DCE, not linked, does not.
  expect(openButtons()).toHaveLength(1);
  act(() => openButtons()[0].click());
  expect(onOpenDocument).toHaveBeenLastCalledWith("doc-1", "Synthese_DCE.docx");

  act(() =>
    container.querySelector<HTMLButtonElement>('button[aria-label^="rework.processes.project.end ·"]')?.click(),
  );
  // Two of the three final deliverables are linked: each opens, the third has no action.
  expect(openButtons()).toHaveLength(2);
  act(() => openButtons()[1].click());
  expect(onOpenDocument).toHaveBeenLastCalledWith("doc-2", "BPU.xlsx");
});

it("assigns roles in place and flags a decision whose role has no member", () => {
  const onAssign = vi.fn();
  const onLaunchAgent = vi.fn();
  const agents = {
    ...DEMO_AGENTS,
    "team/redacteur-memoire": { ...DEMO_AGENTS["team/redacteur-memoire"], agent_instance_id: "agent-1" },
  };
  act(() =>
    root.render(
      inRouter(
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
        "memoire",
      ),
    ),
  );
  const text = container.textContent ?? "";
  // The checkpoint after the phase open in the panel is decided by `direction`, who has no member.
  expect(text).toContain("rework.processes.roles.noMemberFor:Direction commerciale");
  // Its label in the summary is flagged too.
  expect(container.querySelector('[data-unassigned="true"]')?.textContent).toContain("Direction commerciale");
  // Every holder has an individual remove action; removing the last leaves the role empty.
  expect(text).toContain("Camille L.");
  act(() => buttonWithText("rework.processes.roles.edit")?.click());
  const remove = document.querySelector<HTMLButtonElement>(
    '[role="dialog"] button[aria-label="rework.processes.associate.removeMember:Camille L."]',
  );
  act(() => remove?.click());
  expect(onAssign).toHaveBeenCalledWith("chef_offre", []);
  // The checkpoint waiting for `direction` still offers to add a member.
  expect(
    container.querySelectorAll('button[aria-label="rework.processes.roles.add:Direction commerciale"]').length,
  ).toBe(1);
  act(() => container.querySelector<HTMLButtonElement>('button[aria-label^="2.1 Rédiger le mémoire, "]')!.click());
  const launch = [...container.querySelectorAll("button")].find((button) =>
    button.getAttribute("aria-label")?.startsWith("rework.agentCard.chat · "),
  );
  act(() => launch?.click());
  expect(onLaunchAgent).toHaveBeenCalledWith("rediger", expect.objectContaining({ agent_instance_id: "agent-1" }));
});

it("preserves every holder when adding or removing one and blocks edits while busy or read-only", () => {
  const members = [
    { id: "alice", name: "Alice" },
    { id: "bob", name: "Bob" },
    { id: "carol", name: "Carol" },
  ];
  const assigned = vi.fn();
  function Roles({ busy = false, writable = true }) {
    const [ids, setIds] = useState(["alice", "bob"]);
    return (
      <ProcessRoleLine
        role={{ key: "lead", name: "Lead" }}
        decides
        ids={ids}
        personName={(id) => members.find((member) => member.id === id)!.name}
        editing={
          writable
            ? {
                members,
                busy,
                onAssign: (role, next) => {
                  assigned(role, next);
                  setIds(next);
                },
              }
            : undefined
        }
      />
    );
  }
  act(() => root.render(<Roles />));
  expect(container.textContent).toContain("Alice");
  expect(container.textContent).toContain("Bob");
  act(() => buttonWithText("rework.processes.associate.addMemberTo:Lead")!.click());
  const carol = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
    (item) => item.textContent === "Carol",
  )!;
  act(() => carol.click());
  expect(assigned).toHaveBeenLastCalledWith("lead", ["alice", "bob", "carol"]);
  act(() => buttonWithText("rework.processes.associate.removeMember:Alice")!.click());
  expect(assigned).toHaveBeenLastCalledWith("lead", ["bob", "carol"]);
  act(() => root.render(<Roles busy />));
  expect(buttonWithText("rework.processes.associate.removeMember:Bob")).toBeUndefined();
  expect(buttonWithText("rework.processes.associate.addMemberTo:Lead")).toBeUndefined();
  act(() => root.render(<Roles writable={false} />));
  expect(container.textContent).toContain("Bob");
  expect(container.textContent).toContain("Carol");
  expect(container.querySelector("button")).toBeNull();
  act(() => root.render(<Roles />));
  act(() => buttonWithText("rework.processes.associate.removeMember:Bob")!.click());
  act(() => buttonWithText("rework.processes.associate.removeMember:Carol")!.click());
  expect(assigned).toHaveBeenLastCalledWith("lead", []);
  expect(container.textContent).toContain("rework.processes.associate.noMemberDeciding");
});

it("is read-only without role editing and hides the launch of an agent without instance", () => {
  act(() =>
    root.render(
      inRouter(
        <ProjectProcessView
          definition={definition}
          state={DEMO_VIEW_STATE}
          agents={DEMO_AGENTS}
          roleAssignments={{}}
          readOnly
          onAction={vi.fn()}
          onLaunchAgent={vi.fn()}
        />,
        "memoire",
      ),
    ),
  );
  expect(container.textContent).toContain("rework.processes.roles.noMemberFor:Chef d'offre");
  expect(container.querySelector('button[aria-label^="rework.processes.roles.add"]')).toBeNull();
  // Every role fits on its line: a reader has nothing more to open.
  expect(buttonWithText("rework.processes.roles.edit")).toBeUndefined();
  expect(container.textContent).not.toContain("rework.processes.roles.more");
  act(() => container.querySelector<HTMLButtonElement>('button[aria-label^="2.1 Rédiger le mémoire, "]')!.click());
  const chats = [...container.querySelectorAll<HTMLButtonElement>("button")].filter((button) =>
    button.getAttribute("aria-label")?.startsWith("rework.agentCard.chat · "),
  );
  expect(chats.every((button) => button.disabled)).toBe(true);
});

it("opens the wiki pages of a phase and an activity, and creates a missing activity page", () => {
  const onOpenWikiPage = vi.fn();
  const onCreateActivityPage = vi.fn();
  const state: ProcessViewState = {
    ...DEMO_VIEW_STATE,
    work: { ...DEMO_VIEW_STATE.work, memoire: { ...DEMO_VIEW_STATE.work.memoire, wiki_page_id: "page-phase" } },
  };
  act(() =>
    root.render(
      inRouter(
        <ProjectProcessView
          definition={definition}
          state={state}
          agents={DEMO_AGENTS}
          roleAssignments={{ chef_offre: ["u1"] }}
          onAction={vi.fn()}
          onOpenWikiPage={onOpenWikiPage}
          onCreateActivityPage={onCreateActivityPage}
        />,
        "memoire",
      ),
    ),
  );
  const byText = (label: string) =>
    [...container.querySelectorAll<HTMLButtonElement>("button")].filter(
      (button) => button.getAttribute("aria-label") === label,
    );
  // The phase has its page, an icon button in its panel's header beside its title.
  expect(byText("rework.processes.project.wikiPage")).toHaveLength(1);
  expect(byText("rework.processes.project.wikiPage")[0].closest("section")?.querySelector("h2")?.textContent).toBe(
    "Mémoire technique",
  );
  // The checkpoint after the phase is reached from the band, not from the phase's detail.
  const phaseDetail = container.querySelector<HTMLElement>('section[aria-label="Mémoire technique"]')!;
  // Its eyebrow names the kind alone, its status on the same line.
  expect(phaseDetail.querySelector("h2")?.previousElementSibling?.textContent).toMatch(
    /^rework\.processes\.editor\.phaseKindrework\.processes\.phaseStatus\./,
  );
  expect(
    [...phaseDetail.querySelectorAll("button")].some((button) => button.textContent?.includes("Revue de l'offre")),
  ).toBe(false);
  act(() => byText("rework.processes.project.wikiPage")[0].click());
  expect(onOpenWikiPage).toHaveBeenCalledWith("page-phase");
  // The activity "rediger" has none yet.
  act(() => container.querySelector<HTMLButtonElement>('button[aria-label^="2.1 Rédiger le mémoire, "]')!.click());
  act(() => byText("rework.processes.project.createWikiPage")[0].click());
  expect(onCreateActivityPage).toHaveBeenCalledWith("rediger");

  const withPage = {
    ...state,
    work: { ...state.work, rediger: { ...state.work.rediger, wiki_page_id: "page-activity" } },
  };
  act(() =>
    root.render(
      inRouter(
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
    ),
  );
  expect(byText("rework.processes.project.createWikiPage")).toHaveLength(0);
  act(() => byText("rework.processes.project.wikiPage")[0].click());
  expect(onOpenWikiPage).toHaveBeenLastCalledWith("page-activity");
});

it("hides the wiki page creation from a reader", () => {
  act(() =>
    root.render(
      inRouter(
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
    ),
  );
  expect(container.querySelector('button[aria-label="rework.processes.project.createWikiPage"]')).toBeNull();
});

it("edits a checkpoint as its own item: its deciders, its removal and a new one", () => {
  const onEdit = vi.fn();
  act(() => root.render(<ProcessEditorView definition={definition} agents={DEMO_AGENTS} onEdit={onEdit} />));
  const review = container.querySelector('section[aria-label="Revue de l\'offre"]')!;
  expect(review.textContent).toContain("Toutes les exigences du CCTP sont traitées");
  expect(review.textContent).toContain("Mémoire technique");
  act(() =>
    review
      .querySelector<HTMLButtonElement>('button[aria-label="rework.processes.editor.remove:Direction commerciale"]')
      ?.click(),
  );
  expect(onEdit).toHaveBeenCalledWith({
    kind: "set_checkpoint_by",
    checkpointKey: "revue_offre",
    roleKeys: ["chef_offre"],
  });
  act(() =>
    container
      .querySelector<HTMLButtonElement>('button[aria-label="rework.processes.editor.removeCheckpoint:Go / No-Go"]')
      ?.click(),
  );
  expect(onEdit).toHaveBeenCalledWith({ kind: "remove_checkpoint", checkpointKey: "go_no_go" });
  // No decision follows "Relecture et dépôt" nor either decision, which work follows:
  // one can be added after each of them, and only there.
  const adds = [...container.querySelectorAll<HTMLButtonElement>("button")].filter((button) =>
    button.textContent?.endsWith("rework.processes.editor.addCheckpoint"),
  );
  expect(adds.map((button) => button.getAttribute("aria-label"))).toEqual([
    "rework.processes.editor.addCheckpointAfter:Go / No-Go",
    "rework.processes.editor.addCheckpointAfter:Revue de l'offre",
    "rework.processes.editor.addCheckpointAfter:Relecture et dépôt",
  ]);
  act(() => adds[2].click());
  expect(onEdit).toHaveBeenCalledWith({
    kind: "add_checkpoint",
    after: "depot",
    name: "rework.processes.editor.checkpointDefaultName",
  });
  // After a decision, the new one comes after it: decisions in a row.
  act(() => adds[0].click());
  expect(onEdit).toHaveBeenCalledWith({
    kind: "add_checkpoint",
    after: "go_no_go",
    name: "rework.processes.editor.checkpointDefaultName",
  });
});

it("draws and edits checkpoints between activities in the editor, as those between phases", () => {
  const onEdit = vi.fn();
  const bid = parseProcessYaml(NESTED_CHECKPOINTS_EXAMPLE_YAML).definition!;
  act(() => root.render(<ProcessEditorView definition={bid} agents={{}} onEdit={onEdit} />));
  // QA stands in the flow of the activity holding it, between its activities.
  const writing = container.querySelector<HTMLElement>('article[aria-label="1.2 Rédaction de l\'offre"]')!;
  const qa = writing.querySelector<HTMLElement>('section[aria-label="QA"]')!;
  const slot = qa.parentElement!;
  expect(slot.previousElementSibling).toBeNull();
  expect(slot.parentElement!.previousElementSibling?.previousElementSibling?.textContent).toContain("Offre technique");
  expect(qa.textContent).toContain(
    "rework.processes.checkpoint.after:Offre technique rework.processes.and Offre financière",
  );
  // Its deciders and its removal, by its key.
  act(() =>
    container
      .querySelector<HTMLElement>('section[aria-label="BKO — Bid Kick-Off"]')!
      .querySelector<HTMLButtonElement>('button[aria-label="rework.processes.editor.remove:Board"]')!
      .click(),
  );
  expect(onEdit).toHaveBeenCalledWith({ kind: "set_checkpoint_by", checkpointKey: "bko", roleKeys: [] });
  act(() =>
    qa.querySelector<HTMLButtonElement>('button[aria-label="rework.processes.editor.removeCheckpoint:QA"]')!.click(),
  );
  expect(onEdit).toHaveBeenCalledWith({ kind: "remove_checkpoint", checkpointKey: "qa" });
  // One can be added after an activity another one beside it comes after.
  act(() =>
    root.render(
      <ProcessEditorView
        definition={parseProcessYaml(ACTIVITY_CARDS_EXAMPLE_YAML).definition!}
        agents={{}}
        onEdit={onEdit}
      />,
    ),
  );
  const read = container.querySelector<HTMLElement>('article[aria-label="1.1 Read the tender"]')!;
  const add = [...read.querySelectorAll("button")].find((button) =>
    button.textContent?.endsWith("rework.processes.editor.addCheckpoint"),
  )!;
  act(() => add.click());
  expect(onEdit).toHaveBeenCalledWith({
    kind: "add_checkpoint",
    after: "read",
    name: "rework.processes.editor.checkpointDefaultName",
  });
  expect(add.getAttribute("aria-label")).toBe("rework.processes.editor.addCheckpointAfter:Read the tender");
  // The flows scroll and are reachable from the keyboard, named after their card.
  expect(read.closest('[role="group"]')?.getAttribute("aria-label")).toBe(
    "rework.processes.editor.activityFlow:Qualify",
  );
  expect(read.closest('[role="group"]')?.getAttribute("tabindex")).toBe("0");
  // Not after an activity nothing beside it waits for.
  const brief = container.querySelector<HTMLElement>('article[aria-label="1.3 Brief"]')!;
  expect(brief.textContent).not.toContain("rework.processes.editor.addCheckpoint");
  const addAfterRead = () =>
    container.querySelector(
      'article[aria-label="1.1 Read the tender"] button[aria-label^="rework.processes.editor.addCheckpointAfter"]',
    );
  // Not where a checkpoint beside it already follows it.
  const decided = ACTIVITY_CARDS_EXAMPLE_YAML.replace(
    "      - { key: brief, name: Brief }\n",
    "      - { key: brief, name: Brief }\n    checkpoints:\n      - { key: read_check, name: Read check, needs: [read] }\n",
  );
  act(() =>
    root.render(<ProcessEditorView definition={parseProcessYaml(decided).definition!} agents={{}} onEdit={onEdit} />),
  );
  expect(container.querySelector('section[aria-label="Read check"]')).not.toBeNull();
  expect(addAfterRead()).toBeNull();
  // Nor for a reader.
  act(() =>
    root.render(
      <ProcessEditorView
        definition={parseProcessYaml(ACTIVITY_CARDS_EXAMPLE_YAML).definition!}
        agents={{}}
        readOnly
        onEdit={onEdit}
      />,
    ),
  );
  expect(container.querySelector('article[aria-label="1.1 Read the tender"]')).not.toBeNull();
  expect(addAfterRead()).toBeNull();
});

it("selects a checkpoint as a phase, shows its detail in the panel and records a decision", () => {
  const onAction = vi.fn();
  const onLinkDeliverable = vi.fn();
  const state = {
    ...DEMO_VIEW_STATE,
    checkpoints: {
      ...DEMO_VIEW_STATE.checkpoints,
      revue_offre: { status: "pending" as const, actions: ["decide_go" as const], missing: ["memoire"] },
    },
  };
  act(() =>
    root.render(
      inRouter(
        <ProjectProcessView
          definition={definition}
          state={state}
          agents={DEMO_AGENTS}
          roleAssignments={{ direction: ["u2"] }}
          personName={(id) => (id === "u1" ? "Camille L." : "Dominique R.")}
          onAction={onAction}
          onLinkDeliverable={onLinkDeliverable}
        />,
      ),
    ),
  );
  const checkpoints = [...container.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")].filter((button) =>
    button.getAttribute("aria-label")?.includes("rework.processes.checkpoint.state."),
  );
  expect(checkpoints.map((button) => button.getAttribute("aria-label"))).toEqual([
    "Go / No-Go · rework.processes.checkpoint.state.go",
    "Revue de l'offre · rework.processes.checkpoint.state.upcoming",
  ]);
  // The diamond and the name sit in one card that selects the checkpoint.
  expect(checkpoints[1].textContent).toContain("Revue de l'offre");
  act(() => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    checkpoints[1].click();
  });
  expect(checkpoints[1].getAttribute("aria-pressed")).toBe("true");
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  const detail = container.querySelector<HTMLElement>('section[aria-label="Revue de l\'offre"]')!;
  // Opened from the keyboard, the detail takes the focus on its title.
  expect(document.activeElement?.tagName).toBe("H2");
  expect(detail.contains(document.activeElement)).toBe(true);
  expect(detail.textContent).toContain("Prix cohérent avec la marge");
  // A deliverable not linked yet is told, never in the way.
  expect(detail.textContent).toContain("rework.processes.checkpoint.missing:Mémoire technique");
  // The checkpoint's own deliverable is linked like an activity's.
  expect(detail.textContent).toContain("Compte rendu de la revue");
  act(() =>
    detail.querySelector<HTMLButtonElement>('button[aria-label="rework.processes.project.linkDocument"]')!.click(),
  );
  expect(onLinkDeliverable).toHaveBeenCalledWith("cr_revue");
  // A Go, with conditions or not, reads as success; a No-Go as an error.
  const outcomes = [...detail.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
  expect(outcomes.map((button) => button.dataset.selectedColor)).toEqual(["success", "success", "error"]);
  const outcome = outcomes.find(
    (button) => button.textContent === "rework.processes.actions.decide_go_with_conditions",
  );
  act(() => outcome?.click());
  const confirm = () =>
    [...detail.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent === "rework.processes.checkpoint.record",
    )!;
  // The Go with conditions is not offered by the server here, and has no conditions yet.
  expect(confirm().disabled).toBe(true);
  const go = [...detail.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(
    (button) => button.textContent === "rework.processes.actions.decide_go",
  );
  act(() => go?.click());
  expect(confirm().disabled).toBe(false);
  act(() => confirm().click());
  expect(onAction).toHaveBeenCalledWith(
    expect.objectContaining({
      action: "decide_go",
      target: "revue_offre",
      decision: { decided_on: expect.any(String), conditions: undefined },
    }),
    expect.any(Function),
  );
});

it("draws one diamond where parallel phases converge, each phase linked to it", () => {
  act(() =>
    root.render(
      inRouter(
        <ProjectProcessView
          definition={definition}
          state={DEMO_VIEW_STATE}
          agents={DEMO_AGENTS}
          roleAssignments={{}}
          onAction={vi.fn()}
        />,
      ),
    ),
  );
  const memoire = [...container.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")].find((button) =>
    button.textContent?.includes("Mémoire technique"),
  )!;
  const column = memoire.closest("[class*='slot']")!.parentElement!;
  // Both parallel phases stand in one column, each in a slot with its own links.
  expect(column.children).toHaveLength(2);
  expect(column.textContent).toContain("Chiffrage");
  // The next column holds the one checkpoint both converge on.
  const next = column.nextElementSibling?.nextElementSibling;
  expect(next?.querySelectorAll("button")).toHaveLength(1);
  expect(next?.textContent).toContain("Revue de l'offre");
});

it("shows a recorded decision with its conditions and who recorded it", () => {
  const state = {
    ...DEMO_VIEW_STATE,
    checkpoints: {
      ...DEMO_VIEW_STATE.checkpoints,
      go_no_go: {
        status: "go_with_conditions" as const,
        actions: [],
        missing: [],
        record: {
          recorded_by: "u2",
          decided_on: "2026-12-14",
          conditions: "Marge minimale 18 %",
          comment: null,
        },
      },
    },
  };
  act(() =>
    root.render(
      inRouter(
        <ProjectProcessView
          definition={definition}
          state={state}
          agents={DEMO_AGENTS}
          roleAssignments={{}}
          personName={(id) => (id === "u1" ? "Camille L." : "Dominique R.")}
          onAction={vi.fn()}
        />,
      ),
    ),
  );
  act(() =>
    container
      .querySelector<HTMLButtonElement>(
        'button[aria-label="Go / No-Go · rework.processes.checkpoint.state.go_with_conditions"]',
      )
      ?.click(),
  );
  const detail = container.querySelector<HTMLElement>('section[aria-label="Go / No-Go"]')!;
  expect(detail.textContent).toContain("Marge minimale 18 %");
  expect(detail.textContent).toContain("Dominique R.");
  // A decided checkpoint shows its record, not the form.
  expect(detail.querySelector('[role="radio"]')).toBeNull();
});

const nested = parseProcessYaml(NESTED_EXAMPLE_YAML).definition!;
const work = (status: ProcessViewState["work"][string]["status"], more = {}) => ({
  status,
  after: [],
  locked_by: [],
  done: 0,
  total: 0,
  actions: [],
  inputs: [],
  ...more,
});
const NESTED_STATE: ProcessViewState = {
  status: "running",
  current_phase: "qualify",
  checkpoints: {},
  work: {
    qualify: work("in_progress", { done: 0, total: 1 }),
    customer: work("in_progress", { done: 1, total: 2 }),
    map_people: work("done", { actions: ["reopen_activity"] }),
    meet: work("todo", { after: ["1.1.1"], actions: ["skip_activity", "finish_activity"] }),
    review: work("todo", { actions: ["skip_activity", "finish_activity"] }),
    submit: work("todo", { actions: ["skip_activity", "finish_activity"] }),
  },
  deliverables: {},
};

it("opens a parent activity on its progress and who carries it, and its leaves on their order", () => {
  const onAction = vi.fn();
  act(() =>
    root.render(
      inRouter(
        <ProjectProcessView
          definition={nested}
          state={NESTED_STATE}
          agents={{}}
          roleAssignments={{}}
          onAction={onAction}
        />,
        "customer",
      ),
    ),
  );
  const card = (label: string) => container.querySelector<HTMLButtonElement>(`button[aria-label^="${label}, "]`)!;
  // The parent's status comes from its activities. Only the leaves can be checked.
  expect(panel()!.getAttribute("aria-label")).toBe("Know the customer");
  expect(panel()!.textContent).toContain("rework.processes.project.progress:1|2");
  expect(panel()!.textContent).not.toContain("rework.processes.project.owner");
  expect(panel()!.textContent).not.toContain("rework.processes.project.contributors");
  expect(panel()!.textContent).toContain("1.1.1 Map the people");
  const [done, todo] = panel()!.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
  expect(done.checked).toBe(true);
  expect(todo.checked).toBe(false);
  act(() => todo.click());
  expect(onAction).toHaveBeenLastCalledWith({ action: "finish_activity", target: "meet" });
  act(() => done.click());
  expect(onAction).toHaveBeenLastCalledWith({ action: "reopen_activity", target: "map_people" });
  expect(panel()!.textContent).not.toContain("rework.processes.actions");
  // An activity that follows another says so, by number; one that does not says nothing.
  act(() => card("1.1.2 Meet them").click());
  expect(panel()!.textContent).toContain("rework.processes.project.after:1.1.1");
  // The leaf acts on its own key.
  const finish = [...panel()!.querySelectorAll("button")].find((button) =>
    button.textContent?.endsWith("rework.processes.actions.finish_activity"),
  );
  act(() => finish?.click());
  expect(onAction).toHaveBeenCalledWith({ action: "finish_activity", target: "meet" });
  act(() => card("1.1.1 Map the people").click());
  expect(panel()!.getAttribute("aria-label")).toBe("Map the people");
  expect(panel()!.textContent).not.toContain("rework.processes.project.after");
  // Guidance stays closed until asked for.
  act(() => card("1.2 Capture review").click());
  const toggle = panel()!.querySelector<HTMLButtonElement>("button[aria-expanded]")!;
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(toggle.textContent).toContain("rework.processes.project.guidance");
});

it("keeps locked, skipped, read-only and unavailable work out of checklist mutations", () => {
  const onAction = vi.fn();
  const render = (state: ProcessViewState, readOnly = false, busy = false) =>
    act(() =>
      root.render(
        inRouter(
          <ProjectProcessView
            definition={nested}
            state={state}
            agents={{}}
            roleAssignments={{}}
            onAction={onAction}
            readOnly={readOnly}
            busy={busy}
          />,
          "customer",
        ),
      ),
    );
  const boxes = () => [...panel()!.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
  render(NESTED_STATE, true);
  expect(boxes().map((box) => box.disabled)).toEqual([true, true]);
  render(NESTED_STATE, false, true);
  expect(boxes().map((box) => box.disabled)).toEqual([true, true]);
  render({ ...NESTED_STATE, work: { ...NESTED_STATE.work, meet: work("todo") } });
  expect(boxes().map((box) => box.disabled)).toEqual([false, true]);
  render({
    ...NESTED_STATE,
    work: {
      ...NESTED_STATE.work,
      map_people: work("skipped", { actions: ["reopen_activity"] }),
      meet: work("todo", { locked_by: ["review_gate"] }),
    },
  });
  expect(boxes()).toHaveLength(0);
  expect(panel()!.textContent).toContain("rework.processes.activityStatus.skipped");
  expect(onAction).not.toHaveBeenCalled();
});

it("resizes guidance vertically and remembers the chosen height when reopened", () => {
  act(() => root.render(<ProcessGuidance text={"Long instructions. ".repeat(120)} />));
  const toggle = container.querySelector<HTMLButtonElement>("button[aria-expanded]")!;
  const grip = container.querySelector<HTMLElement>('[role="separator"]')!;
  const region = container.querySelector<HTMLElement>('[role="region"]')!;
  const press = (key: string) =>
    act(() => {
      grip.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    });
  act(() => toggle.click());
  const initial = region.style.maxHeight;
  press("ArrowDown");
  expect(region.style.maxHeight).not.toBe(initial);
  const taller = region.style.maxHeight;
  act(() => toggle.click());
  act(() => toggle.click());
  expect(region.style.maxHeight).toBe(taller);
  press("ArrowUp");
  expect(region.style.maxHeight).toBe(initial);
});

it("opens a role's guidance from a button beside its holders, and none for a role without", () => {
  act(() =>
    root.render(
      inRouter(
        <ProjectProcessView
          definition={nested}
          state={NESTED_STATE}
          agents={{}}
          roleAssignments={{}}
          roleEditing={{ members: [{ id: "u1", name: "Camille L." }], onAssign: vi.fn() }}
          onAction={vi.fn()}
        />,
      ),
    ),
  );
  act(() => buttonWithText("rework.processes.roles.edit")?.click());
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
  // Only `capture_lead` has guidance: one button, none for `sales`.
  const toggles = [...dialog.querySelectorAll<HTMLButtonElement>("button[aria-expanded]")].filter((button) =>
    button.getAttribute("aria-label")?.startsWith("rework.processes.roles.guidance:"),
  );
  expect(toggles).toHaveLength(1);
  expect(toggles[0].getAttribute("aria-expanded")).toBe("false");
  expect(dialog.textContent).not.toContain("Owns the capture plan.");
  act(() => toggles[0].click());
  expect(toggles[0].getAttribute("aria-expanded")).toBe("true");
  expect(dialog.textContent).toContain("Owns the capture plan.");
});

it("keeps the roles on one line, counting those wrapped out of sight and offering them all", () => {
  // The first role holds the line; every other one wraps below it, out of sight.
  const rect = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const index =
      this.parentElement?.getAttribute("role") === "group" ? [...this.parentElement.children].indexOf(this) : 0;
    const top = index > 0 ? 40 : 0;
    return {
      left: 0,
      right: 60,
      top,
      bottom: top + 32,
      width: 60,
      height: 32,
      x: 0,
      y: top,
      toJSON: () => ({}),
    } as DOMRect;
  });
  try {
    act(() =>
      root.render(
        inRouter(
          <ProjectProcessView
            definition={nested}
            state={NESTED_STATE}
            agents={{}}
            roleAssignments={{}}
            readOnly
            onAction={vi.fn()}
          />,
        ),
      ),
    );
    const tags = [...container.querySelectorAll('[role="group"] > span')];
    expect(tags.length).toBeGreaterThan(1);
    expect(tags[0].getAttribute("aria-hidden")).not.toBe("true");
    expect(tags.slice(1).every((tag) => tag.getAttribute("aria-hidden") === "true")).toBe(true);
    // The way to all of them says how many are out of sight; a reader opens them read only.
    const more = [...container.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
      button.textContent?.includes("rework.processes.roles.more"),
    );
    expect(more).toBeDefined();
    act(() => more!.click());
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.textContent).toContain("rework.processes.roles.title");
  } finally {
    rect.mockRestore();
  }
});

it("works on a phase without activities as on an activity", () => {
  const onAction = vi.fn();
  act(() =>
    root.render(
      inRouter(
        <ProjectProcessView
          definition={nested}
          state={NESTED_STATE}
          agents={{}}
          roleAssignments={{}}
          onAction={onAction}
        />,
      ),
    ),
  );
  const card = [...container.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")].find((button) =>
    button.textContent?.includes("Submit"),
  )!;
  // No progress to count on its card: its status says it all.
  expect(card.querySelector('[role="progressbar"]')).toBeNull();
  act(() => card.click());
  const detail = container.querySelector<HTMLElement>('section[aria-label="Submit"]')!;
  expect(detail.textContent).toContain("Offer");
  const buttons = [...detail.querySelectorAll("button")].map((button) => button.textContent ?? "");
  const position = (action: string) => buttons.findIndex((text) => text.endsWith(`rework.processes.actions.${action}`));
  // Skip on the left, Finish on the right.
  expect(position("skip_activity")).toBeGreaterThanOrEqual(0);
  expect(position("skip_activity")).toBeLessThan(position("finish_activity"));
  act(() => detail.querySelectorAll("button")[position("skip_activity")].click());
  expect(onAction).toHaveBeenCalledWith({ action: "skip_activity", target: "submit" });
});

it("draws nested activities and a phase's own work in the editor", () => {
  act(() => root.render(<ProcessEditorView definition={nested} agents={{}} onEdit={vi.fn()} />));
  const parent = container.querySelector<HTMLElement>('article[aria-label="1.1 Know the customer"]')!;
  expect(parent.querySelector('article[aria-label="1.1.2 Meet them"]')?.textContent).toContain(
    "rework.processes.project.after:1.1.1",
  );
  const submit = container.querySelector<HTMLElement>('section[aria-label="Submit"]')!;
  expect(submit.textContent).toContain("Offer");
});

const withCards = parseProcessYaml(ACTIVITY_CARDS_EXAMPLE_YAML).definition!;
const CARDS_STATE: ProcessViewState = {
  status: "running",
  current_phase: "baseline",
  checkpoints: {},
  work: {
    qualify: work("done", { done: 2, total: 3 }),
    read: work("done"),
    decide: work("done"),
    brief: work("skipped"),
    baseline: work("in_progress", { done: 0, total: 1 }),
    solution: work("in_progress", { done: 1, total: 2 }),
    architecture: work("done", { actions: ["reopen_activity"] }),
    costing: work("todo", { after: ["2.1.1"], actions: ["skip_activity", "finish_activity"] }),
    define: work("todo", { locked_by: ["bko"] }),
    submit: work("todo", { locked_by: ["bko", "bbr"] }),
  },
  deliverables: {},
};

it("shows each phase's activities as small cards that open them", () => {
  act(() =>
    root.render(
      inRouter(
        <ProjectProcessView
          definition={withCards}
          state={CARDS_STATE}
          agents={{}}
          roleAssignments={{}}
          onAction={vi.fn()}
        />,
      ),
    ),
  );
  // Activities in sequence go left to right, those in parallel stack in one column; a
  // parent holds its own small cards; a phase without activities shows none.
  const mini = (label: string) => container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  const decide = mini("1.2 Decide, rework.processes.activityStatus.done")!;
  const read = mini("1.1 Read the tender, rework.processes.activityStatus.done")!;
  const brief = mini("1.3 Brief, rework.processes.activityStatus.skipped")!;
  const columnOf = (button: HTMLElement) => button.closest("[class*='slot']")!.parentElement!;
  expect(columnOf(read)).toBe(columnOf(brief));
  expect(columnOf(decide)).not.toBe(columnOf(read));
  expect(columnOf(read).nextElementSibling?.nextElementSibling).toBe(columnOf(decide));
  // Each card reads its number on its own line, above its name.
  expect(decide.firstElementChild?.textContent).toBe("rework.processes.editor.activityNumber:1.2");
  const solution = mini("2.1 Solution, rework.processes.activityStatus.in_progress")!;
  const costing = mini("2.1.2 Costing, rework.processes.activityStatus.todo")!;
  expect(solution.parentElement!.contains(costing)).toBe(true);
  const defineCard = [...container.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")].find((button) =>
    button.textContent?.includes("Define"),
  )!;
  expect(defineCard.parentElement!.querySelectorAll("button").length).toBe(1);
  // A small card has no tooltip: the button's name carries its full name.
  expect(costing.getAttribute("aria-describedby")).toBeNull();
  // A small card opens its activity in the panel, which takes the focus on its title:
  // without a ring after a click, the page not moving; with one from the keyboard.
  act(() => {
    costing.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    costing.click();
  });
  expect(costing.getAttribute("aria-pressed")).toBe("true");
  const detail = panel()!;
  expect(detail.getAttribute("aria-label")).toBe("Costing");
  expect(document.activeElement).toBe(detail.querySelector("h2"));
  // Its leaf work is there, with its buttons, and its own guidance only; no path: the
  // graph shows where it stands.
  expect(detail.textContent).toContain("rework.processes.actions.finish_activity");
  expect(detail.textContent).toContain("rework.processes.project.guidance");
  expect(detail.querySelector("nav")).toBeNull();
  // The close button gives the focus back to the card, the panel gone.
  act(() =>
    detail.querySelector<HTMLButtonElement>('button[aria-label="rework.processes.project.closeDetail"]')!.click(),
  );
  expect(panel()).toBeNull();
  expect(costing.getAttribute("aria-pressed")).toBe("false");
  expect(document.activeElement).toBe(costing);
  // Opened from the keyboard, Escape closes it the same way.
  act(() => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    costing.click();
  });
  expect(document.activeElement).toBe(panel()!.querySelector("h2"));
  act(() => {
    document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  expect(panel()).toBeNull();
  expect(document.activeElement).toBe(costing);
  // The parent lists direct activities alongside its progress.
  act(() => solution.click());
  expect(panel()!.getAttribute("aria-label")).toBe("Solution");
  expect(panel()!.textContent).toContain("rework.processes.project.progress:1|2");
  expect(panel()!.textContent).toContain("Costing");
  // The phase head opens the phase.
  const baseline = [...container.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")].find((button) =>
    button.textContent?.includes("Baseline"),
  )!;
  act(() => baseline.click());
  expect(panel()!.getAttribute("aria-label")).toBe("Baseline");
});

it("tells that the process does not describe a phase yet, without a way to adjust it from the panel", () => {
  act(() =>
    root.render(
      inRouter(
        <ProjectProcessView
          definition={withCards}
          state={CARDS_STATE}
          agents={{}}
          roleAssignments={{}}
          readOnly={false}
          onAction={vi.fn()}
          onAdjust={vi.fn()}
        />,
        "submit",
      ),
    ),
  );
  const work = () => panel()!;
  expect(work().textContent).toContain("rework.processes.project.sparsePhase");
  // Adjusting is a process-wide action: it lives on the process card only.
  expect(work().textContent).not.toContain("rework.processes.project.adjust");
  // A phase the process describes says nothing of the kind.
  act(() =>
    [...container.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")]
      .find((button) => button.textContent?.includes("Define"))!
      .click(),
  );
  expect(work().textContent).toContain("Offer");
  expect(work().textContent).not.toContain("rework.processes.project.sparsePhase");
});

it("closes the panel when the item in the address is gone, focus kept in the page", () => {
  const view = (definition: typeof withCards, item?: string) =>
    act(() =>
      root.render(
        inRouter(
          <ProjectProcessView
            definition={definition}
            state={CARDS_STATE}
            agents={{}}
            roleAssignments={{}}
            onAction={vi.fn()}
          />,
          item,
        ),
      ),
    );
  // An unknown key opens nothing.
  view(withCards, "ghost");
  expect(panel()).toBeNull();
  // The open item disappears while its panel holds the focus: the panel closes, the
  // focus goes to the graph's stage rather than to nothing.
  act(() => container.querySelector<HTMLButtonElement>('button[aria-label^="2.1.2 Costing, "]')!.click());
  expect(panel()!.contains(document.activeElement)).toBe(true);
  view(nested);
  expect(panel()).toBeNull();
  expect(document.activeElement?.getAttribute("tabindex")).toBe("-1");
  expect(document.activeElement?.tagName).toBe("DIV");
});

it("arrives with the panel closed, the graph centred on the work in progress", () => {
  const rect = (left: number, right: number) =>
    ({ top: 0, bottom: 0, left, right, width: right - left, height: 0 }) as DOMRect;
  const box = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    if (this.getAttribute("aria-label") === "rework.processes.project.phases") return rect(0, 400);
    if ((this as HTMLElement).dataset?.item === "rediger") return rect(900, 1100);
    return rect(0, 0);
  });
  try {
    act(() =>
      root.render(
        inRouter(
          <ProjectProcessView
            definition={definition}
            state={DEMO_VIEW_STATE}
            agents={DEMO_AGENTS}
            roleAssignments={{}}
            onAction={vi.fn()}
          />,
        ),
      ),
    );
    expect(panel()).toBeNull();
    // The card of the work in progress, from 900 to 1100, stands at the strip's centre, 200.
    const strip = container.querySelector<HTMLElement>('section[aria-label="rework.processes.project.phases"]')!;
    expect(strip.scrollLeft).toBe(800);
  } finally {
    box.mockRestore();
  }
});

it("waits for a fresh state before centring, then centres only once", () => {
  const rect = (left: number, right: number) =>
    ({ top: 0, bottom: 0, left, right, width: right - left, height: 0 }) as DOMRect;
  const box = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    if (this.getAttribute("aria-label") === "rework.processes.project.phases") return rect(0, 400);
    if ((this as HTMLElement).dataset?.item === "rediger") return rect(900, 1100);
    return rect(0, 0);
  });
  const view = (fresh: boolean) =>
    inRouter(
      <ProjectProcessView
        definition={definition}
        state={DEMO_VIEW_STATE}
        agents={DEMO_AGENTS}
        roleAssignments={{}}
        fresh={fresh}
        onAction={vi.fn()}
      />,
    );
  try {
    act(() => root.render(view(false)));
    const strip = container.querySelector<HTMLElement>('section[aria-label="rework.processes.project.phases"]')!;
    // A cached snapshot may show an earlier point of the work: no centring yet.
    expect(strip.scrollLeft).toBe(0);
    act(() => root.render(view(true)));
    expect(strip.scrollLeft).toBe(800);
    // A later refetch leaves the person's scrolling alone.
    strip.scrollLeft = 0;
    act(() => root.render(view(false)));
    act(() => root.render(view(true)));
    expect(strip.scrollLeft).toBe(0);
  } finally {
    box.mockRestore();
  }
});

it("brings a panel opened by a click into sight when it stands under the graph", () => {
  const scroll = vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(() => undefined);
  let panelTop = 320;
  const rect = (top: number, bottom: number) => ({ top, bottom, left: 0, right: 0, width: 0, height: 0 }) as DOMRect;
  const box = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    if (this.getAttribute("aria-label") === "rework.processes.project.phases") return rect(0, 300);
    if (this.querySelector?.('button[aria-label="rework.processes.project.closeDetail"]')) return rect(panelTop, 900);
    return rect(0, 0);
  });
  try {
    act(() =>
      root.render(
        inRouter(
          <ProjectProcessView
            definition={withCards}
            state={CARDS_STATE}
            agents={{}}
            roleAssignments={{}}
            onAction={vi.fn()}
          />,
        ),
      ),
    );
    const costing = container.querySelector<HTMLButtonElement>('button[aria-label^="2.1.2 Costing, "]')!;
    act(() => {
      costing.dispatchEvent(new Event("pointerdown", { bubbles: true }));
      costing.click();
    });
    expect(scroll).toHaveBeenCalledWith({ block: "nearest" });
    // Over the graph, the panel is already in sight.
    scroll.mockClear();
    panelTop = 0;
    const solution = container.querySelector<HTMLButtonElement>('button[aria-label^="2.1 Solution, "]')!;
    act(() => {
      solution.dispatchEvent(new Event("pointerdown", { bubbles: true }));
      solution.click();
    });
    expect(scroll).not.toHaveBeenCalled();
  } finally {
    scroll.mockRestore();
    box.mockRestore();
  }
});

it("makes a phase still to do stand out on the band", () => {
  const state: ProcessViewState = {
    ...CARDS_STATE,
    work: { ...CARDS_STATE.work, define: { ...CARDS_STATE.work.define, locked_by: [] } },
  };
  act(() =>
    root.render(
      inRouter(
        <ProjectProcessView definition={withCards} state={state} agents={{}} roleAssignments={{}} onAction={vi.fn()} />,
      ),
    ),
  );
  const badgeOf = (name: string) =>
    [...container.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")]
      .find((button) => button.textContent?.includes(name))!
      .querySelector("span[class*='tone']")!.className;
  // Its status badge takes the primary tone; the others keep theirs.
  expect(badgeOf("Define")).toContain("tonePrimary");
  expect(badgeOf("Baseline")).toContain("toneInfo");
  expect(badgeOf("Qualify")).toContain("toneSuccess");
});

const bid = parseProcessYaml(NESTED_CHECKPOINTS_EXAMPLE_YAML).definition!;
const BID_STATE: ProcessViewState = {
  status: "running",
  current_phase: "prepare_bid",
  checkpoints: {
    bko: {
      status: "go",
      actions: [],
      missing: [],
      record: { recorded_by: "u1", decided_on: "2026-12-14", conditions: null, comment: null },
    },
    qa: { status: "pending", actions: ["decide_go"], missing: [] },
    bbr: { status: "pending", actions: ["decide_go"], missing: [] },
  },
  work: {
    prepare_bid: work("in_progress", { done: 2, total: 6 }),
    response_strategy: work("done"),
    write_offer: work("in_progress", { done: 0, total: 4 }),
    technical: work("in_progress"),
    pricing: work("todo"),
    review: work("todo", { locked_by: ["qa"] }),
    finalize: work("todo", { locked_by: ["bbr"] }),
  },
  deliverables: {},
};

it("draws checkpoints between activities as diamonds that open their decision", () => {
  const onAction = vi.fn();
  act(() =>
    root.render(
      inRouter(
        <ProjectProcessView definition={bid} state={BID_STATE} agents={{}} roleAssignments={{}} onAction={onAction} />,
      ),
    ),
  );
  const diamond = (label: string) => container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
  const qa = diamond("QA · rework.processes.checkpoint.state.upcoming");
  // Inside the activity's card, between its parallel activities and the one after.
  const writing = container.querySelector<HTMLButtonElement>(
    'button[aria-label="1.2 Rédaction de l\'offre, rework.processes.activityStatus.in_progress"]',
  )!;
  expect(writing.parentElement!.contains(qa)).toBe(true);
  act(() => qa.click());
  expect(qa.getAttribute("aria-pressed")).toBe("true");
  const detail = container.querySelector<HTMLElement>('section[aria-label="QA"]')!;
  // Its eyebrow names the kind only, its status on the same line.
  expect(detail.textContent).not.toContain("rework.processes.checkpoint.after");
  expect(detail.querySelector("h2")?.previousElementSibling?.textContent).toBe(
    "rework.processes.checkpoint.titlerework.processes.checkpoint.state.upcoming",
  );
  // No path: the graph shows where it stands.
  expect(detail.querySelector("nav")).toBeNull();
  // Decided by its key, whatever its level.
  const record = [...detail.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent === "rework.processes.checkpoint.record",
  )!;
  act(() => record.click());
  expect(onAction).toHaveBeenCalledWith(
    expect.objectContaining({ action: "decide_go", target: "qa" }),
    expect.any(Function),
  );
  // A checkpoint between the phase's activities opens the same way.
  act(() => diamond("BKO — Bid Kick-Off · rework.processes.checkpoint.state.go").click());
  expect(panel()!.getAttribute("aria-label")).toBe("BKO — Bid Kick-Off");
});

it("locks an activity behind a checkpoint between activities, with its lock on its card", () => {
  act(() =>
    root.render(
      inRouter(
        <ProjectProcessView
          definition={bid}
          state={BID_STATE}
          agents={{}}
          roleAssignments={{}}
          onAction={vi.fn()}
          onLinkDeliverable={vi.fn()}
        />,
      ),
    ),
  );
  const finalize = container.querySelector<HTMLButtonElement>('button[aria-label^="1.3 Finaliser et déposer, "]')!;
  expect(finalize.getAttribute("aria-label")).toBe(
    "1.3 Finaliser et déposer, rework.processes.project.locked:BBR — Bid Board Review",
  );
  expect(finalize.querySelector('[role="img"]')?.getAttribute("aria-label")).toBe(
    "rework.processes.project.locked:BBR — Bid Board Review",
  );
  // An activity holding activities shows a Locked chip in place of its status.
  act(() =>
    root.render(
      inRouter(
        <ProjectProcessView
          definition={bid}
          state={{
            ...BID_STATE,
            work: {
              ...BID_STATE.work,
              write_offer: { ...BID_STATE.work.write_offer, locked_by: ["bko"] },
              technical: { ...BID_STATE.work.technical, locked_by: ["bko"] },
            },
          }}
          agents={{}}
          roleAssignments={{}}
          onAction={vi.fn()}
        />,
      ),
    ),
  );
  const writing = container.querySelector<HTMLButtonElement>('button[aria-label^="1.2 Rédaction de l\'offre, "]')!;
  expect(writing.querySelector('[role="img"]')).not.toBeNull();
  expect(writing.textContent).not.toContain("rework.processes.activityStatus");
  expect(container.querySelector('button[aria-label^="1.2.1 Offre technique, "] [role="img"]')).not.toBeNull();
  // The phase holding it is not locked: it keeps its status.
  const phase = [...container.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")].find((button) =>
    button.textContent?.includes("Prepare Bid"),
  )!;
  expect(phase.querySelector('[role="img"]')).toBeNull();
  // Opened, a locked activity is read, never worked on: no link.
  act(() => finalize.click());
  const detail = container.querySelector<HTMLElement>('section[aria-label="Finaliser et déposer"]')!;
  expect(detail.textContent).toContain("Offre déposée");
  // It says which decision it opens after.
  expect(detail.textContent).toContain("rework.processes.project.opensAfter:BBR — Bid Board Review");
  expect(detail.querySelector('button[aria-label="rework.processes.project.linkDocument"]')).toBeNull();
});

it("tells why a checkpoint between activities waits while the work holding it is locked", () => {
  const state: ProcessViewState = {
    ...BID_STATE,
    checkpoints: { ...BID_STATE.checkpoints, qa: { status: "pending", actions: [], missing: [], locked_by: ["bko"] } },
    work: { ...BID_STATE.work, write_offer: { ...BID_STATE.work.write_offer, locked_by: ["bko"] } },
  };
  act(() =>
    root.render(
      inRouter(
        <ProjectProcessView definition={bid} state={state} agents={{}} roleAssignments={{}} onAction={vi.fn()} />,
      ),
    ),
  );
  act(() =>
    container
      .querySelector<HTMLButtonElement>('button[aria-label="QA · rework.processes.checkpoint.state.upcoming"]')!
      .click(),
  );
  const decision = container.querySelector<HTMLElement>('section[aria-label="rework.processes.checkpoint.decision"]')!;
  expect(decision.textContent).toContain("rework.processes.project.opensAfter:BKO — Bid Kick-Off");
  expect(decision.textContent).not.toContain("rework.processes.project.decidedBy");
});

it("shows an agent awaiting its Engagement review as to validate, with a way to its page", () => {
  const onOpen = vi.fn();
  const waiting = {
    ref: "project/juriste",
    agent_instance_id: "a-1",
    space_id: "p-1",
    display_name: "Juriste",
    origin: "project" as const,
    missing: true,
    awaiting_validation: true,
  };
  act(() => root.render(<ProcessAgentCard agent={waiting} onChat={vi.fn()} onOpen={onOpen} />));
  const text = container.textContent ?? "";
  expect(text).toContain("rework.processes.agent.toValidate");
  expect(text).not.toContain("rework.processes.agent.missing");
  // It cannot serve yet: no Chat button, only the way to its Engagement.
  expect(container.querySelector('button[aria-label="rework.agentCard.chat · Juriste"]')).toBeNull();
  const validate = container.querySelector<HTMLButtonElement>(
    'button[aria-label="rework.processes.agent.validate · Juriste"]',
  );
  act(() => validate?.click());
  expect(onOpen).toHaveBeenCalledOnce();

  // The editor shows the same chip; a truly missing agent stays "missing".
  act(() => root.render(<ProcessAgentChip agent={waiting} context="editor" />));
  expect(container.textContent).toContain("rework.processes.agent.toValidate");
  act(() =>
    root.render(
      <ProcessAgentCard agent={{ ...waiting, awaiting_validation: false, agent_instance_id: null }} onOpen={onOpen} />,
    ),
  );
  expect(container.textContent).toContain("rework.processes.agent.missing");
  expect(container.querySelector("button")).toBeNull();
});

it("explains an unlinked team agent and does not offer a chat", () => {
  const agent = {
    ref: "team/helper",
    agent_instance_id: "a-1",
    space_id: "team-1",
    display_name: "Helper",
    origin: "team" as const,
    missing: true,
  };
  act(() => root.render(<ProcessAgentCard agent={agent} onChat={vi.fn()} />));
  expect(container.textContent).toContain("rework.processes.agent.notAdded");
  act(() => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    container.querySelector<HTMLElement>('[tabindex="0"]')?.focus();
  });
  expect(document.querySelector('[role="tooltip"]')?.textContent).toBe("rework.processes.agent.notAddedHint");
  expect(container.querySelector("button")).toBeNull();
});

it("resizes the panel from its handle's keyboard, within its bounds, over the graph's end", () => {
  localStorage.removeItem("process-detail:width");
  const wide = vi.spyOn(window, "matchMedia").mockImplementation(
    (query: string) =>
      ({
        matches: false,
        media: query,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      }) as unknown as MediaQueryList,
  );
  try {
    act(() =>
      root.render(
        inRouter(
          <ProjectProcessView
            definition={definition}
            state={DEMO_VIEW_STATE}
            agents={DEMO_AGENTS}
            roleAssignments={{}}
            onAction={vi.fn()}
          />,
          "rediger",
        ),
      ),
    );
    const handle = () => container.querySelector<HTMLElement>('[role="separator"]')!;
    const graph = container.querySelector<HTMLElement>('section[aria-label="rework.processes.project.phases"]')!;
    // The panel stands in its own column, beside the page, over the graph's end.
    const column = () => panel()!.parentElement!;
    expect(graph.contains(panel())).toBe(false);
    expect(column().contains(handle())).toBe(true);
    const max = Math.min(720, Math.floor(window.innerWidth * 0.6));
    expect(handle().getAttribute("aria-orientation")).toBe("vertical");
    expect(handle().getAttribute("aria-label")).toBe("rework.processes.project.resizeDetail");
    expect(handle().getAttribute("aria-valuenow")).toBe("400");
    expect(handle().getAttribute("aria-valuemin")).toBe("320");
    expect(handle().getAttribute("aria-valuemax")).toBe(String(max));
    expect(column().style.width).toBe("400px");
    // The graph runs on under the panel, and can scroll its last cards out from under it.
    expect(graph.style.paddingRight).toContain("400px");
    const press = (key: string) =>
      act(() => {
        handle().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
      });
    // The panel stands on the right: the left arrow widens it.
    press("ArrowLeft");
    expect(handle().getAttribute("aria-valuenow")).toBe("416");
    expect(column().style.width).toBe("416px");
    expect(graph.style.paddingRight).toContain("416px");
    press("ArrowRight");
    press("ArrowRight");
    expect(handle().getAttribute("aria-valuenow")).toBe("384");
    press("End");
    expect(handle().getAttribute("aria-valuenow")).toBe(String(max));
    press("Home");
    expect(handle().getAttribute("aria-valuenow")).toBe("320");
    press("ArrowRight");
    expect(handle().getAttribute("aria-valuenow")).toBe("320");
  } finally {
    wide.mockRestore();
    localStorage.removeItem("process-detail:width");
  }
});

it("has no resize handle when the panel stands under the graph", () => {
  const narrow = vi.spyOn(window, "matchMedia").mockImplementation(
    (query: string) =>
      ({
        matches: true,
        media: query,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      }) as unknown as MediaQueryList,
  );
  try {
    act(() =>
      root.render(
        inRouter(
          <ProjectProcessView
            definition={definition}
            state={DEMO_VIEW_STATE}
            agents={DEMO_AGENTS}
            roleAssignments={{}}
            onAction={vi.fn()}
          />,
          "rediger",
        ),
      ),
    );
    expect(panel()).not.toBeNull();
    expect(container.querySelector('[role="separator"]')).toBeNull();
    expect(panel()!.style.width).toBe("");
  } finally {
    narrow.mockRestore();
  }
});

it("creates a colored priority, assigns it with the pencil and shows it on a nested project checklist", () => {
  let yaml = NESTED_EXAMPLE_YAML;
  const editor = () => {
    root.render(
      <ProcessEditorView
        definition={parseProcessYaml(yaml).definition!}
        agents={{}}
        onEdit={(edit) => {
          yaml = applyProcessEdit(yaml, edit);
          editor();
        }}
      />,
    );
  };
  act(editor);
  const openLevels = () =>
    act(() =>
      [...container.querySelectorAll("button")]
        .find((node) => node.textContent?.includes("rework.processes.editor.priorities"))!
        .click(),
    );
  openLevels();
  expect(button("common.save").disabled).toBe(true);
  fill("input", "Urgente");
  const color = document.querySelector<HTMLInputElement>('input[type="color"]')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(color, "#c83355");
    color.dispatchEvent(new Event("input", { bubbles: true }));
  });
  act(() => button("common.save").click());
  expect(parseProcessYaml(yaml).definition!.priorities[0]).toMatchObject({ name: "Urgente", color: "#c83355" });
  act(() => buttonWithText("rework.processes.editor.editStep:Meet them")!.click());
  act(() => document.querySelector<HTMLButtonElement>('[role="dialog"] button[aria-haspopup="listbox"]')!.click());
  act(() =>
    [...document.querySelectorAll<HTMLElement>('[role="option"]')]
      .find((item) => item.textContent?.includes("Urgente"))!
      .click(),
  );
  act(() => button("common.save").click());
  expect(container.textContent).toContain("Urgente");
  openLevels();
  expect(
    document.querySelector<HTMLButtonElement>('button[aria-label="rework.processes.editor.deletePriority:Urgente"]')
      ?.disabled,
  ).toBe(true);
  act(() => button("common.cancel").click());
  act(() =>
    root.render(
      inRouter(
        <ProjectProcessView
          definition={parseProcessYaml(yaml).definition!}
          state={NESTED_STATE}
          agents={{}}
          roleAssignments={{}}
          onAction={vi.fn()}
        />,
        "customer",
      ),
    ),
  );
  expect(panel()!.textContent).toContain("Urgente");
  const card = container.querySelector<HTMLButtonElement>('button[data-item="meet"]')!;
  expect(card.textContent).toContain("Urgente");
  act(() => card.click());
  expect(panel()!.textContent).toContain("Urgente");
});
