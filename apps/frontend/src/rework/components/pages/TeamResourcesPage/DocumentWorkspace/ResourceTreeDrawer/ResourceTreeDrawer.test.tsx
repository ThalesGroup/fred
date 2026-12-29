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

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FolderNode } from "../managerFolderNode";
import ResourceTreeDrawer from "./ResourceTreeDrawer.tsx";

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

// Control Plane entries by parent id: the root holds "Library" (with a folder) and "Empty"
// (without), then a document; Library holds "Reports" and a document.
const entries = vi.hoisted(() => ({
  byParent: {
    root: [
      { kind: "folder", data: { id: "empty-id", name: "Empty", parent_id: null } },
      { kind: "folder", data: { id: "library-id", name: "Library", parent_id: null } },
      { kind: "document", data: { id: "doc-root", name: "Root.pdf", mime: "application/pdf" } },
    ],
    "library-id": [
      { kind: "folder", data: { id: "reports-id", name: "Reports", parent_id: "library-id" } },
      { kind: "document", data: { id: "doc-inside", name: "Inside.docx", mime: null } },
    ],
  } as Record<string, unknown[]>,
  withSubfolders: { root: ["library-id"] } as Record<string, string[]>,
  queries: [] as Record<string, unknown>[],
}));
vi.mock("../../../../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  useEntriesQuery: (query: { parentId?: string; offset: number; limit: number }) => {
    entries.queries.push(query);
    const items = entries.byParent[query.parentId ?? "root"] ?? [];
    return {
      currentData: {
        items: items.slice(query.offset, query.offset + query.limit),
        total: items.length,
        processing: {},
        with_subfolders: entries.withSubfolders[query.parentId ?? "root"] ?? [],
      },
      isError: false,
      isFetching: false,
      refetch: vi.fn(),
    };
  },
}));

function folder(name: string, full: string, children: FolderNode[] = []): FolderNode {
  return {
    name,
    full,
    children: new Map(children.map((child) => [child.name, child])),
  };
}

const tree = folder("", "", [folder("A", "A", [folder("B", "A/B")])]);

const initialEntries = structuredClone(entries.byParent);
const initialSubfolders = structuredClone(entries.withSubfolders);
let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  entries.byParent = structuredClone(initialEntries);
  entries.withSubfolders = structuredClone(initialSubfolders);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function button(title: string): HTMLButtonElement {
  const result = container.querySelector<HTMLButtonElement>(`button[title="${title}"]`);
  if (!result) throw new Error(`Missing ${title}`);
  return result;
}

function click(element: Element) {
  act(() => element.dispatchEvent(new MouseEvent("click", { bubbles: true })));
}

/** The tree starts folded into its rail; open it the way a person does. */
function openPanel() {
  click(container.querySelector('button[aria-label="rework.resources.tree.openPanel"]')!);
}

const titles = () => [...container.querySelectorAll("button[title]")].map((node) => node.getAttribute("title"));

/** The expand control in front of a folder's name, if it has one. */
const chevron = (title: string) => {
  const before = button(title).previousElementSibling;
  return before?.tagName === "BUTTON" ? before : (before?.querySelector("button") ?? null);
};

describe("ResourceTreeDrawer", () => {
  it("lists only Control Plane folders and opens down to the current one", () => {
    const navigate = vi.fn();
    entries.queries = [];
    const render = (currentAncestorIds: string[], currentFull: string | null) =>
      act(() =>
        root.render(
          <ResourceTreeDrawer
            root={folder("Resources", "")}
            rootLabel="Resources"
            rootFull={null}
            currentFull={currentFull}
            onNavigate={navigate}
            folderOptions={() => []}
            getFolderDropProps={() => ({})}
            onFolderAction={vi.fn()}
            manager={{ spaceId: "space-1", currentAncestorIds }}
          />,
        ),
      );
    render([], null);
    openPanel();

    // The root is open: its folders only, and nothing inside Library is fetched yet.
    expect(titles()).toEqual(["Resources", "Empty", "Library"]);
    expect(entries.queries.every((query) => query.parentId === undefined && query.order === "name_asc")).toBe(true);

    click(button("Library"));
    expect(navigate).toHaveBeenCalledWith("library-id");

    // Inside a folder of Library, the tree opens Library to show where the table is.
    render(["library-id"], "child-id");
    expect(titles()).toEqual(["Resources", "Empty", "Library", "Reports"]);
    expect(entries.queries.some((query) => query.parentId === "library-id")).toBe(true);
  });

  it("shows no document rows and no chevron on a folder without folders", () => {
    entries.queries = [];
    act(() =>
      root.render(
        <ResourceTreeDrawer
          root={folder("Resources", "")}
          rootLabel="Resources"
          rootFull={null}
          currentFull={null}
          onNavigate={vi.fn()}
          folderOptions={() => []}
          getFolderDropProps={() => ({})}
          onFolderAction={vi.fn()}
          manager={{ spaceId: "space-1", currentAncestorIds: [] }}
        />,
      ),
    );
    openPanel();

    expect(container.textContent).not.toContain("Root.pdf");
    expect(chevron("Library")).toBeTruthy();
    expect(chevron("Empty")).toBeNull();
    // The leaf keeps a spacer as wide as the chevron, so names stay aligned.
    expect(button("Empty").previousElementSibling?.getAttribute("aria-hidden")).toBe("true");
    // A folder without folders is never listed: opening it would show nothing.
    act(() => button("Empty").dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
    expect(entries.queries.some((query) => query.parentId === "empty-id")).toBe(false);
  });

  it("expands nested folders, navigates the table and offers the folder menu", () => {
    entries.byParent.root = [
      {
        kind: "folder",
        data: { id: "A", name: "A", parent_id: null, space_id: "space-1", path: "/A/", created_at: "today" },
      },
    ];
    entries.byParent.A = [
      {
        kind: "folder",
        data: { id: "A/B", name: "B", parent_id: "A", space_id: "space-1", path: "/A/B/", created_at: "today" },
      },
    ];
    entries.withSubfolders.root = ["A"];

    const navigate = vi.fn();
    const folderAction = vi.fn();
    const render = (currentFull: string | null) =>
      act(() =>
        root.render(
          <ResourceTreeDrawer
            root={tree}
            manager={{ spaceId: "space-1", currentAncestorIds: [] }}
            rootLabel="Resources"
            rootFull={null}
            currentFull={currentFull}
            onNavigate={navigate}
            folderOptions={() => [{ key: "rename", value: "rename", label: "Rename" }]}
            getFolderDropProps={() => ({})}
            onFolderAction={folderAction}
          />,
        ),
      );
    render(null);
    openPanel();

    expect(titles()).toEqual(["Resources", "A"]);
    click(chevron("A")!);
    expect(titles()).toEqual(["Resources", "A", "B"]);
    expect(navigate).not.toHaveBeenCalled();

    act(() => button("A").dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
    expect(container.querySelector('button[title="B"]')).toBeNull();
    act(() => button("A").dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
    expect(button("B")).toBeTruthy();

    click(button("B"));
    render("A/B");
    expect(navigate).toHaveBeenCalledWith("A/B");
    expect(button("B").getAttribute("aria-current")).toBe("page");

    act(() => button("B").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })));
    click(document.querySelector('[role="menuitem"]')!);
    expect(folderAction).toHaveBeenCalledWith(expect.objectContaining({ full: "A/B" }), "rename");
    expect(document.activeElement).toBe(button("B"));

    act(() => button("B").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })));
    act(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(document.querySelector('[role="menuitem"]')).toBeNull();
    expect(document.activeElement).toBe(button("B"));
    expect(container.querySelector('aside[data-open="true"]')).toBeTruthy();
    expect(container.querySelector('nav[aria-label="rework.resources.tree.title"]')).toBeTruthy();
  });

  it("does not query folders while the rail is collapsed", () => {
    entries.queries = [];
    act(() =>
      root.render(
        <ResourceTreeDrawer
          root={folder("Resources", "")}
          rootLabel="Resources"
          rootFull={null}
          currentFull={null}
          onNavigate={vi.fn()}
          folderOptions={() => []}
          getFolderDropProps={() => ({})}
          onFolderAction={vi.fn()}
          manager={{ spaceId: "space-1", currentAncestorIds: [] }}
        />,
      ),
    );
    expect(container.querySelector("nav")).toBeNull();
    expect(entries.queries).toHaveLength(0);
    openPanel();
    expect(entries.queries.length).toBeGreaterThan(0);
  });

  it("pages folders and offers more only while a page ends on a folder", () => {
    const many = Array.from({ length: 51 }, (_, index) => ({
      kind: "folder",
      data: { id: `f-${index}`, name: `F-${String(index).padStart(2, "0")}`, parent_id: null },
    }));
    entries.byParent.paged = [...many, { kind: "document", data: { id: "d", name: "D.pdf", mime: null } }];
    act(() =>
      root.render(
        <ResourceTreeDrawer
          root={folder("Paged", "paged")}
          rootLabel="Paged"
          rootFull="paged"
          currentFull="paged"
          onNavigate={vi.fn()}
          folderOptions={() => []}
          getFolderDropProps={() => ({})}
          onFolderAction={vi.fn()}
          manager={{ spaceId: "space-1", rootFolderId: "paged", currentAncestorIds: [] }}
        />,
      ),
    );
    openPanel();
    expect(container.querySelectorAll('button[title^="F-"]')).toHaveLength(50);
    click(container.querySelector('[class*="more"]')!);
    expect(container.querySelectorAll('button[title^="F-"]')).toHaveLength(51);
    expect(container.textContent).not.toContain("D.pdf");
    expect(container.querySelector('[class*="more"]')).toBeNull();
    delete entries.byParent.paged;
  });
});
