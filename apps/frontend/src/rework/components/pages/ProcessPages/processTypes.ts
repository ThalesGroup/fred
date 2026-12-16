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
  ProcessCorpusPlan,
  ProcessDiagnostic,
  ProcessStatus,
  ProcessWorkStatus,
} from "../../../../slices/controlPlane/controlPlaneOpenApi";

export type { CheckpointRecord, CheckpointStatus, InputView, ProcessDiagnostic, ProcessStatus, ProcessWorkStatus };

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
  /** The agent exists but waits, disabled, for its Engagement to be validated
   *  on its page; `missing` is also set. */
  awaiting_validation?: boolean;
  /** The space holding the agent, whose Agents page shows it. */
  space_id?: string | null;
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
  /** `decides`: the role decides at a checkpoint; without a member, its decisions wait. */
  roles: { key: string; name: string; decides: boolean }[];
  /** `process/` agents the project is offered to create at association. */
  agents?: ProcessAgentToCreate[];
}

export interface ProcessMember {
  id: string;
  name: string;
}

/** `{role_key: [user_id]}` */
export type ProcessRoleAssignments = Record<string, string[]>;

export type ProcessActivityAction = Extract<
  ActionKind,
  "start_activity" | "finish_activity" | "skip_activity" | "reopen_activity"
>;
export type ProcessCheckpointAction = Extract<
  ActionKind,
  "decide_go" | "decide_go_with_conditions" | "decide_no_go" | "reopen_checkpoint"
>;
export type ProcessActionKind = ActionKind;
export type { ActionDenial };

/** A checkpoint action the state allows but this person cannot take, and why. */
export interface ProcessDeniedAction<T extends ActionKind = ActionKind> {
  action: T;
  denial: ActionDenial;
}

/** The derived view of a project's process: statuses and possible actions, never stored. */
export interface ProcessViewState {
  status: ProcessStatus;
  current_phase: string | null;
  checkpoints: Record<
    string,
    {
      status: CheckpointStatus;
      actions: ProcessCheckpointAction[];
      /** Shown disabled, with the reason. */
      denied?: ProcessDeniedAction<ProcessCheckpointAction>[];
      /** Required deliverables not linked yet: shown to the committee, never in its way. */
      missing: string[];
      /** Checkpoints not decided Go its decision waits for: those it comes after, and
       *  those locking the work holding it. */
      locked_by?: string[];
      /** The recorded decision, while it stands. */
      record?: CheckpointRecord | null;
    }
  >;
  /** Every phase and activity, by key. */
  work: Record<
    string,
    {
      /** A leaf's own status; a parent's comes from its activities. */
      status: ProcessWorkStatus;
      /** The numbers of the activities beside it it comes after: an order, never a lock. */
      after: string[];
      /** Checkpoints not decided Go it is behind, between phases or between activities:
       *  while any is listed it is locked with all the work below it. */
      locked_by: string[];
      /** Required activities done or skipped and checkpoints decided, over both; 0 and 0
       *  for a leaf. */
      done: number;
      total: number;
      /** What any writer can do on a leaf now; `start_activity` is sent by opening its
       *  agent. A parent has none. */
      actions: ProcessActivityAction[];
      /** What a leaf works from: its declared inputs, else every deliverable of done
       *  work upstream and linked expected document (computed by the server). */
      inputs: InputView[];
      /** Its page in the project wiki, while it exists. */
      wiki_page_id?: string | null;
    }
  >;
  deliverables: Record<
    string,
    {
      document_id?: string | null;
      document_name?: string | null;
    }
  >;
}

/** What the project view asks the page to send; the page adds request id and state revision. */
export interface ProcessActionInput {
  action: ProcessActionKind;
  /** Leaf, checkpoint or deliverable key. */
  target: string;
  comment?: string;
  /** For `link_deliverable`: a project document; absent removes the link. */
  document_id?: string;
  /** For a checkpoint decision (`decide_*`). */
  decision?: {
    /** YYYY-MM-DD */
    decided_on: string;
    conditions?: string;
  };
}
