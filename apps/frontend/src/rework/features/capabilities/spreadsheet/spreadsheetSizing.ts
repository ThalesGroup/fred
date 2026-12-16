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

import type { MergedColumns } from "./spreadsheetLayout";
import type { SpreadsheetMerge } from "./types";
import styles from "./SpreadsheetPane.module.css";

export type ResizeAxis = "column" | "row";
export type Sizes = Partial<Record<number, number>>;
export type SheetSizes = Partial<Record<ResizeAxis, Sizes>>;

interface Span {
  start: number;
  count: number;
}

export function clampSize(axis: ResizeAxis, size: number, current?: number): number {
  if (axis === "column") return Math.max(1, Math.round(size * 10) / 10);
  return Math.max(Math.min(16, current ?? 16), Math.round(size));
}

export function resizeTarget(target: EventTarget | null) {
  if (!(target instanceof Element)) return null;
  const handle = target.closest<HTMLButtonElement>("[data-resize-axis]");
  if (!handle) return null;
  const axis: ResizeAxis = handle.dataset.resizeAxis === "row" ? "row" : "column";
  return { handle, axis, index: Number(handle.dataset.resizeIndex) };
}

const pixels = (value: string) => Number.parseFloat(value) || 0;

export function readMergeRowSizes(table: HTMLTableElement, row: number, merges: Map<number, MergedColumns>) {
  const rows = new Set([row]);
  const visited = new Set<SpreadsheetMerge>();
  for (const index of rows) {
    for (const merge of merges.get(index)?.values() ?? []) {
      const [top, , bottom] = merge;
      if (top === bottom || visited.has(merge)) continue;
      visited.add(merge);
      for (let current = top; current <= bottom; current++) rows.add(current);
    }
  }
  if (rows.size === 1) return;
  // Keep the other rows in a vertical span at their current heights during a resize.
  const heights: Sizes = {};
  for (const element of table.rows) {
    const index = Number(element.dataset.sheetRow);
    if (index !== row && rows.has(index)) heights[index] = element.getBoundingClientRect().height;
  }
  return heights;
}

export function resizedMergeHeights(
  merges: Map<number, MergedColumns>,
  heights: Sizes | undefined,
  workbookHeightsPt: Sizes | undefined,
) {
  const result = new Map<number, Map<number, number>>();
  if (!heights && !workbookHeightsPt) return result;
  const heightAt = (row: number) => {
    const points = workbookHeightsPt?.[row];
    return heights?.[row] ?? (points === undefined ? undefined : (points * 4) / 3);
  };
  for (const [top, rowMerges] of merges) {
    if (heightAt(top) === undefined) continue;
    for (const [column, [start, left, bottom]] of rowMerges) {
      if (start !== top || left !== column || bottom === top) continue;
      let total = 0;
      for (let row = top; row <= bottom; row++) {
        const height = heightAt(row);
        if (height === undefined) {
          total = 0;
          break;
        }
        total += height;
      }
      if (!total) continue;
      const rowHeights = result.get(top) ?? new Map<number, number>();
      rowHeights.set(column, total);
      result.set(top, rowHeights);
    }
  }
  return result;
}

function growSpan(axis: ResizeAxis, sizes: Sizes, { start, count }: Span, required: number) {
  const end = start + count;
  let total = 0;
  const minimum = clampSize(axis, 0);
  for (let index = start; index < end; index++) {
    sizes[index] ??= minimum;
    total += sizes[index];
  }
  if (total >= required) return;
  const precision = axis === "column" ? 10 : 1;
  const extra = (required - total) / count;
  for (let index = start; index < end; index++) {
    const size = (sizes[index] ?? minimum) + extra;
    sizes[index] = clampSize(axis, Math.ceil(size * precision) / precision);
  }
}

export function fitColumns(table: HTMLTableElement, pixelsPerCharacter: number, column?: number): Sizes {
  const widths: Sizes = {};
  if (!pixelsPerCharacter || !table.parentElement) return widths;
  const document = table.ownerDocument;
  const measurement = document.createElement("div");
  measurement.setAttribute("aria-hidden", "true");
  const columns = new Map<string, Span & { body: HTMLTableSectionElement }>();
  const selector = column === undefined ? "[data-cell]" : `[data-cell$=":${column}"]`;
  // Measure the intrinsic column tables together in a single layout.
  for (const cell of table.querySelectorAll<HTMLTableCellElement>(selector)) {
    const count = cell.colSpan;
    if ((column !== undefined && count > 1) || !cell.textContent) continue;
    const start = column ?? Number(cell.dataset.cell.split(":")[1]);
    const key = `${start}:${count}`;
    let span = columns.get(key);
    if (!span) {
      const measure = document.createElement("table");
      measure.className = `${table.className} ${styles.columnMeasure}`;
      span = { start, count, body: measure.createTBody() };
      columns.set(key, span);
      measurement.append(measure);
    }
    const row = span.body.insertRow();
    row.className = cell.parentElement?.className ?? "";
    const copy = cell.cloneNode(false) as HTMLTableCellElement;
    copy.removeAttribute("rowspan");
    copy.removeAttribute("colspan");
    copy.removeAttribute("data-cell");
    copy.removeAttribute("tabindex");
    copy.textContent = cell.textContent;
    row.append(copy);
  }
  if (!columns.size) return widths;
  table.parentElement.append(measurement);
  const merged: (Span & { required: number })[] = [];
  for (const span of columns.values()) {
    const width = span.body.parentElement.getBoundingClientRect().width;
    if (!width) continue;
    const required = (width + 1) / pixelsPerCharacter;
    if (span.count === 1) widths[span.start] = clampSize("column", required);
    else merged.push({ start: span.start, count: span.count, required });
  }
  measurement.remove();
  for (const span of merged) growSpan("column", widths, span, span.required);
  return widths;
}

function fitCellHeight(cell: HTMLTableCellElement, range: Range): number {
  const content = cell.firstChild;
  if (!content?.textContent?.trim()) return 0;
  const style = getComputedStyle(cell);
  const lineHeight = pixels(style.lineHeight);
  range.selectNodeContents(content);
  const rects = range.getClientRects();
  const lines = new Set<number>();
  let top = Infinity;
  let bottom = -Infinity;
  for (const rect of rects) {
    lines.add(rect.top);
    top = Math.min(top, rect.top);
    bottom = Math.max(bottom, rect.bottom);
  }
  const textHeight = rects.length
    ? Math.max(bottom - top, lines.size * lineHeight)
    : range.getBoundingClientRect().height;
  const padding = pixels(style.paddingTop) + pixels(style.paddingBottom);
  const borders = pixels(style.borderTopWidth) + pixels(style.borderBottomWidth);
  return Math.ceil(textHeight + padding + borders);
}

export function fitRow(table: HTMLTableElement, row: number): number | undefined {
  const range = table.ownerDocument.createRange();
  let tallest = 0;
  for (const cell of table.querySelectorAll<HTMLTableCellElement>(`[data-cell^="${row}:"]`)) {
    if (cell.rowSpan === 1) tallest = Math.max(tallest, fitCellHeight(cell, range));
  }
  return tallest ? clampSize("row", tallest) : undefined;
}

export function fitRows(table: HTMLTableElement): Sizes {
  const heights: Sizes = {};
  const range = table.ownerDocument.createRange();
  const merged: (Span & { required: number })[] = [];
  for (const row of table.querySelectorAll<HTMLTableRowElement>("[data-sheet-row]")) {
    const start = Number(row.dataset.sheetRow);
    let tallest = 0;
    for (const cell of row.querySelectorAll<HTMLTableCellElement>("[data-cell]")) {
      const required = fitCellHeight(cell, range);
      const count = cell.rowSpan;
      if (count === 1) tallest = Math.max(tallest, required);
      else if (required) merged.push({ start, count, required });
    }
    if (tallest) heights[start] = clampSize("row", tallest);
  }
  for (const span of merged) growSpan("row", heights, span, span.required);
  return heights;
}
