// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
// Real Fred Markdown and Mermaid renderers, local fixtures, no backend.
// Run from apps/frontend: node tests/math-browser.mjs
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createServer as createSocket } from "node:net";
import { createServer } from "vite";
import { chromium, expect } from "@playwright/test";

const root = fileURLToPath(new URL("../", import.meta.url));
const output = `${root}.vite/math-browser`;
const moduleSource = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { MarkdownRenderer } from '/src/rework/components/shared/molecules/MarkdownRenderer/MarkdownRenderer';
import { renderMermaid, readMermaidTheme } from '/src/rework/components/shared/molecules/MermaidBlock/mermaidRenderer';
import { supportsBeautifulMermaid } from '/src/rework/components/shared/molecules/MermaidBlock/mermaidCompatibility';
import { prepareMermaidSvg } from '/src/rework/components/shared/molecules/MermaidBlock/mermaidSvg';
import '/src/styles/index.css';
import 'katex/dist/katex.min.css';
const root = createRoot(document.getElementById('markdown'));
window.fixture = {
  markdown(text, streaming = false) { flushSync(() => root.render(React.createElement(MarkdownRenderer, { text, streaming }))); },
  async diagram(code) {
    if (supportsBeautifulMermaid(code)) throw new Error('Fixture must exercise official Mermaid');
    const host = document.getElementById('diagram');
    host.innerHTML = prepareMermaidSvg(await renderMermaid(code, 'mathFixture', readMermaidTheme(host)), 'diagram');
  }
};
`;
const html = `<!doctype html><html lang="en" data-theme="light"><head><meta charset="utf-8"><title>Math rendering regression</title>
<style>body{margin:24px; font:16px sans-serif; --surface-container:#fff; --on-surface:#182438; --on-surface-retreat:#456;
--primary:#dbeafe; --secondary:#fef3c7; --tertiary:#f3e8ff; --on-primary:#172554; --on-secondary:#451a03; --on-tertiary:#3b0764;
--surface-container-high:#eef2f6; --outline-variant:#789; --font-family-base:Arial} section{margin-bottom:24px} #diagram svg{max-width:100%}</style>
</head><body><h1>Markdown and official Mermaid math</h1><section id="markdown"></section><section id="diagram"></section>
<script type="module" src="/math-fixture.tsx"></script></body></html>`;

await mkdir(output, { recursive: true });
// Vite treats port 0 as its default port; reserve an available loopback port first.
const socket = createSocket();
await new Promise((resolve, reject) => {
  socket.once("error", reject);
  socket.listen(0, "127.0.0.1", resolve);
});
const port = socket.address().port;
await new Promise((resolve, reject) => socket.close((error) => (error ? reject(error) : resolve())));
const server = await createServer({
  root,
  configFile: `${root}vite.fork-browser.config.ts`,
  cacheDir: `${output}/vite-cache`,
  css: { preprocessorOptions: { scss: { loadPaths: [root] } } },
  server: { host: "127.0.0.1", port, strictPort: true, hmr: false },
  plugins: [
    {
      name: "math-fixture",
      resolveId: (id) => (id === "/math-fixture.tsx" ? id : undefined),
      load: (id) => (id === "/math-fixture.tsx" ? moduleSource : undefined),
    },
  ],
});
let browser;
let page;
const errors = [];
const external = [];
const fonts = [];
const css = [];
const checks = {};
try {
  await server.listen();
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  browser = await chromium.launch({ headless: true });
  page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("response", (response) => {
    if (/KaTeX.*\.woff2/.test(response.url())) fonts.push({ url: response.url(), status: response.status() });
    if (/katex.*\.css/.test(response.url())) css.push({ url: response.url(), status: response.status() });
  });
  await page.route("**/*", (route) => {
    const request = route.request();
    if (new URL(request.url()).origin !== origin) {
      external.push(request.url());
      return route.abort();
    }
    if (request.isNavigationRequest()) return route.fulfill({ contentType: "text/html", body: html });
    return route.continue();
  });
  await page.goto(origin);
  await page.waitForFunction(() => window.fixture);
  const fraction = String.raw`\frac{1}{2}`;
  const matrix = String.raw`\begin{pmatrix}1&2\\3&4\end{pmatrix}`;
  const markdown = `Inline $${fraction}$.\n\n$$\n${matrix}\n$$`;
  await page.evaluate((text) => window.fixture.markdown(text), markdown);
  await expect(page.locator("#markdown .katex")).toHaveCount(2);
  await expect(page.locator("#markdown .katex-display .mtable")).toBeVisible();
  await expect(page.locator("#markdown p .mfrac")).toBeVisible();
  checks.layout = await page.evaluate(async () => {
    await document.fonts.ready;
    const fraction = document.querySelector("#markdown .mfrac");
    const matrix = document.querySelector("#markdown .mtable");
    return {
      family: getComputedStyle(document.querySelector("#markdown .katex")).fontFamily,
      fraction: { width: fraction.getBoundingClientRect().width, height: fraction.getBoundingClientRect().height },
      matrix: {
        width: matrix.getBoundingClientRect().width,
        rows: [...matrix.querySelectorAll(".col-align-c:first-child .vlist > span[style]")].map((row) => ({
          top: row.querySelector(".mord").getBoundingClientRect().top,
          height: row.querySelector(".mord").getBoundingClientRect().height,
        })),
      },
      loadedFonts: [...document.fonts]
        .filter((font) => font.family.startsWith("KaTeX") && font.status === "loaded")
        .map((font) => font.family),
    };
  });
  assert.match(checks.layout.family, /KaTeX_Main/);
  assert(checks.layout.fraction.width > 4 && checks.layout.fraction.height > 15);
  assert(checks.layout.matrix.width > 20 && checks.layout.matrix.rows.length === 2);
  assert(checks.layout.matrix.rows[1].top - checks.layout.matrix.rows[0].top > 15);
  assert(checks.layout.loadedFonts.includes("KaTeX_Main"));
  assert(fonts.length > 0 && fonts.every((font) => font.status === 200));
  assert(css.length > 0 && css.every((sheet) => sheet.status === 200));

  // A semicolon forces the official Mermaid compatibility path, with real MathML.
  // Mermaid parses labels as Markdown before KaTeX; use TeX's equivalent row
  // separator to avoid Markdown consuming a doubled backslash.
  const diagramMatrix = matrix.replaceAll(String.raw`\\`, String.raw`\cr `);
  const diagram = `flowchart LR; A["$$${fraction}$$"] --> B["$$${diagramMatrix}$$"]`;
  await page.evaluate((code) => window.fixture.diagram(code), diagram);
  await expect(page.locator("#diagram svg math")).toHaveCount(2);
  await expect(page.locator("#diagram mfrac")).toBeVisible();
  await expect(page.locator("#diagram mtable")).toBeVisible();
  checks.mermaid = await page.locator("#diagram svg").evaluate((svg) => ({
    width: svg.getBoundingClientRect().width,
    height: svg.getBoundingClientRect().height,
    fractions: svg.querySelectorAll("mfrac").length,
    rows: svg.querySelectorAll("mtr").length,
  }));
  assert(checks.mermaid.width > 50 && checks.mermaid.height > 30 && checks.mermaid.rows === 2);
  await page.screenshot({ path: `${output}/rendering.png`, fullPage: true });

  await page.evaluate((text) => window.fixture.markdown(text, true), `Inline $${fraction}`);
  await expect(page.locator("#markdown .katex-error")).toHaveCount(0);
  await page.evaluate((text) => window.fixture.markdown(text, true), markdown);
  await expect(page.locator("#markdown .katex")).toHaveCount(2);
  await page.evaluate((code) => window.fixture.markdown("```mermaid\n" + code, true), diagram);
  await expect(page.locator('#markdown [role="status"]')).toBeVisible();
  await page.evaluate((code) => window.fixture.markdown("```mermaid\n" + code + "\n```", true), diagram);
  await expect(page.locator("#markdown svg math")).toHaveCount(2, { timeout: 20000 });
  checks.streaming = true;

  await page.evaluate(() => window.fixture.markdown(String.raw`Before $\frac{1}{$ after`));
  await expect(page.locator("#markdown .katex-error")).toBeVisible();
  checks.invalidMermaid = await page.evaluate(async () => {
    try {
      await window.fixture.diagram(String.raw`flowchart LR; A["$$\frac{1}{$$"]`);
      return false;
    } catch {
      return true;
    }
  });
  assert(checks.invalidMermaid);
  await page.evaluate(() =>
    window.fixture.markdown(
      String.raw`$\href{javascript:alert(1)}{link}$ $\includegraphics{https://example.invalid/probe.png}$` +
        '<script>bad()</script><img src="x" onerror="bad()">',
    ),
  );
  await expect(
    page.locator("#markdown script, #markdown img, #markdown [onerror], #markdown [href^='javascript:']"),
  ).toHaveCount(0);
  await page.evaluate(() =>
    window.fixture.diagram(String.raw`flowchart LR; A["$$\href{javascript:alert(1)}{x}$$"] --> B["safe"]`),
  );
  await expect(page.locator("#diagram [href^='javascript:'], #diagram [onclick], #diagram script")).toHaveCount(0);
  assert.deepEqual(external, []);
  assert.deepEqual(errors, []);
  checks.security = true;
  const result = { browser: await browser.version(), origin, checks, fonts, css, external, errors };
  await writeFile(`${output}/result.json`, JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  await page?.screenshot({ path: `${output}/failure.png`, fullPage: true });
  await writeFile(
    `${output}/failure.json`,
    JSON.stringify({ checks, errors, external, fonts, css, error: String(error) }, null, 2),
  );
  throw error;
} finally {
  await browser?.close();
  await server.close();
  assert.equal(server.httpServer.listening, false);
  console.log("Fixture cleanup: loopback server closed");
}
