// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { createRequire } from "node:module";
import { act } from "react";
import { createRoot } from "react-dom/client";
import katex from "katex";
import { micromark } from "micromark";
import { math, mathHtml } from "micromark-extension-math";
import { describe, expect, it } from "vitest";
import { MarkdownRenderer } from "./MarkdownRenderer";
import { hasSameMarkdownContent } from "./markdownSyntax";
import { sanitizeEditorMarkdown } from "../../../../features/capabilities/writable_document/sanitizeEditorMarkdown";

// Real Markdown/KaTeX plugins, with no renderer mocks. Mermaid's browser geometry
// and the matching stylesheet/fonts are exercised by tests/math-browser.mjs.
const fraction = String.raw`\frac{1}{2}`;
const matrix = String.raw`\begin{pmatrix}1&2\\3&4\end{pmatrix}`;

function renderMarkdown(text: string, streaming = false) {
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() => root.render(<MarkdownRenderer text={text} streaming={streaming} />));
  const html = container.innerHTML;
  act(() => root.unmount());
  const result = document.createElement("div");
  result.innerHTML = html;
  return result;
}

describe("the shared KaTeX engine", () => {
  it.each(["mermaid", "rehype-katex", "micromark-extension-math"])("resolves %s to the CSS/font engine", (consumer) => {
    const require = createRequire(import.meta.url);
    const consumerRequire = createRequire(require.resolve(consumer));
    expect(consumerRequire.resolve("katex")).toBe(require.resolve("katex"));
  });

  it("renders real Markdown inline/display fractions and matrices", () => {
    const result = renderMarkdown(`Inline $${fraction}$.\n\n$$\n${matrix}\n$$`);
    expect(result.querySelectorAll(".katex")).toHaveLength(2);
    expect(result.querySelectorAll(".katex-display")).toHaveLength(1);
    expect(result.querySelector("p .mfrac")).not.toBeNull();
    expect(result.querySelector(".katex-display .mtable")).not.toBeNull();
    expect(result.querySelector(".katex-error")).toBeNull();
  });

  it("preserves source through editor sanitation and streaming completion", () => {
    const source = `Inline $${fraction}$\n\n$$\n${matrix}\n$$`;
    const editorSource = sanitizeEditorMarkdown(source);
    expect(hasSameMarkdownContent(source, editorSource)).toBe(true);
    expect(renderMarkdown(editorSource).innerHTML).toBe(renderMarkdown(source).innerHTML);
    const incomplete = renderMarkdown(`Inline $${fraction}`, true);
    expect(incomplete.querySelector(".katex-error")).toBeNull();
    expect(renderMarkdown(source, true).querySelectorAll(".katex")).toHaveLength(2);
  });

  it("shows malformed math as inert source without breaking surrounding text", () => {
    const result = renderMarkdown(String.raw`Before $\frac{1}{$ after`);
    expect(result.querySelector(".katex-error")?.textContent).toBe(String.raw`\frac{1}{`);
    expect(result.textContent).toContain("Before");
    expect(result.textContent).toContain("after");
  });

  it("preserves trust defaults and the Markdown HTML/URL sanitation boundary", () => {
    const result = renderMarkdown(
      String.raw`$\href{javascript:alert(1)}{link}$ $\includegraphics{https://example.invalid/probe.png}$` +
        '\n\n<script>bad()</script> <img src="x" onerror="bad()"> [link](javascript:bad)',
    );
    expect(result.querySelector("script, img, iframe, [onerror], [onclick]")).toBeNull();
    expect(result.querySelector('[href^="javascript:"]')).toBeNull();
  });

  it("also exercises micromark's real HTML extension", () => {
    const result = micromark(`$${fraction}$\n\n$$\n${matrix}\n$$`, {
      extensions: [math()],
      htmlExtensions: [mathHtml({ output: "html" })],
    });
    expect(result).toContain('class="mfrac"');
    expect(result).toContain('class="katex-display"');
    expect(result).toContain("mtable");
  });

  it("ignores inherited renderer options without modifying global prototypes", () => {
    // Synthetic local prototype only; no global pollution or active resource URL.
    const options = Object.assign(Object.create({ trust: true, displayMode: true }), {
      output: "html" as const,
      strict: "ignore" as const,
    });
    const expression = String.raw`\href{https://example.invalid/inert}{x}`;
    const inherited = katex.renderToString(expression, options);
    expect(inherited).not.toContain("<a ");
    expect(inherited).not.toContain("katex-display");
    // The control demonstrates that this fixture detects an accepted trust option.
    expect(katex.renderToString(expression, { ...options, trust: true })).toContain("<a ");
    expect(katex.renderToString("x", options)).toBe(katex.renderToString("x", { output: "html", strict: "ignore" }));
    expect(Object.prototype.hasOwnProperty.call(Object.prototype, "trust")).toBe(false);
  });
});
