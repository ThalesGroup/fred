// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
import type { Directory, Document, EntriesApiArg, Folder } from "../../../slices/controlPlane/controlPlaneOpenApi";

import { normalizeApiError } from "../../core/errors/normalizeApiError";

export const MAX_SELECTION_FILES = 1000;
export type SelectedDocument = { document: Document; filename: string };

/** Resolve first, then act: a failed directory read must never yield a partial selection. */
export async function resolveDocumentSelection(
  spaceId: string,
  documents: Document[],
  folders: Folder[],
  read: (query: EntriesApiArg) => Promise<Directory>,
  checkActive: () => void,
): Promise<SelectedDocument[]> {
  const found = new Map<string, SelectedDocument>();
  const pending = folders.map((folder) => ({ folder, path: safeSegment(folder.name) }));
  const visited = new Set<string>();
  const addDocument = (document: Document, prefix = "") => {
    if (found.has(document.id)) return;
    if (found.size >= MAX_SELECTION_FILES) throw new Error("selection_too_large");
    found.set(document.id, { document, filename: prefix + safeSegment(document.name) });
  };
  checkActive();
  for (const document of documents) addDocument(document);
  while (pending.length) {
    const { folder, path } = pending.pop()!;
    if (visited.has(folder.id)) continue;
    visited.add(folder.id);
    for (let offset = 0; ; ) {
      checkActive();
      const page = await read({ id: spaceId, parentId: folder.id, offset, limit: 200 });
      checkActive();
      for (const item of page.items) {
        if (item.kind === "folder") pending.push({ folder: item.data, path: `${path}/${safeSegment(item.data.name)}` });
        else addDocument(item.data, `${path}/`);
      }
      offset += page.items.length;
      if (offset >= page.total) break;
      if (!page.items.length) throw new Error("selection_changed");
    }
  }
  return [...found.values()];
}

/** CP names are single components; still never let an archive name escape its directory. */
function safeSegment(name: string): string {
  const safe = name.replace(/[\\/\x00-\x1f\x7f]/g, "_");
  return !safe || safe === "." || safe === ".." ? "_" : safe;
}

export type SearchSelectionResult = {
  accepted: number;
  pending: number;
  failed: number;
  unconfirmed: number;
  unchanged: number;
};
/** Sequential submissions bound load. The server owns rights, readiness and inclusion state. */
export async function setSelectionRetrievable(
  documents: SelectedDocument[],
  retrievable: boolean,
  submit: (document: Document, value: boolean) => Promise<Document>,
  checkActive: () => void,
): Promise<SearchSelectionResult> {
  const result = { accepted: 0, pending: 0, failed: 0, unconfirmed: 0, unchanged: 0 };
  for (const { document } of documents) {
    checkActive();
    if (document.retrievable === retrievable && !document.retrievable_pending) {
      result.unchanged++;
      continue;
    }
    try {
      const receipt = await submit(document, retrievable);
      checkActive();
      result.accepted++;
      if (receipt.retrievable_pending) result.pending++;
    } catch (error) {
      checkActive();
      // Do not continue submitting under a revoked or expired authorization.
      const { status, code } = normalizeApiError(error);
      if (status === 503 && code === "retrieval_pending") {
        result.accepted++;
        result.pending++;
        continue;
      }
      if (status === undefined || status >= 500) result.unconfirmed++;
      else result.failed++;
      if (status === 401 || status === 403) {
        result.failed += documents.length - result.accepted - result.failed - result.unconfirmed - result.unchanged;
        break;
      }
    }
  }
  return result;
}
