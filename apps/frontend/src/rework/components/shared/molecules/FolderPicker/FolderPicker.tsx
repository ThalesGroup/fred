// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useRef, type ReactNode } from "react";
import { usePaneResize } from "@rework/core/hooks/usePaneResize";
import { useTranslation } from "react-i18next";
import Button from "@shared/atoms/Button/Button.tsx";
import Icon from "@shared/atoms/Icon/Icon.tsx";
import { Breadcrumb } from "@shared/molecules/Breadcrumb/Breadcrumb.tsx";
import { FolderTree } from "@shared/molecules/FolderTree/FolderTree";
import { ROOT_FOLDER } from "@shared/molecules/FolderTree/useFolderListings";
import { FOLDER_ICON, type RowIconSpec } from "../../../../utils/fileIconSpec.ts";
import type { FolderPickerState } from "./useFolderPicker";
import styles from "./FolderPicker.module.css";

/** One width for every folder picker, whichever dialog shows it. */
const TREE_WIDTH_KEY = "folder-picker:tree:width";

export interface FolderPickerProps {
  picker: FolderPickerState;
  /** The breadcrumb's first segment, which opens the space's top level. */
  rootLabel: string;
  treeLabel: string;
  /** A folder left out of the tree and the subfolders, e.g. one being moved. */
  hidden?: string;
  /** Shown above the tree's folders, e.g. a load error. */
  treeNote?: ReactNode;
  /** Above the panes, e.g. a space choice or a search. */
  top?: ReactNode;
  /** After the current folder's breadcrumb, e.g. its document count. */
  headerDetail?: string;
  /**
   * Given when the right pane shows something other than the current folder, e.g. search results:
   * this header replaces the breadcrumb, and the subfolders are left out.
   */
  header?: ReactNode;
  /** The right pane's rows and notes, under the current folder's subfolders; they scroll. */
  children?: ReactNode;
  /** Under the right pane's rows, always visible, e.g. why the current folder cannot be chosen. */
  footer?: ReactNode;
}

/**
 * A dialog body that picks within one space: its folders on the left; on the right, the current folder's
 * path, whose segments open a folder or the top level, then its subfolders, which open on a click.
 */
export function FolderPicker({
  picker,
  rootLabel,
  treeLabel,
  hidden,
  treeNote,
  top,
  headerDetail,
  header,
  children,
  footer,
}: FolderPickerProps) {
  const { t } = useTranslation();
  const { current, listings, open } = picker;
  const opened = listings[current];
  const browsing = header === undefined;
  const subfolders = browsing ? (opened?.folders.filter((folder) => folder.id !== hidden) ?? []) : [];
  const ancestors = current ? (opened?.ancestors ?? []) : [];
  // Deep trees need room; the cap leaves the right pane its rows (dialogs are 680px wide or more).
  const treeRef = useRef<HTMLDivElement | null>(null);
  const resize = usePaneResize({
    storageKey: TREE_WIDTH_KEY,
    initialWidth: 240,
    minWidth: 180,
    maxWidth: 360,
    maxViewportFraction: 0.4,
    anchor: "left",
    paneRef: treeRef,
  });

  return (
    <div className={styles.body}>
      {top}
      <div className={styles.panes}>
        <div ref={treeRef} className={styles.treePane} style={{ width: resize.width }}>
          <FolderTree
            className={styles.tree}
            listings={listings}
            loading={picker.loading}
            failed={picker.failed}
            onLoadMore={(id) => void picker.load(id, true)}
            expanded={picker.expanded}
            onToggle={picker.toggle}
            current={current}
            onSelect={picker.select}
            ariaLabel={treeLabel}
            hidden={hidden}
          >
            {treeNote}
          </FolderTree>
        </div>
        <div
          className={styles.resizeHandle}
          role="separator"
          tabIndex={0}
          aria-orientation="vertical"
          aria-label={t("rework.resources.tree.resize")}
          aria-valuenow={resize.width}
          aria-valuemin={resize.min}
          aria-valuemax={resize.max}
          data-dragging={resize.dragging || undefined}
          {...resize.handleProps}
        />
        <div className={styles.pane}>
          {browsing ? (
            <div className={styles.paneHeader}>
              <Breadcrumb
                compact
                label={t("rework.resources.tree.path")}
                segments={[
                  { label: rootLabel, onClick: () => void open(ROOT_FOLDER) },
                  ...ancestors.map((folder) => ({ label: folder.name, onClick: () => void open(folder.id) })),
                ]}
              />
              {headerDetail && <span className={styles.headerDetail}>· {headerDetail}</span>}
            </div>
          ) : (
            <span className={`${styles.paneHeader} ${styles.headerText}`}>{header}</span>
          )}
          <div className={styles.paneRows}>
            {subfolders.length > 0 && (
              <FolderPickerList label={t("rework.resources.copyDialog.subfolders")}>
                {subfolders.map((folder) => (
                  <FolderPickerRow
                    key={folder.id}
                    icon={FOLDER_ICON}
                    name={folder.name}
                    onClick={() => void open(folder.id)}
                  />
                ))}
              </FolderPickerList>
            )}
            {children}
            {browsing && opened?.hasMore && (
              <Button
                type="button"
                color="primary"
                variant="text"
                size="small"
                disabled={picker.loading[current]}
                onClick={() => void picker.load(current, true)}
              >
                {t(picker.loading[current] ? "rework.loading" : "dataHub.loadMore")}
              </Button>
            )}
          </div>
          {footer}
        </div>
      </div>
    </div>
  );
}

export function FolderPickerList({ label, children }: { label: string; children: ReactNode }) {
  return (
    <ul className={styles.list} aria-label={label}>
      {children}
    </ul>
  );
}

export interface FolderPickerRowProps {
  icon: RowIconSpec;
  name: string;
  /** Under the name, e.g. the document's folder. */
  detail?: string;
  /** At the row's end, e.g. a date. */
  meta?: string;
  /** Given for a row that is chosen, rather than opened. */
  selected?: boolean;
  disabled?: boolean;
  onClick: () => void;
  onDoubleClick?: () => void;
}

export function FolderPickerRow({
  icon,
  name,
  detail,
  meta,
  selected,
  disabled,
  onClick,
  onDoubleClick,
}: FolderPickerRowProps) {
  return (
    <li>
      <button
        type="button"
        className={`${styles.row} ${selected ? styles.selected : ""}`}
        aria-pressed={selected}
        disabled={disabled}
        onClick={onClick}
        onDoubleClick={onDoubleClick}
      >
        <span className={styles.icon} style={{ color: icon.color }} aria-hidden>
          <Icon category="outlined" type={icon.type} filled={icon.filled} />
        </span>
        <span className={styles.text}>
          <span className={styles.name}>{name}</span>
          {detail !== undefined && <span className={styles.meta}>{detail}</span>}
        </span>
        {meta !== undefined && <span className={styles.meta}>{meta}</span>}
      </button>
    </li>
  );
}

/** A line in the right pane: a `state` (loading, empty, failed) or a `hint` under the rows. */
export function FolderPickerNote({
  kind = "state",
  role,
  children,
}: {
  kind?: "state" | "hint";
  role?: "alert" | "status";
  children: ReactNode;
}) {
  return (
    <span role={role} className={styles[kind]}>
      {children}
    </span>
  );
}
