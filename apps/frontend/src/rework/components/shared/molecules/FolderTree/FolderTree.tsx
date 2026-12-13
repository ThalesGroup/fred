// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useEffect, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import IconButton from "@shared/atoms/IconButton/IconButton.tsx";
import { ROOT_FOLDER, type FolderListing } from "./useFolderListings";
import styles from "./FolderTree.module.css";

export interface FolderTreeProps {
  listings: Record<string, FolderListing>;
  load: (parentId: string) => Promise<FolderListing | undefined>;
  /** Folders shown open; `ROOT_FOLDER` is always open. */
  expanded: string[];
  onToggle: (folderId: string) => void;
  /** The chosen folder, or `ROOT_FOLDER`. */
  current: string;
  onSelect: (folderId: string) => void;
  rootLabel: string;
  ariaLabel: string;
  /** A folder left out with its subfolders, e.g. one being moved. */
  hidden?: string;
  /** Shown under the root row, e.g. a load error. */
  children?: ReactNode;
  className?: string;
}

/** One space's folders as a tree: a folder shows a chevron once it is known to hold folders. */
export function FolderTree({
  listings,
  load,
  expanded,
  onToggle,
  current,
  onSelect,
  rootLabel,
  ariaLabel,
  hidden,
  children,
  className,
}: FolderTreeProps) {
  const { t } = useTranslation();
  // Read one level ahead, so chevrons appear only where there is something to open.
  useEffect(() => {
    for (const parentId of [ROOT_FOLDER, ...expanded]) {
      listings[parentId]?.folders.forEach((folder) => void load(folder.id));
    }
  }, [expanded, listings, load]);

  const row = (id: string, name: string, depth: number, chevron: ReactNode) => (
    <div
      className={`${styles.folderRow} ${current === id ? styles.selected : ""}`}
      style={depth ? { paddingLeft: `calc(${depth} * var(--spacing-s))` } : undefined}
    >
      {chevron ?? (
        // An unseen chevron keeps the room of a real one, so every row lines up.
        <IconButton
          type="button"
          variant="icon"
          size="medium"
          color="on-surface-retreat"
          icon={{ category: "outlined", type: "chevron_right" }}
          className={styles.chevronSpace}
          tabIndex={-1}
          aria-hidden
          disabled
        />
      )}
      <button type="button" className={styles.folderButton} aria-pressed={current === id} onClick={() => onSelect(id)}>
        <span className={styles.name}>{name}</span>
      </button>
    </div>
  );

  const renderFolders = (parentId: string, depth: number): ReactNode => {
    const folders = listings[parentId]?.folders.filter((folder) => folder.id !== hidden);
    if (!folders?.length) return null;
    return (
      <ul className={styles.list}>
        {folders.map((folder) => {
          const isExpanded = expanded.includes(folder.id);
          const leaf = !listings[folder.id]?.folders.some((child) => child.id !== hidden);
          const chevron = leaf ? null : (
            <IconButton
              type="button"
              variant="icon"
              size="medium"
              color="on-surface-retreat"
              icon={{ category: "outlined", type: isExpanded ? "expand_more" : "chevron_right" }}
              aria-label={t(isExpanded ? "rework.resources.tree.collapse" : "rework.resources.tree.expand", {
                name: folder.name,
              })}
              aria-expanded={isExpanded}
              onClick={() => onToggle(folder.id)}
            />
          );
          return (
            <li key={folder.id}>
              {row(folder.id, folder.name, depth, chevron)}
              {isExpanded && renderFolders(folder.id, depth + 1)}
            </li>
          );
        })}
      </ul>
    );
  };

  return (
    <nav className={`${styles.tree} ${className ?? ""}`} aria-label={ariaLabel}>
      {row(ROOT_FOLDER, rootLabel, 0, null)}
      {children}
      {renderFolders(ROOT_FOLDER, 1)}
    </nav>
  );
}
