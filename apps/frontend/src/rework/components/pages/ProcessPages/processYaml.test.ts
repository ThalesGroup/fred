// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from "vitest";
import { NESTED_CHECKPOINTS_EXAMPLE_YAML, NESTED_EXAMPLE_YAML, SPEC_EXAMPLE_YAML } from "./process.testUtils";
import {
  activityColumns,
  applyProcessEdit,
  checkpointItems,
  flowColumns,
  parseProcessYaml,
  addCheckpoint,
  removeAgentRef,
  removeCheckpoint,
  removeDeliverable,
  resolveAgent,
  setCheckpointBy,
  workItems,
  type ProcessDefinition,
} from "./processYaml";

function definitionOf(text: string): ProcessDefinition {
  const result = parseProcessYaml(text);
  if (!result.ok) throw new Error(result.error.message);
  return result.definition;
}

const activity = (text: string, key: string) =>
  definitionOf(text)
    .phases.flatMap((phase) => phase.activities)
    .find((item) => item.key === key);
const phase = (text: string, key: string) => definitionOf(text).phases.find((item) => item.key === key);
const checkpoint = (text: string, key: string) => definitionOf(text).checkpoints.find((item) => item.key === key);

describe("parseProcessYaml", () => {
  it("reports unresolved aliases instead of throwing", () => {
    const result = parseProcessYaml("schema: 2\nphases: [*unknown]\n");
    expect(result.ok).toBe(false);
    expect(result.error?.message).toContain("Unresolved alias");
  });

  it("reports cyclic activity aliases without recursing into the view", () => {
    const result = parseProcessYaml("phases: [&phase {key: p, name: Phase, activities: [*phase]}]\n");
    expect(result.ok).toBe(false);
    expect(result.error?.message).toContain("Cyclic YAML aliases");
  });

  it("retains ordinary anchors, including reuse of an activity", () => {
    const result = definitionOf(`schema: 2
key: anchored
name: &label Shared label
phases:
  - key: first
    name: *label
    activities: [&work {key: task, name: Task}]
  - key: second
    name: Second
    activities: [*work]
`);
    expect(result.phases[0].name).toBe("Shared label");
    expect(result.phases[0].activities).toEqual(result.phases[1].activities);
  });

  it("reads the spec example into the typed definition", () => {
    const definition = definitionOf(SPEC_EXAMPLE_YAML);
    expect(definition.schema).toBe(2);
    expect(definition.key).toBe("reponse-appel-offres");
    expect(definition.roles.map((role) => role.key)).toEqual(["chef_offre", "expert", "direction"]);
    expect(definition.agents[0]).toMatchObject({ key: "juriste_ccap", skills: ["lecture_documents"] });
    expect(definition.phases.map((item) => item.key)).toEqual(["qualification", "memoire", "chiffrage", "depot"]);
    expect(definition.checkpoints[0]).toEqual({
      key: "go_no_go",
      name: "Go / No-Go",
      description: undefined,
      needs: ["qualification"],
      by: ["direction"],
      criteria: [],
      requires: ["synthese_dce"],
      deliverables: [],
    });
    // A committee is a list of roles, deciding on the work of several phases.
    expect(definition.checkpoints[1].by).toEqual(["direction", "chef_offre"]);
    expect(definition.checkpoints[1].needs).toEqual(["memoire", "chiffrage"]);
    expect(definition.completion?.deliverables).toEqual(["synthese_dce", "memoire", "offre_financiere"]);
    // A checkpoint files deliverables of its own, its minutes for one.
    expect(definition.checkpoints[1].deliverables).toEqual([
      { key: "cr_revue", name: "Compte rendu de la revue", description: undefined },
    ]);
  });

  it("normalizes a single agent to a list and keeps defaults", () => {
    const analyse = activity(SPEC_EXAMPLE_YAML, "analyser_dce");
    expect(analyse?.agent).toEqual(["team/analyste-ao"]);
    expect(analyse?.required).toBe(true);
    expect(activity(SPEC_EXAMPLE_YAML, "deposer")?.agent).toEqual([]);
    expect(phase(SPEC_EXAMPLE_YAML, "memoire")?.optional).toBe(false);
  });

  it("reads an agent list", () => {
    const text = SPEC_EXAMPLE_YAML.replace("agent: team/relecteur", "agent: [team/relecteur, team/analyste-ao]");
    expect(activity(text, "relire")?.agent).toEqual(["team/relecteur", "team/analyste-ao"]);
  });

  it("resolves an entry naming a team agent as that team agent, not one to create", () => {
    const text = SPEC_EXAMPLE_YAML.replace(
      "agents:\n",
      "agents:\n  - { key: reviewer, name: Relecteur, mission: Relit, team_agent: relecteur }\n",
    );
    const specs = definitionOf(text).agents;
    expect(specs.find((spec) => spec.key === "reviewer")?.team_agent).toBe("relecteur");
    const known = { ref: "team/relecteur", display_name: "Relecteur équipe", origin: "team" as const };
    expect(resolveAgent("process/reviewer", { "team/relecteur": known }, specs)).toBe(known);
    expect(resolveAgent("process/reviewer", {}, specs).origin).toBe("team");
    expect(resolveAgent("process/juriste_ccap", {}, specs).origin).toBe("to_create");
  });

  it("reports a syntax error with its line", () => {
    const result = parseProcessYaml("schema: 2\nkey: x\nphases:\n  - key: a\n   name: b\n");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.line).toBe(5);
  });

  it("refuses a document that is not a mapping", () => {
    expect(parseProcessYaml("- a\n- b\n").ok).toBe(false);
  });
});

describe("flowColumns", () => {
  it("puts a checkpoint where its phases converge, and parallel steps in one column", () => {
    const columns = flowColumns(definitionOf(SPEC_EXAMPLE_YAML)).map((column) => column.map((item) => item.key));
    expect(columns).toEqual([["qualification"], ["go_no_go"], ["memoire", "chiffrage"], ["revue_offre"], ["depot"]]);
  });
});

describe("checkpoints between activities", () => {
  it("reads them on a phase and an activity, and lists them all with the work holding them", () => {
    const definition = definitionOf(NESTED_CHECKPOINTS_EXAMPLE_YAML);
    const [phase] = definition.phases;
    expect(definition.checkpoints).toEqual([]);
    expect(phase.checkpoints.map((item) => item.key)).toEqual(["bko", "bbr"]);
    expect(phase.checkpoints[0]).toMatchObject({ by: ["board"], needs: ["response_strategy"] });
    expect(phase.checkpoints[1].deliverables.map((item) => item.key)).toEqual(["bbr_minutes"]);
    expect(phase.activities[1].checkpoints.map((item) => item.key)).toEqual(["qa"]);
    // An activity may come after a checkpoint beside it.
    expect(phase.activities[2].needs).toEqual(["bbr"]);
    expect(phase.activities[0].checkpoints).toEqual([]);
    // Between phases first, then in process order, each with its path, the phase first.
    expect(checkpointItems(definition).map((item) => [item.checkpoint.key, item.path.map((work) => work.key)])).toEqual(
      [
        ["bko", ["prepare_bid"]],
        ["bbr", ["prepare_bid"]],
        ["qa", ["prepare_bid", "write_offer"]],
      ],
    );
    expect(checkpointItems(definitionOf(SPEC_EXAMPLE_YAML)).map((item) => item.path)).toEqual([[], []]);
  });

  it("edits them as the checkpoints between phases: keys, deliverables and what they require", () => {
    const nestedCheckpoint = (text: string, key: string) =>
      definitionOf(text).phases[0].activities[1].checkpoints.find((item) => item.key === key);
    // Removing a deliverable leaves no `requires` naming it, at any level.
    const requiring = NESTED_CHECKPOINTS_EXAMPLE_YAML.replace(
      "{ key: technical, name: Offre technique }",
      "{ key: technical, name: Offre technique, deliverables: [{ key: tech_doc, name: Mémoire technique }] }",
    ).replace("needs: [technical, pricing] }", "needs: [technical, pricing], requires: [tech_doc] }");
    expect(nestedCheckpoint(requiring, "qa")?.requires).toEqual(["tech_doc"]);
    const removed = removeDeliverable(requiring, "technical", "tech_doc");
    expect(removed).not.toContain("tech_doc");
    expect(nestedCheckpoint(removed, "qa")?.requires).toEqual([]);
    // A checkpoint between activities produces deliverables, removed like any other.
    const [phase] = definitionOf(removeDeliverable(NESTED_CHECKPOINTS_EXAMPLE_YAML, "bbr", "bbr_minutes")).phases;
    expect(phase.checkpoints[1].deliverables).toEqual([]);
    // A new checkpoint never takes the key of one between activities.
    const taken = NESTED_CHECKPOINTS_EXAMPLE_YAML.replace("key: qa,", "key: prepare_bid_review,").replace(
      "needs: [qa]",
      "needs: [prepare_bid_review]",
    );
    expect(definitionOf(addCheckpoint(taken, "prepare_bid", "Revue")).checkpoints.map((item) => item.key)).toEqual([
      "prepare_bid_review_2",
    ]);
  });

  it("adds, removes and sets the deciders of a checkpoint between activities, repointing the work after it", () => {
    const work = (text: string, key: string) =>
      workItems(definitionOf(text)).find((item) => item.work.key === key)?.work;
    // Added after an activity: the activity that needed it now needs the checkpoint.
    const ordered = NESTED_CHECKPOINTS_EXAMPLE_YAML.replace("needs: [qa] }", "needs: [technical] }");
    const added = addCheckpoint(ordered, "technical", "Relecture technique");
    expect(work(added, "write_offer")?.checkpoints.map((item) => [item.key, item.needs])).toEqual([
      ["qa", ["technical", "pricing"]],
      ["technical_review", ["technical"]],
    ]);
    expect(work(added, "review")?.needs).toEqual(["technical_review"]);
    // A work without checkpoints yet gets its list after its activities.
    const first = addCheckpoint(SPEC_EXAMPLE_YAML, "verifier_ccap", "Revue juridique");
    expect(work(first, "depot")?.checkpoints.map((item) => item.key)).toEqual(["verifier_ccap_review"]);
    expect(first).toMatch(/activities:[\s\S]*deposer[\s\S]*\n    checkpoints:\n/);
    // Removed: the work that needed it needs what it needed again.
    const removed = removeCheckpoint(added, "technical_review");
    expect(work(removed, "review")?.needs).toEqual(["technical"]);
    expect(work(removed, "write_offer")?.checkpoints.map((item) => item.key)).toEqual(["qa"]);
    const bbr = removeCheckpoint(NESTED_CHECKPOINTS_EXAMPLE_YAML, "bbr");
    expect(work(bbr, "finalize")?.needs).toEqual(["write_offer"]);
    expect(bbr).not.toContain("bbr_minutes");
    // The last one gone, its list goes too.
    expect(removeCheckpoint(NESTED_CHECKPOINTS_EXAMPLE_YAML, "qa")).not.toMatch(/\n {8}checkpoints:/);
    // Its deciders.
    const by = setCheckpointBy(NESTED_CHECKPOINTS_EXAMPLE_YAML, "qa", ["board"]);
    expect(work(by, "write_offer")?.checkpoints[0].by).toEqual(["board"]);
    expect(work(setCheckpointBy(NESTED_CHECKPOINTS_EXAMPLE_YAML, "bko", []), "prepare_bid")?.checkpoints[0].by).toEqual(
      [],
    );
  });

  it("repoints the work after a checkpoint in place, keeping order and comments, and back", () => {
    const text = `schema: 2
key: t
name: T
phases:
  - key: p
    name: P
    activities:
      - {key: a, name: A}
      - {key: b, name: B, needs: [x, a, y]} # b waits for a
      - key: c
        name: C
        needs:
          - a # c waits for a too
          - z
`;
    const added = addCheckpoint(text, "a", "Revue");
    const needsOf = (yaml: string, key: string) =>
      workItems(definitionOf(yaml)).find((item) => item.work.key === key)?.work.needs;
    // Every activity that needed it now needs the checkpoint, at the same place.
    expect(needsOf(added, "b")).toEqual(["x", "a_review", "y"]);
    expect(needsOf(added, "c")).toEqual(["a_review", "z"]);
    expect(added).toContain("- a_review # c waits for a too");
    // Removed, everything is as written.
    expect(removeCheckpoint(added, "a_review")).toBe(text);
  });

  it("repoints onto several needs without repeating one, after a parallel column", () => {
    // QA needs the two parallel offers: removed, the review needs both, once each.
    const twice = NESTED_CHECKPOINTS_EXAMPLE_YAML.replace("needs: [qa] }", "needs: [qa, pricing] }");
    const removed = removeCheckpoint(twice, "qa");
    expect(workItems(definitionOf(removed)).find((item) => item.work.key === "review")?.work.needs).toEqual([
      "technical",
      "pricing",
    ]);
  });

  it("places, edits and removes a checkpoint under an activity two levels down", () => {
    const text = `schema: 2
key: t
name: T
phases:
  - key: p
    name: P
    activities:
      - key: a1
        name: A1
        activities:
          - key: a2
            name: A2
            activities:
              - {key: x, name: X}
              - {key: y, name: Y, needs: [x]}
`;
    const holder = (yaml: string) => workItems(definitionOf(yaml)).find((item) => item.work.key === "a2")!.work;
    const added = addCheckpoint(text, "x", "Contrôle");
    expect(holder(added).checkpoints.map((item) => [item.key, item.needs])).toEqual([["x_review", ["x"]]]);
    expect(holder(added).activities[1].needs).toEqual(["x_review"]);
    expect(holder(setCheckpointBy(added, "x_review", ["lead"])).checkpoints[0].by).toEqual(["lead"]);
    expect(removeCheckpoint(added, "x_review")).toBe(text);
  });

  it("lays a work's activities and checkpoints in columns, as the phases", () => {
    const [phase] = definitionOf(NESTED_CHECKPOINTS_EXAMPLE_YAML).phases;
    const keys = (columns: { key: string }[][]) => columns.map((column) => column.map((item) => item.key));
    expect(keys(activityColumns(phase))).toEqual([
      ["response_strategy"],
      ["bko"],
      ["write_offer"],
      ["bbr"],
      ["finalize"],
    ]);
    expect(keys(activityColumns(phase.activities[1]))).toEqual([["technical", "pricing"], ["qa"], ["review"]]);
  });
});

describe("work items", () => {
  it("reads nested activities, a phase without activities and the new texts", () => {
    const definition = definitionOf(NESTED_EXAMPLE_YAML);
    expect(definition.guidance).toContain("Every decision");
    expect(definition.roles[0].guidance).toBe("Owns the capture plan.");
    const [qualify, submit] = definition.phases;
    expect(qualify.owner).toBe("capture_lead");
    expect(qualify.activities[0].contributors).toEqual(["capture_lead"]);
    expect(qualify.activities[0].activities.map((item) => item.key)).toEqual(["map_people", "meet"]);
    expect(qualify.activities[0].activities[1].needs).toEqual(["map_people"]);
    expect(qualify.activities[1]).toMatchObject({ required: false, guidance: "Thirty minutes, every two weeks." });
    expect(submit).toMatchObject({ agent: ["team/submitter"], activities: [] });
    expect(submit.deliverables.map((item) => item.key)).toEqual(["offer"]);
  });

  it("numbers every phase and activity in YAML order, depth first", () => {
    const items = workItems(definitionOf(NESTED_EXAMPLE_YAML));
    expect(items.map((item) => `${item.number} ${item.work.key}`)).toEqual([
      "1 qualify",
      "1.1 customer",
      "1.1.1 map_people",
      "1.1.2 meet",
      "1.2 review",
      "2 submit",
    ]);
    expect(items.find((item) => item.work.key === "meet")?.ancestors.map((work) => work.key)).toEqual([
      "qualify",
      "customer",
    ]);
    const numbers = new Map(workItems(definitionOf(SPEC_EXAMPLE_YAML)).map((item) => [item.work.key, item.number]));
    expect(numbers.get("analyser_dce")).toBe("1.1");
    expect(numbers.get("chiffrage")).toBe("3");
    expect(numbers.get("relire")).toBe("4.2");
  });

  it("edits nested activities and a phase without activities", () => {
    const withoutChart = removeDeliverable(NESTED_EXAMPLE_YAML, "map_people", "org_chart");
    expect(withoutChart).not.toContain("org_chart");
    const withoutAgent = removeAgentRef(NESTED_EXAMPLE_YAML, "submit", "team/submitter");
    expect(phase(withoutAgent, "submit")?.agent).toEqual([]);
  });
});

describe("edit helpers", () => {
  it("leaves an untouched document byte for byte", () => {
    expect(setCheckpointBy(SPEC_EXAMPLE_YAML, "missing", [])).toBe(SPEC_EXAMPLE_YAML);
  });

  it("keeps comments and key order", () => {
    const next = setCheckpointBy(SPEC_EXAMPLE_YAML, "go_no_go", ["chef_offre"]);
    expect(next).toContain("agent: process/juriste_ccap # spécifié ci-dessus");
    expect(next.split("\n").length).toBe(SPEC_EXAMPLE_YAML.split("\n").length);
    expect(checkpoint(next, "go_no_go")?.by).toEqual(["chef_offre"]);
  });

  it("adds a checkpoint right after a phase: the phases after it wait for the checkpoint", () => {
    const next = addCheckpoint(SPEC_EXAMPLE_YAML, "memoire", "Revue du mémoire");
    expect(checkpoint(next, "memoire_review")).toMatchObject({ name: "Revue du mémoire", needs: ["memoire"], by: [] });
    expect(phase(next, "depot")?.needs).toEqual(["revue_offre"]);
    expect(checkpoint(next, "revue_offre")?.needs).toEqual(["memoire", "chiffrage"]);
    // A phase that needed it directly needs the new checkpoint instead; the key stays unique.
    const first = addCheckpoint(SPEC_EXAMPLE_YAML, "depot", "Bilan");
    expect(checkpoint(first, "depot_review")?.needs).toEqual(["depot"]);
    const twice = addCheckpoint(addCheckpoint(first, "depot", "Autre"), "depot", "Encore");
    expect(definitionOf(twice).checkpoints.map((item) => item.key)).toContain("depot_review_3");
    const reordered = addCheckpoint(
      SPEC_EXAMPLE_YAML.replace("needs: [revue_offre]", "needs: [chiffrage]"),
      "chiffrage",
      "Prix",
    );
    expect(phase(reordered, "depot")?.needs).toEqual(["chiffrage_review"]);
    expect(addCheckpoint(SPEC_EXAMPLE_YAML, "missing", "Autre")).toBe(SPEC_EXAMPLE_YAML);
  });

  it("sets the deciders: one as a scalar, several as a list, none removes `by`", () => {
    const one = setCheckpointBy(SPEC_EXAMPLE_YAML, "revue_offre", ["expert"]);
    expect(one).toContain("    by: expert\n");
    expect(checkpoint(one, "revue_offre")?.by).toEqual(["expert"]);
    const many = setCheckpointBy(SPEC_EXAMPLE_YAML, "go_no_go", ["direction", "expert"]);
    expect(many).toContain("by: [direction, expert]");
    expect(checkpoint(many, "go_no_go")?.by).toEqual(["direction", "expert"]);
    const none = setCheckpointBy(SPEC_EXAMPLE_YAML, "go_no_go", []);
    expect(checkpoint(none, "go_no_go")?.by).toEqual([]);
    expect(setCheckpointBy(SPEC_EXAMPLE_YAML, "depot", ["expert"])).toBe(SPEC_EXAMPLE_YAML);
  });

  it("removes a checkpoint: the phases after it need its phases again", () => {
    const next = removeCheckpoint(SPEC_EXAMPLE_YAML, "revue_offre");
    expect(checkpoint(next, "revue_offre")).toBeUndefined();
    expect(phase(next, "depot")?.needs).toEqual(["memoire", "chiffrage"]);
    const both = removeCheckpoint(next, "go_no_go");
    expect(definitionOf(both).checkpoints).toEqual([]);
    expect(both).not.toContain("checkpoints:");
    expect(phase(both, "memoire")?.needs).toEqual(["qualification"]);
    expect(removeCheckpoint(SPEC_EXAMPLE_YAML, "depot")).toBe(SPEC_EXAMPLE_YAML);
  });

  it("removes an agent ref, collapsing a list to a scalar then dropping the key", () => {
    const list = SPEC_EXAMPLE_YAML.replace("agent: team/relecteur", "agent: [team/relecteur, team/analyste-ao]");
    const one = removeAgentRef(list, "relire", "team/relecteur");
    expect(one).toContain("        agent: team/analyste-ao\n");
    const none = removeAgentRef(one, "relire", "team/analyste-ao");
    expect(activity(none, "relire")?.agent).toEqual([]);
    expect(none).not.toMatch(/relire[\s\S]*agent: team\/analyste-ao/);
    expect(removeAgentRef(SPEC_EXAMPLE_YAML, "relire", "team/unknown")).toBe(SPEC_EXAMPLE_YAML);
  });

  it("removes a deliverable and the references to it", () => {
    const next = removeDeliverable(SPEC_EXAMPLE_YAML, "rediger", "memoire");
    const definition = definitionOf(next);
    expect(activity(next, "rediger")?.deliverables).toEqual([]);
    expect(activity(next, "relire")?.updates).toEqual([]);
    expect(activity(next, "deposer")?.inputs).toEqual(["deliverable:offre_financiere"]);
    expect(checkpoint(next, "revue_offre")?.requires).toEqual(["offre_financiere"]);
    expect(definition.completion?.deliverables).toEqual(["synthese_dce", "offre_financiere"]);
    expect(next).toContain("# spécifié ci-dessus");
    // Removing a checkpoint removes the references to its own deliverables too.
    const required = SPEC_EXAMPLE_YAML.replace(
      "deliverables: [synthese_dce, memoire, offre_financiere]",
      "deliverables: [synthese_dce, memoire, offre_financiere, cr_revue]",
    );
    const withoutReview = definitionOf(removeCheckpoint(required, "revue_offre"));
    expect(withoutReview.completion?.deliverables).toEqual(["synthese_dce", "memoire", "offre_financiere"]);
    // A checkpoint's own deliverable goes the same way.
    expect(
      checkpoint(removeDeliverable(SPEC_EXAMPLE_YAML, "revue_offre", "cr_revue"), "revue_offre")?.deliverables,
    ).toEqual([]);
  });

  it("edits a phase without changing its key, dependencies, comments or nested work", () => {
    const next = applyProcessEdit(SPEC_EXAMPLE_YAML, {
      kind: "set_step_details",
      key: "qualification",
      name: "  Analyse : décision #1  ",
      description: "",
    });
    const expected = definitionOf(SPEC_EXAMPLE_YAML);
    expected.phases[0].name = "Analyse : décision #1";
    expected.phases[0].description = undefined;
    expect(definitionOf(next)).toEqual(expected);
    expect(next).toContain("# spécifié ci-dessus");
    expect(next).not.toContain("Décider si l'on répond");
  });

  it.each(["map_people", "review"])("can add a multiline description to %s", (key) => {
    const details = { name: "Réunion", description: "Première ligne\nDeuxième ligne" };
    const next = applyProcessEdit(NESTED_EXAMPLE_YAML, { kind: "set_step_details", key, ...details });
    const expected = definitionOf(NESTED_EXAMPLE_YAML);
    const step = [...workItems(expected).map((item) => item.work), ...expected.checkpoints].find(
      (step) => step.key === key,
    )!;
    Object.assign(step, details);
    expect(definitionOf(next)).toEqual(expected);
  });

  it("ignores an empty title or an unknown step", () => {
    const edit = { kind: "set_step_details", key: "qualification", name: " ", description: "" } as const;
    expect(applyProcessEdit(SPEC_EXAMPLE_YAML, edit)).toBe(SPEC_EXAMPLE_YAML);
    expect(applyProcessEdit(SPEC_EXAMPLE_YAML, { ...edit, key: "unknown", name: "New" })).toBe(SPEC_EXAMPLE_YAML);
  });

  it("appends phases after every terminal branch, or in parallel", () => {
    const source = addCheckpoint(NESTED_EXAMPLE_YAML, "submit", "Approved");
    const add = { kind: "add_work", name: "Debrief", description: "Review", parallel: false } as const;
    const appended = definitionOf(applyProcessEdit(source, add)).phases[2]!;
    expect(appended).toMatchObject({ name: "Debrief", description: "Review", needs: ["submit_review"] });
    expect(definitionOf(applyProcessEdit(source, { ...add, parallel: true })).phases[2]?.needs).toEqual([]);
  });

  it("keeps a leaf's resources on its first activity and chains a second one", () => {
    const add = { kind: "add_work", name: "First", parentKey: "submit", description: "", parallel: false } as const;
    const next = applyProcessEdit(NESTED_EXAMPLE_YAML, add);
    const parent = phase(next, "submit")!;
    expect(parent.agent).toEqual([]);
    expect(parent.deliverables).toEqual([]);
    expect(parent.activities[0].agent).toEqual(["team/submitter"]);
    expect(parent.activities[0].deliverables[0].key).toBe("offer");
    const activities = phase(applyProcessEdit(next, { ...add, name: "Second" }), "submit")!.activities;
    expect(activities[1].needs).toEqual([activities[0].key]);
    expect(activities[0].key).not.toBe(activities[1].key);
  });

  it("removes a branch, preserves unrelated work and cleans up its output references", () => {
    const next = applyProcessEdit(SPEC_EXAMPLE_YAML, { kind: "remove_work", key: "memoire" });
    expect(phase(next, "memoire")).toBeUndefined();
    expect(checkpoint(next, "revue_offre")?.needs).not.toContain("memoire");
    expect(checkpoint(next, "revue_offre")?.requires).not.toContain("memoire");
    expect(definitionOf(next).completion?.deliverables).not.toContain("memoire");
    expect(phase(next, "chiffrage")).toEqual(phase(SPEC_EXAMPLE_YAML, "chiffrage"));
    expect(next).toContain("# spécifié ci-dessus");
  });

  it("reconnects nested work and lets a phase return to a leaf", () => {
    const source = "phases: [{key: p, name: P, activities: [{key: a}, {key: b, needs: [a]}, {key: c, needs: [b]}]}]";
    const next = applyProcessEdit(source, { kind: "remove_work", key: "b" });
    expect(activity(next, "c")?.needs).toEqual(["a"]);
    const leaf = applyProcessEdit(SPEC_EXAMPLE_YAML, { kind: "remove_work", key: "analyser_dce" });
    expect(phase(leaf, "qualification")?.activities).toEqual([]);
    expect(checkpoint(leaf, "go_no_go")?.requires).toEqual([]);
    expect(applyProcessEdit(source, { kind: "remove_work", key: "p" })).toBe(source);
  });

  it("applies a view edit through the dispatcher", () => {
    const next = applyProcessEdit(SPEC_EXAMPLE_YAML, {
      kind: "set_checkpoint_by",
      checkpointKey: "revue_offre",
      roleKeys: ["expert"],
    });
    expect(checkpoint(next, "revue_offre")?.by).toEqual(["expert"]);
  });

  it("leaves invalid YAML untouched", () => {
    const broken = "phases:\n  - key: a\n   name: b\n";
    expect(setCheckpointBy(broken, "a", ["x"])).toBe(broken);
  });
});

describe("activity placement", () => {
  const flow = `phases:
  - key: phase
    name: Prepare
    activities:
      - {key: a, name: Read}
      - {key: b, name: Review, needs: [a]}
      - {key: c, name: Price, needs: [a]}
      - {key: d, name: Submit, needs: [b, c]}
      - {key: e, name: Notes, agent: team/notes} # preserve
`;
  const add = { kind: "add_work", parentKey: "phase", name: "Check", description: "" } as const;
  const move = { kind: "set_step_details", key: "e", name: "Notes", description: "" } as const;

  it("places new and existing activities directly below the chosen card in its column", () => {
    for (const change of [add, move]) {
      const next = applyProcessEdit(flow, { ...change, position: { mode: "below", key: "b" } });
      const phase = definitionOf(next).phases[0];
      const columns = activityColumns(phase);
      expect(columns[1].map((s) => s.key)).toEqual(["b", phase.activities[2].key, "c"]);
      expect(phase.activities[2]).toMatchObject({ name: change.name, needs: ["a"] });
      expect(activity(next, "e")?.agent).toEqual(["team/notes"]);
      expect(next).toContain("# preserve");
      expect(activity(next, "d")?.needs).toEqual(["b", "c"]);
    }
  });

  it("selects several prerequisites, or removes them to return to the first column", () => {
    const next = applyProcessEdit(flow, { ...add, position: { mode: "after", keys: ["b", "e"] } });
    const added = definitionOf(next).phases[0].activities[5];
    expect(added.needs).toEqual(["b", "e"]);
    const first = applyProcessEdit(next, { ...move, key: added.key, position: { mode: "first" } });
    expect(activityColumns(definitionOf(first).phases[0])[0].map((s) => s.key)).toContain(added.key);
    expect(activity(first, added.key)?.needs).toEqual([]);
  });

  it("keeps activity numbering in dependency order after moving behind a later sibling", () => {
    const next = applyProcessEdit(flow, { ...move, key: "b", position: { mode: "after", keys: ["e"] } });
    const keys = definitionOf(next).phases[0].activities.map((a) => a.key);
    expect(keys.indexOf("e")).toBeLessThan(keys.indexOf("b"));
    expect(keys.indexOf("b")).toBeLessThan(keys.indexOf("d"));
    expect(activity(next, "d")?.needs).toEqual(["b", "c"]);
  });

  it("rejects cross-level targets, self-dependencies and cycles through checkpoints", () => {
    for (const key of ["review", "qa", "technical", "finalize"]) {
      expect(
        applyProcessEdit(NESTED_CHECKPOINTS_EXAMPLE_YAML, {
          ...move,
          key: "technical",
          position: { mode: "after", keys: [key] },
        }),
      ).toBe(NESTED_CHECKPOINTS_EXAMPLE_YAML);
    }
    const next = applyProcessEdit(NESTED_CHECKPOINTS_EXAMPLE_YAML, {
      ...add,
      parentKey: "write_offer",
      position: { mode: "after", keys: ["qa"] },
    });
    expect(workItems(definitionOf(next)).find((item) => item.work.name === "Check")?.work.needs).toEqual(["qa"]);
  });
});

describe("checkpoints in a row", () => {
  const text = `schema: 2
key: t
name: T
phases:
  - {key: capture, name: Capture}
  - {key: bid, name: Bid, needs: [gate]}
checkpoints:
  - {key: review, name: Capture review, needs: [capture]}
  - {key: gate, name: Gate 0, needs: [review]}
`;

  it("draws a checkpoint after the checkpoint it needs", () => {
    expect(flowColumns(definitionOf(text)).map((column) => column.map((step) => step.key))).toEqual([
      ["capture"],
      ["review"],
      ["gate"],
      ["bid"],
    ]);
  });

  it("adds a checkpoint after a checkpoint, before what came after it", () => {
    const added = definitionOf(addCheckpoint(text, "review", "Legal"));
    const needs = Object.fromEntries(added.checkpoints.map((checkpoint) => [checkpoint.key, checkpoint.needs]));
    expect(needs).toEqual({ review: ["capture"], gate: ["review_review"], review_review: ["review"] });
  });

  it("removes a checkpoint: the checkpoint after it needs what it needed", () => {
    const removed = definitionOf(removeCheckpoint(text, "review"));
    expect(removed.checkpoints).toEqual([expect.objectContaining({ key: "gate", needs: ["capture"] })]);
    expect(removed.phases[1].needs).toEqual(["gate"]);
  });
});

it("keeps a nested priority across renaming and recoloring and protects assigned levels", () => {
  const high = { key: "high", name: "Haute", color: "#cc3344" };
  const lower = { key: "normal", name: "Normale", color: "#125ddb" };
  const levels = [high, lower];
  const initial = applyProcessEdit(NESTED_EXAMPLE_YAML, { kind: "set_priorities", levels });
  expect(definitionOf(initial).priorities).toEqual(levels);
  const edit = { kind: "set_step_details", key: "meet", name: "Meet them", description: "" } as const;
  const assigned = applyProcessEdit(initial, { ...edit, priority: "high" });
  const revised = [{ ...high, name: "Urgente", color: "#cba123" }, lower];
  const after = applyProcessEdit(assigned, { kind: "set_priorities", levels: revised });
  expect(definitionOf(after).priorities).toEqual(revised);
  expect(workItems(definitionOf(after)).find(({ work }) => work.key === "meet")?.work).toMatchObject({
    priority: "high",
    agent: ["team/notes"],
    needs: ["map_people"],
  });
  expect(applyProcessEdit(after, { kind: "set_priorities", levels: [] })).toBe(after);
  const unassigned = applyProcessEdit(after, { ...edit, priority: "" });
  const removed = applyProcessEdit(unassigned, { kind: "set_priorities", levels: [] });
  expect(definitionOf(removed)).toEqual(definitionOf(NESTED_EXAMPLE_YAML));
});
