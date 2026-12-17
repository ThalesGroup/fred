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

import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { OptionModel } from "@models/Option.model.ts";
import { useTranslation } from "react-i18next";
import Icon from "@shared/atoms/Icon/Icon.tsx";
import IconButton from "@shared/atoms/IconButton/IconButton.tsx";
import { InlineDrawer } from "@shared/molecules/InlineDrawer/InlineDrawer.tsx";
import { FOLDER_ICON } from "../../../../../utils/fileIconSpec.ts";
import { useEntriesQuery } from "../../../../../../slices/controlPlane/controlPlaneApiEnhancements";
import { folderNode, type TagNode } from "../managerFolderNode.ts";
import styles from "./ResourceTreeDrawer.module.css";

const TREE_PAGE_SIZE = 50;
const TREE_INDENT = 8;

export type TreeAction =
  | "copyName"
  | "rename"
  | "copyTo"
  | "moveTo"
  | "versions"
  | "download"
  | "searchable"
  | "relaunch"
  | "delete"
  | "labels";

export interface ResourceTreeDrawerProps {
  root: TagNode;
  rootLabel: string;
  rootFull: string | null;
  currentFull: string | null;
  onNavigate: (full: string | null) => void;
  folderOptions: (node: TagNode) => OptionModel<TreeAction>[];
  getFolderDropProps: (node: TagNode) => React.HTMLAttributes<HTMLDivElement>;
  onFolderAction: (node: TagNode, action: TreeAction) => void;
  /** Control Plane libraries: each open folder lists its own sub-folders, so the
   *  tree follows folder changes without a manual refresh. */
  manager?: { spaceId: string; rootFolderId?: string; currentAncestorIds: string[] };
}

/** The library's folders beside the main table: choosing one opens it there. */
export default function ResourceTreeDrawer({
  root,
  rootLabel,
  rootFull,
  currentFull,
  onNavigate,
  folderOptions,
  getFolderDropProps,
  onFolderAction,
  manager,
}: ResourceTreeDrawerProps) {
  const { t } = useTranslation();
  // Closed by default: the table needs the width more than the tree does.
  const [panelOpen, setPanelOpen] = useState(false);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set([root.full]));
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; node: TagNode } | null>(null);
  const contextRef = useRef<HTMLDivElement>(null);
  const contextTriggerRef = useRef<HTMLButtonElement | null>(null);

  // Joined so a new array with the same folders does not re-run the effect.
  const managerAncestors = manager?.currentAncestorIds.join("/");
  useEffect(() => {
    setExpanded((previous) => {
      const next = new Set(previous);
      next.add(root.full);
      if (managerAncestors !== undefined) {
        managerAncestors
          .split("/")
          .filter(Boolean)
          .forEach((id) => next.add(id));
        return next;
      }
      const full = currentFull ?? rootFull ?? "";
      let path = "";
      for (const part of full.split("/").filter(Boolean).slice(0, -1)) {
        path = path ? `${path}/${part}` : part;
        next.add(path);
      }
      return next;
    });
  }, [currentFull, rootFull, root.full, managerAncestors]);

  const contextOptions = contextMenu ? folderOptions(contextMenu.node) : [];

  useEffect(() => {
    if (!contextMenu) return;
    contextRef.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
    const dismiss = (event: PointerEvent) => {
      if (!contextRef.current?.contains(event.target as Node)) setContextMenu(null);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      contextTriggerRef.current?.focus();
      setContextMenu(null);
    };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("keydown", escape);
    };
  }, [contextMenu]);

  const showContext = (event: React.MouseEvent, node: TagNode) => {
    if (folderOptions(node).length === 0) return;
    event.preventDefault();
    contextTriggerRef.current =
      (event.target as Element).closest<HTMLButtonElement>("button") ??
      event.currentTarget.querySelector<HTMLButtonElement>("button[title]");
    setContextMenu({ x: event.clientX, y: event.clientY, node });
  };

  const chooseContext = (action: TreeAction) => {
    if (!contextMenu) return;
    contextTriggerRef.current?.focus();
    onFolderAction(contextMenu.node, action);
    setContextMenu(null);
  };

  const toggle = (full: string) => {
    setExpanded((previous) => {
      const next = new Set(previous);
      if (next.has(full)) next.delete(full);
      else next.add(full);
      return next;
    });
  };

  const renderNode = (node: TagNode, depth: number, hasFolders: boolean, label = node.name): ReactNode => {
    const isExpanded = hasFolders && expanded.has(node.full);
    const isCurrent = (currentFull ?? rootFull ?? "") === node.full;
    const children = [...node.children.values()].sort((a, b) => a.name.localeCompare(b.name));
    return (
      <li key={node.full || "root"}>
        <div
          className={`${styles.row} ${isCurrent ? styles.current : ""}`}
          style={{ paddingLeft: `${depth * TREE_INDENT + 4}px` }}
          onContextMenu={(event) => showContext(event, node)}
          {...getFolderDropProps(node)}
        >
          {hasFolders ? (
            <IconButton
              variant="icon"
              size="2xs"
              icon={{ category: "outlined", type: isExpanded ? "expand_more" : "chevron_right" }}
              aria-label={t(isExpanded ? "rework.resources.tree.collapse" : "rework.resources.tree.expand", {
                name: label,
              })}
              aria-expanded={isExpanded}
              onClick={(event) => {
                if (event.detail <= 1) toggle(node.full);
              }}
            />
          ) : (
            <span className={styles.leaf} aria-hidden />
          )}
          <button
            type="button"
            className={styles.name}
            title={label}
            aria-current={isCurrent ? "page" : undefined}
            onClick={(event) => {
              if (event.detail <= 1 && !isCurrent) onNavigate(node.full === root.full ? rootFull : node.full);
            }}
            onDoubleClick={() => hasFolders && toggle(node.full)}
          >
            <span className={styles.icon} style={{ color: FOLDER_ICON.color }}>
              <Icon category="outlined" type={FOLDER_ICON.type} filled={FOLDER_ICON.filled} />
            </span>
            <span className={styles.label}>{label}</span>
          </button>
        </div>
        {isExpanded && manager && (
          <ManagerFolderEntries
            spaceId={manager.spaceId}
            parentId={node.managerFolder?.id ?? manager.rootFolderId}
            renderFolder={(child, childHasFolders) => renderNode(child, depth + 1, childHasFolders)}
          />
        )}
        {isExpanded && !manager && (
          <ul className={styles.list}>
            {children.map((child) => renderNode(child, depth + 1, child.children.size > 0))}
          </ul>
        )}
      </li>
    );
  };

  return (
    <InlineDrawer
      open={panelOpen}
      onOpen={() => setPanelOpen(true)}
      onClose={() => setPanelOpen(false)}
      layout="rail"
      title={t("rework.resources.tree.title")}
      railIcon={{ category: "outlined", type: "account_tree" }}
      railExpandLabel={t("rework.resources.tree.openPanel")}
      railCollapseLabel={t("rework.resources.tree.closePanel")}
      resizeLabel={t("rework.resources.tree.resize")}
      resizable={{ persistKey: "team-resources:tree", minWidth: 180, maxWidth: 420, maxViewportFraction: 0.35 }}
      width="220px"
      background="var(--surface-container)"
      flushBody
    >
      {panelOpen && (
        <nav className={styles.tree} aria-label={t("rework.resources.tree.title")}>
          <ul className={styles.list}>
            {manager ? (
              <ManagerRoot
                spaceId={manager.spaceId}
                rootFolderId={manager.rootFolderId}
                render={(hasFolders) => renderNode(root, 0, hasFolders, rootLabel)}
              />
            ) : (
              renderNode(root, 0, root.children.size > 0, rootLabel)
            )}
          </ul>
        </nav>
      )}
      {contextMenu &&
        createPortal(
          <div
            ref={contextRef}
            className={styles.contextMenu}
            role="menu"
            aria-label={contextMenu.node.name}
            style={{
              left: Math.max(0, Math.min(contextMenu.x, window.innerWidth - 240)),
              top: Math.max(0, Math.min(contextMenu.y, window.innerHeight - contextOptions.length * 36 - 8)),
            }}
            onKeyDown={(event) => {
              if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
              event.preventDefault();
              const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
              const current = items.indexOf(document.activeElement as HTMLButtonElement);
              const direction = event.key === "ArrowDown" ? 1 : -1;
              items[(current + direction + items.length) % items.length]?.focus();
            }}
          >
            {contextOptions.map((option) => (
              <button
                key={option.key}
                type="button"
                role="menuitem"
                className={styles.contextAction}
                data-destructive={option.destructive || undefined}
                disabled={option.disabled}
                title={option.tooltip}
                onClick={() => chooseContext(option.value)}
              >
                {option.icon && <Icon {...option.icon} />}
                <span>{option.label}</span>
              </button>
            ))}
          </div>,
          document.body,
        )}
    </InlineDrawer>
  );
}

/** The root of a Control Plane tree. Its first page is the one listed under it: folders
 *  come first, so its first entry tells whether the root holds any. */
function ManagerRoot({
  spaceId,
  rootFolderId,
  render,
}: {
  spaceId: string;
  rootFolderId?: string;
  render: (hasFolders: boolean) => ReactNode;
}) {
  const { currentData } = useEntriesQuery({
    id: spaceId,
    parentId: rootFolderId,
    order: "name_asc",
    offset: 0,
    limit: TREE_PAGE_SIZE,
  });
  return render(currentData?.items[0]?.kind === "folder");
}

/** One open Control Plane folder's sub-folders, a page at a time. */
function ManagerFolderEntries({
  spaceId,
  parentId,
  renderFolder,
}: {
  spaceId: string;
  parentId?: string;
  renderFolder: (node: TagNode, hasFolders: boolean) => ReactNode;
}) {
  const [pages, setPages] = useState(1);
  return (
    <ul className={styles.list}>
      {Array.from({ length: pages }, (_, page) => (
        <ManagerEntriesPage
          key={page}
          spaceId={spaceId}
          parentId={parentId}
          offset={page * TREE_PAGE_SIZE}
          last={page === pages - 1}
          onLoadMore={() => setPages((count) => count + 1)}
          renderFolder={renderFolder}
        />
      ))}
    </ul>
  );
}

function ManagerEntriesPage({
  spaceId,
  parentId,
  offset,
  last,
  onLoadMore,
  renderFolder,
}: {
  spaceId: string;
  parentId?: string;
  offset: number;
  last: boolean;
  onLoadMore: () => void;
  renderFolder: (node: TagNode, hasFolders: boolean) => ReactNode;
}) {
  const { t } = useTranslation();
  const { currentData, isError, isFetching, refetch } = useEntriesQuery({
    id: spaceId,
    parentId,
    order: "name_asc",
    offset,
    limit: TREE_PAGE_SIZE,
  });
  if (isError && !currentData)
    return (
      <li>
        <button type="button" className={styles.more} onClick={() => void refetch()}>
          {t("rework.resources.tree.retry")}
        </button>
      </li>
    );
  if (!currentData) return null;
  const withSubfolders = new Set(currentData.with_subfolders);
  const items = currentData.items;
  // Folders are listed before documents: more of them can follow only a page ending on one.
  const moreFolders = items[items.length - 1]?.kind === "folder" && offset + items.length < currentData.total;
  return (
    <>
      {items.map((entry) =>
        entry.kind === "folder" ? renderFolder(folderNode(entry.data), withSubfolders.has(entry.data.id)) : null,
      )}
      {last && moreFolders && (
        <li>
          <button type="button" className={styles.more} disabled={isFetching} onClick={onLoadMore}>
            {t("rework.resources.tree.loadMore")}
          </button>
        </li>
      )}
    </>
  );
}
