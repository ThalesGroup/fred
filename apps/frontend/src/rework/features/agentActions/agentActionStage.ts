// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import type { IconType } from "@shared/utils/Type";
import type { AgentActionKind, AgentActionView } from "../../../slices/controlPlane/controlPlaneOpenApi";

/** The pause stage of a tool that proposed an agent action; its occurrence id is the proposal's. */
export const AGENT_ACTION_STAGE = "agent_action";

/** What each kind looks like: its icon, whether it acts on a folder, and whether accepting
 * removes something, which gives its card the critical-action style. */
export const AGENT_ACTION_KINDS: Record<AgentActionKind, { icon: IconType; folder?: true; destructive?: true }> = {
  "folder.create": { icon: "create_new_folder", folder: true },
  "folder.rename": { icon: "drive_file_rename_outline", folder: true },
  "folder.move": { icon: "drive_file_move", folder: true },
  "folder.delete": { icon: "delete", folder: true, destructive: true },
  "document.copy": { icon: "drive_file_move" },
  "document.version": { icon: "history" },
  "document.rename": { icon: "drive_file_rename_outline" },
  "document.move": { icon: "drive_file_move" },
  "document.delete": { icon: "delete", destructive: true },
  "process.link_deliverable": { icon: "account_tree" },
  "process.change": { icon: "account_tree", destructive: true },
};

/** Whether accepting can no longer carry the proposal out (done, refused, unanswered,
 * expired, or failed for good): its card can only be closed, which keeps its outcome. */
export const closable = (action: AgentActionView) =>
  !["proposed", "executing"].includes(action.status) && !action.can_retry;
