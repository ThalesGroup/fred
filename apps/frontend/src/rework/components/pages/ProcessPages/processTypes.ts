// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

// Props shapes of the process views. They mirror the Control Plane process API
// responses (snake_case kept) so the pages map the generated types one to one;
// what the API already names is taken from the generated client.

import type {
  ActionDenial,
  ActionKind,
  CheckpointRecord,
  CheckpointStatus,
  InputView,
  PhaseStatus,
  ProcessActivityStatus,
  ProcessCorpusPlan,
  ProcessDiagnostic,
  ProcessStatus,
} from "../../../../slices/controlPlane/controlPlaneOpenApi";

export type { CheckpointRecord, CheckpointStatus, InputView, ProcessActivityStatus, ProcessDiagnostic, ProcessStatus };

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
  corpus: ProcessCorpusPlan;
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

export type ProcessPhaseStatus = PhaseStatus;

export type ProcessActivityAction = Extract<
  ActionKind,
  "start_activity" | "cancel_activity" | "finish_activity" | "validate_activity" | "reopen_activity" | "skip_activity"
>;
export type ProcessPhaseAction = Extract<ActionKind, "validate_phase" | "skip_phase" | "reopen_phase">;
export type ProcessCheckpointAction = Extract<
  ActionKind,
  "decide_go" | "decide_go_with_conditions" | "decide_no_go" | "reopen_checkpoint"
>;
export type ProcessActionKind = ActionKind;
export type { ActionDenial };

/** An action the state allows but this person cannot take, and why. */
export interface ProcessDeniedAction<T extends ActionKind = ActionKind> {
  action: T;
  denial: ActionDenial;
}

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
      /** Shown disabled, with the reason. */
      denied?: ProcessDeniedAction<ProcessPhaseAction>[];
      decided_by?: string | null;
      comment?: string | null;
      /** The phase's page in the project wiki, while it exists. */
      wiki_page_id?: string | null;
    }
  >;
  checkpoints: Record<
    string,
    {
      status: CheckpointStatus;
      actions: ProcessCheckpointAction[];
      /** Shown disabled, with the reason. */
      denied?: ProcessDeniedAction<ProcessCheckpointAction>[];
      /** The recorded decision, while it stands. */
      record?: CheckpointRecord | null;
      /** File name of the decision's minutes, while the document exists. */
      minutes_name?: string | null;
    }
  >;
  activities: Record<
    string,
    {
      status: ProcessActivityStatus;
      actions: ProcessActivityAction[];
      /** Shown disabled, with the reason. */
      denied?: ProcessDeniedAction<ProcessActivityAction>[];
      validated_by?: string | null;
      /** What the activity works from: its declared inputs, else every validated
       *  upstream deliverable and linked expected document (computed by the server). */
      inputs: InputView[];
      /** The activity's page in the project wiki, once created. */
      wiki_page_id?: string | null;
    }
  >;
  deliverables: Record<
    string,
    {
      document_id?: string | null;
      document_name?: string | null;
      /** Why this person cannot link or unlink a document now; absent when they can. */
      link_denied?: ActionDenial | null;
    }
  >;
  completion_actions: "complete_process"[];
  /** Why this person cannot complete the process, when the state allows it. */
  completion_denied?: ActionDenial | null;
}

/** What the project view asks the page to send; the page adds request id and state revision. */
export interface ProcessActionInput {
  action: ProcessActionKind;
  /** Phase, checkpoint or activity key; empty for `complete_process`. */
  target: string;
  comment?: string;
  /** For `link_deliverable`: a project document; absent removes the link. For a
   *  checkpoint decision: its minutes. */
  document_id?: string;
  /** For a checkpoint decision (`decide_*`). */
  decision?: {
    /** YYYY-MM-DD */
    decided_on: string;
    conditions?: string;
    /** Project members' ids. */
    participants: string[];
  };
}
