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

// Read-only, Excel-like preview of a spreadsheet the agent created: column
// letters and row numbers around one scrolling grid, with sheet tabs at the bottom.
// Arrow keys move the selection; only the selected cell is focusable.

import {
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  memo,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { useTranslation } from "react-i18next";
import Button from "@shared/atoms/Button/Button";
import Icon from "@shared/atoms/Icon/Icon";
import IconButton from "@shared/atoms/IconButton/IconButton";
import { Spinner } from "@shared/atoms/Spinner/Spinner";
import type { CapabilitySidePanelProps } from "../types";
import SpreadsheetDownloadButton from "./SpreadsheetDownloadButton";
import {
  type ColumnLayout,
  cellFormula,
  columnLetter,
  type FormulaReference,
  formatSheet,
  formulaBarText,
  formulaReferences,
  isRightAligned,
  mayClip,
} from "./spreadsheetFormat";
import { cellCss, indexMerges, type MergedColumns } from "./spreadsheetLayout";
import {
  clampSize,
  fitColumns,
  fitRow,
  fitRows,
  readMergeRowSizes,
  type ResizeAxis,
  resizedMergeHeights,
  resizeTarget,
  type SheetSizes,
  type Sizes,
} from "./spreadsheetSizing";
import type { SpreadsheetCell, SpreadsheetLayout, SpreadsheetPreview, SpreadsheetSheet } from "./types";
import { useSessionSpreadsheet, useSpreadsheetPreview } from "./useSpreadsheetPreview";
import styles from "./SpreadsheetPane.module.css";

interface CellAddress {
  /** Excel row number. */
  row: number;
  column: number;
}

interface ResizeDrag {
  axis: ResizeAxis;
  index: number;
  size: number;
  neighborSizes?: Sizes;
  handle: HTMLButtonElement;
  pointerId: number;
  start: number;
  boundary: number;
  pixelsPerUnit: number;
}

const cx = (...names: (string | false | undefined)[]) => names.filter(Boolean).join(" ") || undefined;
const ROW_BATCH_SIZE = 500;

const MOVES: Record<string, [number, number]> = {
  ArrowUp: [-1, 0],
  ArrowDown: [1, 0],
  ArrowLeft: [0, -1],
  ArrowRight: [0, 1],
};

// Offset that brings [start, end] inside [min, max], aligning the start when it cannot fit.
const nearest = (start: number, end: number, min: number, max: number) =>
  start < min ? start - min : end > max ? Math.min(end - max, start - min) : 0;

// Scroll only the grid (not its ancestors) so the cell clears the sticky
// heading rows above it and the sticky row numbers on its left.
function revealCell(scroller: HTMLElement, cell: HTMLElement) {
  const view = scroller.getBoundingClientRect();
  const box = cell.getBoundingClientRect();
  const head = cell.closest("table")?.tHead;
  const rowHead = cell.parentElement?.firstElementChild;
  const top = view.top + (head && !head.contains(cell) ? head.getBoundingClientRect().height : 0);
  const left = view.left + (rowHead && rowHead !== cell ? rowHead.getBoundingClientRect().width : 0);
  scroller.scrollLeft += nearest(box.left, box.right, left, view.left + scroller.clientWidth);
  scroller.scrollTop += nearest(box.top, box.bottom, top, view.top + scroller.clientHeight);
}

// The formula bar text with its A1 references (any sheet) wrapped for colouring.
function FormulaText({ text, references }: { text: string; references: FormulaReference[] }) {
  const parts: ReactNode[] = [];
  let at = 0;
  for (const ref of references) {
    parts.push(text.slice(at, ref.start));
    parts.push(
      <span key={ref.start} className={styles.reference}>
        {text.slice(ref.start, ref.end)}
      </span>,
    );
    at = ref.end;
  }
  parts.push(text.slice(at));
  return <>{parts}</>;
}

function ResizeHandle({
  axis,
  index,
  label,
  focusable,
}: {
  axis: ResizeAxis;
  index: number;
  label: string;
  focusable: boolean;
}) {
  return (
    <button
      type="button"
      className={cx(styles.resizeHandle, axis === "column" ? styles.columnResizeHandle : styles.rowResizeHandle)}
      aria-label={label}
      title={label}
      tabIndex={focusable ? 0 : -1}
      data-resize-axis={axis}
      data-resize-index={index}
    />
  );
}

interface GridRowProps {
  /** Excel row number. */
  row: number;
  cells: string[];
  classes: (string | undefined)[];
  layouts: ColumnLayout[];
  layout?: SpreadsheetLayout;
  merged?: MergedColumns;
  /** Raw values for type-based alignment on a free-form sheet. */
  values?: SpreadsheetCell[];
  /** Selected column in this row, or -1: rows without the selection skip re-rendering. */
  selectedColumn: number;
  /** Columns of this row the selected formula references (visual only). */
  referenced?: Set<number>;
  header?: boolean;
  className?: string;
  height?: number;
  mergeHeights?: Map<number, number>;
  resizeLabel: string;
}

const GridRow = memo(function GridRow({
  row,
  cells,
  classes,
  layouts,
  layout,
  merged,
  values,
  selectedColumn,
  referenced,
  header = false,
  className,
  height,
  mergeHeights,
  resizeLabel,
}: GridRowProps) {
  const Cell = header ? "th" : "td";
  const workbookHeight = layout?.row_heights[row];
  const rowHeight = height !== undefined ? `${height}px` : workbookHeight ? `${workbookHeight}pt` : undefined;
  const rowStyle =
    rowHeight === undefined ? undefined : ({ height: rowHeight, "--sheet-row-height": rowHeight } as CSSProperties);
  return (
    <tr className={className} data-sheet-row={row} style={rowStyle}>
      <th scope="row" aria-label={String(row)} className={cx(styles.rowHead, selectedColumn >= 0 && styles.headActive)}>
        {rowHeight === undefined ? row : <span className={styles.rowSizedText}>{row}</span>}
        <ResizeHandle axis="row" index={row} label={resizeLabel} focusable={selectedColumn >= 0} />
      </th>
      {cells.map((text, index) => {
        const cell = `${row}:${index}`;
        const merge = merged?.get(index);
        if (merge && (merge[0] !== row || merge[1] !== index)) return null;
        const style = layout?.styles[cell];
        let column = layouts[index];
        if (merge) {
          const width = layouts.slice(merge[1], merge[3] + 1).reduce((sum, item) => sum + item.width, 0);
          column = { width, wrap: column.wrap };
        }
        const mergeHeight = mergeHeights?.get(index);
        const clipText = mergeHeight !== undefined || (rowHeight !== undefined && (!merge || merge[0] === merge[2]));
        const mergeStyle =
          mergeHeight === undefined ? undefined : ({ "--sheet-row-height": `${mergeHeight}px` } as CSSProperties);
        return (
          <Cell
            key={index}
            scope={header ? "col" : undefined}
            data-cell={cell}
            // Roving focus: only the selected cell is a tab stop.
            tabIndex={selectedColumn === index ? 0 : undefined}
            rowSpan={merge ? merge[2] - merge[0] + 1 : undefined}
            colSpan={merge ? merge[3] - merge[1] + 1 : undefined}
            title={!style?.wrap && mayClip(text, column) ? text : undefined}
            style={cellCss(style)}
            className={cx(
              classes[index],
              (typeof values?.[index] === "number" || style?.number_format === "date") && styles.number,
              selectedColumn === index ? styles.selected : referenced?.has(index) && styles.referenced,
            )}
          >
            {clipText ? (
              <span className={styles.rowSizedText} style={mergeStyle}>
                {text}
              </span>
            ) : (
              text
            )}
          </Cell>
        );
      })}
    </tr>
  );
});

function SheetGrid({
  sheet,
  locale,
  panelId,
  tabId,
  sizes,
  rowLimit,
  onRowLimitChange,
  onSizesChange,
}: {
  sheet: SpreadsheetSheet;
  locale: string;
  panelId: string;
  tabId: string;
  sizes?: SheetSizes;
  rowLimit: number;
  onRowLimitChange: (limit: number) => void;
  onSizesChange: (axis: ResizeAxis, sizes: Sizes) => void;
}) {
  const { t } = useTranslation();
  const [selected, setSelected] = useState<CellAddress>({ row: 1, column: 0 });
  const [fitting, setFitting] = useState(false);
  const cursor = useRef(selected);
  const tableRef = useRef<HTMLTableElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const guideRef = useRef<HTMLDivElement>(null);
  const focusPending = useRef(false);
  const resizeDrag = useRef<ResizeDrag | null>(null);
  const fitFrame = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (fitFrame.current !== null) cancelAnimationFrame(fitFrame.current);
    },
    [],
  );
  const formatted = useMemo(() => formatSheet(sheet, locale), [sheet, locale]);
  const { rows: availableRows, totals } = formatted;
  const rows = useMemo(() => availableRows.slice(0, rowLimit), [availableRows, rowLimit]);
  const widths = sizes?.column;
  const layouts = useMemo(
    () =>
      widths
        ? formatted.layouts.map((layout, column) => ({ ...layout, width: widths[column] ?? layout.width }))
        : formatted.layouts,
    [formatted.layouts, widths],
  );
  const hasHeader = sheet.has_header !== false;
  const first = hasHeader ? 2 : 1;
  const headers = useMemo(() => sheet.columns.map((column) => column.header), [sheet]);
  const classes = useMemo(
    () =>
      sheet.columns.map((column, index) =>
        cx(isRightAligned(column) && styles.number, layouts[index]?.wrap && styles.wrap),
      ),
    [sheet, layouts],
  );
  const totalsRow = sheet.row_count + first;
  const lastRow = totals ? totalsRow : totalsRow - 1;
  const rowHeadWidth = Math.max(String(lastRow).length + 2, 4);
  const tableWidth = rowHeadWidth + layouts.reduce((sum, layout) => sum + layout.width, 0);
  const selectedIn = (row: number) => (selected.row === row ? selected.column : -1);

  const pixelsPerCharacter = (table: HTMLTableElement) => table.getBoundingClientRect().width / tableWidth;
  const currentSize = ({ axis, index, handle }: NonNullable<ReturnType<typeof resizeTarget>>) =>
    axis === "column" ? layouts[index].width : (handle.closest("tr")?.getBoundingClientRect().height ?? 0);
  const moveResizeGuide = ({ axis, boundary, size: initial, pixelsPerUnit }: ResizeDrag, size: number) => {
    const guide = guideRef.current;
    if (!guide) return;
    const position = boundary + (size - initial) * pixelsPerUnit;
    guide.style.transform = axis === "column" ? `translateX(${position}px)` : `translateY(${position}px)`;
    guide.dataset.axis = axis;
  };
  const startResize = (event: PointerEvent<HTMLTableElement>) => {
    if (event.button !== 0 || resizeDrag.current || fitFrame.current !== null) return;
    const target = resizeTarget(event.target);
    if (!target) return;
    const { handle, axis, index } = target;
    const size = currentSize(target);
    const pixelsPerUnit = axis === "column" ? pixelsPerCharacter(event.currentTarget) : 1;
    const view = scrollRef.current?.getBoundingClientRect();
    const heading = handle.parentElement?.getBoundingClientRect();
    if (!size || !pixelsPerUnit || !view || !heading) return;
    const neighborSizes = axis === "row" ? readMergeRowSizes(event.currentTarget, index, merged) : undefined;
    const drag: ResizeDrag = {
      axis,
      index,
      size,
      handle,
      pointerId: event.pointerId,
      start: axis === "column" ? event.clientX : event.clientY,
      boundary: axis === "column" ? heading.right - view.left : heading.bottom - view.top,
      pixelsPerUnit,
      neighborSizes,
    };
    resizeDrag.current = drag;
    event.preventDefault();
    handle.setPointerCapture?.(event.pointerId);
    handle.dataset.dragging = "true";
    moveResizeGuide(drag, size);
  };
  const finishResize = (drag: ResizeDrag) => {
    resizeDrag.current = null;
    delete drag.handle.dataset.dragging;
    if (guideRef.current) delete guideRef.current.dataset.axis;
  };
  const resize = (event: PointerEvent<HTMLTableElement>, commit = false) => {
    const drag = resizeDrag.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const position = drag.axis === "column" ? event.clientX : event.clientY;
    const distance = position - drag.start;
    const size = distance ? clampSize(drag.axis, drag.size + distance / drag.pixelsPerUnit, drag.size) : drag.size;
    if (commit) {
      finishResize(drag);
      if (size !== drag.size) onSizesChange(drag.axis, { ...drag.neighborSizes, [drag.index]: size });
      return;
    }
    moveResizeGuide(drag, size);
  };
  const cancelResize = (event: PointerEvent<HTMLTableElement>) => {
    const drag = resizeDrag.current;
    if (drag?.pointerId === event.pointerId) finishResize(drag);
  };
  const autoFit = (table: HTMLTableElement, { axis, index }: NonNullable<ReturnType<typeof resizeTarget>>) => {
    if (fitFrame.current !== null) return;
    if (axis === "column") {
      onSizesChange(axis, fitColumns(table, pixelsPerCharacter(table), index));
      return;
    }
    const size = fitRow(table, index);
    if (size !== undefined) {
      onSizesChange(axis, { ...readMergeRowSizes(table, index, merged), [index]: size });
    }
  };
  const fitSheet = () => {
    const table = tableRef.current;
    if (!table || resizeDrag.current || fitFrame.current !== null) return;
    const fit = () => {
      if (tableRef.current !== table) return;
      const widths = fitColumns(table, pixelsPerCharacter(table));
      // Measure wrapped rows at the new column widths.
      flushSync(() => onSizesChange("column", widths));
      onSizesChange("row", fitRows(table));
    };
    if (shown.length * layouts.length <= 5_000) {
      fit();
      return;
    }
    setFitting(true);
    // Let the browser paint the status before measuring a large sheet.
    fitFrame.current = requestAnimationFrame(() => {
      fitFrame.current = requestAnimationFrame(() => {
        try {
          fit();
        } finally {
          fitFrame.current = null;
          setFitting(false);
        }
      });
    });
  };

  const shown = useMemo(
    () => [...(hasHeader ? [1] : []), ...rows.map((_, index) => index + first), ...(totals ? [totalsRow] : [])],
    [hasHeader, first, rows, totals, totalsRow],
  );
  const rowLabels = useMemo(
    () => new Map(shown.map((row) => [row, t("capability.spreadsheet.resizeRow", { row })])),
    [shown, t],
  );
  const merged = useMemo(
    () =>
      indexMerges(
        sheet.layout?.merges ?? [],
        rows.length + Number(hasHeader),
        sheet.columns.length,
        totals ? totalsRow : undefined,
      ),
    [sheet.layout, rows.length, hasHeader, sheet.columns.length, totals, totalsRow],
  );
  const workbookHeights = sheet.layout?.row_heights;
  const savedMergeSizes = useMemo(
    () => resizedMergeHeights(merged, sizes?.row, workbookHeights),
    [merged, sizes?.row, workbookHeights],
  );
  const rowSizing = (row: number) => ({
    height: sizes?.row?.[row],
    mergeHeights: savedMergeSizes.get(row),
    resizeLabel: rowLabels.get(row) ?? "",
  });
  const positionOf = (row: number) => (row === totalsRow && totals ? shown.length - 1 : row - 1);

  const moveTo = (address: CellAddress) => {
    focusPending.current = true;
    cursor.current = address;
    const merge = merged.get(address.row)?.get(address.column);
    setSelected(merge ? { row: merge[0], column: merge[1] } : address);
  };
  // One delegated handler: each cell carries its "row:column" address.
  const select = (event: MouseEvent<HTMLTableElement>) => {
    const target = resizeTarget(event.target);
    if (target) {
      if (event.detail === 0) autoFit(event.currentTarget, target);
      return;
    }
    const cell = (event.target as HTMLElement).closest<HTMLElement>("[data-cell]");
    if (!cell?.dataset.cell) return;
    const [row, column] = cell.dataset.cell.split(":").map(Number);
    moveTo({ row, column });
  };
  const navigate = (event: KeyboardEvent<HTMLTableElement>) => {
    const move = MOVES[event.key];
    if (!move) return;
    const target = resizeTarget(event.target);
    if (target) {
      const { axis, index } = target;
      const direction = axis === "column" ? move[1] : move[0];
      if (!direction) return;
      event.preventDefault();
      if (fitFrame.current !== null) return;
      if (event.shiftKey) {
        const next = axis === "column" ? index + direction : shown[shown.indexOf(index) + direction];
        const handle = event.currentTarget.querySelector<HTMLButtonElement>(
          `[data-resize-axis="${axis}"][data-resize-index="${next}"]`,
        );
        if (handle) {
          if (scrollRef.current && handle.parentElement) revealCell(scrollRef.current, handle.parentElement);
          handle.focus({ preventScroll: true });
        }
        return;
      }
      const step = direction * (axis === "column" ? 2 : 8);
      const size = currentSize(target);
      const next = clampSize(axis, size + step, size);
      if (next !== size) {
        const neighborSizes = axis === "row" ? readMergeRowSizes(event.currentTarget, index, merged) : undefined;
        onSizesChange(axis, { ...neighborSizes, [index]: next });
      }
      return;
    }
    event.preventDefault();
    const span = merged.get(selected.row)?.get(selected.column);
    const startRow = span && move[0] !== 0 ? span[move[0] > 0 ? 2 : 0] : cursor.current.row;
    const startCol = span && move[1] !== 0 ? span[move[1] > 0 ? 3 : 1] : cursor.current.column;
    const position = Math.min(Math.max(positionOf(startRow) + move[0], 0), shown.length - 1);
    const column = Math.min(Math.max(startCol + move[1], 0), sheet.columns.length - 1);
    const row = shown[position];
    if ((move[0] !== 0 && row === startRow) || (move[1] !== 0 && column === startCol)) return;
    moveTo({ row, column });
  };
  useLayoutEffect(() => {
    if (!focusPending.current) return;
    focusPending.current = false;
    const cell = tableRef.current?.querySelector<HTMLElement>(`[data-cell="${selected.row}:${selected.column}"]`);
    if (!cell) return;
    if (scrollRef.current) revealCell(scrollRef.current, cell);
    cell.focus({ preventScroll: true });
  }, [selected]);

  const value = formulaBarText(sheet, formatted, selected.row, selected.column, locale);
  const references = useMemo(() => {
    const formula = cellFormula(sheet, selected.row, selected.column);
    return formula ? formulaReferences(formula) : [];
  }, [sheet, selected]);
  // Rendered row -> referenced columns; rows left out of the preview are not rendered.
  const referencedCells = useMemo(() => {
    const byRow = new Map<number, Set<number>>();
    for (const ref of references) {
      if (ref.sheet !== null && ref.sheet !== sheet.name) continue;
      for (const row of shown) {
        if (row < ref.top || row > ref.bottom) continue;
        const columns = byRow.get(row) ?? new Set<number>();
        for (let column = ref.left; column <= Math.min(ref.right, sheet.columns.length - 1); column++) {
          columns.add(column);
        }
        byRow.set(row, columns);
      }
    }
    return byRow;
  }, [references, shown, sheet]);
  const hidden = sheet.row_count - availableRows.length;
  const nextRows = Math.min(ROW_BATCH_SIZE, availableRows.length - rows.length);
  const showMoreRows = () => {
    if (rows.length + nextRows === availableRows.length) {
      tableRef.current
        ?.querySelector<HTMLElement>(`[data-cell="${selected.row}:${selected.column}"]`)
        ?.focus({ preventScroll: true });
    }
    onRowLimitChange(rowLimit + nextRows);
  };

  return (
    <div className={styles.sheet} id={panelId} role="tabpanel" aria-labelledby={tabId}>
      <div className={styles.formulaBar}>
        <output className={styles.nameBox} aria-label={t("capability.spreadsheet.selectedCell")}>
          {`${columnLetter(selected.column)}${selected.row}`}
        </output>
        <span className={styles.fx} aria-hidden="true">
          fx
        </span>
        <span className={styles.cellValue} title={value}>
          <FormulaText text={value} references={references} />
        </span>
      </div>
      <div className={styles.gridArea}>
        <div ref={scrollRef} className={styles.gridScroll}>
          <table
            ref={tableRef}
            className={cx(styles.grid, !!sheet.layout && styles.formattedGrid)}
            style={{ width: `${tableWidth}ch` }}
            aria-label={sheet.name}
            onClick={select}
            onDoubleClick={(event) => {
              const target = resizeTarget(event.target);
              if (target) autoFit(event.currentTarget, target);
            }}
            onKeyDown={navigate}
            onPointerDown={startResize}
            onPointerMove={(event) => resize(event)}
            onPointerUp={(event) => resize(event, true)}
            onPointerCancel={cancelResize}
            onLostPointerCapture={cancelResize}
          >
            <colgroup>
              <col style={{ width: `${rowHeadWidth}ch` }} />
              {layouts.map((layout, index) => (
                <col key={index} style={{ width: `${layout.width}ch` }} />
              ))}
            </colgroup>
            <thead>
              <tr className={styles.letters}>
                <td className={styles.corner}>
                  <button
                    type="button"
                    className={cx(styles.resizeHandle, styles.fitSheetHandle)}
                    aria-label={t("capability.spreadsheet.fitSheet")}
                    aria-disabled={fitting || undefined}
                    title={t("capability.spreadsheet.fitSheet")}
                    onClick={(event) => {
                      if (event.detail === 0) fitSheet();
                    }}
                    onDoubleClick={fitSheet}
                  />
                </td>
                {sheet.columns.map((_, index) => {
                  const letter = columnLetter(index);
                  return (
                    <td key={index} className={cx(styles.colHead, selected.column === index && styles.headActive)}>
                      <span aria-hidden="true">{letter}</span>
                      <ResizeHandle
                        axis="column"
                        index={index}
                        label={t("capability.spreadsheet.resizeColumn", { column: letter })}
                        focusable={selected.column === index}
                      />
                    </td>
                  );
                })}
              </tr>
              {hasHeader && (
                <GridRow
                  row={1}
                  cells={headers}
                  classes={classes}
                  layouts={layouts}
                  layout={sheet.layout}
                  selectedColumn={selectedIn(1)}
                  referenced={referencedCells.get(1)}
                  header
                  className={styles.headerRow}
                  {...rowSizing(1)}
                />
              )}
            </thead>
            <tbody>
              {rows.map((cells, index) => (
                <GridRow
                  key={index}
                  row={index + first}
                  cells={cells}
                  classes={classes}
                  layouts={layouts}
                  layout={sheet.layout}
                  merged={merged.get(index + first)}
                  values={hasHeader ? undefined : sheet.rows[index]}
                  selectedColumn={selectedIn(index + first)}
                  referenced={referencedCells.get(index + first)}
                  {...rowSizing(index + first)}
                />
              ))}
            </tbody>
            {totals && (
              <tfoot>
                <GridRow
                  row={totalsRow}
                  cells={totals}
                  classes={classes}
                  layouts={layouts}
                  layout={sheet.layout}
                  merged={merged.get(totalsRow)}
                  selectedColumn={selectedIn(totalsRow)}
                  referenced={referencedCells.get(totalsRow)}
                  className={styles.totals}
                  {...rowSizing(totalsRow)}
                />
              </tfoot>
            )}
          </table>
        </div>
        <div ref={guideRef} className={styles.resizeGuide} aria-hidden="true" />
        {fitting && (
          <div className={styles.fitStatus} role="status">
            {t("capability.spreadsheet.fittingSheet")}
          </div>
        )}
      </div>
      {nextRows > 0 && (
        <div className={styles.moreRows}>
          <Button type="button" color="primary" size="small" variant="text" onClick={showMoreRows} disabled={fitting}>
            {t("capability.spreadsheet.showRows", { count: nextRows })}
          </Button>
        </div>
      )}
      {hidden > 0 && (
        <p className={styles.note}>
          {t("capability.spreadsheet.moreRows", {
            count: hidden,
            formatted: new Intl.NumberFormat(locale).format(hidden),
          })}
        </p>
      )}
    </div>
  );
}

interface SheetTabsProps {
  names: string[];
  selected: number;
  onSelect: (index: number) => void;
  tabId: (index: number) => string;
  panelId: string;
}

/** Excel-style tab strip: never wraps; arrows scroll it when the tabs overflow. */
function SheetTabs({ names, selected, onSelect, tabId, panelId }: SheetTabsProps) {
  const { t } = useTranslation();
  const listRef = useRef<HTMLDivElement>(null);
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const [edges, setEdges] = useState({ atStart: true, atEnd: true });

  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const update = () =>
      setEdges({
        atStart: list.scrollLeft <= 0,
        atEnd: list.scrollLeft + list.clientWidth >= list.scrollWidth - 1,
      });
    update();
    list.addEventListener("scroll", update, { passive: true });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    observer?.observe(list);
    return () => {
      list.removeEventListener("scroll", update);
      observer?.disconnect();
    };
  }, [names.length]);

  // Scroll the strip only (not its ancestors, as scrollIntoView would) to reveal the active tab.
  useEffect(() => {
    const list = listRef.current;
    const tab = tabRefs.current[selected];
    if (!list || !tab) return;
    if (tab.offsetLeft < list.scrollLeft) list.scrollLeft = tab.offsetLeft;
    else if (tab.offsetLeft + tab.offsetWidth > list.scrollLeft + list.clientWidth) {
      list.scrollLeft = tab.offsetLeft + tab.offsetWidth - list.clientWidth;
    }
  }, [selected]);

  const scroll = (direction: -1 | 1) => {
    const list = listRef.current;
    list?.scrollBy({ left: direction * Math.max(list.clientWidth / 2, 60), behavior: "smooth" });
  };
  const focusTab = (index: number) => {
    onSelect(index);
    tabRefs.current[index]?.focus();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const last = names.length - 1;
    const next = {
      ArrowRight: index === last ? 0 : index + 1,
      ArrowLeft: index === 0 ? last : index - 1,
      Home: 0,
      End: last,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    focusTab(next);
  };
  const overflowing = !(edges.atStart && edges.atEnd);

  return (
    <div className={styles.tabStrip}>
      {overflowing && (
        <div className={styles.tabArrows}>
          <IconButton
            variant="icon"
            size="small"
            icon={{ category: "outlined", type: "chevron_left" }}
            aria-label={t("capability.spreadsheet.previousSheets")}
            disabled={edges.atStart}
            onClick={() => scroll(-1)}
          />
          <IconButton
            variant="icon"
            size="small"
            icon={{ category: "outlined", type: "chevron_right" }}
            aria-label={t("capability.spreadsheet.nextSheets")}
            disabled={edges.atEnd}
            onClick={() => scroll(1)}
          />
        </div>
      )}
      <div ref={listRef} className={styles.tabList} role="tablist" aria-label={t("capability.spreadsheet.sheets")}>
        {names.map((name, index) => (
          <button
            key={index}
            ref={(el) => {
              tabRefs.current[index] = el;
            }}
            type="button"
            role="tab"
            id={tabId(index)}
            aria-selected={index === selected}
            aria-controls={panelId}
            tabIndex={index === selected ? 0 : -1}
            className={cx(styles.tab, index === selected && styles.tabActive)}
            onClick={() => onSelect(index)}
            onKeyDown={(event) => onKeyDown(event, index)}
          >
            {name}
          </button>
        ))}
      </div>
    </div>
  );
}

export function SpreadsheetView({ preview, locale }: { preview: SpreadsheetPreview; locale: string }) {
  const { t } = useTranslation();
  const [selected, setSelected] = useState(0);
  const [sizesBySheet, setSizesBySheet] = useState<Partial<Record<number, SheetSizes>>>({});
  const [rowLimits, setRowLimits] = useState<Partial<Record<number, number>>>({});
  const baseId = useId();
  const index = preview.sheets[selected] ? selected : 0;
  const sheet = preview.sheets[index];
  const tabId = (i: number) => `${baseId}-tab-${i}`;
  const panelId = `${baseId}-panel`;

  return (
    <div className={styles.view}>
      {sheet && (
        <SheetGrid
          key={index}
          sheet={sheet}
          locale={locale}
          panelId={panelId}
          tabId={tabId(index)}
          sizes={sizesBySheet[index]}
          rowLimit={rowLimits[index] ?? ROW_BATCH_SIZE}
          onRowLimitChange={(limit) => setRowLimits((previous) => ({ ...previous, [index]: limit }))}
          onSizesChange={(axis, sizes) =>
            setSizesBySheet((previous) => {
              const sheetSizes = previous[index];
              const axisSizes = sheetSizes?.[axis];
              if (Object.entries(sizes).every(([target, size]) => axisSizes?.[Number(target)] === size))
                return previous;
              return {
                ...previous,
                [index]: { ...sheetSizes, [axis]: { ...axisSizes, ...sizes } },
              };
            })
          }
        />
      )}
      {preview.computed_at && (
        <p className={styles.note}>
          {t("capability.spreadsheet.computedOn", {
            date: new Intl.DateTimeFormat(locale).format(new Date(`${preview.computed_at}T00:00:00`)),
          })}
        </p>
      )}
      <SheetTabs
        names={preview.sheets.map((s) => s.name)}
        selected={index}
        onSelect={setSelected}
        tabId={tabId}
        panelId={panelId}
      />
    </div>
  );
}

export function SpreadsheetPane({ onClose, headerActions }: CapabilitySidePanelProps) {
  const { t, i18n } = useTranslation();
  const current = useSessionSpreadsheet();
  const load = useSpreadsheetPreview(current?.preview_url);
  const locale = i18n.language || "en";

  return (
    <div className={styles.pane}>
      <div className={styles.header}>
        <span className={styles.icon} aria-hidden>
          <Icon category="outlined" type="table_chart" />
        </span>
        <span className={styles.title} title={current?.file_name}>
          {current?.file_name ?? t("capability.spreadsheet.untitled")}
        </span>
        {current && <SpreadsheetDownloadButton href={current.xlsx_download_url} fileName={current.file_name} />}
        {headerActions}
        <IconButton
          variant="icon"
          size="medium"
          icon={{ category: "outlined", type: "close" }}
          aria-label={t("capability.spreadsheet.close")}
          // Blur first: closing hides the drawer, which the browser blocks while
          // a descendant still holds focus.
          onClick={(e) => {
            e.currentTarget.blur();
            onClose();
          }}
        />
      </div>
      <div className={styles.body}>
        {!current && <p className={styles.state}>{t("capability.spreadsheet.empty")}</p>}
        {current && load.status === "loading" && (
          <div className={styles.state}>
            <Spinner />
          </div>
        )}
        {current && load.status === "error" && (
          <p className={styles.state} role="alert">
            {t("capability.spreadsheet.unavailable")}
          </p>
        )}
        {current && load.status === "ready" && (
          <SpreadsheetView key={current.preview_url} preview={load.preview} locale={locale} />
        )}
      </div>
    </div>
  );
}
