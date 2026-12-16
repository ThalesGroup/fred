// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from "node:fs";
import path from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ProcessMiniCards } from "./ProcessMiniCards";
import { parseProcessYaml } from "./processYaml";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

// Six activities side by side, the last holding five of its own, two levels down.
const leaf = (key: string) => `{ key: ${key}, name: Activity ${key} with a rather long name }`;
const WIDE = `schema: 2
key: wide
name: Wide
roles:
  - { key: lead, name: Lead }
phases:
  - key: wide
    name: Wide
    activities:
${["a", "b", "c", "d", "e"].map((key) => `      - ${leaf(key)}`).join("\n")}
      - key: f
        name: F
        activities:
          - key: g
            name: G
            activities:
${["h", "i", "j", "k", "l"].map((key) => `              - ${leaf(key)}`).join("\n")}
`;

it("lays many parallel activities in one wrapping row, at any depth", () => {
  const phase = parseProcessYaml(WIDE).definition!.phases[0];
  act(() =>
    root.render(
      <ProcessMiniCards
        activities={phase.activities}
        numberOf={(key) => key}
        statusOf={() => "todo"}
        statusLabel={(status) => status}
        selected=""
        onSelect={vi.fn()}
      />,
    ),
  );
  const card = (key: string) => container.querySelector<HTMLButtonElement>(`button[aria-label^="${key} "]`)!;
  const rowOf = (key: string) => card(key).parentElement!.parentElement!;
  // Parallel work shares one row, which wraps when the phase card is too narrow.
  for (const key of ["b", "c", "d", "e", "f"]) expect(rowOf(key)).toBe(rowOf("a"));
  for (const key of ["i", "j", "k", "l"]) expect(rowOf(key)).toBe(rowOf("h"));
  expect(card("f").parentElement!.contains(rowOf("h"))).toBe(true);
  expect(rowOf("h").className).toBe(rowOf("a").className);
  // The row wraps, and a card keeps room for its number, its icon and a few letters,
  // or for the cards it holds: nothing spills over the phase card.
  const css = readFileSync(path.resolve(__dirname, "ProcessMiniCards.module.css"), "utf8");
  const rule = (selector: string) => css.match(new RegExp(`\\n${selector} \\{([^}]*)\\}`))?.[1] ?? "";
  expect(rule("\\.row")).toContain("flex-wrap: wrap");
  expect(rule("\\.card")).not.toContain("min-width");
  expect(rule("\\.name")).toContain("min-width: var(--spacing-3xl)");
  // No tooltip: the button's name reads the full name.
  expect(card("a").getAttribute("aria-describedby")).toBeNull();
  expect(card("a").getAttribute("aria-label")).toBe("a Activity a with a rather long name, todo");
});
