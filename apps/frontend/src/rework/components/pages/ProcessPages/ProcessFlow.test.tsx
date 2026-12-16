// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from "node:fs";
import path from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";
import { ProcessFlow, type ProcessFlowItem } from "./ProcessFlow";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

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

const item = (key: string, checkpoint = false): ProcessFlowItem => ({
  key,
  node: <button type="button">{key}</button>,
  checkpoint,
});
const draw = (columns: ProcessFlowItem[][]) => act(() => root.render(<ProcessFlow columns={columns} />));
const slotOf = (key: string) =>
  [...container.querySelectorAll("button")].find((button) => button.textContent === key)!.parentElement!;
const links = (key: string) => {
  const slot = slotOf(key);
  return {
    before: slot.firstElementChild?.tagName === "SPAN",
    after: slot.lastElementChild?.tagName === "SPAN",
    bars: ["joinStart", "joinEnd"].filter((name) => slot.className.includes(name)),
  };
};

it("joins a parallel column only on the sides where the flow goes on", () => {
  draw([[item("a"), item("b")], [item("c")], [item("d"), item("e")]]);
  // Opening the flow: no bar nor link on the left.
  for (const key of ["a", "b"]) expect(links(key)).toEqual({ before: false, after: true, bars: ["joinEnd"] });
  // Between columns: a single item needs no bar.
  expect(links("c")).toEqual({ before: false, after: false, bars: [] });
  // Closing the flow: no bar nor link on the right.
  for (const key of ["d", "e"]) expect(links(key)).toEqual({ before: true, after: false, bars: ["joinStart"] });
  expect(slotOf("a").hasAttribute("data-flow-start")).toBe(true);
  expect(slotOf("e").hasAttribute("data-flow-end")).toBe(true);
  expect(slotOf("c").hasAttribute("data-flow-start") || slotOf("c").hasAttribute("data-flow-end")).toBe(false);
});

it("marks a trailing diamond as closing its flow, which draws no line after it", () => {
  draw([[item("a")], [item("review", true)]]);
  const review = slotOf("review");
  expect(review.hasAttribute("data-flow-end")).toBe(true);
  expect(review.hasAttribute("data-flow-start")).toBe(false);
  // The link before it is short: the diamond's own card carries it on.
  expect(review.parentElement!.previousElementSibling?.className).toContain("short");
  // The diamond's card hides the half-line on the side that opens or closes the flow.
  const css = readFileSync(path.resolve(__dirname, "ProjectProcessView.module.css"), "utf8");
  expect(css).toMatch(
    /\[data-flow-start\] > \.checkpointNode > \.checkpointMark::before,\s*\[data-flow-end\] > \.checkpointNode > \.checkpointMark::after \{\s*background-color: transparent;/,
  );
});

it("keeps the links beside checkpoint cards at full length where checkpoints are not diamonds", () => {
  act(() => root.render(<ProcessFlow columns={[[item("a")], [item("review", true)]]} diamonds={false} />));
  expect(slotOf("review").parentElement!.previousElementSibling?.className).not.toContain("short");
});
