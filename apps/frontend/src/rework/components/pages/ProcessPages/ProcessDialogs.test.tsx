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
const { pickerProps } = vi.hoisted(() => ({ pickerProps: vi.fn() }));
vi.mock("@shared/molecules/DocumentLibraryScopePicker/DocumentLibraryScopePicker", () => ({
  DocumentLibraryScopePicker: (props: Record<string, unknown>) => {
    pickerProps(props);
    return null;
  },
}));
import { AssociateProcessDialog } from "./AssociateProcessDialog";
import { LinkDeliverableDialog } from "./LinkDeliverableDialog";
import { ownProcessOption, toRoleHolders } from "./processApi";
import { SPEC_EXAMPLE_YAML } from "./processFixture";
import { parseProcessYaml } from "./processYaml";
import type { SpaceMember } from "../../../../slices/controlPlane/controlPlaneOpenApi";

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

const button = (label: string) =>
  [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent === label);
const members = [
  { id: "u1", name: "Camille L." },
  { id: "u2", name: "Dominique R." },
];

it("offers only project writers as role holders", () => {
  const user = (id: string) => ({ id, username: id }) as SpaceMember["user"];
  const holders = toRoleHolders([
    { user: user("reader"), roles: ["member"] },
    { user: user("writer"), roles: ["member", "editor"] },
  ]);
  expect(holders.map((holder) => holder.id)).toEqual(["writer"]);
});

it("confirms the project's own process with its roles and the agents kept", () => {
  const definition = parseProcessYaml(SPEC_EXAMPLE_YAML).definition!;
  const own = ownProcessOption(definition);
  expect(own.roles.some((role) => role.validates)).toBe(true);
  // Every agent is listed; a validating role without member only warns.
  const onAssociate = vi.fn();
  act(() =>
    root.render(
      <AssociateProcessDialog
        open
        options={[]}
        process={own}
        members={members}
        onCancel={vi.fn()}
        onAssociate={onAssociate}
      />,
    ),
  );
  expect(document.body.textContent).not.toContain("rework.processes.associate.processes");
  expect(document.body.textContent).toContain("rework.processes.associate.ownTitle");
  expect(button("rework.processes.associate.confirm")?.disabled).toBe(false);
  expect(document.body.querySelector('[role="status"]')?.textContent).toContain(
    "rework.processes.associate.unassignedWarning",
  );
  for (const agent of own.agents ?? []) expect(document.body.textContent).toContain(agent.name);

  // Without validating role, refusing an agent leaves it out of the request.
  const free = { ...own, roles: own.roles.map((role) => ({ ...role, validates: false })) };
  act(() =>
    root.render(
      <AssociateProcessDialog
        key="free"
        open
        options={[]}
        process={free}
        members={members}
        onCancel={vi.fn()}
        onAssociate={onAssociate}
      />,
    ),
  );
  const [refused, ...kept] = free.agents ?? [];
  act(() =>
    document.body
      .querySelector<HTMLButtonElement>(`button[aria-label="rework.processes.editor.remove:${refused.name}"]`)
      ?.click(),
  );
  act(() => button("rework.processes.associate.confirm")?.click());
  expect(onAssociate).toHaveBeenCalledWith(expect.objectContaining({ create_agents: kept.map((agent) => agent.key) }));
});

it("opens the document picker on the activity's Livrables folder", () => {
  act(() =>
    root.render(
      <LinkDeliverableDialog
        open
        spaceId="project-1"
        deliverableName="Synthèse du DCE"
        folderId="folder-livrables"
        onCancel={vi.fn()}
        onLink={vi.fn()}
      />,
    ),
  );
  expect(pickerProps).toHaveBeenLastCalledWith(
    expect.objectContaining({ spaceId: "project-1", initialFolderId: "folder-livrables", currentSpaceOnly: true }),
  );
});
