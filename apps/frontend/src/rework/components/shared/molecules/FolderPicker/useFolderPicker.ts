// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useCallback, useEffect, useState } from "react";
import { ROOT_FOLDER, useFolderListings } from "@shared/molecules/FolderTree/useFolderListings";

/**
 * Where a folder picker stands in one space: its listings, the current folder and the tree's open folders.
 * It starts on `initialFolder`, or on the root when that folder cannot be read, and starts over in another space.
 */
export function useFolderPicker(spaceId: string, initialFolder: string, options?: { foldersOnly?: boolean }) {
  const listings = useFolderListings(spaceId, options);
  const { load } = listings;
  const [current, setCurrent] = useState(initialFolder);
  const [expanded, setExpanded] = useState<string[]>([]);
  // Another space starts over on its initial folder, nothing expanded.
  const [space, setSpace] = useState(spaceId);
  if (space !== spaceId) {
    setSpace(spaceId);
    setCurrent(initialFolder);
    setExpanded([]);
  }

  /** Makes a folder current, its ancestors expanded in the tree. */
  const open = useCallback(
    async (folderId: string) => {
      setCurrent(folderId);
      if (!folderId) return true;
      const listing = await load(folderId);
      if (!listing) return false;
      const path = listing.ancestors.map((folder) => folder.id).filter((id) => id !== folderId);
      path.forEach((id) => void load(id));
      setExpanded((prev) => [...new Set([...prev, ...path])]);
      return true;
    },
    [load],
  );

  useEffect(() => {
    let active = true;
    void load(ROOT_FOLDER);
    void open(initialFolder).then((found) => {
      if (active && !found) setCurrent(ROOT_FOLDER);
    });
    return () => {
      active = false;
    };
  }, [initialFolder, load, open]);

  useEffect(() => {
    void load(current);
  }, [current, load]);

  const toggle = useCallback(
    (folderId: string) => {
      if (expanded.includes(folderId)) setExpanded((prev) => prev.filter((item) => item !== folderId));
      else {
        setExpanded((prev) => [...prev, folderId]);
        void load(folderId);
      }
    },
    [expanded, load],
  );

  return { ...listings, current, select: setCurrent, open, expanded, toggle };
}

export type FolderPickerState = ReturnType<typeof useFolderPicker>;
