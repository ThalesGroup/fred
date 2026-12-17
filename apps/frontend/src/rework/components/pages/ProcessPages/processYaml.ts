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
  /** Markdown: the role's responsibilities in the process. */
  guidance?: string;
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

/** A decision point of its own, between phases or, inside a phase or an activity,
 *  between its activities: a committee decides Go, Go with conditions or No-Go,
 *  usually once the work it decides on is done but at any time. The work after it
 *  stays locked until a Go. */
export interface ProcessCheckpoint {
  key: string;
  name: string;
  description?: string;
  /** Markdown: how the committee prepares and decides. */
  guidance?: string;
  /** The work it decides on: phases for a checkpoint between phases, else the
   *  activities beside it. */
  needs: string[];
  /** Decider roles; empty means any writer of the project. One role or a list in the YAML. */
  by: string[];
  criteria: string[];
  requires: string[];
  /** What the decision produces, such as its minutes. */
  deliverables: ProcessDeliverable[];
}

/**
 * What a phase and an activity share. A work item with activities is a parent: its
 * status comes from them and it carries no agent, inputs nor deliverables. One
 * without is a leaf, the only kind a person acts on (a phase can be one).
 */
export interface ProcessWork {
  key: string;
  name: string;
  /** One or two sentences for the card. */
  description?: string;
  /** Markdown: the full know-how an agent and a person read before working. */
  guidance?: string;
  /** A phase: the phases and checkpoints before it. An activity: the activities and
   *  checkpoints beside it that come first; an activity is an order to follow, a
   *  checkpoint locks it until a Go. */
  needs: string[];
  /** Role key accountable for the work. */
  owner?: string;
  /** Role keys that take part. */
  contributors: string[];
  /** `agent` accepts a string or a list in the YAML; always a list here. */
  agent: string[];
  /** Declared inputs narrow what the leaf receives; empty means every deliverable of
   *  done work upstream and expected document, computed by the server. */
  inputs: string[];
  deliverables: ProcessDeliverable[];
  /** Reserved, not used yet: read and pruned with its deliverable, shown nowhere. */
  updates: string[];
  /** Two levels at most under a phase. */
  activities: ProcessActivity[];
  /** Checkpoints between its activities; none without activities. */
  checkpoints: ProcessCheckpoint[];
}

export interface ProcessActivity extends ProcessWork {
  required: boolean;
}

export interface ProcessPhase extends ProcessWork {
  optional: boolean;
}

export interface ProcessCompletion {
  criteria: string[];
  deliverables: string[];
}

export interface ProcessDefinition {
  schema: number;
  key: string;
  name: string;
  description?: string;
  /** Markdown: what applies to the whole process. */
  guidance?: string;
  roles: ProcessRole[];
  expected: ProcessExpectedDocument[];
  agents: ProcessAgentSpec[];
  phases: ProcessPhase[];
  checkpoints: ProcessCheckpoint[];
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

function toDeliverables(value: unknown): ProcessDeliverable[] {
  return asList(value).map((entry) => {
    const deliverable = named(entry);
    return { key: deliverable.key, name: deliverable.name, description: asText(deliverable.item.description) };
  });
}

function toWork(item: Record<string, unknown>, key: string, name: string): ProcessWork {
  return {
    key,
    name,
    description: asText(item.description),
    guidance: asText(item.guidance),
    needs: asTexts(item.needs),
    owner: asText(item.owner),
    contributors: asTexts(item.contributors),
    agent: oneOrMany(item.agent),
    inputs: asTexts(item.inputs),
    deliverables: toDeliverables(item.deliverables),
    updates: asTexts(item.updates),
    activities: asList(item.activities).map(toActivity),
    checkpoints: asList(item.checkpoints).map(toCheckpoint),
  };
}

function toActivity(value: unknown): ProcessActivity {
  const { key, name, item } = named(value);
  return { ...toWork(item, key, name), required: item.required !== false };
}

function toPhase(value: unknown): ProcessPhase {
  const { key, name, item } = named(value);
  return { ...toWork(item, key, name), optional: item.optional === true };
}

function toCheckpoint(value: unknown): ProcessCheckpoint {
  const { key, name, item } = named(value);
  return {
    key,
    name,
    description: asText(item.description),
    guidance: asText(item.guidance),
    needs: asTexts(item.needs),
    by: oneOrMany(item.by),
    criteria: asTexts(item.criteria),
    requires: asTexts(item.requires),
    deliverables: toDeliverables(item.deliverables),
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
      guidance: asText(data.guidance),
      roles: asList(data.roles).map((entry) => {
        const role = named(entry);
        return {
          key: role.key,
          name: role.name,
          description: asText(role.item.description),
          guidance: asText(role.item.guidance),
        };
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
      checkpoints: asList(data.checkpoints).map(toCheckpoint),
      completion: completion && {
        criteria: asTexts(completion.criteria),
        deliverables: asTexts(completion.deliverables),
      },
    },
  };
}

/** A step of the flow: a phase, or a checkpoint between phases. */
export type ProcessStep =
  | { kind: "phase"; key: string; phase: ProcessPhase }
  | { kind: "checkpoint"; key: string; checkpoint: ProcessCheckpoint };

/** A step of a phase's or an activity's own flow: an activity, or a checkpoint between activities. */
export type ProcessActivityStep =
  | { kind: "activity"; key: string; activity: ProcessActivity }
  | { kind: "checkpoint"; key: string; checkpoint: ProcessCheckpoint };

/**
 * Items in layers: each one layer after the furthest item it needs among them. Unknown
 * needs and cycles are ignored (the server reports them). The columns of a flow, at
 * every level: the process's phases, a phase's or an activity's activities.
 */
export function layered<T extends { key: string }>(items: T[], needsOf: (item: T) => string[]): T[][] {
  const byKey = new Map(items.map((item) => [item.key, item]));
  const depth = new Map<string, number>();
  const visit = (item: T, trail: Set<string>): number => {
    const known = depth.get(item.key);
    if (known !== undefined) return known;
    trail.add(item.key);
    let level = 0;
    for (const need of needsOf(item)) {
      const before = byKey.get(need);
      if (before && !trail.has(need)) level = Math.max(level, visit(before, trail) + 1);
    }
    trail.delete(item.key);
    depth.set(item.key, level);
    return level;
  };
  const layers: T[][] = [];
  for (const item of items) (layers[visit(item, new Set())] ??= []).push(item);
  return layers.filter(Boolean);
}

/**
 * Phases and checkpoints grouped in columns, left to right: a step sits one column
 * after the furthest step it needs, so a checkpoint stands where its phases converge
 * and steps of one column run in parallel. Unknown needs and cycles are ignored here
 * (the server reports them).
 */
export function flowColumns(definition: ProcessDefinition): ProcessStep[][] {
  const steps: ProcessStep[] = [
    ...definition.phases.map((phase) => ({ kind: "phase" as const, key: phase.key, phase })),
    ...definition.checkpoints.map((checkpoint) => ({ kind: "checkpoint" as const, key: checkpoint.key, checkpoint })),
  ];
  return layered(steps, (step) => (step.kind === "phase" ? step.phase.needs : step.checkpoint.needs));
}

/** A phase's or an activity's activities and checkpoints in columns, as `flowColumns` lays the phases. */
export function activityColumns(work: ProcessWork): ProcessActivityStep[][] {
  const steps: ProcessActivityStep[] = [
    ...work.activities.map((activity) => ({ kind: "activity" as const, key: activity.key, activity })),
    ...work.checkpoints.map((checkpoint) => ({ kind: "checkpoint" as const, key: checkpoint.key, checkpoint })),
  ];
  return layered(steps, (step) => (step.kind === "activity" ? step.activity.needs : step.checkpoint.needs));
}

/** A phase or an activity in its place in the process. */
export interface ProcessWorkItem {
  work: ProcessWork;
  /** `1`, `1.2`, `1.2.1`, in YAML order. A project stays on its process version, so
   *  the numbers hold for its whole life; people and agents use them to point at work. */
  number: string;
  /** The phase it belongs to (itself for a phase). */
  phase: ProcessPhase;
  /** Its parents, the phase first; empty for a phase. */
  ancestors: ProcessWork[];
  /** An optional activity, or one under an optional activity. */
  required: boolean;
}

export const isLeaf = (work: ProcessWork) => work.activities.length === 0;

/** Every phase and activity, depth first in process order. */
export function workItems(definition: ProcessDefinition): ProcessWorkItem[] {
  const items: ProcessWorkItem[] = [];
  const visit = (
    work: ProcessWork,
    number: string,
    phase: ProcessPhase,
    ancestors: ProcessWork[],
    required: boolean,
  ) => {
    items.push({ work, number, phase, ancestors, required });
    work.activities.forEach((activity, index) =>
      visit(activity, `${number}.${index + 1}`, phase, [...ancestors, work], required && activity.required),
    );
  };
  definition.phases.forEach((phase, index) => visit(phase, `${index + 1}`, phase, [], true));
  return items;
}

/** A checkpoint and the work holding it, the phase first; empty between phases. */
export interface ProcessCheckpointItem {
  checkpoint: ProcessCheckpoint;
  path: ProcessWork[];
}

/** Every checkpoint: between phases first, then inside the work in process order, as the server lists them. */
export function checkpointItems(definition: ProcessDefinition): ProcessCheckpointItem[] {
  return [
    ...definition.checkpoints.map((checkpoint) => ({ checkpoint, path: [] })),
    ...workItems(definition).flatMap(({ work, ancestors }) =>
      work.checkpoints.map((checkpoint) => ({ checkpoint, path: [...ancestors, work] })),
    ),
  ];
}

/** Every checkpoint, whatever its level, in the order of `checkpointItems`. */
export const allCheckpoints = (definition: ProcessDefinition): ProcessCheckpoint[] =>
  checkpointItems(definition).map((item) => item.checkpoint);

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
  | { kind: "checkpoint"; key: string }
  | { kind: "activity"; key: string }
  | { kind: "deliverable"; key: string };

/** An edit the Vue tab emits; `applyProcessEdit` turns it into new YAML text. */
export type ProcessViewEdit =
  | { kind: "set_name"; target: ProcessNodeRef; value: string }
  | { kind: "set_description"; target: ProcessNodeRef; value: string }
  /** `after`: the phase, or the activity among its siblings, the checkpoint comes after. */
  | { kind: "add_checkpoint"; after: string; name: string }
  | { kind: "remove_checkpoint"; checkpointKey: string }
  | { kind: "set_checkpoint_by"; checkpointKey: string; roleKeys: string[] }
  | { kind: "remove_agent"; activityKey: string; ref: string }
  /** `producerKey`: the activity or checkpoint producing the deliverable. */
  | { kind: "remove_deliverable"; producerKey: string; deliverableKey: string };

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

/** Every activity, at any depth, depth first. */
function activities(document: Document): YAMLMap[] {
  const nested = (map: YAMLMap): YAMLMap[] =>
    mapsOf(map.get("activities")).flatMap((activity) => [activity, ...nested(activity)]);
  return phases(document).flatMap(nested);
}

/** Every phase and activity: what can carry an agent, inputs and deliverables. */
function work(document: Document): YAMLMap[] {
  return [...phases(document), ...activities(document)];
}

/** Where checkpoints stand: the process between its phases, then each phase or
 *  activity between its own activities, with the work they stand between. */
interface CheckpointHolder {
  holder: YAMLMap;
  works: YAMLMap[];
}

function checkpointHolders(document: Document): CheckpointHolder[] {
  const root = isMap(document.contents) ? [{ holder: document.contents, works: phases(document) }] : [];
  return [...root, ...work(document).map((map) => ({ holder: map, works: mapsOf(map.get("activities")) }))];
}

/** Every checkpoint: between phases, then between the activities of each phase or activity. */
function checkpoints(document: Document): YAMLMap[] {
  return checkpointHolders(document).flatMap(({ holder }) => mapsOf(holder.get("checkpoints")));
}

/** What produces deliverables: the phases and activities, then the checkpoints. */
function producers(document: Document): YAMLMap[] {
  return [...work(document), ...checkpoints(document)];
}

function findNode(document: Document, target: ProcessNodeRef): YAMLMap | undefined {
  switch (target.kind) {
    case "process":
      return isMap(document.contents) ? document.contents : undefined;
    case "role":
      return findByKey(document.get("roles"), target.key);
    case "phase":
      return findByKey(document.get("phases"), target.key);
    case "checkpoint":
      return checkpoints(document).find((map) => keyOf(map) === target.key);
    case "activity":
      return activities(document).find((map) => keyOf(map) === target.key);
    case "deliverable":
      return producers(document)
        .map((producer) => findByKey(producer.get("deliverables"), target.key))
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

/** The items of a list of references, whatever its style. */
const referenceItems = (map: YAMLMap, field: string) => {
  const list = map.get(field, true);
  return isSeq(list) ? list.items.filter(isScalar) : [];
};

/** Points every `needs` entry of the given work naming `from` at `to` instead, in
 *  place: the entry keeps its position and its comment, the rest of `to` follows it,
 *  and nothing is listed twice. */
function repoint(document: Document, works: YAMLMap[], from: string, to: string[]) {
  const names = (entry: unknown, key: unknown) => isScalar(entry) && entry.value === key;
  for (const item of works) {
    const list = item.get("needs", true);
    if (!isSeq(list)) continue;
    const at = list.items.findIndex((entry) => names(entry, from));
    if (at < 0) continue;
    const others = list.items.filter((entry) => !names(entry, from));
    const present = new Set(others.filter(isScalar).map((entry) => entry.value));
    const [first, ...rest] = to.filter((key, index) => !present.has(key) && to.indexOf(key) === index);
    const entry = list.items[at];
    if (first !== undefined && isScalar(entry)) entry.value = first;
    const replacement = first === undefined ? [] : [entry, ...rest.map((key) => document.createNode(key))];
    (list as YAMLSeq).items = list.items.flatMap((current, index) =>
      index === at ? replacement : names(current, from) ? [] : [current],
    );
    if (list.items.length === 0) item.delete("needs");
  }
}

/**
 * Adds a checkpoint right after a phase, an activity or a checkpoint, at its level: it
 * needs that element, and the work beside it that needed it needs the checkpoint
 * instead; after a checkpoint, so do the checkpoints that came after it. Its key is
 * made from the element's, unique.
 */
export function addCheckpoint(text: string, after: string, name: string): string {
  const checkpointName = name.trim();
  return edit(text, (document) => {
    const place = checkpointHolders(document).find(({ holder, works }) =>
      [...works, ...mapsOf(holder.get("checkpoints"))].some((map) => keyOf(map) === after),
    );
    if (!checkpointName || !place) return false;
    const besides = mapsOf(place.holder.get("checkpoints"));
    const afterCheckpoint = besides.some((map) => keyOf(map) === after);
    // Keys are unique across phases, activities and checkpoints.
    const taken = new Set(
      producers(document)
        .map(keyOf)
        .filter((key) => key !== undefined),
    );
    let key = `${after}_review`;
    for (let n = 2; taken.has(key); n += 1) key = `${after}_review_${n}`;
    repoint(document, afterCheckpoint ? [...place.works, ...besides] : place.works, after, [key]);
    const entry = document.createNode({ key, name: checkpointName, needs: [after] }, { flow: true });
    const list = place.holder.get("checkpoints", true);
    if (isSeq(list)) list.items.push(entry);
    else {
      const next = place.holder === document.contents ? "phases" : "activities";
      setAfter(document, place.holder, "checkpoints", document.createNode([entry]), next);
    }
    return true;
  });
}

/** Removes a checkpoint, at any level: the work and the checkpoints beside it that
 *  needed it need what it needed again, and nothing refers to its deliverables any more. */
export function removeCheckpoint(text: string, checkpointKey: string): string {
  return edit(text, (document) => {
    const place = checkpointHolders(document).find(({ holder }) => findByKey(holder.get("checkpoints"), checkpointKey));
    const list = place?.holder.get("checkpoints", true);
    const checkpoint = findByKey(list, checkpointKey);
    if (!place || !isSeq(list) || !checkpoint) return false;
    const needs = referenceItems(checkpoint, "needs").map((item) => String(item.value));
    const owned = mapsOf(checkpoint.get("deliverables"))
      .map(keyOf)
      .filter((key) => key !== undefined);
    list.items = list.items.filter((item) => item !== checkpoint);
    repoint(document, [...place.works, ...mapsOf(list)], checkpointKey, needs);
    if (list.items.length === 0) place.holder.delete("checkpoints");
    for (const key of owned) pruneDeliverable(document, key);
    return true;
  });
}

/** Sets a checkpoint's decider roles, at any level: one is written as a scalar, none
 *  removes `by` (any writer). */
export function setCheckpointBy(text: string, checkpointKey: string, roleKeys: string[]): string {
  return edit(text, (document) => {
    const checkpoint = checkpoints(document).find((map) => keyOf(map) === checkpointKey);
    if (!isMap(checkpoint)) return false;
    if (roleKeys.length === 0) return checkpoint.delete("by");
    setAfter(
      document,
      checkpoint,
      "by",
      roleKeys.length === 1 ? roleKeys[0] : document.createNode(roleKeys, { flow: true }),
      "needs",
    );
    return true;
  });
}

/** Removes one advised agent; a list left with one entry becomes a scalar, an empty one disappears. */
export function removeAgentRef(text: string, activityKey: string, ref: string): string {
  return edit(text, (document) => {
    const activity = work(document).find((map) => keyOf(map) === activityKey);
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
export function removeDeliverable(text: string, producerKey: string, deliverableKey: string): string {
  return edit(text, (document) => {
    const producer = producers(document).find((map) => keyOf(map) === producerKey);
    const list = producer?.get("deliverables", true);
    if (!producer || !isSeq(list)) return false;
    const kept = list.items.filter((item) => !(isMap(item) && keyOf(item) === deliverableKey));
    if (kept.length === list.items.length) return false;
    if (kept.length === 0) producer.delete("deliverables");
    else list.items = kept;
    pruneDeliverable(document, deliverableKey);
    return true;
  });
}

/** Drops every reference to a deliverable: inputs, updates, checkpoint requires, completion. */
function pruneDeliverable(document: Document, deliverableKey: string) {
  for (const other of work(document)) {
    pruneList(other, "inputs", `deliverable:${deliverableKey}`);
    pruneList(other, "updates", deliverableKey);
  }
  for (const checkpoint of checkpoints(document)) pruneList(checkpoint, "requires", deliverableKey);
  const completion = document.get("completion");
  if (isMap(completion)) pruneList(completion, "deliverables", deliverableKey);
}

/** Applies an edit emitted by the Vue tab. */
export function applyProcessEdit(text: string, change: ProcessViewEdit): string {
  switch (change.kind) {
    case "set_name":
      return setName(text, change.target, change.value);
    case "set_description":
      return setDescription(text, change.target, change.value);
    case "add_checkpoint":
      return addCheckpoint(text, change.after, change.name);
    case "remove_checkpoint":
      return removeCheckpoint(text, change.checkpointKey);
    case "set_checkpoint_by":
      return setCheckpointBy(text, change.checkpointKey, change.roleKeys);
    case "remove_agent":
      return removeAgentRef(text, change.activityKey, change.ref);
    case "remove_deliverable":
      return removeDeliverable(text, change.producerKey, change.deliverableKey);
  }
}
