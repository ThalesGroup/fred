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
vi.mock("../../../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  useLazyEntriesQuery: () => [browse],
  useMySpacesQuery: () => ({ currentData: [] }),
}));
import { FolderChoiceDialog } from "./FolderChoiceDialog";
import { localStorageKey } from "../../../../../hooks/useLocalStorageState";

const STORED_WIDTH = localStorageKey("folder-picker:tree:width");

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

const folder = (id: string, parentId: string | null = null) => ({
  id,
  name: id,
  space_id: "space-1",
  parent_id: parentId,
  path: id,
  created_at: "2026-12-01T10:00:00Z",
});
const listing = (folders: ReturnType<typeof folder>[], ancestors: ReturnType<typeof folder>[] = []) => ({
  items: folders.map((data) => ({ kind: "folder", data })),
  total: folders.length,
  ancestors,
  uploaders: {},
  can_write: true,
  processing_enabled: false,
});

const paneRows = () => [
  ...document.body.querySelectorAll<HTMLButtonElement>(
    'ul[aria-label="rework.resources.copyDialog.subfolders"] button',
  ),
];
// The icon is a ligature: the name is the text after it.
const subfolderRows = () => paneRows().map((row) => row.children[1]?.textContent);
const treeRows = () => [
  ...document.body.querySelectorAll<HTMLButtonElement>(
    'nav[aria-label="rework.resources.copyDialog.folders"] button[aria-pressed]',
  ),
];
const treeRow = (name: string) => treeRows().find((row) => row.lastElementChild?.textContent === name);
const crumbs = () =>
  [...document.body.querySelectorAll('nav[aria-label="rework.resources.tree.path"] li')].map(
    (item) => item.firstElementChild!,
  );
const button = (label: string) =>
  [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent === label);
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)));

describe("FolderChoiceDialog", () => {
  beforeEach(() => {
    pages.clear();
    pages.set("", listing([folder("phase-1"), folder("moved")]));
    pages.set("phase-1", listing([folder("livrables", "phase-1")], [folder("phase-1")]));
    pages.set("livrables", listing([], [folder("phase-1"), folder("livrables", "phase-1")]));
    pages.set("moved", listing([], [folder("moved")]));
    browse.mockReset();
    browse.mockImplementation(({ parentId = "" }: { parentId?: string }) => ({
      unwrap: async () => {
        const page = pages.get(parentId);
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

  async function renderDialog(props: Partial<Parameters<typeof FolderChoiceDialog>[0]> = {}) {
    const onChoose = vi.fn();
    await act(async () =>
      root.render(
        <FolderChoiceDialog
          open
          documentName="report.pdf"
          spaceId="space-1"
          choice={{ kind: "move" }}
          onCancel={vi.fn()}
          onChoose={onChoose}
          {...props}
        />,
      ),
    );
    await settle();
    return onChoose;
  }

  it("opens a subfolder from the right pane, its path expanded in the tree", async () => {
    const onChoose = await renderDialog({ folderId: "phase-1" });
    expect(document.body.textContent).toContain("rework.resources.moveDialog.here");
    expect(subfolderRows()).toEqual(["livrables"]);

    await act(async () => paneRows()[0].click());
    await settle();
    expect(treeRow("livrables")?.getAttribute("aria-pressed")).toBe("true");
    expect(document.body.querySelector('button[aria-label="rework.resources.tree.collapse:phase-1"]')).not.toBeNull();
    expect(crumbs().map((crumb) => crumb.textContent)).toEqual([
      "rework.resources.copyDialog.root",
      "phase-1",
      "livrables",
    ]);
    expect(crumbs()[2].getAttribute("aria-current")).toBe("page");
    expect(document.body.textContent).toContain("rework.resources.copyDialog.noSubfolders");

    await act(async () => button("rework.resources.moveDialog.confirm")?.click());
    expect(onChoose).toHaveBeenCalledExactlyOnceWith({
      spaceId: "space-1",
      folderId: "livrables",
      folderName: "livrables",
      processingEnabled: false,
    });
  });

  it("starts the tree at the top-level folders, a chevron only on those holding folders", async () => {
    await renderDialog();
    expect(treeRows().map((row) => row.lastElementChild?.textContent)).toEqual(["phase-1", "moved"]);
    expect(treeRows().some((row) => row.getAttribute("aria-pressed") === "true")).toBe(false);
    const chevron = document.body.querySelector<HTMLButtonElement>(
      'button[aria-label="rework.resources.tree.expand:phase-1"]',
    )!;
    expect(chevron.getAttribute("aria-expanded")).toBe("false");
    expect(document.body.querySelector('button[aria-label="rework.resources.tree.expand:moved"]')).toBeNull();

    await act(async () => chevron.click());
    await settle();
    expect(treeRow("livrables")).toBeDefined();
    expect(
      document.body
        .querySelector('button[aria-label="rework.resources.tree.collapse:phase-1"]')
        ?.getAttribute("aria-expanded"),
    ).toBe("true");
  });

  it("opens the top level from the breadcrumb, where only a moved folder can go", async () => {
    const onChoose = await renderDialog({ folderId: "phase-1" });
    await act(async () => (crumbs()[0] as HTMLButtonElement).click());
    await settle();
    expect(subfolderRows()).toEqual(["phase-1", "moved"]);
    expect(crumbs().map((crumb) => crumb.textContent)).toEqual(["rework.resources.copyDialog.root"]);
    expect(document.body.textContent).toContain("rework.resources.moveDialog.chooseFolder");
    expect(button("rework.resources.moveDialog.confirm")?.disabled).toBe(true);
    expect(onChoose).not.toHaveBeenCalled();

    act(() => root.unmount());
    root = createRoot(container);
    const onChooseFolder = await renderDialog({ folderId: "phase-1", choice: { kind: "move", folderId: "moved" } });
    await act(async () => (crumbs()[0] as HTMLButtonElement).click());
    await settle();
    await act(async () => button("rework.resources.moveDialog.confirm")?.click());
    expect(onChooseFolder).toHaveBeenCalledExactlyOnceWith({
      spaceId: "space-1",
      folderId: "",
      folderName: "rework.resources.copyDialog.root",
      processingEnabled: false,
    });
  });

  it("resizes the tree from its handle, within bounds, and keeps the width for every picker", async () => {
    window.localStorage.removeItem(STORED_WIDTH);
    await renderDialog();
    const handle = document.body.querySelector<HTMLElement>('[role="separator"]')!;
    expect(handle.getAttribute("aria-label")).toBe("rework.resources.tree.resize");
    expect(handle.getAttribute("aria-valuenow")).toBe("240");
    expect(handle.getAttribute("aria-valuemin")).toBe("180");
    expect(handle.getAttribute("aria-valuemax")).toBe("360");

    const press = (key: string) =>
      act(() => handle.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })));
    press("ArrowRight");
    expect(handle.getAttribute("aria-valuenow")).toBe("256");
    press("End");
    expect(handle.getAttribute("aria-valuenow")).toBe("360");
    press("Home");
    press("ArrowLeft");
    expect(handle.getAttribute("aria-valuenow")).toBe("180");
    expect(window.localStorage.getItem(STORED_WIDTH)).toBe("180");

    act(() => root.unmount());
    root = createRoot(container);
    await renderDialog({ choice: { kind: "copy" } });
    expect(document.body.querySelector('[role="separator"]')?.getAttribute("aria-valuenow")).toBe("180");
    window.localStorage.removeItem(STORED_WIDTH);
  });

  it("never lists a moved folder as a destination", async () => {
    await renderDialog({ choice: { kind: "move", folderId: "moved" } });
    expect(subfolderRows()).toEqual(["phase-1"]);
    expect(treeRow("moved")).toBeUndefined();
  });
});
