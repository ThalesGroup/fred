// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import type { AgentActionKind } from "../../../slices/controlPlane/controlPlaneOpenApi";

/** The pause stage of a tool that proposed an agent action; its occurrence id is the proposal's. */
export const AGENT_ACTION_STAGE = "agent_action";

/** Whether accepting removes something: its card takes the critical-action style. */
export const isDestructive = (kind: AgentActionKind) => kind === "document.delete" || kind === "folder.delete";
