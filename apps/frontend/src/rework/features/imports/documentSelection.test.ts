// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from "vitest";
import type { Directory, Document, Folder } from "../../../slices/controlPlane/controlPlaneOpenApi";
import { MAX_SELECTION_FILES, resolveDocumentSelection, setSelectionRetrievable } from "./documentSelection";
const doc = (id: string, retrievable = true): Document => ({
  id,
  name: `${id}.txt`,
  size: 2,
  space_id: "space",
  folder_id: "root",
  mime: "text/plain",
  sha256: "a",
  created_by: "me",
  created_at: "today",
  retrievable,
  retrievable_pending: false,
});
const folder = (id: string, name = id): Folder => ({
  id,
  name,
  space_id: "space",
  parent_id: null,
  path: `/${id}/`,
  created_at: "today",
});
const page = (items: Directory["items"], total = items.length): Directory => ({
  items,
  total,
  offset: 0,
  limit: 200,
  ancestors: [],
  can_write: true,
  processing_enabled: true,
  processing: {},
  uploaders: {},
  agents: {},
  deliverables: {},
  with_subfolders: [],
});
const documentEntry = (id: string) => ({ kind: "document" as const, data: doc(id) });

describe("canonical document selection", () => {
  it("paginates mixed entries, keeps relative names and deduplicates overlaps and cycles", async () => {
    const read = vi.fn(async ({ parentId, offset }) =>
      parentId === "root"
        ? offset === 0
          ? page([{ kind: "folder", data: folder("child") }, documentEntry("one")], 3)
          : page([documentEntry("two")], 3)
        : page([{ kind: "folder", data: folder("root") }, documentEntry("three")]),
    );
    const result = await resolveDocumentSelection(
      "space",
      [doc("one")],
      [folder("root"), folder("child")],
      read,
      () => {},
    );
    expect(new Set(result.map(({ document }) => document.id))).toEqual(new Set(["one", "two", "three"]));
    expect(read).toHaveBeenCalledWith({ id: "space", parentId: "root", offset: 2, limit: 200 });
    expect(result.find(({ document }) => document.id === "one")?.filename).toBe("one.txt");
    expect(result.find(({ document }) => document.id === "three")?.filename).toBe("child/three.txt");
  });
  it("refuses an incomplete or inaccessible subtree instead of returning partial data", async () => {
    await expect(
      resolveDocumentSelection("space", [], [folder("root")], vi.fn().mockResolvedValue(page([], 4)), () => {}),
    ).rejects.toThrow("selection_changed");
    await expect(
      resolveDocumentSelection("space", [], [folder("root")], vi.fn().mockRejectedValue({ status: 403 }), () => {}),
    ).rejects.toEqual({ status: 403 });
  });
  it("counts only distinct files across a direct selection and paginated subfolders", async () => {
    const files = Array.from({ length: MAX_SELECTION_FILES }, (_, i) => documentEntry(String(i)));
    const read = vi.fn(async ({ parentId, offset, limit }) => {
      if (parentId === "root")
        return page([
          { kind: "folder", data: folder("child") },
          { kind: "folder", data: folder("empty") },
        ]);
      if (parentId === "empty") return page([]);
      return page(files.slice(offset, offset + limit), files.length);
    });
    const select = () => resolveDocumentSelection("space", [doc("0")], [folder("root")], read, () => {});
    await expect(select()).resolves.toHaveLength(1000);
    files.push(documentEntry("extra"));
    await expect(select()).rejects.toThrow("selection_too_large");
  });
  it("rejects an oversized direct selection before reading folders", async () => {
    const documents = Array.from({ length: MAX_SELECTION_FILES + 1 }, (_, i) => doc(String(i)));
    const read = vi.fn();
    await expect(resolveDocumentSelection("space", documents, [folder("root")], read, () => {})).rejects.toThrow(
      "selection_too_large",
    );
    expect(read).not.toHaveBeenCalled();
  });
  it("never emits unsafe archive components", async () => {
    const result = await resolveDocumentSelection(
      "space",
      [],
      [folder("root", "..")],
      async () => page([{ kind: "document", data: { ...doc("one"), name: "../../secret.txt" } }]),
      () => {},
    );
    expect(result[0].filename).toBe("_/.._.._secret.txt");
  });
  it("checks identity after a page before launching any next request", async () => {
    let changed = false;
    const read = vi.fn(async () => {
      changed = true;
      return page([{ kind: "folder", data: folder("child") }]);
    });
    await expect(
      resolveDocumentSelection("space", [], [folder("root")], read, () => {
        if (changed) throw new Error("changed");
      }),
    ).rejects.toThrow("changed");
    expect(read).toHaveBeenCalledTimes(1);
  });
});

describe("search selection submissions", () => {
  const selected = (ids: string[]) => ids.map((id) => ({ document: doc(id), filename: id }));
  it("reports accepted, pending and refused commands without an optimistic state projection", async () => {
    const submit = vi
      .fn()
      .mockResolvedValueOnce({ ...doc("a", false), retrievable_pending: true })
      .mockRejectedValueOnce({ status: 409 })
      .mockResolvedValueOnce(doc("c", false));
    expect(await setSelectionRetrievable(selected(["a", "b", "c"]), false, submit, () => {})).toEqual({
      accepted: 2,
      pending: 1,
      failed: 1,
      unconfirmed: 0,
      unchanged: 0,
    });
  });
  it("skips only a settled matching value; pending is still resolved by CP", async () => {
    const a = doc("a", false),
      b = { ...doc("b", false), retrievable_pending: true };
    const submit = vi.fn().mockResolvedValue(b);
    expect(
      await setSelectionRetrievable(
        [a, b].map((document) => ({ document, filename: document.name })),
        false,
        submit,
        () => {},
      ),
    ).toEqual({ accepted: 1, pending: 1, failed: 0, unconfirmed: 0, unchanged: 1 });
    expect(submit).toHaveBeenCalledTimes(1);
  });
  it.each([401, 403])("stops the remainder after authorization loss (%s)", async (status) => {
    const submit = vi.fn().mockResolvedValueOnce(doc("a", false)).mockRejectedValueOnce({ status });
    expect(await setSelectionRetrievable(selected(["a", "b", "c"]), false, submit, () => {})).toEqual({
      accepted: 1,
      pending: 0,
      failed: 2,
      unconfirmed: 0,
      unchanged: 0,
    });
    expect(submit).toHaveBeenCalledTimes(2);
  });
  it("never continues under a different actor after a submitted command", async () => {
    let changed = false;
    const submit = vi.fn(async () => {
      changed = true;
      return doc("a", false);
    });
    await expect(
      setSelectionRetrievable(selected(["a", "b"]), false, submit, () => {
        if (changed) throw new Error("changed");
      }),
    ).rejects.toThrow("changed");
    expect(submit).toHaveBeenCalledTimes(1);
  });
});

it("distinguishes committed pending commands, opposing conflicts and lost acknowledgments", async () => {
  const submit = vi
    .fn()
    .mockRejectedValueOnce({ status: 503, data: { code: "retrieval_pending" } })
    .mockRejectedValueOnce({ status: 409, data: { code: "retrieval_pending" } })
    .mockRejectedValueOnce({ status: "TIMEOUT_ERROR" });
  const targets = ["a", "b", "c"].map((id) => ({ document: doc(id), filename: id }));
  expect(await setSelectionRetrievable(targets, false, submit, () => {})).toEqual({
    accepted: 1,
    pending: 1,
    failed: 1,
    unconfirmed: 1,
    unchanged: 0,
  });
});
