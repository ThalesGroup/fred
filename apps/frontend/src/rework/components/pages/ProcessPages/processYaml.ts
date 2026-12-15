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

/** A decision point of its own between phases: a committee decides Go, Go with
 *  conditions or No-Go, usually once its phases are done but at any time. The phases
 *  after it stay locked until a Go. */
export interface ProcessCheckpoint {
  key: string;
  name: string;
  description?: string;
  /** Markdown: how the committee prepares and decides. */
  guidance?: string;
  /** The phases whose work it decides on. */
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
  /** A phase: the phases and checkpoints before it. An activity: the activities beside
   *  it that come first, an order to follow, never a lock. */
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
  updates: string[];
  /** Two levels at most under a phase. */
  activities: ProcessActivity[];
}

export interface ProcessActivity extends ProcessWork {
  required: boolean;
}

export interface ProcessPhase extends ProcessWork {
  optional: boolean;
  /** The key of the group it belongs to. */
  group?: string;
}

/** A named frame around phases that follow one another: it numbers them (group 3,
 *  phases 3.1 and 3.2) and guides them; it orders nothing, `needs` alone does. */
export interface ProcessGroup {
  key: string;
  name: string;
  description?: string;
  /** Markdown: what applies to all its phases. */
  guidance?: string;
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
  groups: ProcessGroup[];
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
  };
}

function toActivity(value: unknown): ProcessActivity {
  const { key, name, item } = named(value);
  return { ...toWork(item, key, name), required: item.required !== false };
}

function toPhase(value: unknown): ProcessPhase {
  const { key, name, item } = named(value);
  return { ...toWork(item, key, name), optional: item.optional === true, group: asText(item.group) };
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
      groups: asList(data.groups).map((entry) => {
        const group = named(entry);
        return {
          key: group.key,
          name: group.name,
          description: asText(group.item.description),
          guidance: asText(group.item.guidance),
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

/** A group where the process places it: its number, its phases in process order, and
 *  the checkpoints standing inside its frame (after one of its phases and before another). */
export interface ProcessGroupItem {
  group: ProcessGroup;
  number: string;
  phases: ProcessPhase[];
  checkpoints: ProcessCheckpoint[];
}

/** A step of the flow: a phase, a checkpoint between phases, or a group framing its
 *  phases and the checkpoints between them, laid out in columns of their own. */
export type ProcessStep =
  | { kind: "phase"; key: string; phase: ProcessPhase }
  | { kind: "checkpoint"; key: string; checkpoint: ProcessCheckpoint }
  | { kind: "group"; key: string; group: ProcessGroupItem; columns: ProcessStep[][] };

/** What each phase and checkpoint comes after through `needs`, directly or not. */
function upstreamOf(definition: ProcessDefinition): Map<string, Set<string>> {
  const needs = new Map<string, string[]>([
    ...definition.phases.map((phase) => [phase.key, phase.needs] as const),
    ...definition.checkpoints.map((checkpoint) => [checkpoint.key, checkpoint.needs] as const),
  ]);
  const upstream = new Map<string, Set<string>>();
  for (const key of needs.keys()) {
    const found = new Set<string>();
    const frontier = [key];
    while (frontier.length > 0) {
      for (const need of needs.get(frontier.pop()!) ?? []) {
        if (!found.has(need)) {
          found.add(need);
          frontier.push(need);
        }
      }
    }
    found.delete(key);
    upstream.set(key, found);
  }
  return upstream;
}

/**
 * Phase numbers and the groups that hold phases, numbered as the server numbers them:
 * in YAML order, a phase or a group takes the next top-level number, a group where its
 * first phase stands, and its phases the level below. A checkpoint after one of its
 * phases and before another stands inside it.
 */
function numbering(definition: ProcessDefinition) {
  const groups: ProcessGroupItem[] = [];
  const phaseNumber = new Map<string, string>();
  let top = 0;
  for (const phase of definition.phases) {
    const group = definition.groups.find((item) => item.key === phase.group);
    if (!group) {
      top += 1;
      phaseNumber.set(phase.key, `${top}`);
      continue;
    }
    let item = groups.find((entry) => entry.group.key === group.key);
    if (!item) {
      top += 1;
      item = { group, number: `${top}`, phases: [], checkpoints: [] };
      groups.push(item);
    }
    item.phases.push(phase);
    phaseNumber.set(phase.key, `${item.number}.${item.phases.length}`);
  }
  const upstream = upstreamOf(definition);
  for (const item of groups) {
    const members = new Set(item.phases.map((phase) => phase.key));
    item.checkpoints = definition.checkpoints.filter(
      (checkpoint) =>
        [...(upstream.get(checkpoint.key) ?? [])].some((key) => members.has(key)) &&
        [...members].some((member) => upstream.get(member)?.has(checkpoint.key)),
    );
  }
  return { groups, phaseNumber };
}

/** The groups that hold phases, with their numbers and the checkpoints they frame. */
export function groupItems(definition: ProcessDefinition): ProcessGroupItem[] {
  return numbering(definition).groups;
}

/**
 * Items in layers: each one layer after the furthest item it needs among them. Unknown
 * needs and cycles are ignored (the server reports them). Columns of the flow, rows of
 * a phase's activities.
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
 * and steps of one column run in parallel. A group is one step of the flow, placed
 * after what its phases and checkpoints need outside it, holding their own columns.
 * Unknown needs and cycles are ignored here (the server reports them).
 */
export function flowColumns(definition: ProcessDefinition): ProcessStep[][] {
  const groups = groupItems(definition);
  // The step each phase or checkpoint is drawn in: its group's, or its own.
  const unitOf = new Map<string, string>();
  for (const item of groups) {
    for (const member of [...item.phases, ...item.checkpoints]) unitOf.set(member.key, item.group.key);
  }
  const own = (key: string) => unitOf.get(key) ?? key;
  const needsOfStep = (step: ProcessStep): string[] =>
    step.kind === "phase"
      ? step.phase.needs
      : step.kind === "checkpoint"
        ? step.checkpoint.needs
        : [...step.group.phases, ...step.group.checkpoints].flatMap((member) => member.needs);
  const plain = (key: string): ProcessStep | undefined => {
    const phase = definition.phases.find((item) => item.key === key);
    if (phase) return { kind: "phase", key, phase };
    const checkpoint = definition.checkpoints.find((item) => item.key === key);
    return checkpoint && { kind: "checkpoint", key, checkpoint };
  };
  const steps: ProcessStep[] = [];
  const placed = new Set<string>();
  for (const key of [...definition.phases, ...definition.checkpoints].map((item) => item.key)) {
    const unit = own(key);
    if (placed.has(unit)) continue;
    placed.add(unit);
    const group = groups.find((item) => item.group.key === unit);
    if (!group) {
      const step = plain(key);
      if (step) steps.push(step);
      continue;
    }
    const members = [...group.phases, ...group.checkpoints].map((member) => plain(member.key)!);
    const inside = new Set(members.map((member) => member.key));
    steps.push({
      kind: "group",
      key: unit,
      group,
      columns: layered(members, (step) => needsOfStep(step).filter((need) => inside.has(need))),
    });
  }
  return layered(steps, (step) => [
    ...new Set(
      needsOfStep(step)
        .map(own)
        .filter((need) => need !== step.key),
    ),
  ]);
}

/** A phase or an activity in its place in the process. */
export interface ProcessWorkItem {
  work: ProcessWork;
  /** `1`, `1.2`, `1.2.1` in YAML order; in group 3, `3.1` and `3.1.2`. A project stays
   *  on its process version, so the numbers hold for its whole life; people and agents
   *  use them to point at work. */
  number: string;
  /** The phase it belongs to (itself for a phase). */
  phase: ProcessPhase;
  /** The group of its phase, if any. */
  group?: ProcessGroupItem;
  /** Its parents, the phase first; empty for a phase. */
  ancestors: ProcessWork[];
  /** An optional activity, or one under an optional activity. */
  required: boolean;
}

export const isLeaf = (work: ProcessWork) => work.activities.length === 0;

/** Every phase and activity, depth first in process order, numbered as the server does. */
export function workItems(definition: ProcessDefinition): ProcessWorkItem[] {
  const items: ProcessWorkItem[] = [];
  const { groups, phaseNumber } = numbering(definition);
  const visit = (
    work: ProcessWork,
    number: string,
    phase: ProcessPhase,
    group: ProcessGroupItem | undefined,
    ancestors: ProcessWork[],
    required: boolean,
  ) => {
    items.push({ work, number, phase, group, ancestors, required });
    work.activities.forEach((activity, index) =>
      visit(activity, `${number}.${index + 1}`, phase, group, [...ancestors, work], required && activity.required),
    );
  };
  for (const phase of definition.phases) {
    const group = groups.find((item) => item.group.key === phase.group);
    visit(phase, phaseNumber.get(phase.key)!, phase, group, [], true);
  }
  return items;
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
  | { kind: "checkpoint"; key: string }
  | { kind: "activity"; key: string }
  | { kind: "deliverable"; key: string };

/** An edit the Vue tab emits; `applyProcessEdit` turns it into new YAML text. */
export type ProcessViewEdit =
  | { kind: "set_name"; target: ProcessNodeRef; value: string }
  | { kind: "set_description"; target: ProcessNodeRef; value: string }
  | { kind: "add_checkpoint"; afterPhase: string; name: string }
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

/** What produces deliverables: the phases and activities, then the checkpoints. */
function producers(document: Document): YAMLMap[] {
  return [...work(document), ...mapsOf(document.get("checkpoints"))];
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
      return findByKey(document.get("checkpoints"), target.key);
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

/** Points every `needs` entry naming `from` at `to` instead, without a repeat. */
function repoint(document: Document, from: string, to: string[]) {
  for (const phase of phases(document)) {
    const list = phase.get("needs", true);
    if (!isSeq(list) || !referenceItems(phase, "needs").some((item) => item.value === from)) continue;
    const kept = list.items.filter((item) => !(isScalar(item) && item.value === from));
    const present = new Set(kept.filter(isScalar).map((item) => item.value));
    const added = to.filter((key) => !present.has(key)).map((key) => document.createNode(key));
    (list as YAMLSeq).items = [...kept, ...added];
    if (list.items.length === 0) phase.delete("needs");
  }
}

/**
 * Adds a checkpoint right after a phase: it needs the phase, and the phases that
 * needed the phase need it instead. Its key is made from the phase's, unique.
 */
export function addCheckpoint(text: string, afterPhase: string, name: string): string {
  const checkpointName = name.trim();
  return edit(text, (document) => {
    if (!checkpointName || !findByKey(document.get("phases"), afterPhase)) return false;
    // Keys are unique across phases, activities and checkpoints.
    const taken = new Set(
      [...work(document), ...mapsOf(document.get("checkpoints"))].map(keyOf).filter((key) => key !== undefined),
    );
    let key = `${afterPhase}_review`;
    for (let n = 2; taken.has(key); n += 1) key = `${afterPhase}_review_${n}`;
    repoint(document, afterPhase, [key]);
    const entry = document.createNode({ key, name: checkpointName, needs: [afterPhase] }, { flow: true });
    const list = document.get("checkpoints", true);
    if (isSeq(list)) list.items.push(entry);
    else setAfter(document, document.contents as YAMLMap, "checkpoints", document.createNode([entry]), "phases");
    return true;
  });
}

/** Removes a checkpoint: the phases that needed it need its phases again, and nothing
 *  refers to its deliverables any more. */
export function removeCheckpoint(text: string, checkpointKey: string): string {
  return edit(text, (document) => {
    const list = document.get("checkpoints", true);
    const checkpoint = findByKey(list, checkpointKey);
    if (!isSeq(list) || !isMap(checkpoint)) return false;
    const needs = referenceItems(checkpoint, "needs").map((item) => String(item.value));
    const owned = mapsOf(checkpoint.get("deliverables"))
      .map(keyOf)
      .filter((key) => key !== undefined);
    repoint(document, checkpointKey, needs);
    list.items = list.items.filter((item) => item !== checkpoint);
    if (list.items.length === 0) (document.contents as YAMLMap).delete("checkpoints");
    for (const key of owned) pruneDeliverable(document, key);
    return true;
  });
}

/** Sets a checkpoint's decider roles: one is written as a scalar, none removes `by` (any writer). */
export function setCheckpointBy(text: string, checkpointKey: string, roleKeys: string[]): string {
  return edit(text, (document) => {
    const checkpoint = findByKey(document.get("checkpoints"), checkpointKey);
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
  for (const checkpoint of mapsOf(document.get("checkpoints"))) pruneList(checkpoint, "requires", deliverableKey);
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
      return addCheckpoint(text, change.afterPhase, change.name);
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
