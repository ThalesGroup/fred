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

import type { CSSProperties } from "react";
import type { SpreadsheetCellStyle, SpreadsheetMerge } from "./types";

export type MergedColumns = Map<number, SpreadsheetMerge>;

/** Index all visible coordinates in a merge for row rendering and keyboard navigation. */
export function indexMerges(
  merges: SpreadsheetMerge[],
  shownRows: number,
  columns: number,
  totalsRow?: number,
): Map<number, MergedColumns> {
  let remaining = (shownRows + Number(totalsRow !== undefined)) * columns;
  const rows = new Map<number, MergedColumns>();
  for (const merge of merges) {
    const [top, left, last, right] = merge;
    const bottom = top === totalsRow && last === totalsRow ? last : Math.min(last, shownRows);
    const area = (bottom - top + 1) * (right - left + 1);
    if (
      !merge.every(Number.isSafeInteger) ||
      top < 1 ||
      top > bottom ||
      left < 0 ||
      left > right ||
      right >= columns ||
      area > remaining
    ) {
      continue;
    }
    remaining -= area;
    const visible: SpreadsheetMerge = bottom === last ? merge : [top, left, bottom, right];
    for (let row = top; row <= bottom; row++) {
      const byColumn = rows.get(row) ?? new Map<number, SpreadsheetMerge>();
      for (let column = left; column <= right; column++) {
        byColumn.set(column, visible);
      }
      rows.set(row, byColumn);
    }
  }
  return rows;
}

const COLOR = /^#[0-9a-f]{6}$/i;
const FONT_NAME = /^[a-z0-9][a-z0-9 .-]{0,49}$/i;
const borderWidths = { thin: 1, medium: 2, thick: 3, dashed: 1, dotted: 1 };

function hex(color: string | undefined): string | undefined {
  return color && COLOR.test(color) ? color : undefined;
}

/** Map workbook appearance to the cell, leaving theme colors for the UI chrome. */
export function cellCss(style: SpreadsheetCellStyle | undefined): CSSProperties | undefined {
  if (!style) return undefined;
  const border = style.border;
  const borderWidth = border ? borderWidths[border] : undefined;
  return {
    backgroundColor: hex(style.fill),
    color: hex(style.font_color),
    fontFamily: style.font_name && FONT_NAME.test(style.font_name) ? style.font_name : undefined,
    fontSize: style.font_size ? `${style.font_size}pt` : undefined,
    fontWeight: style.bold === undefined ? undefined : style.bold ? "bold" : "normal",
    fontStyle: style.italic === undefined ? undefined : style.italic ? "italic" : "normal",
    textDecoration: style.underline === undefined ? undefined : style.underline ? "underline" : "none",
    textAlign: style.align,
    verticalAlign: style.vertical_align === "center" ? "middle" : style.vertical_align,
    whiteSpace: style.wrap === undefined ? undefined : style.wrap ? "pre-wrap" : "nowrap",
    overflowWrap: style.wrap ? "anywhere" : undefined,
    borderWidth,
    borderStyle: border ? (border === "dashed" || border === "dotted" ? border : "solid") : undefined,
    borderColor: border ? hex(style.border_color) : undefined,
    ...(borderWidth === undefined ? {} : { "--sheet-cell-block-borders": `${2 * borderWidth}px` }),
  };
}
