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

// Bundle size budget, run after `vite build` (`make bundle-budget`). Two checks:
//
// 1. Startup: every JS and CSS file the browser must fetch before the first
//    page renders: the entry of index.html, the router that App.tsx imports
//    right after login, their static imports (Vite's modulepreload set) and
//    their CSS. The router is a dynamic import, so index.html alone does not
//    name it: the Vite manifest gives the chunk graph.
// 2. Every chunk: code loaded on demand (lazy routes, renderers, panes) is not
//    in the startup sum, so a ceiling per emitted JS file catches data or a
//    library landing in one of them (the 34 MB basemap did, once).

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

// Startup measured at 738.6 KiB gzip on 2026-12-24 (#4021), plus about 10%.
// Raise it only with a reason; lower it when startup shrinks.
const STARTUP_GZIP_BUDGET_BYTES = 810 * 1024;

// Largest chunk measured at 480.7 KiB gzip on 2026-12-24 (elkjs, the Mermaid
// layout engine, loaded with the first diagram), plus about 10%.
const CHUNK_GZIP_CEILING_BYTES = 530 * 1024;

// Chunk loaded at every startup by a dynamic import of the entry: App.tsx
// imports src/common/router.tsx once the user is signed in.
const STARTUP_DYNAMIC_CHUNK = "router";

const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "dist");
let manifest;
try {
  manifest = JSON.parse(readFileSync(path.join(dist, ".vite", "manifest.json"), "utf8"));
} catch (error) {
  console.error(`bundle-budget: cannot read the Vite manifest in ${dist}; run the build first (${error.message})`);
  process.exit(2);
}

const files = new Set();
const visited = new Set();
function visit(key) {
  if (visited.has(key)) return;
  visited.add(key);
  const chunk = manifest[key];
  if (!chunk) {
    console.error(`bundle-budget: "${key}" is not in the Vite manifest`);
    process.exit(2);
  }
  files.add(chunk.file);
  for (const css of chunk.css ?? []) files.add(css);
  for (const imported of chunk.imports ?? []) visit(imported);
}
const router = manifest["index.html"]?.dynamicImports?.find((key) => manifest[key]?.name === STARTUP_DYNAMIC_CHUNK);
if (!router) {
  console.error(`bundle-budget: the entry no longer imports a "${STARTUP_DYNAMIC_CHUNK}" chunk; update this script`);
  process.exit(2);
}
visit("index.html");
visit(router);

const gzipOf = (file) => {
  const bytes = readFileSync(path.join(dist, file));
  return { file, raw: bytes.length, gzip: gzipSync(bytes).length };
};
const kb = (bytes) => `${(bytes / 1024).toFixed(1)} KiB`.padStart(13);
const failures = [];

const rows = [...files].map(gzipOf).sort((a, b) => b.gzip - a.gzip);
const total = rows.reduce((sum, row) => ({ raw: sum.raw + row.raw, gzip: sum.gzip + row.gzip }), { raw: 0, gzip: 0 });
console.log("Startup files (raw, gzip):");
for (const row of rows) console.log(`${kb(row.raw)} ${kb(row.gzip)}  ${row.file}`);
console.log(`${kb(total.raw)} ${kb(total.gzip)}  total of ${rows.length} files`);
console.log(`Startup budget: ${kb(STARTUP_GZIP_BUDGET_BYTES).trim()} gzip`);
if (total.gzip > STARTUP_GZIP_BUDGET_BYTES) {
  failures.push(`startup is ${kb(total.gzip).trim()} gzip, over the ${kb(STARTUP_GZIP_BUDGET_BYTES).trim()} budget`);
}

const chunks = readdirSync(path.join(dist, "assets"))
  .filter((name) => /\.m?js$/.test(name))
  .map((name) => gzipOf(path.join("assets", name)))
  .sort((a, b) => b.gzip - a.gzip);
console.log(`\nLargest of ${chunks.length} JS chunks (raw, gzip):`);
for (const chunk of chunks.slice(0, 5)) console.log(`${kb(chunk.raw)} ${kb(chunk.gzip)}  ${chunk.file}`);
console.log(`Chunk ceiling: ${kb(CHUNK_GZIP_CEILING_BYTES).trim()} gzip`);
for (const chunk of chunks.filter((chunk) => chunk.gzip > CHUNK_GZIP_CEILING_BYTES)) {
  failures.push(
    `${chunk.file} is ${kb(chunk.gzip).trim()} gzip, over the ${kb(CHUNK_GZIP_CEILING_BYTES).trim()} chunk ceiling`,
  );
}

if (failures.length > 0) {
  for (const failure of failures) console.error(`bundle-budget: ${failure}`);
  console.error(
    "Load the new code or data on demand (lazy route, lazy renderer, dynamic import, fetched asset) instead of raising a limit.",
  );
  process.exit(1);
}
