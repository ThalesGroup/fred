// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useCallback, useEffect, useRef, useState } from "react";
import { useLazyEntriesQuery } from "../../../../../slices/controlPlane/controlPlaneApiEnhancements";
import type { Document, Folder } from "../../../../../slices/controlPlane/controlPlaneOpenApi";

/** A space's root: it holds folders only. */
export const ROOT_FOLDER = "";
const PAGE_SIZE = 200;

export interface FolderListing {
  folders: Folder[];
  documents: Document[];
  uploaders: Record<string, string>;
  /** The folder's own path, root first, itself last. */
  ancestors: Folder[];
  canWrite: boolean;
  processingEnabled: boolean;
  withSubfolders: string[];
  folderPaths: Record<string, string>;
  offset: number;
  total: number;
  hasMore: boolean;
}

/** Read one page on demand. Search uses the same paging, across the space's documents. */
export function useFolderListings(
  spaceId: string,
  { foldersOnly = false, search = "" }: { foldersOnly?: boolean; search?: string } = {},
) {
  const [browse] = useLazyEntriesQuery();
  const browseRef = useRef(browse);
  browseRef.current = browse;
  const [listings, setListings] = useState<Record<string, FolderListing>>({});
  const [failed, setFailed] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState<Record<string, boolean>>({});
  const scope = useRef({ spaceId, foldersOnly, search });
  const saved = useRef(listings);
  const requests = useRef(new Map<string, Promise<FolderListing | undefined>>());
  // Invalidate immediately: an old request must not publish between render and effects.
  if (
    scope.current.spaceId !== spaceId ||
    scope.current.foldersOnly !== foldersOnly ||
    scope.current.search !== search
  ) {
    scope.current = { spaceId, foldersOnly, search };
    requests.current.clear();
    saved.current = {};
    setListings({});
    setFailed({});
    setLoading({});
  }
  const currentScope = scope.current;
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const load = useCallback(
    (parentId: string, more = false): Promise<FolderListing | undefined> => {
      const live = () => mounted.current && scope.current === currentScope;
      if (!live()) return Promise.resolve(undefined);
      const pending = requests.current.get(parentId);
      if (pending) return pending;
      const previous = saved.current[parentId];
      if (previous && (!more || !previous.hasMore)) return Promise.resolve(previous);
      setFailed((prev) => ({ ...prev, [parentId]: false }));
      setLoading((prev) => ({ ...prev, [parentId]: true }));
      const request = (async () => {
        try {
          const page = await browseRef
            .current({
              id: spaceId,
              parentId: parentId || undefined,
              search: search || undefined,
              searchAllDocuments: search ? true : undefined,
              offset: previous?.offset ?? 0,
              limit: PAGE_SIZE,
              order: "name_asc",
            })
            .unwrap();
          if (!live()) return undefined;
          const offset = (previous?.offset ?? 0) + page.items.length;
          const listing: FolderListing = {
            folders: [
              ...(previous?.folders ?? []),
              ...page.items.flatMap((e) => (e.kind === "folder" ? [e.data] : [])),
            ],
            documents: [
              ...(previous?.documents ?? []),
              ...page.items.flatMap((e) => (e.kind === "document" && !foldersOnly ? [e.data] : [])),
            ],
            uploaders: { ...previous?.uploaders, ...page.uploaders },
            ancestors: page.ancestors,
            canWrite: page.can_write,
            processingEnabled: page.processing_enabled,
            withSubfolders: [...(previous?.withSubfolders ?? []), ...page.with_subfolders],
            folderPaths: { ...previous?.folderPaths, ...page.folder_paths },
            offset,
            total: page.total,
            // Folders sort first, so folder-only pickers can stop at the first document.
            hasMore:
              page.items.length > 0 &&
              offset < page.total &&
              !(foldersOnly && page.items.some((e) => e.kind === "document")),
          };
          saved.current = { ...saved.current, [parentId]: listing };
          setListings(saved.current);
          return listing;
        } catch {
          if (live()) setFailed((prev) => ({ ...prev, [parentId]: true }));
          return undefined;
        } finally {
          if (live()) {
            requests.current.delete(parentId);
            setLoading((prev) => ({ ...prev, [parentId]: false }));
          }
        }
      })();
      requests.current.set(parentId, request);
      return request;
    },
    [spaceId, foldersOnly, search, currentScope],
  );

  return { listings, failed, loading, load };
}
