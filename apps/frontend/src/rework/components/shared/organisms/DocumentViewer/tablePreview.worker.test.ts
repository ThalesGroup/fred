// @vitest-environment node
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import JSZip from "jszip";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

const worker = { onmessage: async (_event: { data: File }) => {}, postMessage: vi.fn() };
beforeAll(async () => {
  vi.stubGlobal("self", worker);
  await import("./tablePreview.worker");
});
afterAll(() => vi.unstubAllGlobals());

async function preview(name: string, content: string | ArrayBuffer) {
  worker.postMessage.mockClear();
  await worker.onmessage({ data: new File([content], name) });
  return worker.postMessage.mock.calls[0][0];
}

it("reads Excel sheets in order, preserving the first row and numeric values", async () => {
  const zip = new JSZip();
  const names = ["Stock", "Programme"];
  zip.file(
    "xl/workbook.xml",
    `<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>
    ${names.map((name, i) => `<sheet name="${name}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}
  </sheets></workbook>`,
  );
  zip.file(
    "xl/_rels/workbook.xml.rels",
    `<Relationships>
    ${names.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}
  </Relationships>`,
  );
  names.forEach((_, i) =>
    zip.file(
      `xl/worksheets/sheet${i + 1}.xml`,
      `<worksheet><sheetData>
    <row r="1"><c r="A1" t="inlineStr"><is><t>ROSE-824</t></is></c><c r="B1"><v>${18 + i}</v></c></row>
  </sheetData></worksheet>`,
    ),
  );
  const result = await preview("Stock.XLSX", await zip.generateAsync({ type: "arraybuffer" }));
  expect(result.sheets).toMatchObject([
    { name: "Stock", rows: [["ROSE-824", "18"]] },
    { name: "Programme", rows: [["ROSE-824", "19"]] },
  ]);
});

it("preserves quoted CSV fields and treats formulas as plain text", async () => {
  const result = await preview("list.csv", 'Nom;Note\n"Été; test";=1+2\n');
  expect(result.sheets[0].rows).toEqual([
    ["Nom", "Note"],
    ["Été; test", "=1+2"],
  ]);
});

it("distinguishes a truncated grid, excessive width and a corrupt workbook", async () => {
  const result = await preview("list.tsv", "A\tB\n".repeat(1001));
  expect(result.sheets[0].rows).toHaveLength(1000);
  expect(result.sheets[0].row_count).toBe(1001);
  expect(await preview("wide.tsv", "x\t".repeat(100))).toBe("tooLarge");
  expect(await preview("corrupt.xlsx", "not a workbook")).toBe("unavailable");
});
