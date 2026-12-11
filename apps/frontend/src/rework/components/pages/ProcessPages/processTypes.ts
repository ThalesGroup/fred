// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

// Props shapes of the process views. They mirror the Control Plane process API
// responses (snake_case kept) so the pages map the generated types one to one.

/** A server validation finding on the YAML. */
export interface ProcessDiagnostic {
  severity: "error" | "warning";
  /** Key path, e.g. `phases[1].activities[0].review_by`. */
  path: string;
  line?: number | null;
  rule: string;
  message: string;
  suggestions?: string[];
}

/** Where an advised agent comes from; `to_create` is a `process/<key>` entry not created yet. */
export type ProcessAgentOrigin = "organization" | "team" | "project" | "to_create";

/** An activity's agent ref resolved for display. */
export interface ResolvedProcessAgent {
  ref: string;
  agent_instance_id?: string | null;
  display_name: string;
  description?: string | null;
  /** Short role line shown under the name, as on the Agents page card. */
  role?: string | null;
  origin: ProcessAgentOrigin;
  /** The ref points at no available agent: the activity stays doable without it. */
  missing?: boolean;
}

/** One change between two YAML revisions (publish or apply to a project). */
export interface ProcessChange {
  /** Machine kind, e.g. `phase_added`; translated under `rework.processes.changeKinds`. */
  kind: string;
  /** Business label of what changed (phase, activity, role name). */
  target: string;
  detail?: string | null;
  /** For a change to confirm: what it does to the work in progress. */
  consequence?: string | null;
}

/** An agent specified by the process (`agents[]`), proposed for creation. */
export interface ProcessAgentToCreate {
  key: string;
  name: string;
  mission?: string | null;
}

/** The F4 dialog content, as computed by the server from the applied revision and the draft. */
export interface ProcessApplyPlan {
  direct: ProcessChange[];
  to_confirm: ProcessChange[];
  refused: ProcessChange[];
  agents_to_create: ProcessAgentToCreate[];
  /** Project folders and wiki pages the application creates or renames. */
  corpus: ProcessCorpusEffect;
}

export interface ProcessCorpusEffect {
  folders_created: number;
  folders_renamed: number;
  pages_created: number;
  pages_renamed: number;
}

/** A published team process a project can associate. */
export interface AvailableProcess {
  definition_id: string;
  version: number;
  name: string;
  description?: string | null;
  team_id: string;
  team_name: string;
  phases_count: number;
  agents_count: number;
  roles: { key: string; name: string; validates: boolean }[];
  /** `process/` agents the project is offered to create at association. */
  agents?: ProcessAgentToCreate[];
}

export interface ProcessMember {
  id: string;
  name: string;
}

/** `{role_key: [user_id]}` */
export type ProcessRoleAssignments = Record<string, string[]>;

export type ProcessPhaseStatus = "locked" | "ready" | "in_progress" | "validated" | "go" | "no_go" | "skipped";
export type ProcessActivityStatus = "todo" | "in_progress" | "awaiting_validation" | "done" | "skipped";
export type ProcessStatus = "running" | "to_validate" | "done" | "no_go";

export type ProcessActivityAction =
  | "start_activity"
  | "cancel_activity"
  | "finish_activity"
  | "validate_activity"
  | "reopen_activity"
  | "skip_activity";
export type ProcessPhaseAction = "validate_phase" | "decide_go" | "decide_no_go" | "skip_phase" | "reopen_phase";
export type ProcessActionKind = ProcessActivityAction | ProcessPhaseAction | "complete_process" | "link_deliverable";

/** The derived view of a project's process: statuses and possible actions, never stored. */
export interface ProcessViewState {
  status: ProcessStatus;
  current_phase: string | null;
  phases: Record<
    string,
    {
      status: ProcessPhaseStatus;
      /** Required activities done or skipped, over required activities. */
      done: number;
      total: number;
      actions: ProcessPhaseAction[];
      decided_by?: string | null;
      comment?: string | null;
      /** The phase's page in the project wiki, while it exists. */
      wiki_page_id?: string | null;
    }
  >;
  activities: Record<
    string,
    {
      status: ProcessActivityStatus;
      actions: ProcessActivityAction[];
      validated_by?: string | null;
      /** The activity's page in the project wiki, once created. */
      wiki_page_id?: string | null;
    }
  >;
  deliverables: Record<string, { document_id?: string | null; document_name?: string | null }>;
  completion_actions: "complete_process"[];
}

/** What the project view asks the page to send; the page adds request id and state revision. */
export interface ProcessActionInput {
  action: ProcessActionKind;
  /** Phase or activity key; empty for `complete_process`. */
  target: string;
  comment?: string;
  /** For `link_deliverable`: a project document; absent removes the link. */
  document_id?: string;
}
