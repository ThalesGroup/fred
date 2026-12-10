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

import styles from "./DataTable.module.scss";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { MaterialIcon as Icon } from "../../atoms/Icon/Icon.tsx";
import Checkbox from "../../atoms/Checkbox/Checkbox.tsx";
import TablePagination from "../TablePagination/TablePagination.tsx";
import type { SelectOption } from "../Select/Select.tsx";
import type { TablePaginationLabels } from "../TablePagination/TablePagination.tsx";

const ROWS_PER_PAGE_OPTIONS = [20, 50, 100];

export type DataTableRowSize = "medium" | "small";

const ROW_HEIGHT_BY_SIZE: Record<DataTableRowSize, string> = {
  medium: "3rem" /* 48px */,
  small: "2.5rem" /* 40px */,
};

export type SortDirection = "asc" | "desc";
export interface SortState {
  columnLabel: string;
  direction: SortDirection;
}

/** Controlled, server-side pagination — pass together with a `data` array that
 *  already IS the current page's rows (the caller fetched them, e.g. via
 *  offset/limit). Omit for DataTable to paginate `data` itself in-memory via
 *  `pageSize`; the two are mutually exclusive (`serverPagination` wins). */
export interface ServerPagination {
  /** True row count across every page — not `data.length`, which is only this page. */
  totalCount: number;
  /** Current page's starting index (0-based). */
  offset: number;
  /** Rows per page, as already used for the `data` the caller fetched. */
  limit: number;
  onOffsetChange: (offset: number) => void;
  /** Wires up the rows-per-page selector. Omit to keep `limit` fixed and hide it. */
  onLimitChange?: (limit: number) => void;
}

export interface DataTableLabels {
  selectAllOnPage: string;
  selectRow: string;
  resizeColumn: (column: string) => string;
  pagination?: Partial<TablePaginationLabels>;
}

export interface DataTableProps<T> {
  labels?: Partial<DataTableLabels>;
  columns: DataTableColumn<T>[];
  data: T[];
  backgroundColor?: string;
  /** Extra left inset on the first column (header + every row), for tables
   *  whose content otherwise sits flush against the table's left edge. */
  firstColumnInset?: boolean;
  /** Overrides the row height (header + body, both become equal) — e.g.
   *  "2.5rem" for a denser table. Omit to keep each row type's own default
   *  height, unaffected — other DataTable call sites don't opt in. Takes
   *  precedence over `size` when both are given. */
  rowHeight?: string;
  /** Named row-height presets ("medium" = 48px, "small" = 40px), applied the
   *  same way as `rowHeight` (header + body become equal). Omit to keep each
   *  row type's own default height, unaffected — other DataTable call sites
   *  don't opt in. */
  size?: DataTableRowSize;
  /** Enables pagination and sets the initial rows-per-page (should be one of
   *  `ROWS_PER_PAGE_OPTIONS`). Omit to render every row with no pagination
   *  bar (default) — existing call sites are unaffected. Ignored when
   *  `serverPagination` is set. */
  pageSize?: number;
  /** Server-side pagination — see `ServerPagination`. Takes precedence over `pageSize`. */
  serverPagination?: ServerPagination;
  /** Stable per-row identity, e.g. `(member) => member.user.id`. Omit only
   *  for data that never reorders between renders — without it, React falls
   *  back to array index as key, which misattributes any row-scoped
   *  component state (open menus, in-flight click handlers) to the wrong
   *  item as soon as `data` re-sorts (e.g. after an edit changes sort
   *  order). Required when `selectable` is set. */
  rowKey?: (element: T) => string | number;
  rowClassName?: (element: T) => string | undefined;
  /** Adds a leading checkbox column. Embedded controls keep their own actions
   *  when row selection is enabled. */
  selectable?: boolean;
  /** Opt in to file-explorer selection: a plain row click selects only that row. */
  rowSelectionMode?: "toggle" | "replace";
  /** In replace mode, Shift-click selects a range within the current page. */
  rangeSelection?: boolean;
  selectedKeys?: ReadonlySet<string | number>;
  onSelectionChange?: (keys: ReadonlySet<string | number>) => void;
  /** Replaces the header checkbox's page-scoped behaviour, e.g. to select every
   *  row of a server-paginated list rather than the current page only. */
  headerSelection?: {
    checked: boolean;
    indeterminate: boolean;
    onChange: () => void;
    ariaLabel?: string;
    disabled?: boolean;
  };
  /** Pointer activation of the row background; embedded controls keep their own
   *  actions. Keyboard users need an equivalent control inside the row. */
  onRowClick?: (row: T) => void;
  /** Pointer double-click on the row; embedded controls keep their own actions. */
  onRowDoubleClick?: (row: T) => void;
  /** Opens caller-owned actions for a row on a secondary click. */
  onRowContextMenu?: (row: T, event: React.MouseEvent<HTMLDivElement>) => void;
  /** Controlled sort — pass together with `onSortChange` when the caller
   *  re-fetches/re-sorts `data` itself (e.g. server-side sort). Omit both
   *  for DataTable to sort `data` internally using each column's
   *  `sortValue`. */
  sortState?: SortState | null;
  onSortChange?: (next: SortState | null) => void;
  /** Whether a third press on the sorted column clears the sort (default) or
   *  simply flips it back to ascending.
   *
   *  Clearing only means something when there is an unsorted order to return
   *  to — the `data` array's own. A server-ordered table has none: a page is
   *  always cut out of some order, so clearing would have to fall back to a
   *  default, and pressing one column's header would visibly move the sort to
   *  another column. Pass `false` there. */
  sortClearable?: boolean;
  /** Enables drag and keyboard resize controls on labeled column headers. */
  resizableColumns?: boolean;
  savedColumnWidths?: Record<number, number>;
  onColumnWidthsChange?: (widths: Record<number, number>) => void;
}

export interface DataTableColumn<T> {
  headerAccessory?: React.ReactNode;
  label: string;
  /** A `grid-template-columns` track (e.g. "2fr", "6.5rem"). Avoid `"auto"`
   *  for a column whose header label and cell content differ meaningfully in
   *  width (e.g. an empty header over icon-button cells): the header and
   *  body render as two independent grids (so the header can sit outside
   *  the scrollable row area), and each grid resolves an `"auto"` track from
   *  only its own content — the header and body can disagree on that
   *  column's width, which then shows up as every column after it drifting
   *  out of alignment (the leftover space lands differently in whichever
   *  flexible `fr` column absorbs it). Prefer a fixed size sized to the
   *  cell's actual content instead. */
  size?: string;
  cellRenderer?: (element: T) => React.ReactNode;
  /** Allows text dragging to start in the cell padding. */
  selectableText?: boolean;
  /** Enables click-to-sort on this column's header. */
  sortable?: boolean;
  /** Value compared when sorting this column client-side (uncontrolled
   *  mode — ignored when the table's sort is controlled via `onSortChange`,
   *  since the caller is then responsible for the order of `data`). */
  sortValue?: (element: T) => string | number | Date | null | undefined;
}

function compareSortValues(
  a: string | number | Date | null | undefined,
  b: string | number | Date | null | undefined,
): number {
  if (a == null && b == null) return 0;
  if (a == null) return -1;
  if (b == null) return 1;
  if (a instanceof Date || b instanceof Date) return new Date(a).getTime() - new Date(b).getTime();
  if (typeof a === "number" && typeof b === "number") return a - b;
  return String(a).localeCompare(String(b));
}

const rowsPerPageOptions: SelectOption<number>[] = ROWS_PER_PAGE_OPTIONS.map((n) => ({
  value: n,
  label: String(n),
  key: String(n),
}));

export default function DataTable<T>({
  labels,
  columns,
  data,
  backgroundColor = "var(--surface-container)",
  firstColumnInset = false,
  rowHeight,
  size,
  pageSize,
  serverPagination,
  rowKey,
  rowClassName,
  selectable = false,
  rowSelectionMode = "toggle",
  rangeSelection = false,
  selectedKeys,
  onSelectionChange,
  headerSelection,
  onRowClick,
  onRowDoubleClick,
  onRowContextMenu,
  sortState: controlledSortState,
  onSortChange,
  sortClearable = true,
  resizableColumns = false,
  savedColumnWidths,
  onColumnWidthsChange,
}: DataTableProps<T>) {
  const paginationEnabled = pageSize !== undefined || serverPagination !== undefined;
  const [page, setPage] = useState(0);
  const [rowsPerPage, setRowsPerPage] = useState(pageSize ?? ROWS_PER_PAGE_OPTIONS[0]);
  const effectiveRowsPerPage = serverPagination ? serverPagination.limit : rowsPerPage;
  const [uncontrolledSortState, setUncontrolledSortState] = useState<SortState | null>(null);
  const pointerDown = useRef<{ target: Node; x: number; y: number; dragged: boolean } | null>(null);
  const [localColumnWidths, setLocalColumnWidths] = useState<Record<number, number>>({});
  const [dragWidths, setDragWidths] = useState<Record<number, number>>();
  const columnWidths = dragWidths ?? savedColumnWidths ?? localColumnWidths;
  const [resizingColumn, setResizingColumn] = useState<number | null>(null);
  const initialWidths = useRef<Record<number, number> | null>(null);
  const resizeStart = useRef<{
    index: number;
    pointerId: number;
    x: number;
    widths: Record<number, number>;
    draft?: Record<number, number>;
  } | null>(null);
  const selectionAnchor = useRef<{ key: string | number; page: number } | null>(null);
  const sortIsControlled = onSortChange !== undefined;
  const sortState = sortIsControlled ? (controlledSortState ?? null) : uncontrolledSortState;

  const sortedData = useMemo(() => {
    // Controlled sort: the caller already ordered `data` (e.g. a sorted
    // server response) — sorting it again here would fight that order.
    if (sortIsControlled || !sortState) return data;
    const column = columns.find((c) => c.label === sortState.columnLabel);
    if (!column?.sortValue) return data;
    const sorted = [...data].sort((a, b) => compareSortValues(column.sortValue!(a), column.sortValue!(b)));
    if (sortState.direction === "desc") sorted.reverse();
    return sorted;
  }, [data, sortState, sortIsControlled, columns]);

  const handleHeaderSortClick = (column: DataTableColumn<T>) => {
    if (!column.sortable) return;
    const isCurrent = sortState?.columnLabel === column.label;
    // Cycle asc -> desc -> unsorted, matching the small-header sort icon
    // convention (arrow visible only on the active column).
    const nextDirection: SortDirection | null = !isCurrent
      ? "asc"
      : sortState!.direction === "asc"
        ? "desc"
        : sortClearable
          ? null
          : "asc";
    const next: SortState | null = nextDirection ? { columnLabel: column.label, direction: nextDirection } : null;
    if (sortIsControlled) {
      onSortChange!(next);
    } else {
      setUncontrolledSortState(next);
    }
  };

  const pageCount = paginationEnabled
    ? Math.max(
        1,
        Math.ceil((serverPagination ? serverPagination.totalCount : sortedData.length) / effectiveRowsPerPage),
      )
    : 1;
  // Clamped rather than reset-on-change: if a row is removed and the current
  // page no longer exists, fall back to the new last page instead of jumping
  // the user back to page 1. Server-side pagination has no local `page` state
  // to clamp — the offset is the caller's source of truth, so the effect
  // below snaps it back through `onOffsetChange` instead (e.g. deleting every
  // row on a later page must not leave the caller re-fetching a stale,
  // now-out-of-range offset forever).
  const currentPage = serverPagination
    ? Math.floor(serverPagination.offset / serverPagination.limit)
    : Math.min(page, pageCount - 1);

  useEffect(() => {
    if (!serverPagination) return;
    const maxOffset =
      Math.max(0, Math.ceil(serverPagination.totalCount / serverPagination.limit) - 1) * serverPagination.limit;
    if (serverPagination.offset > maxOffset) {
      serverPagination.onOffsetChange(maxOffset);
    }
  }, [serverPagination]);
  // Server-paginated `data` already IS the current page's rows (the caller
  // fetched exactly that window) — slicing it again here would drop rows.
  const pageData =
    paginationEnabled && !serverPagination
      ? sortedData.slice(currentPage * rowsPerPage, currentPage * rowsPerPage + rowsPerPage)
      : sortedData;

  const goToPage = (targetPage: number) => {
    if (serverPagination) {
      serverPagination.onOffsetChange(targetPage * serverPagination.limit);
    } else {
      setPage(targetPage);
    }
  };

  const pageKeys = selectable && rowKey ? pageData.map((row) => rowKey(row)) : [];
  useEffect(() => {
    selectionAnchor.current = null;
  }, [currentPage]);
  useEffect(() => {
    if (selectedKeys?.size === 0) selectionAnchor.current = null;
  }, [selectedKeys]);
  const selectedOnPageCount = pageKeys.filter((key) => selectedKeys?.has(key)).length;
  const allOnPageSelected = pageKeys.length > 0 && selectedOnPageCount === pageKeys.length;
  const someOnPageSelected = selectedOnPageCount > 0 && !allOnPageSelected;

  const toggleRow = (key: string | number) => {
    if (!onSelectionChange) return;
    const next = new Set(selectedKeys ?? []);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    onSelectionChange(next);
    selectionAnchor.current = { key, page: currentPage };
  };

  const selectRange = (key: string | number): boolean => {
    if (!rangeSelection || rowSelectionMode !== "replace" || !onSelectionChange) return false;
    const anchor = selectionAnchor.current;
    const start = anchor?.page === currentPage ? pageKeys.indexOf(anchor.key) : -1;
    const end = pageKeys.indexOf(key);
    if (start < 0 || end < 0) return false;
    onSelectionChange(new Set(pageKeys.slice(Math.min(start, end), Math.max(start, end) + 1)));
    return true;
  };

  const toggleAllOnPage = () => {
    if (!onSelectionChange) return;
    const next = new Set(selectedKeys ?? []);
    if (allOnPageSelected) pageKeys.forEach((key) => next.delete(key));
    else pageKeys.forEach((key) => next.add(key));
    onSelectionChange(next);
    selectionAnchor.current = null;
  };

  const readColumnWidths = (cell: HTMLElement) => {
    const cells = Array.from(cell.parentElement!.children).slice(selectable ? 1 : 0);
    const widths = Object.fromEntries(
      columns.flatMap((column, index) => (column.label ? [[index, cells[index].getBoundingClientRect().width]] : [])),
    );
    initialWidths.current ??= widths;
    return widths;
  };

  const resizePair = (index: number, widths: Record<number, number>, delta: number) => {
    // Preserve every other boundary, including the fixed actions at the right edge.
    const bounded = Math.max(
      Math.min(96, widths[index]) - widths[index],
      Math.min(delta, widths[index + 1] - Math.min(96, widths[index + 1])),
    );
    const next = {
      ...widths,
      [index]: widths[index] + bounded,
      [index + 1]: widths[index + 1] - bounded,
    };
    if (resizeStart.current) {
      resizeStart.current.draft = next;
      setDragWidths(next);
    } else {
      commitWidths(next);
    }
  };

  function commitWidths(widths: Record<number, number>) {
    setLocalColumnWidths(widths);
    onColumnWidthsChange?.(widths);
  }

  function finishResize(save: boolean) {
    const draft = resizeStart.current?.draft;
    resizeStart.current = null;
    if (save && draft) commitWidths(draft);
    setDragWidths(undefined);
    setResizingColumn(null);
  }

  const resetColumnWidth = (index: number, cell: HTMLElement) => {
    const widths = readColumnWidths(cell);
    const initial = initialWidths.current!;
    const total = (values: Record<number, number>) => Object.values(values).reduce((sum, width) => sum + width, 0);
    resizePair(index, widths, (initial[index] * total(widths)) / total(initial) - widths[index]);
  };

  const tableGridLayout = [
    ...(selectable ? ["2.5rem"] : []),
    ...columns.map((column, index) =>
      columnWidths[index] ? `minmax(0, ${columnWidths[index]}fr)` : (column.size ?? "1fr"),
    ),
  ].join(" ");

  const containerClasses = [styles["datatable-container"]];
  if (firstColumnInset) containerClasses.push(styles["first-column-inset"]);
  const resolvedRowHeight = rowHeight ?? (size ? ROW_HEIGHT_BY_SIZE[size] : undefined);

  return (
    <div
      className={containerClasses.join(" ")}
      style={
        {
          "--grid-layout": tableGridLayout,
          "--datatable-background-color": backgroundColor,
          ...(resolvedRowHeight ? { "--datatable-row-height": resolvedRowHeight } : {}),
        } as React.CSSProperties
      }
    >
      <div className={styles["datatable-header"]}>
        {selectable && (
          <div className={`${styles["datatable-cell"]} ${styles["datatable-cell-select"]}`}>
            <Checkbox
              checked={headerSelection?.checked ?? allOnPageSelected}
              indeterminate={headerSelection?.indeterminate ?? someOnPageSelected}
              onChange={headerSelection?.onChange ?? toggleAllOnPage}
              disabled={headerSelection?.disabled}
              aria-label={headerSelection?.ariaLabel ?? labels?.selectAllOnPage ?? "Select all on page"}
            />
          </div>
        )}
        {columns.map((column, columnIndex) => {
          const isSorted = sortState?.columnLabel === column.label;
          const canResize = resizableColumns && !!column.label && !!columns[columnIndex + 1]?.label;
          const label = column.sortable ? (
            <button
              type="button"
              className={styles["header-sort-button"]}
              data-active={isSorted || undefined}
              onClick={() => handleHeaderSortClick(column)}
            >
              <span className={styles["header-content"]}>{column.label}</span>
              <span className={styles["sort-icon"]} data-visible={isSorted || undefined}>
                {/* The arrow points the way the list runs, as a file
                        explorer does: down for ascending (A at the top, Z at
                        the bottom), up for descending. */}
                <Icon type={isSorted && sortState?.direction === "desc" ? "arrow_upward" : "arrow_downward"} />
              </span>
            </button>
          ) : (
            <span className={styles["header-content"]}>{column.label}</span>
          );
          return (
            <div className={styles["datatable-cell"]} key={columnIndex} data-resizable={canResize || undefined}>
              {column.headerAccessory ? (
                <div className={styles["header-with-accessory"]}>
                  {label}
                  {column.headerAccessory}
                </div>
              ) : (
                label
              )}
              {canResize && (
                <button
                  type="button"
                  className={styles["column-resize-handle"]}
                  aria-label={labels?.resizeColumn?.(column.label) ?? `Resize ${column.label} column`}
                  title={labels?.resizeColumn?.(column.label)}
                  data-dragging={resizingColumn === columnIndex || undefined}
                  onPointerDown={(event) => {
                    if (event.button !== 0) return;
                    event.preventDefault();
                    event.stopPropagation();
                    const cell = event.currentTarget.parentElement!;
                    resizeStart.current = {
                      index: columnIndex,
                      pointerId: event.pointerId,
                      x: event.clientX,
                      widths: readColumnWidths(cell),
                    };
                    setResizingColumn(columnIndex);
                    event.currentTarget.setPointerCapture?.(event.pointerId);
                  }}
                  onPointerMove={(event) => {
                    const start = resizeStart.current;
                    if (!start || start.pointerId !== event.pointerId || start.index !== columnIndex) return;
                    resizePair(columnIndex, start.widths, event.clientX - start.x);
                  }}
                  onPointerUp={(event) => {
                    if (resizeStart.current?.pointerId === event.pointerId) {
                      finishResize(true);
                    }
                  }}
                  onLostPointerCapture={() => finishResize(false)}
                  onPointerCancel={() => finishResize(false)}
                  onDoubleClick={(event) => {
                    event.stopPropagation();
                    resetColumnWidth(columnIndex, event.currentTarget.parentElement!);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      resetColumnWidth(columnIndex, event.currentTarget.parentElement!);
                    } else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
                      event.preventDefault();
                      const cell = event.currentTarget.parentElement!;
                      resizePair(columnIndex, readColumnWidths(cell), event.key === "ArrowRight" ? 16 : -16);
                    }
                  }}
                />
              )}
            </div>
          );
        })}
      </div>
      <div className={styles["datatable-body"]}>
        {pageData.map((line, lineIndex) => {
          const key = rowKey ? rowKey(line) : lineIndex;
          const isSelected = selectable && (selectedKeys?.has(key) ?? false);
          return (
            <div
              className={`${styles["datatable-row"]} ${rowClassName?.(line) ?? ""}`}
              key={key}
              data-selected={isSelected || undefined}
              data-activatable={!!onRowClick || (selectable && rowSelectionMode === "replace") || undefined}
              onMouseDownCapture={(event) => {
                if (
                  event.shiftKey &&
                  rangeSelection &&
                  rowSelectionMode === "replace" &&
                  (event.target as Element).closest("[data-selectable-text]")
                ) {
                  event.preventDefault();
                  window.getSelection()?.removeAllRanges();
                }
                // The second press opens the row without selecting a word in its name.
                if (event.detail > 1 && (event.target as Element).closest("[data-selectable-text]")) {
                  event.preventDefault();
                  pointerDown.current = null;
                  return;
                }
                pointerDown.current = {
                  target: event.target as Node,
                  x: event.clientX,
                  y: event.clientY,
                  dragged: false,
                };
              }}
              onMouseMoveCapture={(event) => {
                const start = pointerDown.current;
                if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 3) start.dragged = true;
              }}
              onClick={
                onRowClick || selectable
                  ? (event) => {
                      const target = event.target as HTMLElement;
                      const start = pointerDown.current;
                      pointerDown.current = null;
                      const control = target.closest('button, a, input, label, select, textarea, [role="menuitem"]');
                      if (control && !control.hasAttribute("data-row-activation")) return;
                      if (onRowClick) onRowClick(line);
                      else {
                        if (
                          start &&
                          (start.dragged || Math.hypot(event.clientX - start.x, event.clientY - start.y) > 3)
                        )
                          return;
                        if (event.detail <= 1 && event.shiftKey && selectRange(key)) {
                          window.getSelection()?.removeAllRanges();
                          return;
                        }
                        const selection = window.getSelection();
                        const anchorElement =
                          selection?.anchorNode instanceof Element
                            ? selection.anchorNode
                            : selection?.anchorNode?.parentElement;
                        if (selection && !selection.isCollapsed && anchorElement?.contains(start?.target ?? target))
                          return;
                        if (rowSelectionMode === "replace") {
                          if (event.detail > 1) return;
                          if (event.ctrlKey || event.metaKey) toggleRow(key);
                          else {
                            onSelectionChange?.(new Set([key]));
                            selectionAnchor.current = { key, page: currentPage };
                          }
                        } else toggleRow(key);
                      }
                    }
                  : undefined
              }
              onDoubleClick={
                onRowDoubleClick
                  ? (event) => {
                      const target = event.target as HTMLElement;
                      const control = target.closest('button, a, input, label, select, textarea, [role="menuitem"]');
                      if (control && !control.hasAttribute("data-row-activation")) return;
                      window.getSelection()?.removeAllRanges();
                      onRowDoubleClick(line);
                    }
                  : undefined
              }
              onContextMenu={onRowContextMenu ? (event) => onRowContextMenu(line, event) : undefined}
            >
              {selectable && (
                <div className={`${styles["datatable-cell"]} ${styles["datatable-cell-select"]}`}>
                  <Checkbox
                    checked={selectedKeys?.has(key) ?? false}
                    onChange={(event) => {
                      if (
                        rangeSelection &&
                        rowSelectionMode === "replace" &&
                        (event.nativeEvent as MouseEvent).shiftKey
                      ) {
                        if (!selectRange(key)) {
                          onSelectionChange?.(new Set([key]));
                          selectionAnchor.current = { key, page: currentPage };
                        }
                        return;
                      }
                      toggleRow(key);
                    }}
                    aria-label={labels?.selectRow ?? "Select row"}
                  />
                </div>
              )}
              {columns.map((column, columnIndex) => {
                const cellContent = column.cellRenderer?.(line);
                const isPrimitive = typeof cellContent === "string" || typeof cellContent === "number";
                return (
                  <div
                    className={styles["datatable-cell"]}
                    key={columnIndex}
                    data-selectable-text={column.selectableText || undefined}
                  >
                    {/* Primitive cell values get single-line ellipsis
                     * truncation, with the full value readable via the
                     * native title tooltip — free-length text (usernames,
                     * team names) must never spill under the neighbouring
                     * column. Element values are the caller's own layout
                     * and pass through untouched. */}
                    {isPrimitive ? (
                      <span className={styles["cell-text"]} title={String(cellContent)}>
                        {cellContent}
                      </span>
                    ) : (
                      cellContent
                    )}
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
      {paginationEnabled && (
        <TablePagination
          labels={labels?.pagination}
          totalItems={serverPagination ? serverPagination.totalCount : data.length}
          currentPage={currentPage}
          pageCount={pageCount}
          rowsPerPage={effectiveRowsPerPage}
          rowsPerPageOptions={rowsPerPageOptions}
          onRowsPerPageChange={
            !serverPagination || serverPagination.onLimitChange
              ? (value) => {
                  if (serverPagination?.onLimitChange) {
                    serverPagination.onLimitChange(value);
                  } else {
                    setRowsPerPage(value);
                    setPage(0);
                  }
                }
              : undefined
          }
          onFirst={() => goToPage(0)}
          onPrev={() => goToPage(currentPage - 1)}
          onNext={() => goToPage(currentPage + 1)}
          onLast={() => goToPage(pageCount - 1)}
        />
      )}
    </div>
  );
}
