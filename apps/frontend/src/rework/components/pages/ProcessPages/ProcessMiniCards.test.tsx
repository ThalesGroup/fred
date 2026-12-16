// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from "node:fs";
import path from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
// The French texts, as a person reads them on the band.
vi.mock("react-i18next", async () => {
  const { default: texts } = await import("../../../../locales/fr/translation.json");
  const lookup = (key: string) =>
    key.split(".").reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], texts);
  return {
    useTranslation: () => ({
      t: (key: string, values: Record<string, unknown> = {}) =>
        String(lookup(key) ?? key).replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(values[name])),
    }),
  };
});
import { NESTED_CHECKPOINTS_EXAMPLE_YAML } from "./process.testUtils";
import { ProcessMiniCards } from "./ProcessMiniCards";
import { parseProcessYaml, workItems } from "./processYaml";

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

const BID = parseProcessYaml(NESTED_CHECKPOINTS_EXAMPLE_YAML).definition!;
const numbers = new Map(workItems(BID).map((item) => [item.work.key, item.number]));

const render = (lockOf: (key: string) => string | undefined = () => undefined) =>
  act(() =>
    root.render(
      <ProcessMiniCards
        work={BID.phases[0]}
        numberOf={(key) => numbers.get(key)}
        statusOf={(key) => (key === "response_strategy" ? "done" : "todo")}
        lockOf={lockOf}
        selected=""
        onSelect={vi.fn()}
        renderCheckpoint={(checkpoint) => <button type="button">{checkpoint.name}</button>}
      />,
    ),
  );
const card = (name: string) => container.querySelector<HTMLButtonElement>(`button[aria-label*=" ${name}, "]`)!;
const slotOf = (name: string) => card(name).parentElement!.parentElement!;

it("draws the activities left to right, with the checkpoints between them as in the band", () => {
  render();
  // One flow: strategy, BKO, writing, BBR, finalizing, in that order, each in its column.
  const flow = slotOf("Stratégie de réponse").parentElement!.parentElement!;
  const columns = [...flow.children].filter((child) => child.tagName === "DIV");
  expect(columns.map((column) => column.textContent)).toEqual([
    expect.stringContaining("Stratégie de réponse"),
    "BKO — Bid Kick-Off",
    expect.stringContaining("Rédaction de l'offre"),
    "BBR — Bid Board Review",
    expect.stringContaining("Finaliser et déposer"),
  ]);
  // Every card reads its number on its own line, above its name; no tooltip.
  const strategy = card("Stratégie de réponse");
  expect(strategy.firstElementChild?.textContent).toBe("Activité 1.1");
  expect(strategy.textContent).toContain("Stratégie de réponse");
  expect(strategy.getAttribute("aria-label")).toBe("1.1 Stratégie de réponse, Terminée");
  expect(strategy.getAttribute("aria-describedby")).toBeNull();
  // An activity holding activities shows its status on its number's line, then its own flow.
  const writing = card("Rédaction de l'offre");
  expect(writing.firstElementChild?.textContent).toBe("Activité 1.2À faire");
  expect(writing.parentElement!.contains(card("Offre technique"))).toBe(true);
  expect(card("Offre technique").firstElementChild?.textContent).toBe("Activité 1.2.1");
});

it("stacks parallel activities in one column, with links only where there is something to link", () => {
  render();
  const technical = slotOf("Offre technique");
  const pricing = slotOf("Offre financière");
  expect(technical.parentElement).toBe(pricing.parentElement);
  // Their column opens the flow of their card: nothing joins them on the left, a bar
  // and a link each join them to the checkpoint after them on the right.
  for (const slot of [technical, pricing]) {
    expect(slot.className).not.toContain("joinStart");
    expect(slot.className).toContain("joinEnd");
    expect(slot.firstElementChild?.tagName).toBe("DIV");
    expect(slot.lastElementChild?.getAttribute("aria-hidden")).toBe("true");
  }
  expect(slotOf("Relecture croisée").className).not.toContain("join");
});

it("shows a lock in place of the status of an activity a checkpoint locks", () => {
  render((key) => (key === "finalize" ? "Verrouillée tant que BBR" : undefined));
  const finalize = card("Finaliser et déposer");
  expect(finalize.getAttribute("aria-label")).toBe("1.3 Finaliser et déposer, Verrouillée tant que BBR");
  expect(finalize.querySelector('[role="img"]')?.getAttribute("aria-label")).toBe("Verrouillée tant que BBR");
});

it("sizes the cards to their content, names on one line", () => {
  const css = readFileSync(path.resolve(__dirname, "ProcessMiniCards.module.css"), "utf8");
  const rule = (selector: string) => css.match(new RegExp(`\\n${selector} \\{([^}]*)\\}`))?.[1] ?? "";
  expect(rule("\\.card")).toContain("flex: none");
  expect(rule("\\.card")).not.toMatch(/width/);
  expect(rule("\\.title")).toContain("white-space: nowrap");
  expect(rule("\\.title")).toContain("font: var(--font-body-medium)");
  expect(rule("\\.label")).toContain("font: var(--font-label-medium)");
});
