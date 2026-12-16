// @vitest-environment happy-dom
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

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SpreadsheetPreview, SpreadsheetPreviewPartData } from "./types";
import type { SpreadsheetPreviewLoad } from "./useSpreadsheetPreview";

const state = vi.hoisted(() => ({
  current: null as SpreadsheetPreviewPartData | null,
  load: { status: "loading" } as SpreadsheetPreviewLoad,
  language: "en",
}));

vi.mock("./useSpreadsheetPreview", () => ({
  useSessionSpreadsheet: () => state.current,
  useSpreadsheetPreview: () => state.load,
}));
vi.mock("./SpreadsheetDownloadButton", () => ({
  default: () => <button type="button">download</button>,
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { formatted?: string; date?: string }) =>
      options?.formatted || options?.date ? `${key}:${options.formatted ?? options.date}` : key,
    i18n: { language: state.language },
  }),
}));

const { SpreadsheetPane } = await import("./SpreadsheetPane");

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

const part: SpreadsheetPreviewPartData = {
  type: "spreadsheet_preview",
  preview_id: "q3",
  document_id: "q3",
  content_id: "content-q3",
  file_name: "Q3 budget.xlsx",
  xlsx_download_url: "/control-plane/v1/spaces/t/sessions/s-1/files/q3/content",
  preview_url: "/control-plane/v1/spaces/t/sessions/s-1/files/q3/preview",
};

const preview: SpreadsheetPreview = {
  version: 1,
  sheets: [
    {
      name: "Budget",
      columns: [
        { header: "Line", type: "text" },
        { header: "Amount", type: "currency", currency: "EUR", decimals: 2, total: "sum" },
        { header: "Rate", type: "percent", decimals: 1 },
        { header: "Due", type: "date" },
      ],
      rows: [
        ["Rent", 1200, 0.125, "2026-01-31"],
        ["Travel", 350.5, null, null],
      ],
      row_count: 2,
      totals: ["Total", 1550.5, null, null],
    },
    {
      name: "Detail",
      columns: [{ header: "Qty", type: "integer", decimals: 0 }],
      rows: [[3]],
      row_count: 1520,
      totals: null,
    },
  ],
};

// Intl separates groups and currency symbols with (narrow) no-break spaces.
const text = (el: Element | null | undefined) => (el?.textContent ?? "").replace(/[\u00a0\u202f]/g, " ");

async function render() {
  await act(async () => root.render(<SpreadsheetPane capabilityId="spreadsheet" onClose={() => undefined} />));
}

beforeEach(() => {
  state.current = part;
  state.load = { status: "ready", preview };
  state.language = "en";
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

const cells = (selector: string) => [...container.querySelectorAll(selector)].map(text);
// The formula bar: name box, "fx", then the formula or value of the selected cell.
const barText = () => text(container.querySelector("output ~ span:last-child"));

// happy-dom has no layout: fake the tab strip being narrower than its tabs.
function fakeOverflow(clientWidth: number, scrollWidth: number) {
  const owner = (name: string) => {
    let proto: object | null = HTMLElement.prototype;
    while (proto && !Object.getOwnPropertyDescriptor(proto, name)) proto = Object.getPrototypeOf(proto);
    return (proto ?? HTMLElement.prototype) as HTMLElement;
  };
  vi.spyOn(owner("clientWidth"), "clientWidth", "get").mockReturnValue(clientWidth);
  vi.spyOn(owner("scrollWidth"), "scrollWidth", "get").mockReturnValue(scrollWidth);
}

describe("SpreadsheetPane", () => {
  it("shows the file name, the download button and the sheet tabs below the grid", async () => {
    await render();
    expect(container.textContent).toContain("Q3 budget.xlsx");
    expect(container.textContent).toContain("download");
    expect(cells('[role="tab"]')).toEqual(["Budget", "Detail"]);
    const tablist = container.querySelector('[role="tablist"]')!;
    const table = container.querySelector("table")!;
    expect(table.compareDocumentPosition(tablist) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(container.querySelector('[role="tabpanel"]')?.getAttribute("aria-labelledby")).toBe(
      container.querySelector('[role="tab"][aria-selected="true"]')?.id,
    );
  });

  it("keeps native drawer header actions available", async () => {
    const expand = vi.fn();
    await act(async () =>
      root.render(
        <SpreadsheetPane
          capabilityId="spreadsheet"
          onClose={() => undefined}
          headerActions={<button onClick={expand}>Expand preview</button>}
        />,
      ),
    );
    const button = [...container.querySelectorAll("button")].find((item) => item.textContent === "Expand preview")!;
    await act(async () => button.click());
    expect(expand).toHaveBeenCalledOnce();
  });

  it("frames the grid with column letters and row numbers, the workbook header as row 1", async () => {
    await render();
    expect(cells("thead tr:first-child td")).toEqual(["", "A", "B", "C", "D"]);
    expect(cells('thead th[scope="col"]')).toEqual(["Line", "Amount", "Rate", "Due"]);
    expect(cells('th[scope="row"]')).toEqual(["1", "2", "3", "4"]);
  });

  it("resizes one column and one row independently and keeps both when switching sheets", async () => {
    const originalPreview = JSON.stringify(preview);
    await render();
    const table = container.querySelector("table")!;
    const widths = () =>
      [...container.querySelectorAll<HTMLTableColElement>("col")].slice(1).map((col) => col.style.width);
    const original = widths();
    const originalTableWidth = parseFloat(table.style.width);
    vi.spyOn(table, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, originalTableWidth * 8, 160));
    const handle = table.querySelector<HTMLButtonElement>('[data-resize-axis="column"][data-resize-index="1"]')!;
    handle.setPointerCapture = vi.fn();
    const pointer = (target: HTMLButtonElement, type: string, clientX = 0, clientY = 0) =>
      act(async () => {
        target.dispatchEvent(
          new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, clientX, clientY }),
        );
      });

    await pointer(handle, "pointerdown", 120);
    await pointer(handle, "pointermove", 200);
    const resized = [...original];
    resized[1] = `${parseFloat(original[1]) + 10}ch`;
    expect(container.querySelector("[data-axis=column]")).not.toBeNull();
    expect(widths()).toEqual(original);
    expect(container.querySelector<HTMLElement>("[data-axis=column]")?.style.transform).toBe("translateX(80px)");

    await pointer(handle, "pointercancel", 200);
    expect(widths()).toEqual(original);
    expect(container.querySelector("[data-axis=column]")).toBeNull();
    await pointer(handle, "pointerdown", 120);
    await pointer(handle, "pointermove", 200);
    await pointer(handle, "pointerup", 200);
    expect(widths()).toEqual(resized);
    expect(table.style.width).toBe(`${originalTableWidth + 10}ch`);

    const rowHandle = container.querySelector<HTMLButtonElement>('[data-resize-axis="row"][data-resize-index="2"]')!;
    const row = rowHandle.closest("tr")!;
    vi.spyOn(row, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 400, 24));
    rowHandle.setPointerCapture = vi.fn();
    await pointer(rowHandle, "pointerdown", 10, 70);
    await pointer(rowHandle, "pointermove", 10, 102);
    expect(container.querySelector("[data-axis=row]")).not.toBeNull();
    expect(row.style.height).toBe("");
    await pointer(rowHandle, "pointerup", 10, 102);
    expect(row.style.height).toBe("56px");
    expect(row.nextElementSibling?.getAttribute("style")).toBeNull();

    const [budget, detail] = container.querySelectorAll<HTMLButtonElement>('[role="tab"]');
    await act(async () => detail.click());
    expect(widths()).toHaveLength(1);
    expect(container.querySelector("tbody tr")?.getAttribute("style")).toBeNull();
    await act(async () => budget.click());
    expect(widths()).toEqual(resized);
    expect(container.querySelector<HTMLTableRowElement>("tbody tr")?.style.height).toBe("56px");
    expect(JSON.stringify(preview)).toBe(originalPreview);
  });

  it("resizes the selected column from its keyboard handle without changing the selection", async () => {
    await render();
    await act(async () => container.querySelector<HTMLElement>('[data-cell="2:1"]')!.click());
    const cell = container.querySelector<HTMLTableColElement>("col:nth-child(3)")!;
    const initial = cell.style.width;
    const handle = container.querySelector<HTMLButtonElement>('[data-resize-axis="column"][data-resize-index="1"]')!;
    expect(handle.tabIndex).toBe(0);
    handle.focus();

    await act(async () => handle.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })));
    expect(cell.style.width).toBe(`${parseFloat(initial) + 2}ch`);
    expect(cells("output")).toEqual(["B2"]);
    expect(document.activeElement).toBe(handle);
  });

  it("reaches the dividers of rows and columns covered by merges using the keyboard", async () => {
    state.load = {
      status: "ready",
      preview: {
        version: 1,
        sheets: [
          {
            name: "Merged",
            columns: Array.from({ length: 2 }, () => ({ header: "", type: "text" as const })),
            has_header: false,
            rows: [["Merged across two rows"], [], ["Another merge"]],
            row_count: 3,
            totals: null,
            layout: {
              merges: [
                [1, 0, 2, 1],
                [3, 0, 3, 1],
              ],
              styles: {},
              column_widths: [14, 14],
              row_heights: {},
            },
          },
        ],
      },
    };
    await render();
    const handle = (axis: "row" | "column", index: number) =>
      container.querySelector<HTMLButtonElement>(`[data-resize-axis="${axis}"][data-resize-index="${index}"]`)!;
    const jump = async (target: HTMLButtonElement, key: string) => {
      target.focus();
      await act(async () => target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, shiftKey: true })));
    };

    expect(handle("row", 2).tabIndex).toBe(-1);
    await jump(handle("row", 1), "ArrowDown");
    expect(document.activeElement).toBe(handle("row", 2));
    await jump(handle("column", 0), "ArrowRight");
    expect(document.activeElement).toBe(handle("column", 1));
    expect(cells("output")).toEqual(["A1"]);
  });

  it("fits a column to its widest line while leaving a multi-column merge out of the fit", async () => {
    state.load = {
      status: "ready",
      preview: {
        version: 1,
        sheets: [
          {
            name: "Notes",
            columns: Array.from({ length: 2 }, () => ({ header: "", type: "text" as const })),
            has_header: false,
            rows: [["A long merged heading"], ["Short\nWidest line", "Other column"]],
            row_count: 2,
            totals: null,
            layout: {
              merges: [[1, 0, 1, 1]],
              styles: { "2:0": { wrap: true } },
              column_widths: [8, 20],
              row_heights: {},
            },
          },
        ],
      },
    };
    await render();
    const table = container.querySelector("table")!;
    vi.spyOn(table, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, 0, parseFloat(table.style.width) * 8, 80),
    );
    let measured: string[] = [];
    const measure = vi.spyOn(HTMLTableElement.prototype, "getBoundingClientRect").mockImplementation(function (
      this: HTMLTableElement,
    ) {
      measured = [...this.querySelectorAll("td, th")].map(text);
      expect(this.querySelector("td")?.style.whiteSpace).toBe("pre-wrap");
      return new DOMRect(0, 0, 90, 20);
    });
    try {
      const handle = table.querySelector('[data-resize-axis="column"][data-resize-index="0"]')!;
      await act(async () => handle.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
      expect(measured).toEqual(["Short\nWidest line"]);
      expect(table.querySelectorAll("col")[1].style.width).toBe("11.4ch");
      expect(table.querySelectorAll("col")[2].style.width).toBe("20ch");
      expect(container.querySelectorAll("table")).toHaveLength(1);
    } finally {
      measure.mockRestore();
    }
  });

  it("fits a row to the tallest cell through its keyboard handle", async () => {
    await render();
    const range = document.createRange();
    let textMeasured: string | null = null;
    vi.spyOn(range, "selectNodeContents").mockImplementation((node) => {
      textMeasured = node.textContent;
    });
    vi.spyOn(range, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, 0, 100, textMeasured === "Rent" ? 1760 : 16),
    );
    const createRange = vi.spyOn(document, "createRange").mockReturnValue(range);
    try {
      const handle = container.querySelector('[data-resize-axis="row"][data-resize-index="2"]')!;
      await act(async () => handle.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 })));
      expect(handle.closest("tr")?.style.height).toBe("1760px");
      expect(cells("output")).toEqual(["A1"]);
    } finally {
      createRange.mockRestore();
    }
  });

  it("fits the current sheet from the corner, measuring row heights at the new column widths", async () => {
    await render();
    const table = container.querySelector("table")!;
    const widths = () => [...table.querySelectorAll("col")].slice(1).map((col) => col.style.width);
    const initial = widths();
    vi.spyOn(table, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, 0, parseFloat(table.style.width) * 8, 160),
    );
    const cellWidths = new Map([
      ["Line", 79],
      ["Amount", 87],
      ["Rate", 95],
      ["Due", 103],
    ]);
    const measure = vi.spyOn(HTMLTableElement.prototype, "getBoundingClientRect").mockImplementation(function (
      this: HTMLTableElement,
    ) {
      return new DOMRect(0, 0, cellWidths.get(text(this.querySelector("th"))), 20);
    });
    const fitted = ["10ch", "11ch", "12ch", "13ch"];
    const range = document.createRange();
    vi.spyOn(range, "getBoundingClientRect").mockImplementation(() => {
      expect(widths()).toEqual(fitted);
      return new DOMRect(0, 0, 100, 32);
    });
    const createRange = vi.spyOn(document, "createRange").mockReturnValue(range);
    try {
      const corner = table.querySelector('[aria-label="capability.spreadsheet.fitSheet"]')!;
      await act(async () => corner.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 })));
      expect(widths()).toEqual(initial);
      await act(async () => corner.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, detail: 2 })));
      expect(widths()).toEqual(fitted);
      expect(
        [...table.querySelectorAll<HTMLTableRowElement>("[data-sheet-row]")].map((row) => row.style.height),
      ).toEqual(["32px", "32px", "32px", "32px"]);
      expect(cells("output")).toEqual(["A1"]);
      const [, detail] = container.querySelectorAll<HTMLButtonElement>('[role="tab"]');
      await act(async () => detail.click());
      expect(container.querySelector("tbody tr")?.getAttribute("style")).toBeNull();
    } finally {
      measure.mockRestore();
      createRange.mockRestore();
    }
  });

  it("uses authored heights and fits dimensions occupied only by merged cells", async () => {
    state.load = {
      status: "ready",
      preview: {
        version: 1,
        sheets: [
          {
            name: "Merged",
            columns: Array.from({ length: 2 }, () => ({ header: "", type: "text" as const })),
            has_header: false,
            rows: [["Wide heading"], ["Tall\nmerge"], []],
            row_count: 3,
            totals: null,
            layout: {
              merges: [
                [1, 0, 1, 1],
                [2, 0, 3, 1],
              ],
              styles: { "2:0": { wrap: true } },
              column_widths: [100, 100],
              row_heights: { 1: 9, 2: 100, 3: 100 },
            },
          },
        ],
      },
    };
    await render();
    const table = container.querySelector("table")!;
    const heading = table.querySelector<HTMLElement>('[data-cell="1:0"]')!;
    const merged = table.querySelector<HTMLElement>('[data-cell="2:0"] > span')!;
    expect(heading.closest("tr")?.style.getPropertyValue("--sheet-row-height")).toBe("9pt");
    expect(heading.firstElementChild?.textContent).toBe("Wide heading");
    expect(parseFloat(merged.style.getPropertyValue("--sheet-row-height"))).toBeCloseTo(266.67);
    vi.spyOn(table, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, parseFloat(table.style.width) * 8, 160));
    for (const row of table.querySelectorAll<HTMLTableRowElement>("[data-sheet-row]")) {
      vi.spyOn(row, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 200, 133));
    }
    const measure = vi.spyOn(HTMLTableElement.prototype, "getBoundingClientRect").mockImplementation(function (
      this: HTMLTableElement,
    ) {
      return new DOMRect(0, 0, text(this.querySelector("td")) === "Wide heading" ? 223 : 20, 20);
    });
    const range = document.createRange();
    let tallCell = false;
    vi.spyOn(range, "selectNodeContents").mockImplementation((node) => {
      tallCell = node.textContent === "Tall\nmerge";
    });
    vi.spyOn(range, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, 0, 100, tallCell ? 120 : 20));
    const createRange = vi.spyOn(document, "createRange").mockReturnValue(range);
    try {
      const corner = table.querySelector('[aria-label="capability.spreadsheet.fitSheet"]')!;
      await act(async () => corner.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
      expect([...table.querySelectorAll("col")].slice(1).map((col) => col.style.width)).toEqual(["14ch", "14ch"]);
      expect(table.querySelector<HTMLTableRowElement>('[data-sheet-row="2"]')?.style.height).toBe("60px");
      expect(table.querySelector<HTMLTableRowElement>('[data-sheet-row="3"]')?.style.height).toBe("60px");
    } finally {
      measure.mockRestore();
      createRange.mockRestore();
    }
  });

  it("reveals more rows in place and preserves a merge across the initial 500 rows", async () => {
    state.load = {
      status: "ready",
      preview: {
        version: 1,
        sheets: [
          {
            name: "Long sheet",
            columns: [{ header: "", type: "text" }],
            has_header: false,
            rows: Array.from({ length: 503 }, (_, index) => [
              index === 500 || index === 501 ? null : `Line ${index + 1}`,
            ]),
            row_count: 503,
            totals: null,
            layout: {
              merges: [[500, 0, 502, 0]],
              styles: {},
              column_widths: [14],
              row_heights: {},
            },
          },
          preview.sheets[1],
        ],
      },
    };
    await render();
    const table = () => container.querySelector("table")!;
    const rowCount = () => table().querySelectorAll("tbody tr").length;
    const mergedCell = () => table().querySelector<HTMLTableCellElement>('[data-cell="500:0"]')!;
    const showRows = () =>
      [...container.querySelectorAll("button")].find((button) => text(button) === "capability.spreadsheet.showRows");
    expect(rowCount()).toBe(500);
    expect(mergedCell().rowSpan).toBe(1);
    showRows()!.focus();
    await act(async () => showRows()!.click());
    expect(rowCount()).toBe(503);
    expect(mergedCell().rowSpan).toBe(3);
    expect(table().querySelector('[data-cell="503:0"]')?.textContent).toBe("Line 503");
    expect(showRows()).toBeUndefined();
    expect(document.activeElement).toBe(table().querySelector('[data-cell="1:0"]'));

    const [long, detail] = container.querySelectorAll<HTMLButtonElement>('[role="tab"]');
    await act(async () => detail.click());
    expect(rowCount()).toBe(1);
    await act(async () => long.click());
    expect(rowCount()).toBe(503);
  });

  it("reveals the full 2000-row preview in the same grid while retaining sizes and file totals", async () => {
    const sheet = {
      ...preview.sheets[0],
      rows: Array.from({ length: 2000 }, (_, index) => [`Line ${index + 1}`, index, null, null]),
      row_count: 2500,
    };
    state.load = { status: "ready", preview: { version: 1, sheets: [sheet] } };
    const source = JSON.stringify(sheet);
    await render();
    const table = container.querySelector("table")!;
    const column = table.querySelector<HTMLTableColElement>("col:nth-child(2)")!;
    const handle = table.querySelector<HTMLButtonElement>('[data-resize-axis="column"][data-resize-index="0"]')!;
    await act(async () => handle.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })));
    const width = column.style.width;
    const rowHandle = table.querySelector<HTMLButtonElement>('[data-resize-axis="row"][data-resize-index="2"]')!;
    vi.spyOn(rowHandle.closest("tr")!, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 400, 24));
    await act(async () => rowHandle.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })));
    const showRows = () =>
      [...container.querySelectorAll("button")].find((button) => text(button) === "capability.spreadsheet.showRows");
    for (const count of [500, 1000, 1500, 2000]) {
      expect(container.querySelector("table")).toBe(table);
      expect(table.querySelectorAll("tbody tr")).toHaveLength(count);
      expect(column.style.width).toBe(width);
      expect(rowHandle.closest("tr")!.style.height).toBe("32px");
      expect(table.querySelector('tfoot [data-cell="2502:1"]')?.textContent).toBe("€1,550.50");
      if (count < 2000) await act(async () => showRows()!.click());
    }
    expect(showRows()).toBeUndefined();
    expect(container.textContent).toContain("capability.spreadsheet.moreRows:500");
    expect(JSON.stringify(sheet)).toBe(source);
  });

  it("formats currency, percent and dates in the user's locale and aligns numbers right", async () => {
    await render();
    const first = [...container.querySelectorAll("tbody tr:first-child td")];
    expect(first.map(text)).toEqual(["Rent", "€1,200.00", "12.5%", "01/31/2026"]);
    expect(first[0].className).toBe("");
    expect(first[1].className).not.toBe("");

    await act(async () => root.unmount());
    root = createRoot(container);
    state.language = "fr";
    await render();
    expect(cells("tbody tr:first-child td")).toEqual(["Rent", "1 200,00 €", "12,5 %", "31/01/2026"]);
  });

  it("renders the totals row last, with its row number in the file", async () => {
    await render();
    expect(cells("tfoot td")).toEqual(["Total", "€1,550.50", "", ""]);
    expect(cells("tfoot th")).toEqual(["4"]);
  });

  it("keeps a totals-row merge even when part of the sheet is outside the preview", async () => {
    const sheet = preview.sheets[0];
    state.load = {
      status: "ready",
      preview: {
        version: 1,
        sheets: [
          {
            ...sheet,
            row_count: 2_100,
            totals: ["Total", null, null, null],
            layout: {
              merges: [[2_102, 0, 2_102, 1]],
              styles: {},
              column_widths: [12, 12, 12, 12],
              row_heights: {},
            },
          },
        ],
      },
    };
    await render();
    expect(container.querySelector<HTMLTableCellElement>("tfoot td")?.colSpan).toBe(2);
    expect(cells("tfoot td")).toEqual(["Total", "", ""]);
    expect(cells("tfoot th")).toEqual(["2102"]);
  });

  it("shows the address of the clicked cell and its unformatted value in the formula bar", async () => {
    await render();
    expect(cells("output")).toEqual(["A1"]);
    const amount = container.querySelectorAll<HTMLElement>("tbody tr:nth-child(2) td")[1];
    await act(async () => amount.click());
    expect(cells("output")).toEqual(["B3"]);
    expect(barText()).toBe("350.5");
  });

  it("moves the selection with the arrow keys, keeping a single focusable cell", async () => {
    await render();
    const table = container.querySelector("table")!;
    const press = async (key: string) =>
      act(async () => {
        (document.activeElement ?? table).dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
      });
    expect(container.querySelectorAll('[tabindex="0"][data-cell]')).toHaveLength(1);
    container.querySelector<HTMLElement>('[data-cell="1:0"]')!.focus();

    await press("ArrowDown");
    await press("ArrowRight");
    expect(cells("output")).toEqual(["B2"]);
    expect(document.activeElement?.getAttribute("data-cell")).toBe("2:1");
    expect(barText()).toBe("1200");

    // Down past the last preview row lands on the totals row; edges clamp.
    for (const key of ["ArrowDown", "ArrowDown", "ArrowDown", "ArrowLeft", "ArrowLeft"]) await press(key);
    expect(cells("output")).toEqual(["A4"]);
    expect(barText()).toBe("Total");
    const focusable = [...container.querySelectorAll('[tabindex="0"][data-cell]')];
    expect(focusable.map((el) => el.getAttribute("data-cell"))).toEqual(["4:0"]);
  });

  it("renders workbook merges and static colors, with keyboard selection across merged cells", async () => {
    state.load = {
      status: "ready",
      preview: {
        version: 1,
        sheets: [
          {
            name: "Budget",
            columns: Array.from({ length: 3 }, () => ({ header: "", type: "text" as const })),
            has_header: false,
            rows: [["Budget"], [], ["Rent", 400, null]],
            row_count: 3,
            totals: null,
            cell_formulas: { B3: "=200*2" },
            layout: {
              merges: [[1, 0, 2, 1]],
              styles: {
                "1:0": { fill: "#1C4465", font_color: "#FFFFFF", bold: true, align: "center" },
                "3:1": { number_format: "EUR", fill: "#DCFCE7" },
                "3:2": { fill: "#FFC000" },
              },
              column_widths: [16, 20, 10],
              row_heights: { 1: 25 },
            },
          },
        ],
      },
    };
    await render();
    const cell = (address: string) => container.querySelector<HTMLTableCellElement>(`[data-cell="${address}"]`);
    const press = async (key: string) =>
      act(async () => document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })));
    const title = cell("1:0")!;
    expect(title.textContent).toBe("Budget");
    expect([title.rowSpan, title.colSpan]).toEqual([2, 2]);
    expect(title.style.backgroundColor).toMatch(/#1c4465|rgb\(28, 68, 101\)/i);
    expect(title.style.color).toMatch(/#ffffff|rgb\(255, 255, 255\)/i);
    expect(title.style.textAlign).toBe("center");
    expect(title.parentElement?.style.height).toBe("25pt");
    expect(cell("1:1")).toBeNull();
    expect(cell("2:0")).toBeNull();
    expect(cell("3:1")?.textContent).toBe("€400.00");
    expect(cell("3:2")?.style.backgroundColor).toMatch(/#ffc000|rgb\(255, 192, 0\)/i);

    title.focus();
    await press("ArrowRight");
    expect(cells("output")).toEqual(["C1"]);
    await press("ArrowLeft");
    expect(document.activeElement).toBe(title);
    await press("ArrowDown");
    expect(cells("output")).toEqual(["B3"]);
    expect(barText()).toBe("=200*2");
    await act(async () => cell("2:2")!.click());
    await press("ArrowLeft");
    await press("ArrowUp");
    expect(document.activeElement).toBe(title);
    await press("ArrowRight");
    expect(cells("output")).toEqual(["C2"]);
    expect(container.querySelectorAll('[data-cell][tabindex="0"]')).toHaveLength(1);
  });

  it("scrolls the grid to keep the selected cell clear of the sticky headings", async () => {
    await render();
    const table = container.querySelector("table")!;
    const scroller = table.parentElement!;
    let scrollLeft = 0;
    Object.defineProperty(scroller, "scrollLeft", {
      configurable: true,
      get: () => scrollLeft,
      set: (v) => (scrollLeft = v),
    });
    Object.defineProperty(scroller, "clientWidth", { configurable: true, value: 300 });
    Object.defineProperty(scroller, "clientHeight", { configurable: true, value: 200 });
    // Fake layout: 40px row numbers, 50px of sticky heading rows, 100px columns, 20px rows.
    const rect = (left: number, top: number, width: number, height: number) =>
      ({ left, top, right: left + width, bottom: top + height, width, height }) as DOMRect;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this === scroller) return rect(0, 0, 300, 200);
      if (this.tagName === "THEAD") return rect(0, 0, 440, 50);
      if (this.getAttribute("scope") === "row") return rect(0, 0, 40, 20);
      const [row, column] = (this.dataset.cell ?? "0:0").split(":").map(Number);
      return rect(40 + column * 100 - scrollLeft, 30 + row * 20, 100, 20);
    });
    try {
      const press = async (key: string) =>
        act(async () => {
          document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
        });
      await act(async () => container.querySelector<HTMLElement>('[data-cell="2:0"]')!.click());
      const seen: number[] = [];
      for (const key of ["ArrowRight", "ArrowRight", "ArrowRight", "ArrowLeft", "ArrowLeft", "ArrowLeft"]) {
        await press(key);
        seen.push(scrollLeft);
      }
      // Right edge followed going right; the sticky row numbers cleared going back left.
      expect(seen).toEqual([0, 40, 140, 140, 100, 0]);
      expect(document.activeElement?.getAttribute("data-cell")).toBe("2:0");
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("shows the formula of computed and totals cells like Excel's formula bar, the value in the cell", async () => {
    state.load = {
      status: "ready",
      preview: {
        version: 1,
        sheets: [
          {
            name: "Budget",
            columns: [
              { header: "Line", type: "text" },
              {
                header: "Budget",
                type: "currency",
                currency: "EUR",
                decimals: 2,
                total: "sum",
                total_formula: "=SUM(B2:B3)",
              },
              { header: "Rate", type: "percent", decimals: 0, formula: '=IFERROR(ROUND(C{row}/B{row},2),"")' },
            ],
            rows: [
              ["Rent", 1200, 0.96],
              [null, 0, null],
            ],
            row_count: 2,
            totals: ["Total", 1200, null],
          },
        ],
      },
    };
    await render();
    const select = async (address: string) =>
      act(async () => container.querySelector<HTMLElement>(`[data-cell="${address}"]`)!.click());

    expect(container.textContent).toContain("fx");
    await select("3:2");
    expect(cells("output")).toEqual(["C3"]);
    expect(barText()).toBe('=IFERROR(ROUND(C3/B3,2),"")');
    expect(text(container.querySelector('[data-cell="3:2"]'))).toBe("");
    await select("2:2");
    expect(barText()).toBe('=IFERROR(ROUND(C2/B2,2),"")');
    expect(text(container.querySelector('[data-cell="2:2"]'))).toBe("96%");
    await select("4:1");
    expect(barText()).toBe("=SUM(B2:B3)");
    expect(text(container.querySelector('[data-cell="4:1"]'))).toBe("€1,200.00");
    // A literal cell shows its value; an empty one stays empty, never "null".
    await select("4:0");
    expect(barText()).toBe("Total");
    await select("3:0");
    expect(barText()).toBe("");
    expect(container.querySelector("tbody")?.textContent).not.toContain("null");

    // Keyboard moves update the bar too.
    for (const key of ["ArrowUp", "ArrowRight", "ArrowRight"]) {
      await act(async () => {
        document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
      });
    }
    expect(cells("output")).toEqual(["C2"]);
    expect(barText()).toBe('=IFERROR(ROUND(C2/B2,2),"")');
  });

  it("marks the cells the selected formula references, and none for a plain cell", async () => {
    const [budget, detail] = preview.sheets;
    const columns = budget.columns.map((column, index) =>
      index === 1 ? { ...column, total_formula: "=SUM(B2:B3)+'Detail'!A2" } : column,
    );
    state.load = { status: "ready", preview: { ...preview, sheets: [{ ...budget, columns }, detail] } };
    await render();
    const marked = () =>
      [...container.querySelectorAll('[data-cell][class*="referenced"]')].map((el) => el.getAttribute("data-cell"));
    const total = container.querySelector<HTMLElement>('[data-cell="4:1"]')!;
    await act(async () => total.click());
    expect(barText()).toBe("=SUM(B2:B3)+'Detail'!A2");
    // The other sheet's reference is coloured in the bar but marks nothing in this grid.
    expect(marked()).toEqual(["2:1", "3:1"]);
    expect(cells("output ~ span:last-child [class*='reference']")).toEqual(["B2:B3", "'Detail'!A2"]);
    expect(total.className).not.toMatch(/referenced/);

    await act(async () => container.querySelector<HTMLElement>('[data-cell="2:0"]')!.click());
    expect(marked()).toEqual([]);
    expect(container.querySelector("output ~ span:last-child [class*='reference']")).toBeNull();
  });

  it("gives cells that may be cut a title with their full text", async () => {
    const long = "A fairly long description";
    state.load = {
      status: "ready",
      preview: {
        version: 1,
        sheets: [
          {
            name: "Notes",
            columns: [{ header: "Note", type: "text" }],
            rows: [[long], ["ok"]],
            row_count: 2,
            totals: null,
          },
        ],
      },
    };
    await render();
    const [first, second] = [...container.querySelectorAll("tbody td")];
    expect(first.getAttribute("title")).toBe(long);
    expect(second.hasAttribute("title")).toBe(false);
  });

  it("switches sheet from the bottom tabs, by click or keyboard, and says how many rows are left out", async () => {
    await render();
    expect(container.textContent).not.toContain("capability.spreadsheet.moreRows");
    const [budget, detail] = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    await act(async () => detail.click());
    expect(text(container.querySelector("tbody td"))).toBe("3");
    expect(container.querySelector("tfoot")).toBeNull();
    expect(text(container)).toContain("capability.spreadsheet.moreRows:1,519");

    await act(async () => detail.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true })));
    expect(budget.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(budget);
    expect(text(container.querySelector("tbody td"))).toBe("Rent");
  });

  it("says when values were computed at build time, only when TODAY or NOW were read", async () => {
    await render();
    expect(container.textContent).not.toContain("capability.spreadsheet.computedOn");
    state.load = { status: "ready", preview: { ...preview, computed_at: "2026-10-28" } };
    state.language = "fr";
    await render();
    expect(text(container)).toContain("capability.spreadsheet.computedOn:28/10/2026");
  });

  it("keeps one tab for a single sheet and no scroll arrows when the tabs fit", async () => {
    state.load = { status: "ready", preview: { ...preview, sheets: [preview.sheets[0]] } };
    await render();
    expect(cells('[role="tab"]')).toEqual(["Budget"]);
    expect(container.querySelector('[aria-label="capability.spreadsheet.nextSheets"]')).toBeNull();
  });

  it("shows tab scroll arrows, disabled at the ends, when the tabs overflow", async () => {
    fakeOverflow(100, 300);
    try {
      await render();
      const prev = container.querySelector<HTMLButtonElement>('[aria-label="capability.spreadsheet.previousSheets"]')!;
      const next = container.querySelector<HTMLButtonElement>('[aria-label="capability.spreadsheet.nextSheets"]')!;
      expect(prev.disabled).toBe(true);
      expect(next.disabled).toBe(false);

      const list = container.querySelector<HTMLElement>('[role="tablist"]')!;
      const scrollBy = vi.fn();
      list.scrollBy = scrollBy;
      await act(async () => next.click());
      expect(scrollBy).toHaveBeenCalledWith(expect.objectContaining({ left: 60 }));

      Object.defineProperty(list, "scrollLeft", { configurable: true, value: 200 });
      await act(async () => list.dispatchEvent(new Event("scroll")));
      expect(prev.disabled).toBe(false);
      expect(next.disabled).toBe(true);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("falls back to an unavailable message when the preview cannot load", async () => {
    state.load = { status: "error" };
    await render();
    expect(container.querySelector('[role="alert"]')?.textContent).toBe("capability.spreadsheet.unavailable");
    expect(container.querySelector("table")).toBeNull();
    expect(container.textContent).toContain("download");
  });

  it("says there is nothing to preview without a spreadsheet in the conversation", async () => {
    state.current = null;
    await render();
    expect(container.textContent).toContain("capability.spreadsheet.empty");
  });
});
