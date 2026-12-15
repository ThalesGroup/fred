// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

// The process YAML is the single source: the Vue tab reads it through
// `parseProcessYaml` and writes it back through the edit helpers below, which
// work on the YAML Document so comments, key order and flow style survive.
// Business rules (references, cycles, limits) are the server's validation;
// this parser only gives the view a typed shape to draw.

import { isMap, isScalar, isSeq, parseDocument, type Document, YAMLMap, YAMLSeq } from "yaml";
import type { ResolvedProcessAgent } from "./processTypes";

export interface ProcessRole {
  key: string;
  name: string;
  description?: string;
}

export interface ProcessExpectedDocument {
  key: string;
  name: string;
  description?: string;
}

export interface ProcessAgentSpec {
  key: string;
  name: string;
  mission?: string;
  /** What the process expects from the agent; its instructions are written from it. */
  brief?: string;
  /** Logical name of an existing team agent, added to the project instead of created. */
  team_agent?: string;
  instructions?: string;
  skills: string[];
  knowledge?: string;
}

export interface ProcessDeliverable {
  key: string;
  name: string;
  description?: string;
}

/** A named decision point at a phase's exit: Go, Go with conditions or No-Go. */
export interface ProcessCheckpoint {
  name: string;
  /** Decider roles; empty means any writer of the project. One role or a list in the YAML. */
  by: string[];
  criteria: string[];
  requires: string[];
}

export interface ProcessActivity {
  key: string;
  name: string;
  description?: string;
  review_by?: string;
  /** `agent` accepts a string or a list in the YAML; always a list here. */
  agent: string[];
  /** Declared inputs narrow what the activity receives; empty means every validated
   *  upstream deliverable and expected document, computed by the server. */
  inputs: string[];
  deliverables: ProcessDeliverable[];
  updates: string[];
  context?: string;
  required: boolean;
}

export interface ProcessPhase {
  key: string;
  name: string;
  description?: string;
  needs: string[];
  context?: string;
  optional: boolean;
  checkpoint?: ProcessCheckpoint;
  activities: ProcessActivity[];
}

export interface ProcessCompletion {
  by?: string;
  criteria: string[];
  deliverables: string[];
}

export interface ProcessDefinition {
  schema: number;
  key: string;
  name: string;
  description?: string;
  roles: ProcessRole[];
  expected: ProcessExpectedDocument[];
  agents: ProcessAgentSpec[];
  phases: ProcessPhase[];
  completion?: ProcessCompletion;
}

export interface ProcessYamlError {
  message: string;
  /** 1-based line, when the parser knows it. */
  line?: number;
}

/** `definition` when the YAML reads, else `error` (one or the other; `ok` says which). */
export interface ProcessParseResult {
  ok: boolean;
  definition?: ProcessDefinition;
  error?: ProcessYamlError;
}

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
const asList = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const asText = (value: unknown): string | undefined =>
  typeof value === "string" ? value : typeof value === "number" ? String(value) : undefined;
const asTexts = (value: unknown): string[] =>
  asList(value)
    .map(asText)
    .filter((item): item is string => item !== undefined);
const oneOrMany = (value: unknown): string[] => {
  const one = asText(value);
  return one === undefined ? asTexts(value) : [one];
};
const named = (value: unknown) => {
  const item = asRecord(value);
  return { key: asText(item.key) ?? "", name: asText(item.name) ?? asText(item.key) ?? "", item };
};

function toActivity(value: unknown): ProcessActivity {
  const { key, name, item } = named(value);
  const agent = oneOrMany(item.agent);
  return {
    key,
    name,
    description: asText(item.description),
    review_by: asText(item.review_by),
    agent,
    inputs: asTexts(item.inputs),
    deliverables: asList(item.deliverables).map((entry) => {
      const deliverable = named(entry);
      return { key: deliverable.key, name: deliverable.name, description: asText(deliverable.item.description) };
    }),
    updates: asTexts(item.updates),
    context: asText(item.context),
    required: item.required !== false,
  };
}

function toPhase(value: unknown): ProcessPhase {
  const { key, name, item } = named(value);
  const checkpoint = item.checkpoint === undefined || item.checkpoint === null ? undefined : asRecord(item.checkpoint);
  return {
    key,
    name,
    description: asText(item.description),
    needs: asTexts(item.needs),
    context: asText(item.context),
    optional: item.optional === true,
    checkpoint: checkpoint && {
      name: asText(checkpoint.name) ?? "",
      by: oneOrMany(checkpoint.by),
      criteria: asTexts(checkpoint.criteria),
      requires: asTexts(checkpoint.requires),
    },
    activities: asList(item.activities).map(toActivity),
  };
}

/** Parses a process YAML into the typed shape the views draw. */
export function parseProcessYaml(text: string): ProcessParseResult {
  const document = parseDocument(text);
  const [first] = document.errors;
  if (first) {
    const line = first.linePos?.[0]?.line;
    return { ok: false, error: { message: first.message.split("\n")[0], line } };
  }
  const root = document.toJS() as unknown;
  if (!root || typeof root !== "object" || Array.isArray(root)) {
    return { ok: false, error: { message: "The process must be a YAML mapping.", line: 1 } };
  }
  const data = asRecord(root);
  const completion = data.completion === undefined ? undefined : asRecord(data.completion);
  return {
    ok: true,
    definition: {
      schema: typeof data.schema === "number" ? data.schema : 0,
      key: asText(data.key) ?? "",
      name: asText(data.name) ?? "",
      description: asText(data.description),
      roles: asList(data.roles).map((entry) => {
        const role = named(entry);
        return { key: role.key, name: role.name, description: asText(role.item.description) };
      }),
      expected: asList(data.expected).map((entry) => {
        const expected = named(entry);
        return { key: expected.key, name: expected.name, description: asText(expected.item.description) };
      }),
      agents: asList(data.agents).map((entry) => {
        const agent = named(entry);
        return {
          key: agent.key,
          name: agent.name,
          mission: asText(agent.item.mission),
          brief: asText(agent.item.brief),
          team_agent: asText(agent.item.team_agent),
          instructions: asText(agent.item.instructions),
          skills: asTexts(agent.item.skills),
          knowledge: asText(agent.item.knowledge),
        };
      }),
      phases: asList(data.phases).map(toPhase),
      completion: completion && {
        by: asText(completion.by),
        criteria: asTexts(completion.criteria),
        deliverables: asTexts(completion.deliverables),
      },
    },
  };
}

/**
 * Phases grouped in columns, left to right: a phase sits one column after the
 * furthest phase it needs, so phases in the same column run in parallel.
 * Unknown needs and cycles are ignored here (the server reports them).
 */
export function phaseColumns(definition: ProcessDefinition): ProcessPhase[][] {
  const byKey = new Map(definition.phases.map((phase) => [phase.key, phase]));
  const depth = new Map<string, number>();
  const visit = (phase: ProcessPhase, trail: Set<string>): number => {
    const known = depth.get(phase.key);
    if (known !== undefined) return known;
    trail.add(phase.key);
    let level = 0;
    for (const need of phase.needs) {
      const parent = byKey.get(need);
      if (parent && !trail.has(need)) level = Math.max(level, visit(parent, trail) + 1);
    }
    trail.delete(phase.key);
    depth.set(phase.key, level);
    return level;
  };
  const columns: ProcessPhase[][] = [];
  for (const phase of definition.phases) {
    const level = visit(phase, new Set());
    (columns[level] ??= []).push(phase);
  }
  return columns.filter(Boolean);
}

/**
 * Each activity's number, "phase.activity" in YAML order (1.2 is the second
 * activity of the first phase). A project stays on its process version, so the
 * numbers hold for its whole life; people and agents can use them to point at an
 * activity without its exact name.
 */
export function activityNumbers(definition: ProcessDefinition): Map<string, string> {
  return new Map(
    definition.phases.flatMap((phase, p) =>
      phase.activities.map((activity, a) => [activity.key, `${p + 1}.${a + 1}`] as const),
    ),
  );
}

/** Resolves an activity's agent ref: from the given directory, else a `process/` entry of the YAML. */
export function resolveAgent(
  ref: string,
  directory: Record<string, ResolvedProcessAgent>,
  specs: ProcessAgentSpec[],
): ResolvedProcessAgent {
  const known = directory[ref];
  if (known) return known;
  if (ref.startsWith("process/")) {
    const spec = specs.find((item) => `process/${item.key}` === ref);
    // An existing team agent is added to the project, not created.
    if (spec?.team_agent)
      return (
        directory[`team/${spec.team_agent}`] ?? {
          ref,
          display_name: spec.name,
          description: spec.mission,
          origin: "team",
        }
      );
    if (spec) return { ref, display_name: spec.name, description: spec.mission, origin: "to_create" };
  }
  const [scope, name] = ref.split("/", 2);
  const origin = scope === "organization" || scope === "project" ? scope : "team";
  return { ref, display_name: name ?? ref, origin, missing: true };
}

// ---------------------------------------------------------------------------
// Edits on the YAML Document. Each helper takes the YAML text and returns the
// new text; a target that does not exist leaves the text unchanged.

/** What a name or description edit points at. */
export type ProcessNodeRef =
  | { kind: "process" }
  | { kind: "role"; key: string }
  | { kind: "phase"; key: string }
  | { kind: "activity"; key: string }
  | { kind: "deliverable"; key: string };

/** An edit the Vue tab emits; `applyProcessEdit` turns it into new YAML text. */
export type ProcessViewEdit =
  | { kind: "set_name"; target: ProcessNodeRef; value: string }
  | { kind: "set_description"; target: ProcessNodeRef; value: string }
  | { kind: "add_checkpoint"; phaseKey: string; name: string }
  | { kind: "remove_checkpoint"; phaseKey: string }
  | { kind: "set_checkpoint_by"; phaseKey: string; roleKeys: string[] }
  | { kind: "set_review_by"; activityKey: string; roleKey: string | null }
  | { kind: "remove_agent"; activityKey: string; ref: string }
  | { kind: "remove_deliverable"; activityKey: string; deliverableKey: string };

// No folded long labels. Flow collections are written `[a, b]` / `{key: a}`:
// the library has one padding setting for both, so the first view edit
// normalizes `{ key: a }` written by hand.
const write = (document: Document) => document.toString({ lineWidth: 0, flowCollectionPadding: false });

const mapsOf = (node: unknown): YAMLMap[] => (isSeq(node) ? node.items.filter(isMap) : []);
const keyOf = (map: YAMLMap) => {
  const value = map.get("key");
  return typeof value === "string" ? value : isScalar(value) ? String(value.value) : undefined;
};
const findByKey = (node: unknown, key: string) => mapsOf(node).find((map) => keyOf(map) === key);

function phases(document: Document): YAMLMap[] {
  return mapsOf(document.get("phases"));
}

function activities(document: Document): YAMLMap[] {
  return phases(document).flatMap((phase) => mapsOf(phase.get("activities")));
}

function findNode(document: Document, target: ProcessNodeRef): YAMLMap | undefined {
  switch (target.kind) {
    case "process":
      return isMap(document.contents) ? document.contents : undefined;
    case "role":
      return findByKey(document.get("roles"), target.key);
    case "phase":
      return findByKey(document.get("phases"), target.key);
    case "activity":
      return activities(document).find((map) => keyOf(map) === target.key);
    case "deliverable":
      return activities(document)
        .map((activity) => findByKey(activity.get("deliverables"), target.key))
        .find(Boolean);
  }
}

/** Sets `field`, inserting a new key right after `after` (else at the end). */
function setAfter(document: Document, map: YAMLMap, field: string, value: unknown, after: string) {
  if (map.has(field)) {
    map.set(field, value);
    return;
  }
  const pair = document.createPair(field, value);
  const index = map.items.findIndex((item) => isScalar(item.key) && item.key.value === after);
  if (index < 0) map.items.push(pair);
  else map.items.splice(index + 1, 0, pair);
}

function edit(text: string, change: (document: Document) => boolean): string {
  const document = parseDocument(text);
  if (document.errors.length > 0) return text;
  return change(document) ? write(document) : text;
}

/** Sets a name; an empty name is refused (the key stays required). */
export function setName(text: string, target: ProcessNodeRef, value: string): string {
  const name = value.trim();
  return edit(text, (document) => {
    const node = findNode(document, target);
    if (!node || !name) return false;
    setAfter(document, node, "name", name, "key");
    return true;
  });
}

/** Sets a description, placed after the name; an empty one removes the key. */
export function setDescription(text: string, target: ProcessNodeRef, value: string): string {
  const description = value.trim();
  return edit(text, (document) => {
    const node = findNode(document, target);
    if (!node) return false;
    if (!description) return node.delete("description");
    setAfter(document, node, "description", description, "name");
    return true;
  });
}

/** Adds a checkpoint at a phase's exit, after its activities; an existing one is kept. */
export function addCheckpoint(text: string, phaseKey: string, name: string): string {
  const checkpointName = name.trim();
  return edit(text, (document) => {
    const phase = findByKey(document.get("phases"), phaseKey);
    if (!phase || !checkpointName || phase.has("checkpoint")) return false;
    phase.set("checkpoint", document.createNode({ name: checkpointName }, { flow: true }));
    return true;
  });
}

/** Removes a phase's checkpoint: the phase is then validated by any writer. */
export function removeCheckpoint(text: string, phaseKey: string): string {
  return edit(text, (document) => findByKey(document.get("phases"), phaseKey)?.delete("checkpoint") ?? false);
}

/** Sets a checkpoint's decider roles: one is written as a scalar, none removes `by` (any writer). */
export function setCheckpointBy(text: string, phaseKey: string, roleKeys: string[]): string {
  return edit(text, (document) => {
    const checkpoint = findByKey(document.get("phases"), phaseKey)?.get("checkpoint");
    if (!isMap(checkpoint)) return false;
    if (roleKeys.length === 0) return checkpoint.delete("by");
    setAfter(
      document,
      checkpoint,
      "by",
      roleKeys.length === 1 ? roleKeys[0] : document.createNode(roleKeys, { flow: true }),
      "name",
    );
    return true;
  });
}

/** Sets the role that validates an activity; null removes `review_by`. */
export function setReviewBy(text: string, activityKey: string, roleKey: string | null): string {
  return edit(text, (document) => {
    const activity = activities(document).find((map) => keyOf(map) === activityKey);
    if (!activity) return false;
    if (roleKey === null) return activity.delete("review_by");
    activity.set("review_by", roleKey);
    return true;
  });
}

/** Removes one advised agent; a list left with one entry becomes a scalar, an empty one disappears. */
export function removeAgentRef(text: string, activityKey: string, ref: string): string {
  return edit(text, (document) => {
    const activity = activities(document).find((map) => keyOf(map) === activityKey);
    if (!activity) return false;
    const agent: unknown = activity.get("agent", true);
    if (isScalar(agent)) return agent.value === ref ? activity.delete("agent") : false;
    if (!isSeq(agent)) return false;
    const remaining = agent.items.filter((item) => !(isScalar(item) && item.value === ref));
    if (remaining.length === agent.items.length) return false;
    if (remaining.length === 0) activity.delete("agent");
    else if (remaining.length === 1) activity.set("agent", remaining[0]);
    else agent.items = remaining;
    return true;
  });
}

/** Drops every item of a list equal to `value`; an emptied list key is removed. */
function pruneList(map: YAMLMap, field: string, value: string) {
  const list = map.get(field, true);
  if (!isSeq(list)) return;
  (list as YAMLSeq).items = list.items.filter((item) => !(isScalar(item) && item.value === value));
  if (list.items.length === 0) map.delete(field);
}

/**
 * Removes a deliverable and the references to it (inputs, updates, checkpoint
 * requires, completion deliverables), so the view never leaves a dangling key.
 */
export function removeDeliverable(text: string, activityKey: string, deliverableKey: string): string {
  return edit(text, (document) => {
    const activity = activities(document).find((map) => keyOf(map) === activityKey);
    const list = activity?.get("deliverables", true);
    if (!activity || !isSeq(list)) return false;
    const kept = list.items.filter((item) => !(isMap(item) && keyOf(item) === deliverableKey));
    if (kept.length === list.items.length) return false;
    if (kept.length === 0) activity.delete("deliverables");
    else list.items = kept;
    for (const other of activities(document)) {
      pruneList(other, "inputs", `deliverable:${deliverableKey}`);
      pruneList(other, "updates", deliverableKey);
    }
    for (const phase of phases(document)) {
      const checkpoint = phase.get("checkpoint");
      if (isMap(checkpoint)) pruneList(checkpoint, "requires", deliverableKey);
    }
    const completion = document.get("completion");
    if (isMap(completion)) pruneList(completion, "deliverables", deliverableKey);
    return true;
  });
}

/** Applies an edit emitted by the Vue tab. */
export function applyProcessEdit(text: string, change: ProcessViewEdit): string {
  switch (change.kind) {
    case "set_name":
      return setName(text, change.target, change.value);
    case "set_description":
      return setDescription(text, change.target, change.value);
    case "add_checkpoint":
      return addCheckpoint(text, change.phaseKey, change.name);
    case "remove_checkpoint":
      return removeCheckpoint(text, change.phaseKey);
    case "set_checkpoint_by":
      return setCheckpointBy(text, change.phaseKey, change.roleKeys);
    case "set_review_by":
      return setReviewBy(text, change.activityKey, change.roleKey);
    case "remove_agent":
      return removeAgentRef(text, change.activityKey, change.ref);
    case "remove_deliverable":
      return removeDeliverable(text, change.activityKey, change.deliverableKey);
  }
}
