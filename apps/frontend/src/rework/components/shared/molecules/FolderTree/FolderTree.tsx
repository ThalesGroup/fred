// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import Button from "@shared/atoms/Button/Button.tsx";
import Icon from "@shared/atoms/Icon/Icon.tsx";
import IconButton from "@shared/atoms/IconButton/IconButton.tsx";
import { FOLDER_ICON } from "../../../../utils/fileIconSpec.ts";
import { ROOT_FOLDER, type FolderListing } from "./useFolderListings";
import styles from "./FolderTree.module.css";

/** Per level, as in the Documents page's tree. */
const TREE_INDENT = 8;

export interface FolderTreeProps {
  listings: Record<string, FolderListing>;
  loading: Record<string, boolean>;
  failed: Record<string, boolean>;
  onLoadMore: (folderId: string) => void;
  /** Folders shown open; the top level always is. */
  expanded: string[];
  onToggle: (folderId: string) => void;
  /** The chosen folder, or `ROOT_FOLDER`, which no row stands for. */
  current: string;
  onSelect: (folderId: string) => void;
  ariaLabel: string;
  /** A folder left out with its subfolders, e.g. one being moved. */
  hidden?: string;
  /** Shown above the folders, e.g. a load error. */
  children?: ReactNode;
  className?: string;
}

/** One space's folders as a tree, from its top-level folders, with a chevron on those holding folders. */
export function FolderTree({
  listings,
  loading,
  failed,
  onLoadMore,
  expanded,
  onToggle,
  current,
  onSelect,
  ariaLabel,
  hidden,
  children,
  className,
}: FolderTreeProps) {
  const { t } = useTranslation();

  // Read already, a folder tells its own subfolders; otherwise its parent's listing does.
  const opens = (parentId: string, id: string) => {
    const own = listings[id];
    return own
      ? own.folders.some((folder) => folder.id !== hidden) || (own.hasMore && !own.documents.length)
      : !!listings[parentId]?.withSubfolders.includes(id);
  };

  const renderFolders = (parentId: string, depth: number): ReactNode => {
    const folders = listings[parentId]?.folders.filter((folder) => folder.id !== hidden);
    const more = listings[parentId]?.hasMore && !listings[parentId]?.documents.length;
    if (!folders?.length && !more && !loading[parentId] && !failed[parentId]) return null;
    return (
      <ul className={styles.list}>
        {folders?.map((folder) => {
          const isExpanded = expanded.includes(folder.id);
          const isCurrent = current === folder.id;
          return (
            <li key={folder.id}>
              <div
                className={`${styles.row} ${isCurrent ? styles.selected : ""}`}
                style={{ paddingLeft: `${depth * TREE_INDENT + 4}px` }}
              >
                {opens(parentId, folder.id) ? (
                  <IconButton
                    type="button"
                    variant="icon"
                    size="2xs"
                    color="on-surface-retreat"
                    icon={{ category: "outlined", type: isExpanded ? "expand_more" : "chevron_right" }}
                    aria-label={t(isExpanded ? "rework.resources.tree.collapse" : "rework.resources.tree.expand", {
                      name: folder.name,
                    })}
                    aria-expanded={isExpanded}
                    onClick={(event) => {
                      // A double-click on the name toggles already.
                      if (event.detail <= 1) onToggle(folder.id);
                    }}
                  />
                ) : (
                  <span className={styles.leaf} aria-hidden />
                )}
                <button
                  type="button"
                  className={styles.name}
                  aria-pressed={isCurrent}
                  onClick={() => onSelect(folder.id)}
                  onDoubleClick={() => onToggle(folder.id)}
                >
                  <span className={styles.icon} style={{ color: FOLDER_ICON.color }} aria-hidden>
                    <Icon category="outlined" type={FOLDER_ICON.type} filled={FOLDER_ICON.filled} />
                  </span>
                  <span className={styles.label}>{folder.name}</span>
                </button>
              </div>
              {isExpanded && renderFolders(folder.id, depth + 1)}
            </li>
          );
        })}
        {(more || loading[parentId] || failed[parentId]) && (
          <li>
            <Button
              type="button"
              color="primary"
              variant="text"
              size="small"
              disabled={loading[parentId]}
              onClick={() => onLoadMore(parentId)}
            >
              {t(loading[parentId] ? "rework.loading" : failed[parentId] ? "common.retry" : "dataHub.loadMore")}
            </Button>
          </li>
        )}
      </ul>
    );
  };

  return (
    <nav className={`${styles.tree} ${className ?? ""}`} aria-label={ariaLabel}>
      {children}
      {renderFolders(ROOT_FOLDER, 0)}
    </nav>
  );
}
