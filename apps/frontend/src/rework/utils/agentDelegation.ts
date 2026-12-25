// Copyright Thales 2026
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

// The `delegate` tool of the agent_delegation capability (#3799): one agent asks
// another agent of its space. Its result is the SDK's `DelegationResult`
// serialized as JSON; this module reads only what the conversation shows.

import type { DelegationSnapshot } from "../../slices/runtime/runtimeOpenApi";

export const DELEGATE_TOOL = "delegate";

export type DelegationStatus = "done" | "needs_input" | "failed" | "timed_out" | "busy";

export type DelegationResult = {
  status: DelegationStatus;
  agentInstanceId: string;
  agentName: string | null;
  childSessionId: string | null;
  snapshot?: DelegationSnapshot;
};

const STATUSES: readonly DelegationStatus[] = ["done", "needs_input", "failed", "timed_out", "busy"];

const text = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value : null);

/** Reads a `delegate` tool result, or null when the content is not one. */
export function parseDelegationResult(content: string): DelegationResult | null {
  let data: unknown;
  try {
    data = JSON.parse(content);
  } catch {
    return null;
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const record = data as Record<string, unknown>;
  const status = STATUSES.find((candidate) => candidate === record.status);
  if (!status) return null;
  return {
    status,
    agentInstanceId: text(record.agent_instance_id) ?? "",
    agentName: text(record.agent_name),
    childSessionId: text(record.child_session_id),
  };
}

/** The plain-words status shown next to the row, empty when the agent answered. */
export function delegationStatusKey(status: DelegationStatus): string | null {
  return status === "done" ? null : `rework.chatTrace.delegation.status.${status}`;
}

/** A turn can contain several historical messages. Ambiguous versions stay inert. */
export function delegationLinks(
  snapshot: DelegationSnapshot | undefined,
  ranks: readonly number[],
): Record<string, string | null> {
  const aliases: Record<string, string | null> = {};
  for (const rank of ranks) {
    for (const [source, target] of Object.entries(snapshot?.links?.[String(rank)] ?? {})) {
      aliases[source] =
        Object.prototype.hasOwnProperty.call(aliases, source) && aliases[source] !== target ? null : target;
    }
  }
  return aliases;
}
