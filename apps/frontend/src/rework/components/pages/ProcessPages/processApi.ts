// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

// Maps the Control Plane process responses onto the props of the process
// views, and computes what the server does not: the publish change summary
// (a client-side comparison of two YAML texts) and the agents a draft advises
// that the server has not resolved yet.

import type {
  ActionKind,
  ApplyPlan,
  AvailableProcess as AvailableProcessResponse,
  DeniedAction,
  LinkedDocument,
  ManagedAgentInstanceSummary,
  ProcessEventEntry,
  ProcessCorpusPlan,
  ProcessFolders,
  ProcessView,
  ProcessWikiPages,
  ResolvedAgent,
  SpaceMember,
} from "../../../../slices/controlPlane/controlPlaneOpenApi";
import type { ProcessDefinition } from "./processYaml";
import type {
  AvailableProcess,
  ProcessActivityAction,
  ProcessApplyPlan,
  ProcessCheckpointAction,
  ProcessChange,
  ProcessDeniedAction,
  ProcessMember,
  ProcessPhaseAction,
  ProcessViewState,
  ResolvedProcessAgent,
} from "./processTypes";

/** HTTP status of an RTK Query error, if any. */
/** The editor's address for a team process not written yet: nothing exists until its first change. */
export const NEW_PROCESS = "new";

export const errorStatus = (error: unknown): number | undefined => {
  const status = error && typeof error === "object" && "status" in error ? error.status : undefined;
  return typeof status === "number" ? status : undefined;
};

const lastSegment = (ref: string) => ref.split("/").pop() || ref;

/** Server-resolved agents, by the ref written in the YAML. */
export function toAgentDirectory(agents: ResolvedAgent[]): Record<string, ResolvedProcessAgent> {
  return Object.fromEntries(
    agents.map((agent) => [
      agent.reference,
      {
        ref: agent.reference,
        agent_instance_id: agent.agent_instance_id,
        display_name: agent.display_name ?? lastSegment(agent.reference),
        description: agent.description,
        role: agent.role,
        origin: agent.origin === "process" ? "to_create" : (agent.origin ?? "team"),
        missing: agent.missing,
      } satisfies ResolvedProcessAgent,
    ]),
  );
}

/**
 * Agent instances as the refs a draft can write: `team/<logical_name>` or
 * `project/<logical_name>`. The first instance listed wins (nearest space first).
 */
export function instanceDirectory(
  scope: "team" | "project",
  instances: ManagedAgentInstanceSummary[],
): Record<string, ResolvedProcessAgent> {
  const directory: Record<string, ResolvedProcessAgent> = {};
  for (const instance of instances) {
    const ref = `${scope}/${instance.logical_name}`;
    if (directory[ref]) continue;
    directory[ref] = {
      ref,
      agent_instance_id: instance.agent_instance_id,
      display_name: instance.display_name,
      description: instance.description || instance.usage_statement || null,
      role: instance.role || null,
      origin: scope,
      missing: instance.status !== "enabled",
    };
  }
  return directory;
}

const ACTIVITY_ACTIONS: ProcessActivityAction[] = [
  "start_activity",
  "cancel_activity",
  "finish_activity",
  "validate_activity",
  "reopen_activity",
  "skip_activity",
];
const PHASE_ACTIONS: ProcessPhaseAction[] = ["validate_phase", "skip_phase", "reopen_phase"];
const CHECKPOINT_ACTIONS: ProcessCheckpointAction[] = [
  "decide_go",
  "decide_go_with_conditions",
  "decide_no_go",
  "reopen_checkpoint",
];
const only = <T extends ActionKind>(allowed: T[], actions: ActionKind[]) =>
  actions.filter((action): action is T => (allowed as ActionKind[]).includes(action));
const onlyDenied = <T extends ActionKind>(allowed: T[], denied: DeniedAction[] = []) =>
  denied.filter((item): item is ProcessDeniedAction<T> => (allowed as ActionKind[]).includes(item.action));

/**
 * The server's derived view in the shape the project view draws. A phase shows
 * the comment of its latest decision, taken from the journal (newest first).
 */
export function toViewState(
  view: ProcessView,
  journal: ProcessEventEntry[],
  personName: (subject: string) => string,
  linkedDocuments: LinkedDocument[] = [],
  wikiPages?: ProcessWikiPages,
): ProcessViewState {
  const documentNames = new Map(linkedDocuments.map((document) => [document.id, document.name]));
  const latestComment = (phase: string) =>
    journal.find((event) => event.target === phase && event.kind.startsWith("phase_"))?.comment ?? null;
  return {
    status: view.status,
    current_phase: view.current_phase,
    phases: Object.fromEntries(
      view.phases.map((phase) => [
        phase.key,
        {
          status: phase.status,
          done: phase.required_done,
          total: phase.required_total,
          actions: only(PHASE_ACTIONS, phase.actions),
          denied: onlyDenied(PHASE_ACTIONS, phase.denied),
          comment: latestComment(phase.key),
          wiki_page_id: wikiPages?.phases?.[phase.key] ?? null,
        },
      ]),
    ),
    checkpoints: Object.fromEntries(
      (view.checkpoints ?? []).map((checkpoint) => [
        checkpoint.key,
        {
          status: checkpoint.status,
          actions: only(CHECKPOINT_ACTIONS, checkpoint.actions),
          denied: onlyDenied(CHECKPOINT_ACTIONS, checkpoint.denied),
          record: checkpoint.record ?? null,
          minutes_name: checkpoint.record?.minutes_document_id
            ? (documentNames.get(checkpoint.record.minutes_document_id) ?? null)
            : null,
        },
      ]),
    ),
    activities: Object.fromEntries(
      view.phases.flatMap((phase) =>
        phase.activities.map((activity) => [
          activity.key,
          {
            status: activity.status,
            actions: only(ACTIVITY_ACTIONS, activity.actions),
            denied: onlyDenied(ACTIVITY_ACTIONS, activity.denied),
            validated_by: activity.validated_by ? personName(activity.validated_by) : null,
            inputs: activity.inputs ?? [],
            wiki_page_id: wikiPages?.activities?.[activity.key] ?? null,
          },
        ]),
      ),
    ),
    deliverables: Object.fromEntries(
      view.deliverables.map((deliverable) => [
        deliverable.key,
        {
          document_id: deliverable.document_id,
          document_name: deliverable.document_id ? (documentNames.get(deliverable.document_id) ?? null) : null,
          link_denied: deliverable.link_denied ?? null,
        },
      ]),
    ),
    completion_actions: view.actions.includes("complete_process") ? ["complete_process"] : [],
    completion_denied: view.denied?.find((item) => item.action === "complete_process")?.denial ?? null,
  };
}

/**
 * The deliverables folder of the activity that produces a deliverable, in the
 * project's Resources. Absent for a process associated before the folders existed.
 */
export function deliverableFolderId(
  definition: ProcessDefinition,
  folders: ProcessFolders | undefined,
  deliverableKey: string,
): string | undefined {
  const activity = definition.phases
    .flatMap((phase) => phase.activities)
    .find((item) => item.deliverables.some((deliverable) => deliverable.key === deliverableKey));
  return activity ? folders?.activities?.[activity.key]?.deliverables_folder_id : undefined;
}

/** Business names of a process's keys (phases, activities, deliverables, agents, roles). */
export function processLabels(...definitions: (ProcessDefinition | undefined)[]): Map<string, string> {
  const labels = new Map<string, string>();
  for (const definition of definitions) {
    if (!definition) continue;
    labels.set(".", definition.name);
    for (const role of definition.roles) labels.set(role.key, role.name);
    for (const agent of definition.agents) labels.set(agent.key, agent.name);
    for (const document of definition.expected) labels.set(document.key, document.name);
    for (const checkpoint of definition.checkpoints) labels.set(checkpoint.key, checkpoint.name);
    for (const phase of definition.phases) {
      labels.set(phase.key, phase.name);
      for (const activity of phase.activities) {
        labels.set(activity.key, activity.name);
        for (const deliverable of activity.deliverables) labels.set(deliverable.key, deliverable.name);
      }
    }
  }
  return labels;
}

type Translate = (key: string, options?: Record<string, unknown>) => string;

/** The apply plan for the F4 dialog: a translated consequence for what needs care. */
export function toApplyPlan(
  plan: ApplyPlan,
  corpus: ProcessCorpusPlan,
  labels: Map<string, string>,
  t: Translate,
): ProcessApplyPlan {
  const change = (item: ApplyPlan["direct"][number], withConsequence: boolean): ProcessChange => ({
    kind: item.rule,
    target: labels.get(item.target) ?? item.target,
    consequence: withConsequence
      ? t(`rework.processes.changeConsequences.${item.rule}`, { defaultValue: "" }) || null
      : null,
  });
  return {
    direct: plan.direct.map((item) => change(item, false)),
    to_confirm: plan.to_confirm.map((item) => change(item, true)),
    refused: plan.refused.map((item) => change(item, true)),
    agents_to_create: plan.agents_to_create.map((agent) => ({
      key: agent.key,
      name: agent.name,
      mission: agent.mission,
    })),
    corpus: { ...corpus },
  };
}

/** A published team process as an option of the association dialog. */
export function toAvailableOption(option: AvailableProcessResponse): AvailableProcess {
  return {
    definition_id: option.definition_id,
    version: option.version,
    name: option.name,
    description: option.description,
    team_id: option.team_id,
    team_name: option.team_name,
    phases_count: option.phases_count,
    agents_count: option.agents.length,
    roles: option.roles.map((role) => ({
      key: role.key,
      name: role.name,
      validates: option.validating_roles.includes(role.key),
    })),
    // Entries naming an existing team agent are added to the project, never created.
    agents: option.agents
      .filter((agent) => !agent.team_agent)
      .map((agent) => ({ key: agent.key, name: agent.name, mission: agent.mission })),
  };
}

/** A person's display name: first and last name, else username, else subject. */
export function toMember({ user }: SpaceMember): ProcessMember {
  const name = [user.first_name, user.last_name].filter(Boolean).join(" ");
  return { id: user.id, name: name || user.username || user.id };
}

/** Members who can hold a process role: Write on the project, as the server checks. */
export const toRoleHolders = (members: SpaceMember[]): ProcessMember[] =>
  members.filter((member) => member.roles.includes("editor")).map(toMember);

/** Roles that validate an activity, decide a checkpoint or complete the process (mirror of the server). */
export function validatingRoles(definition: ProcessDefinition): Set<string> {
  const roles = new Set<string>();
  for (const checkpoint of definition.checkpoints) for (const role of checkpoint.by) roles.add(role);
  for (const phase of definition.phases) {
    for (const activity of phase.activities) if (activity.review_by) roles.add(activity.review_by);
  }
  if (definition.completion?.by) roles.add(definition.completion.by);
  return roles;
}

/** The roles of a definition for the role picker. */
export function roleOptions(definition: ProcessDefinition): AvailableProcess["roles"] {
  const validating = validatingRoles(definition);
  return definition.roles.map((role) => ({ key: role.key, name: role.name, validates: validating.has(role.key) }));
}

/** The project's own process, written in the editor, as the association dialog shows it. */
export function ownProcessOption(definition: ProcessDefinition): AvailableProcess {
  return {
    definition_id: "",
    version: 0,
    name: definition.name,
    description: definition.description,
    team_id: "",
    team_name: "",
    phases_count: definition.phases.length,
    agents_count: definition.agents.length,
    roles: roleOptions(definition),
    agents: definition.agents
      .filter((agent) => !agent.team_agent)
      .map((agent) => ({ key: agent.key, name: agent.name, mission: agent.mission })),
  };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * What a new version changes compared with the latest published one: roles,
 * phases, activities, deliverables and specified agents, by key. A first
 * version has no previous text and lists nothing.
 */
export function diffProcesses(before: ProcessDefinition | undefined, after: ProcessDefinition): ProcessChange[] {
  if (!before) return [];
  const changes: ProcessChange[] = [];
  const push = (kind: string, target: string) => changes.push({ kind, target });
  const byKey = <T extends { key: string }>(items: T[]) => new Map(items.map((item) => [item.key, item]));
  const compare = <T extends { key: string; name: string }>(
    previous: T[],
    next: T[],
    added: string,
    removed: string,
    common?: (old: T, updated: T) => void,
  ) => {
    const old = byKey(previous);
    const updated = byKey(next);
    for (const item of next) if (!old.has(item.key)) push(added, item.name);
    for (const item of previous) if (!updated.has(item.key)) push(removed, item.name);
    if (common) for (const item of next) if (old.has(item.key)) common(old.get(item.key)!, item);
  };

  if (before.name !== after.name || before.description !== after.description) push("label_changed", after.name);
  compare(before.roles, after.roles, "role_added", "role_removed");
  compare(before.agents, after.agents, "agent_specified", "agent_removed", (old, updated) => {
    if (!same(old, updated)) push("agent_spec_changed", updated.name);
  });
  compare(before.phases, after.phases, "phase_added", "phase_removed", (old, updated) => {
    if (old.name !== updated.name || old.description !== updated.description) push("label_changed", updated.name);
    if (!same([...old.needs].sort(), [...updated.needs].sort())) push("needs_changed", updated.name);
    if (old.optional !== updated.optional) push("phase_changed", updated.name);
    if (old.context !== updated.context) push("context_changed", updated.name);
  });
  compare(before.checkpoints, after.checkpoints, "checkpoint_added", "checkpoint_removed", (old, updated) => {
    if (!same(old, updated)) push("checkpoint_changed", updated.name);
  });
  const activities = (definition: ProcessDefinition) => definition.phases.flatMap((phase) => phase.activities);
  compare(activities(before), activities(after), "activity_added", "activity_removed", (old, updated) => {
    if (old.name !== updated.name) push("activity_renamed", updated.name);
    else if (old.description !== updated.description) push("label_changed", updated.name);
    if (old.review_by !== updated.review_by || old.required !== updated.required) push("review_changed", updated.name);
    if (!same(old.agent, updated.agent)) push("agent_changed", updated.name);
    if (old.context !== updated.context) push("context_changed", updated.name);
    if (!same(old.inputs, updated.inputs) || !same(old.updates, updated.updates)) push("inputs_changed", updated.name);
    compare(old.deliverables, updated.deliverables, "deliverable_added", "deliverable_removed");
  });
  return changes;
}
