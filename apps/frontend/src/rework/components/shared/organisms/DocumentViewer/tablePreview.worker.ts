// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import Papa from "papaparse";
import readWorkbook, { type SheetData } from "read-excel-file/browser";
import type { SpreadsheetPreview, SpreadsheetSheet } from "@rework/features/capabilities/spreadsheet/types";

// Bound the grid independently of the size of the compressed workbook.
const MAX_COLUMNS = 100;
const MAX_ROWS = 1000;

function sheet(name: string, data: SheetData): SpreadsheetSheet {
  const width = Math.max(1, ...data.slice(0, MAX_ROWS).map((row) => row.length));
  if (width > MAX_COLUMNS) throw new RangeError();
  return {
    name,
    has_header: false,
    columns: Array.from({ length: width }, () => ({ header: "", type: "text" })),
    rows: data.slice(0, MAX_ROWS).map((row) =>
      row.map((cell) => {
        if (cell instanceof Date) return cell.toISOString().replace(/T00:00:00\.000Z$/, "");
        return cell == null ? null : String(cell);
      }),
    ),
    row_count: data.length,
    totals: null,
  };
}

async function readTable(file: File): Promise<SpreadsheetPreview> {
  if (/\.xlsx$/i.test(file.name)) {
    const sheets = await readWorkbook(await file.arrayBuffer(), { worker: false, trim: false });
    if (!sheets.length || sheets.length > 32) throw new RangeError();
    return { version: 1, sheets: sheets.map((s) => sheet(s.sheet, s.data)) };
  }
  // A final empty record can prevent delimiter detection for short two-column CSVs.
  const text = (await file.text()).replace(/(?:\r\n?|\n)$/, "");
  const csv = Papa.parse<string[]>(text, { delimiter: /\.tsv$/i.test(file.name) ? "\t" : "" });
  if (csv.errors.some((issue) => issue.type !== "Delimiter")) throw new Error();
  return { version: 1, sheets: [sheet(file.name, csv.data)] };
}

self.onmessage = async ({ data }: MessageEvent<File>) => {
  try {
    self.postMessage(await readTable(data));
  } catch (error) {
    self.postMessage(error instanceof RangeError ? "tooLarge" : "unavailable");
  }
};
