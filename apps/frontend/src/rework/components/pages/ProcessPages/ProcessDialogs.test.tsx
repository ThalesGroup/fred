// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) => (values ? `${key}:${Object.values(values).join("|")}` : key),
  }),
}));
const { browse, pages } = vi.hoisted(() => ({
  browse: vi.fn(),
  pages: new Map<string, { items: { kind: string; data: { id: string } }[] }>(),
}));
vi.mock("../../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  useLazyEntriesQuery: () => [browse],
}));
import { ApplyToProjectDialog } from "./ApplyToProjectDialog";
import { AssociateProcessDialog } from "./AssociateProcessDialog";
import { LinkDeliverableDialog } from "./LinkDeliverableDialog";
import { ownProcessOption, toRoleHolders } from "./processApi";
import { SPEC_EXAMPLE_YAML } from "./process.testUtils";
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
  expect(own.roles.some((role) => role.decides)).toBe(true);
  // Every agent is listed; a deciding role without member only warns.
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
  expect(document.body.textContent).toContain("rework.processes.associate.corpusHelp");
  expect(document.body.querySelector('[role="status"]')?.textContent).toContain(
    "rework.processes.associate.unassignedWarning",
  );
  for (const agent of own.agents ?? []) expect(document.body.textContent).toContain(agent.name);

  // Without deciding role, refusing an agent leaves it out of the request.
  const free = { ...own, roles: own.roles.map((role) => ({ ...role, decides: false })) };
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

it("tells which project folders and wiki pages an application lays out", () => {
  const plan = {
    direct: [],
    to_confirm: [],
    agents_to_create: [],
    corpus: { folders_created: 43, folders_renamed: 0, pages_created: 8, pages_renamed: 0 },
  };
  const render = (corpus: typeof plan.corpus) =>
    act(() =>
      root.render(
        <ApplyToProjectDialog
          open
          projectName="Projet"
          plan={{ ...plan, corpus }}
          onCancel={vi.fn()}
          onApply={vi.fn()}
        />,
      ),
    );
  // Only corpus work: the line replaces "0 changes".
  render(plan.corpus);
  let text = document.body.textContent ?? "";
  expect(text).toContain("apply.createFolders:43");
  expect(text).toContain("apply.createPages:8");
  expect(text).not.toContain("apply.changes");
  expect(text).not.toContain("apply.rename:");

  // Zero parts are left out.
  render({ folders_created: 0, folders_renamed: 1, pages_created: 0, pages_renamed: 0 });
  text = document.body.textContent ?? "";
  expect(text).toContain("apply.rename:rework.processes.apply.renameFolders:1");
  expect(text).not.toContain("renamePages");
  expect(text).not.toContain("apply.create:");

  // Nothing to lay out: no line, the change count stays.
  render({ folders_created: 0, folders_renamed: 0, pages_created: 0, pages_renamed: 0 });
  text = document.body.textContent ?? "";
  expect(text).toContain("apply.changes:0");
  expect(text).not.toContain("Folders");
});

const folder = (id: string, parentId: string | null = null) => ({
  kind: "folder",
  data: { id, name: id, space_id: "project-1", parent_id: parentId, path: id, created_at: "2026-12-01T10:00:00Z" },
});
const doc = (id: string, folderId: string | null) => ({
  kind: "document",
  data: {
    id,
    name: `${id}.docx`,
    space_id: "project-1",
    folder_id: folderId,
    created_at: "2026-12-01T10:00:00Z",
    created_by: "u1",
  },
});
const listing = (
  items: { kind: string; data: { id: string } }[],
  ancestors: unknown[] = [],
  total = items.length,
  folder_paths?: Record<string, string>,
) => ({
  items,
  total,
  ancestors,
  folder_paths,
  uploaders: { u1: "Camille L." },
});

describe("LinkDeliverableDialog", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    pages.clear();
    pages.set("", listing([folder("phase-1")]));
    pages.set("phase-1", listing([folder("livrables", "phase-1"), doc("brief", "phase-1")], [folder("phase-1").data]));
    pages.set(
      "livrables",
      listing([doc("synthese", "livrables")], [folder("phase-1").data, folder("livrables", "phase-1").data]),
    );
    browse.mockReset();
    browse.mockImplementation(({ id, parentId = "", search, searchAllDocuments, offset = 0 }) => ({
      unwrap: async () => {
        const page = pages.get(searchAllDocuments ? `${id}:${search}:${offset}` : parentId);
        if (!page) throw new Error("Unknown folder");
        // As the API says it: the listed folders that hold folders.
        const holders = page.items
          .filter((entry) => entry.kind === "folder")
          .map((entry) => entry.data.id)
          .filter((id) => pages.get(id)?.items.some((entry) => entry.kind === "folder"));
        return { ...page, with_subfolders: holders };
      },
    }));
  });

  afterEach(() => vi.useRealTimers());

  async function renderDialog(onLink = vi.fn(), spaceId = "project-1") {
    await act(async () =>
      root.render(
        <LinkDeliverableDialog
          open
          spaceId={spaceId}
          deliverableName="Synthèse du DCE"
          folderId="livrables"
          onCancel={vi.fn()}
          onLink={onLink}
        />,
      ),
    );
    await act(async () => vi.advanceTimersByTimeAsync(0));
    return onLink;
  }
  const row = (name: string) =>
    [...document.body.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")].find((item) =>
      item.textContent?.includes(name),
    );
  const subfolderRows = () => [
    ...document.body.querySelectorAll<HTMLButtonElement>(
      'ul[aria-label="rework.resources.copyDialog.subfolders"] button',
    ),
  ];
  const crumbs = () =>
    [...document.body.querySelectorAll('nav[aria-label="rework.resources.tree.path"] li')].map(
      (item) => item.firstElementChild as HTMLElement,
    );

  it("opens on the activity's deliverables folder with its path expanded", async () => {
    await renderDialog();
    const text = document.body.textContent ?? "";
    expect(text).toContain("rework.processes.project.linkExpected:Synthèse du DCE");
    expect(crumbs().map((crumb) => crumb.textContent)).toEqual([
      "rework.processes.project.linkRoot",
      "phase-1",
      "livrables",
    ]);
    expect(text).toContain("· rework.processes.project.linkCount:1");
    expect(row("livrables")?.getAttribute("aria-pressed")).toBe("true");
    expect(document.body.querySelector('button[aria-label="rework.resources.tree.collapse:phase-1"]')).not.toBeNull();
    expect(browse.mock.calls.every(([args]) => args.id === "project-1")).toBe(true);
    expect(text).not.toContain("brief.docx");
  });

  it("lists the current folder's subfolders before its documents, and opens one on a click", async () => {
    await renderDialog();
    await act(async () => crumbs()[1].click());
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(subfolderRows().map((item) => item.lastElementChild?.textContent)).toEqual(["livrables"]);
    const rows = [...document.body.querySelectorAll<HTMLButtonElement>("ul button")];
    expect(rows.findIndex((item) => item.textContent?.includes("brief.docx"))).toBeGreaterThan(
      rows.indexOf(subfolderRows()[0]),
    );

    await act(async () => subfolderRows()[0].click());
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(crumbs()[crumbs().length - 1]?.textContent).toBe("livrables");
    expect(row("synthese.docx")).toBeDefined();

    await act(async () => crumbs()[0].click());
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(subfolderRows().map((item) => item.lastElementChild?.textContent)).toEqual(["phase-1"]);
  });

  it("links the selected document, and only once one is selected", async () => {
    const onLink = await renderDialog();
    expect(button("rework.processes.project.linkConfirm")?.disabled).toBe(true);
    await act(async () => row("synthese.docx")?.click());
    expect(row("synthese.docx")?.getAttribute("aria-pressed")).toBe("true");
    await act(async () => button("rework.processes.project.linkConfirm")?.click());
    expect(onLink).toHaveBeenCalledWith("synthese", expect.any(String));
  });

  it("links a document on double-click", async () => {
    const onLink = await renderDialog();
    await act(async () => row("synthese.docx")?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
    expect(onLink).toHaveBeenCalledWith("synthese", expect.any(String));
  });

  it("says when a folder holds no document", async () => {
    pages.set("livrables", listing([], [folder("phase-1").data, folder("livrables", "phase-1").data]));
    await renderDialog();
    expect(document.body.textContent).toContain("rework.processes.project.linkEmptyFolder");
  });

  async function search(query: string) {
    const input = document.body.querySelector<HTMLInputElement>(
      'input[aria-label="rework.processes.project.linkSearch"]',
    )!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(input, query);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => vi.advanceTimersByTimeAsync(250));
  }

  it("searches every folder of the project", async () => {
    pages.set(
      "project-1:SYNTH:0",
      listing([doc("synthese", "livrables"), doc("synthese-2", "phase-2"), doc("synthese-racine", null)], [], 3, {
        livrables: "phase-1/livrables",
        "phase-2": "phase-2",
      }),
    );
    const onLink = await renderDialog();
    const before = browse.mock.calls.length;
    await search("SYNTH");
    expect(browse.mock.calls.slice(before).map(([args]) => args)).toEqual([
      expect.objectContaining({
        id: "project-1",
        search: "SYNTH",
        searchAllDocuments: true,
        parentId: undefined,
        offset: 0,
        limit: 200,
      }),
    ]);
    const text = document.body.textContent ?? "";
    expect(text).toContain("rework.processes.project.linkResults:3");
    expect(row("synthese-2.docx")?.textContent).toContain("phase-2");
    expect(row("synthese-racine.docx")?.textContent).toContain("rework.processes.project.linkRoot");
    expect(text).not.toContain("brief.docx");
    expect(subfolderRows()).toEqual([]);
    await act(async () => row("synthese-2.docx")?.click());
    await act(async () => button("rework.processes.project.linkConfirm")?.click());
    expect(onLink).toHaveBeenCalledWith("synthese-2", expect.any(String));
  });

  it("loads and links result 201 with its path and uploader without crawling folders", async () => {
    pages.set(
      "project-1:report:0",
      listing(
        Array.from({ length: 200 }, (_, index) => doc(`report-${index}`, "nested")),
        [],
        201,
        { nested: "Parent/Nested" },
      ),
    );
    pages.set("project-1:report:200", listing([doc("last-report", "nested")], [], 201, { nested: "Parent/Nested" }));
    const onLink = await renderDialog();
    const before = browse.mock.calls.length;
    await search("report");
    expect(document.body.textContent).toContain("rework.processes.project.linkResults:201");
    expect(row("report-0.docx")?.textContent).toContain("Parent / Nested");
    expect(row("report-0.docx")?.textContent).toContain("Camille L.");
    expect(row("last-report.docx")).toBeUndefined();
    await act(async () => button("dataHub.loadMore")!.click());
    expect(row("last-report.docx")?.textContent).toContain("Parent / Nested");
    expect(button("dataHub.loadMore")).toBeUndefined();
    expect(browse.mock.calls.slice(before).map(([args]) => args)).toEqual([
      expect.objectContaining({
        id: "project-1",
        search: "report",
        searchAllDocuments: true,
        parentId: undefined,
        offset: 0,
        limit: 200,
      }),
      expect.objectContaining({
        id: "project-1",
        search: "report",
        searchAllDocuments: true,
        parentId: undefined,
        offset: 200,
        limit: 200,
      }),
    ]);
    await act(async () => row("last-report.docx")!.click());
    await act(async () => button("rework.processes.project.linkConfirm")!.click());
    expect(onLink).toHaveBeenCalledWith("last-report", "last-report.docx");
  });

  it("clears old results and selection when the project changes", async () => {
    pages.set(
      "project-1:report:0",
      listing([doc("first-project-report", "livrables")], [], 1, { livrables: "phase-1/livrables" }),
    );
    pages.set(
      "project-2:report:0",
      listing([doc("second-project-report", "nested")], [], 1, { nested: "Other/Nested" }),
    );
    const onLink = await renderDialog();
    await search("report");
    await act(async () => row("first-project-report.docx")!.click());
    expect(button("rework.processes.project.linkConfirm")!.disabled).toBe(false);
    await renderDialog(onLink, "project-2");
    expect(row("first-project-report.docx")).toBeUndefined();
    expect(button("rework.processes.project.linkConfirm")!.disabled).toBe(true);
    await act(async () => vi.advanceTimersByTimeAsync(250));
    expect(row("second-project-report.docx")?.textContent).toContain("Other / Nested");
    expect(browse).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: "project-2", search: "report", searchAllDocuments: true, offset: 0 }),
    );
  });
});
