// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { expect, it } from "vitest";
import { DEMO_VIEW_STATE, SPEC_EXAMPLE_YAML } from "./process.testUtils";
import { PROCESS_END, initialSelection } from "./processSelection";
import type { ProcessViewState } from "./processTypes";
import { parseProcessYaml } from "./processYaml";

const definition = parseProcessYaml(SPEC_EXAMPLE_YAML).definition!;
const withWork = (changes: Record<string, Partial<ProcessViewState["work"][string]>>): ProcessViewState => ({
  ...DEMO_VIEW_STATE,
  work: Object.fromEntries(
    Object.entries(DEMO_VIEW_STATE.work).map(([key, view]) => [key, { ...view, ...changes[key] }]),
  ),
});

it("opens on the most upstream work in progress", () => {
  expect(initialSelection(definition, DEMO_VIEW_STATE)).toBe("rediger");
  // Of two pieces of work in progress, the one the graph draws first wins.
  expect(initialSelection(definition, withWork({ bpu: { status: "in_progress" } }))).toBe("rediger");
});

it("opens on a decision whose awaited work is complete, before work still to do", () => {
  const state: ProcessViewState = {
    ...withWork({ rediger: { status: "done" }, memoire: { status: "done" } }),
    checkpoints: { ...DEMO_VIEW_STATE.checkpoints, revue_offre: { status: "pending", actions: [], missing: [] } },
  };
  expect(initialSelection(definition, state)).toBe("revue_offre");
});

it("falls back on the first unlocked work still to do, then on the end", () => {
  expect(initialSelection(definition, withWork({ rediger: { status: "todo" } }))).toBe("rediger");
  const done = Object.fromEntries(Object.keys(DEMO_VIEW_STATE.work).map((key) => [key, { status: "done" as const }]));
  const finished: ProcessViewState = {
    ...withWork(done),
    status: "done",
    checkpoints: {
      ...DEMO_VIEW_STATE.checkpoints,
      revue_offre: { ...DEMO_VIEW_STATE.checkpoints.go_no_go },
    },
  };
  expect(initialSelection(definition, finished)).toBe(PROCESS_END);
});

it("opens on the decision that stopped the process", () => {
  const state: ProcessViewState = {
    ...DEMO_VIEW_STATE,
    status: "no_go",
    checkpoints: {
      ...DEMO_VIEW_STATE.checkpoints,
      go_no_go: { ...DEMO_VIEW_STATE.checkpoints.go_no_go, status: "no_go" },
    },
  };
  expect(initialSelection(definition, state)).toBe("go_no_go");
});

it("opens on a decision only once the decisions it comes after are Go", () => {
  const chained = parseProcessYaml(`schema: 2
key: t
name: T
phases:
  - {key: capture, name: Capture}
  - {key: bid, name: Bid, needs: [gate]}
checkpoints:
  - {key: review, name: Capture review, needs: [capture]}
  - {key: gate, name: Gate 0, needs: [review]}
`).definition!;
  const work = { status: "done" as const, after: [], locked_by: [], done: 0, total: 0, actions: [], inputs: [] };
  const state = (review: "pending" | "go"): ProcessViewState => ({
    status: "running",
    current_phase: null,
    work: { capture: work, bid: { ...work, status: "todo", locked_by: ["gate"] } },
    checkpoints: {
      review: { status: review, actions: [], missing: [], record: review === "go" ? ({} as never) : null },
      gate: { status: "pending", actions: [], missing: [] },
    },
    deliverables: {},
  });
  expect(initialSelection(chained, state("pending"))).toBe("review");
  expect(initialSelection(chained, state("go"))).toBe("gate");
});
