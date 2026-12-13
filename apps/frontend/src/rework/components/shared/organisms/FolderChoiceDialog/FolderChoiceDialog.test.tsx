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
const { browse, pages } = vi.hoisted(() => ({ browse: vi.fn(), pages: new Map<string, unknown>() }));
vi.mock("../../../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  useLazyEntriesQuery: () => [browse],
  useMySpacesQuery: () => ({ currentData: [] }),
}));
import { FolderChoiceDialog } from "./FolderChoiceDialog";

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
const treeRow = (name: string) =>
  [
    ...document.body.querySelectorAll<HTMLButtonElement>(
      'nav[aria-label="rework.resources.copyDialog.folders"] button[aria-pressed]',
    ),
  ].find((row) => row.textContent === name);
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
        return page;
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
    const text = document.body.textContent ?? "";
    expect(text).toContain("phase-1 / livrables");
    expect(text).toContain("rework.resources.copyDialog.noSubfolders");

    await act(async () => button("rework.resources.moveDialog.confirm")?.click());
    expect(onChoose).toHaveBeenCalledExactlyOnceWith({
      spaceId: "space-1",
      folderId: "livrables",
      folderName: "livrables",
      processingEnabled: false,
    });
  });

  it("never lists a moved folder as a destination", async () => {
    await renderDialog({ choice: { kind: "move", folderId: "moved" } });
    expect(subfolderRows()).toEqual(["phase-1"]);
    expect(treeRow("moved")).toBeUndefined();
  });
});
