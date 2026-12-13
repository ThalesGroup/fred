// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import type { ReactNode } from "react";
import Icon from "@shared/atoms/Icon/Icon.tsx";
import { FolderTree } from "@shared/molecules/FolderTree/FolderTree";
import type { RowIconSpec } from "../../../../utils/fileIconSpec.ts";
import type { FolderPickerState } from "./useFolderPicker";
import styles from "./FolderPicker.module.css";

export interface FolderPickerProps {
  picker: FolderPickerState;
  rootLabel: string;
  treeLabel: string;
  /** A folder left out of the tree with its subfolders, e.g. one being moved. */
  hidden?: string;
  /** Shown under the tree's root row, e.g. a load error. */
  treeNote?: ReactNode;
  /** Above the panes, e.g. a space choice or a search. */
  top?: ReactNode;
  /** The right pane's header, e.g. the current folder's path. */
  header: ReactNode;
  /** The right pane's rows and notes, which scroll. */
  children: ReactNode;
  /** Under the right pane's rows, always visible, e.g. why the current folder cannot be chosen. */
  footer?: ReactNode;
}

/** A dialog body that picks within one space: its folders on the left, the current folder's content on the right. */
export function FolderPicker({
  picker,
  rootLabel,
  treeLabel,
  hidden,
  treeNote,
  top,
  header,
  children,
  footer,
}: FolderPickerProps) {
  return (
    <div className={styles.body}>
      {top}
      <div className={styles.panes}>
        <FolderTree
          className={styles.tree}
          listings={picker.listings}
          load={picker.load}
          expanded={picker.expanded}
          onToggle={picker.toggle}
          current={picker.current}
          onSelect={picker.select}
          rootLabel={rootLabel}
          ariaLabel={treeLabel}
          hidden={hidden}
        >
          {treeNote}
        </FolderTree>
        <div className={styles.pane}>
          <span className={styles.paneHeader}>{header}</span>
          <div className={styles.paneRows}>{children}</div>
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
