// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ProcessView } from "../../../../slices/controlPlane/controlPlaneOpenApi";
import { deliverableFolderId, diffProcesses, toAgentDirectory, toApplyPlan, toViewState } from "./processApi";
import { SPEC_EXAMPLE_YAML } from "./process.testUtils";
import { parseProcessYaml } from "./processYaml";
import { DraftAutosave } from "./useDraftAutosave";

const definition = parseProcessYaml(SPEC_EXAMPLE_YAML).definition!;

it("lists what a new version changes, and nothing for a first version", () => {
  expect(diffProcesses(undefined, definition)).toEqual([]);
  const next = structuredClone(definition);
  next.phases = next.phases.slice(1);
  next.phases[0].activities[0].name = "Renamed";
  const kinds = diffProcesses(definition, next).map((change) => change.kind);
  expect(kinds).toContain("phase_removed");
  expect(kinds).toContain("activity_removed");
  expect(kinds).toContain("activity_renamed");
});

it("maps the server view: actions, locks, missing deliverables and inputs", () => {
  const view: ProcessView = {
    status: "running",
    current_phase: "p1",
    phases_done: 0,
    phases_total: 1,
    deliverables: [{ key: "d", document_id: null, expected: false, is_final: true }],
    checkpoints: [
      {
        key: "c1",
        status: "go_with_conditions",
        missing: ["d"],
        record: {
          recorded_by: "u1",
          decided_on: "2026-12-14",
          conditions: "Margin above 18%",
          participants: ["u1"],
          comment: null,
        },
        actions: ["reopen_checkpoint", "finish_activity"],
        denied: [{ action: "decide_go", denial: { reason: "decider_required", roles: ["lead"] } }],
      },
    ],
    phases: [
      {
        key: "p1",
        status: "in_progress",
        required_done: 1,
        required_total: 2,
        locked_by: ["c0"],
        activities: [
          {
            key: "a1",
            status: "done",
            actions: ["reopen_activity", "decide_go"],
            inputs: [{ reference: "expected:brief", available: true, document_id: "doc-b" }],
          },
        ],
      },
    ],
  };
  const documents = [{ id: "doc-m", name: "Minutes.docx" }];
  const state = toViewState(view, documents, {
    root_page_id: "root",
    phases: { p1: "page-p1" },
    activities: {},
  });
  expect(state.phases.p1).toEqual({
    status: "in_progress",
    done: 1,
    total: 2,
    locked_by: ["c0"],
    wiki_page_id: "page-p1",
  });
  // A checkpoint keeps only its own actions and says what is missing.
  expect(state.checkpoints.c1).toMatchObject({
    status: "go_with_conditions",
    actions: ["reopen_checkpoint"],
    denied: [{ action: "decide_go", denial: { reason: "decider_required", roles: ["lead"] } }],
    missing: ["d"],
    record: expect.objectContaining({ conditions: "Margin above 18%" }),
  });
  expect(state.activities.a1).toEqual({
    status: "done",
    actions: ["reopen_activity"],
    wiki_page_id: null,
    inputs: [{ reference: "expected:brief", available: true, document_id: "doc-b" }],
  });
  expect(state.deliverables.d).toEqual({ document_id: null, document_name: null });
});

it("finds the deliverables folder of the activity or checkpoint producing a deliverable", () => {
  const folders = {
    phases: {},
    activities: {
      analyser_dce: { folder_id: "f-a", inputs_folder_id: "f-a-in", deliverables_folder_id: "f-a-out" },
    },
    decisions_folder_id: "f-d",
    checkpoints: { revue_offre: "f-d-revue" },
  };
  expect(deliverableFolderId(definition, folders, "synthese_dce")).toBe("f-a-out");
  // A checkpoint's deliverable goes to the checkpoint's folder under Decisions.
  expect(deliverableFolderId(definition, folders, "cr_revue")).toBe("f-d-revue");
  // An activity without folders (older process) or an unknown deliverable: no folder.
  expect(deliverableFolderId(definition, folders, "memoire")).toBeUndefined();
  expect(deliverableFolderId(definition, folders, "unknown")).toBeUndefined();
});

it("turns process agents into to-create chips and names plan targets", () => {
  const agents = toAgentDirectory([
    {
      reference: "process/juriste",
      agent_instance_id: null,
      display_name: null,
      description: null,
      role: null,
      origin: "process",
      missing: false,
    },
  ]);
  expect(agents["process/juriste"]).toMatchObject({ origin: "to_create", display_name: "juriste" });
  const plan = toApplyPlan(
    {
      direct: [{ rule: "activity_added", target: "a1", message: "" }],
      to_confirm: [{ rule: "decided_checkpoint_changed", target: "p1", message: "" }],
      agents_to_create: [],
    },
    { folders_created: 3, folders_renamed: 0, pages_created: 1, pages_renamed: 0 },
    new Map([
      ["a1", "Activity"],
      ["p1", "Phase"],
    ]),
    (key) => key,
  );
  expect(plan.direct[0]).toMatchObject({ kind: "activity_added", target: "Activity", consequence: null });
  expect(plan.to_confirm[0]).toMatchObject({
    target: "Phase",
    consequence: "rework.processes.changeConsequences.decided_checkpoint_changed",
  });
});

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it("saves after a pause with the latest revision, and reports a conflict once", async () => {
  const save = vi
    .fn()
    .mockResolvedValueOnce({ draft_revision: 2, draft_valid: true, diagnostics: [] })
    .mockRejectedValueOnce({ status: 409 });
  const handlers = { onSaved: vi.fn(), onConflict: vi.fn(), onError: vi.fn() };
  const engine = new DraftAutosave(save, handlers, 800);
  engine.reset(1);
  engine.change("a", false);
  engine.change("ab", false);
  await vi.advanceTimersByTimeAsync(800);
  expect(save).toHaveBeenCalledTimes(1);
  expect(save).toHaveBeenLastCalledWith("ab", 1);
  engine.change("abc", true);
  expect(await engine.flush()).toBeNull();
  expect(save).toHaveBeenLastCalledWith("abc", 2);
  expect(handlers.onConflict).toHaveBeenCalledOnce();
  expect(handlers.onError).not.toHaveBeenCalled();
});

it("retries a failed save on flush, and resolves to null after a conflict", async () => {
  const save = vi
    .fn()
    .mockRejectedValueOnce({ status: 500 })
    .mockResolvedValueOnce({ draft_revision: 3, draft_valid: true, diagnostics: [] })
    .mockRejectedValueOnce({ status: 409 });
  const handlers = { onSaved: vi.fn(), onConflict: vi.fn(), onError: vi.fn() };
  const engine = new DraftAutosave(save, handlers, 800);
  engine.reset(2);
  engine.change("a", true);
  await vi.advanceTimersByTimeAsync(0);
  expect(handlers.onError).toHaveBeenCalledOnce();
  expect(await engine.flush()).toBe(3);
  expect(save).toHaveBeenLastCalledWith("a", 2);
  engine.change("ab", true);
  await vi.advanceTimersByTimeAsync(0);
  expect(handlers.onConflict).toHaveBeenCalledOnce();
  expect(await engine.flush()).toBeNull();
  expect(save).toHaveBeenCalledTimes(3);
});
