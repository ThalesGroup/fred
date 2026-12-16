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
  /** Display names of the documents' `created_by`. */
  uploaders: Record<string, string>;
  /** The folder's own path, root first, itself last. */
  ancestors: Folder[];
  /** Whether the caller can add documents here. */
  canWrite: boolean;
  /** Whether documents added here can be processed for search. */
  processingEnabled: boolean;
  /** The listed folders that hold at least one folder. */
  withSubfolders: string[];
}

/**
 * Folder listings of one space, read on demand and kept while the space stays the same.
 * `foldersOnly` stops reading a folder at its first document: folders come first.
 */
export function useFolderListings(spaceId: string, { foldersOnly = false }: { foldersOnly?: boolean } = {}) {
  const [browse] = useLazyEntriesQuery();
  // A stable `load` for the caller's effects, whatever the trigger's identity.
  const browseRef = useRef(browse);
  browseRef.current = browse;
  const [listings, setListings] = useState<Record<string, FolderListing>>({});
  const [failed, setFailed] = useState<Record<string, boolean>>({});
  const requests = useRef(new Map<string, Promise<FolderListing | undefined>>());
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // Another space starts from nothing; answers still on their way for the old one are dropped.
  const space = useRef(spaceId);
  useEffect(() => {
    if (space.current === spaceId) return;
    space.current = spaceId;
    requests.current.clear();
    setListings({});
    setFailed({});
  }, [spaceId]);

  const load = useCallback(
    (parentId: string): Promise<FolderListing | undefined> => {
      const known = requests.current.get(parentId);
      if (known) return known;
      const live = () => mounted.current && space.current === spaceId;
      const request = (async () => {
        setFailed((prev) => ({ ...prev, [parentId]: false }));
        try {
          const listing: FolderListing = {
            folders: [],
            documents: [],
            uploaders: {},
            ancestors: [],
            canWrite: false,
            processingEnabled: false,
            withSubfolders: [],
          };
          let offset = 0;
          let total = 0;
          do {
            const page = await browseRef
              .current({
                id: spaceId,
                parentId: parentId || undefined,
                offset,
                limit: PAGE_SIZE,
                order: "name_asc",
              })
              .unwrap();
            let documents = false;
            for (const entry of page.items) {
              if (entry.kind === "folder") listing.folders.push(entry.data);
              else if (foldersOnly) documents = true;
              else listing.documents.push(entry.data);
            }
            Object.assign(listing.uploaders, page.uploaders);
            listing.withSubfolders.push(...page.with_subfolders);
            listing.ancestors = page.ancestors;
            listing.canWrite = page.can_write;
            listing.processingEnabled = page.processing_enabled;
            total = page.total;
            offset += page.items.length;
            if (!page.items.length || documents) break;
          } while (offset < total);
          if (live()) setListings((prev) => ({ ...prev, [parentId]: listing }));
          return listing;
        } catch {
          if (!live()) return undefined;
          requests.current.delete(parentId);
          setFailed((prev) => ({ ...prev, [parentId]: true }));
          return undefined;
        }
      })();
      requests.current.set(parentId, request);
      return request;
    },
    [spaceId, foldersOnly],
  );

  // Search has no recursive endpoint: read every folder once, then filter locally.
  const crawl = useCallback(async () => {
    const queue = [ROOT_FOLDER];
    for (let index = 0; index < queue.length; index++) {
      const listing = await load(queue[index]);
      if (!mounted.current) return;
      queue.push(...(listing?.folders.map((folder) => folder.id) ?? []));
    }
  }, [load]);

  return { listings, failed, load, crawl };
}
