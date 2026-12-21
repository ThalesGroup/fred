// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useFolderListings } from "./useFolderListings";
import { useFolderPicker } from "../FolderPicker/useFolderPicker";
import { FolderPicker } from "../FolderPicker/FolderPicker";

const { browse } = vi.hoisted(() => ({ browse: vi.fn() }));
vi.mock("../../../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  useLazyEntriesQuery: () => [browse],
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const folder = (id: string) => ({ kind: "folder", data: { id, name: id, parent_id: null } });
const document = (id: string) => ({ kind: "document", data: { id, name: id, folder_id: "nested" } });
const page = (items: unknown[], total = items.length) => ({
  items,
  total,
  ancestors: [],
  uploaders: {},
  with_subfolders: [],
  can_write: true,
  processing_enabled: true,
  folder_paths: { nested: "Parent/Nested" },
});
function deferred() {
  let resolve!: (value: ReturnType<typeof page>) => void;
  const promise = new Promise<ReturnType<typeof page>>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
let container: HTMLDivElement;
let root: Root;
let latest: ReturnType<typeof useFolderListings>;
function Listing({ space = "one", search = "", foldersOnly = false }) {
  latest = useFolderListings(space, { search, foldersOnly });
  const { load } = latest;
  useEffect(() => {
    void load("");
  }, [load]);
  return <>{latest.listings[""]?.documents.map((doc) => <span key={doc.id}>{doc.name}</span>)}</>;
}
function Picker() {
  const picker = useFolderPicker("one", "", { foldersOnly: true });
  return <FolderPicker picker={picker} rootLabel="Root" treeLabel="Folders" />;
}
beforeEach(() => {
  browse.mockReset();
  container = window.document.createElement("div");
  window.document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("bounded folder listings", () => {
  it("publishes the first 200 documents and loads document 201 only on demand", async () => {
    browse.mockImplementation(({ offset }) => ({
      unwrap: async () =>
        page(offset ? [document("last")] : Array.from({ length: 200 }, (_, i) => document(`doc-${i}`)), 201),
    }));
    await act(async () => root.render(<Listing />));
    expect(browse).toHaveBeenCalledTimes(1);
    expect(latest.listings[""].documents).toHaveLength(200);
    expect(latest.listings[""].hasMore).toBe(true);
    await act(async () => {
      await latest.load("", true);
    });
    expect(browse).toHaveBeenLastCalledWith(expect.objectContaining({ offset: 200, limit: 200 }));
    expect(latest.listings[""].documents).toHaveLength(201);
    expect(container.textContent).toContain("last");
    expect(latest.listings[""].hasMore).toBe(false);
  });

  it("exposes later folders through the shared picker and stops before fetching all documents", async () => {
    browse.mockImplementation(({ offset }) => ({
      unwrap: async () =>
        page(
          offset
            ? [folder("last-folder"), document("doc")]
            : Array.from({ length: 200 }, (_, i) => folder(`folder-${i}`)),
          500,
        ),
    }));
    await act(async () => root.render(<Picker />));
    expect(browse).toHaveBeenCalledTimes(1);
    expect(container.textContent).not.toContain("last-folder");
    const more = [...container.querySelectorAll("button")].find((button) => button.textContent === "dataHub.loadMore");
    expect(more).toBeDefined();
    await act(async () => more!.click());
    expect(container.textContent).toContain("last-folder");
    expect(container.textContent).not.toContain("dataHub.loadMore");
    expect(browse).toHaveBeenCalledTimes(2);
  });

  it("keeps the first page when a later page fails, then retries the same offset", async () => {
    let fail = true;
    browse.mockImplementation(({ offset }) => ({
      unwrap: async () => {
        if (offset && fail) throw new Error("offline");
        return page([document(offset ? "last" : "first")], 2);
      },
    }));
    await act(async () => root.render(<Listing />));
    await act(async () => {
      await latest.load("", true);
    });
    expect(latest.failed[""]).toBe(true);
    expect(latest.listings[""].documents.map((doc) => doc.id)).toEqual(["first"]);
    fail = false;
    await act(async () => {
      await latest.load("", true);
    });
    expect(browse).toHaveBeenLastCalledWith(expect.objectContaining({ offset: 1 }));
    expect(latest.failed[""]).toBe(false);
    expect(latest.listings[""].documents.map((doc) => doc.id)).toEqual(["first", "last"]);
  });

  it("drops stale search and space answers, including switching back to the original space", async () => {
    const old = deferred();
    browse.mockImplementationOnce(() => ({ unwrap: () => old.promise }));
    browse.mockImplementation(() => ({ unwrap: async () => page([document("current")]) }));
    await act(async () => root.render(<Listing space="one" search="old" />));
    await act(async () => root.render(<Listing space="two" search="other" />));
    await act(async () => root.render(<Listing space="one" search="old" />));
    await act(async () => old.resolve(page([document("stale")])));
    expect(latest.listings[""].documents.map((doc) => doc.id)).toEqual(["current"]);
    expect(browse).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: "one", search: "old", searchAllDocuments: true, offset: 0 }),
    );
    expect(latest.listings[""].folderPaths.nested).toBe("Parent/Nested");
  });

  it("drops an old query in the same space and deduplicates concurrent page requests", async () => {
    const old = deferred();
    browse.mockImplementationOnce(() => ({ unwrap: () => old.promise }));
    browse.mockImplementation(() => ({ unwrap: async () => page([document("new")]) }));
    await act(async () => root.render(<Listing search="old" />));
    const pending = latest.load("");
    expect(browse).toHaveBeenCalledTimes(1);
    await act(async () => root.render(<Listing search="new" />));
    await act(async () => {
      old.resolve(page([document("old")]));
      await pending;
    });
    expect(latest.listings[""].documents.map((doc) => doc.id)).toEqual(["new"]);
  });
});
