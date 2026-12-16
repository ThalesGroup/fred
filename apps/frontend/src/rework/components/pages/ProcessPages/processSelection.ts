// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

// What the project's process view opens on: the item of the graph whose detail the
// side panel shows when a person arrives without one in the address.

import { activityColumns, flowColumns, isLeaf, type ProcessDefinition, type ProcessWork } from "./processYaml";
import type { ProcessViewState } from "./processTypes";

/** The end of the process, selectable as a phase or a checkpoint is; no YAML key clashes. */
export const PROCESS_END = "__end__";

type GraphItem = { kind: "work"; work: ProcessWork } | { kind: "checkpoint"; key: string; needs: string[] };

/** Every phase, activity and checkpoint in the order the graph draws them: left to
 *  right, a phase before what it holds. */
function graphOrder(definition: ProcessDefinition): GraphItem[] {
  const items: GraphItem[] = [];
  const visit = (work: ProcessWork) => {
    items.push({ kind: "work", work });
    for (const column of activityColumns(work))
      for (const step of column)
        if (step.kind === "activity") visit(step.activity);
        else items.push({ kind: "checkpoint", key: step.key, needs: step.checkpoint.needs });
  };
  for (const column of flowColumns(definition))
    for (const step of column)
      if (step.kind === "phase") visit(step.phase);
      else items.push({ kind: "checkpoint", key: step.key, needs: step.checkpoint.needs });
  return items;
}

/**
 * The item the panel opens on: the process's stopping decision after a No-Go; else
 * the most upstream item in progress, a piece of work being worked on or a decision
 * whose awaited work is complete; else the first unlocked work still to do; else the end.
 */
export function initialSelection(definition: ProcessDefinition, state: ProcessViewState): string {
  const items = graphOrder(definition);
  const checkpoint = (key: string) => state.checkpoints[key];
  const work = (key: string) => state.work[key];
  // What a decision waits for is behind it: work done or skipped, a decision Go.
  const complete = (key: string) =>
    ["done", "skipped"].includes(work(key)?.status ?? "todo") ||
    ["go", "go_with_conditions"].includes(checkpoint(key)?.status ?? "pending");
  const leaves = items.flatMap((item) => (item.kind === "work" && isLeaf(item.work) ? [item.work.key] : []));

  if (state.status === "no_go") {
    const stop = items.find((item) => item.kind === "checkpoint" && checkpoint(item.key)?.status === "no_go");
    if (stop?.kind === "checkpoint") return stop.key;
  }
  const inProgress = items.find((item) =>
    item.kind === "work"
      ? isLeaf(item.work) && work(item.work.key)?.status === "in_progress"
      : !checkpoint(item.key)?.record && item.needs.every(complete),
  );
  if (inProgress) return inProgress.kind === "work" ? inProgress.work.key : inProgress.key;
  const next = leaves.find((key) => work(key)?.status === "todo" && (work(key)?.locked_by.length ?? 0) === 0);
  return next ?? PROCESS_END;
}
