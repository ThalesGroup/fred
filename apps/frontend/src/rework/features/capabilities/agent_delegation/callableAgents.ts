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

// The `callable_agents` config of the agent_delegation capability (#3799):
// which agents of the space this one may ask, and how.

import type { ManagedAgentInstanceSummary } from "../../../../slices/controlPlane/controlPlaneOpenApi";

export const MAX_CALLABLE_AGENTS = 20;

export type InvocationMode = "autonomous" | "on_request";

export type CallableAgent = { agent_instance_id: string; invocation_mode: InvocationMode };

/** The stored list, ignoring anything that is not a callable agent entry. */
export function readCallableAgents(value: unknown): CallableAgent[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item: unknown) => {
    if (!item || typeof item !== "object") return [];
    const { agent_instance_id: id, invocation_mode: mode } = item as Record<string, unknown>;
    if (typeof id !== "string" || !id) return [];
    return [{ agent_instance_id: id, invocation_mode: mode === "on_request" ? "on_request" : "autonomous" }];
  });
}

/**
 * Agents this one may ask: active, served by the same runtime (a callee runs in
 * the caller's pod), and never itself.
 */
export function callableAgentCandidates(
  instances: readonly ManagedAgentInstanceSummary[],
  { selfId, runtimeId }: { selfId?: string; runtimeId?: string },
): ManagedAgentInstanceSummary[] {
  return instances.filter(
    (instance) =>
      instance.status === "enabled" &&
      instance.agent_instance_id !== selfId &&
      (!runtimeId || instance.source_runtime_id === runtimeId),
  );
}

/** Adds or removes one agent, keeping the mode of those already stored. */
export function toggleCallableAgent(current: readonly CallableAgent[], agentId: string): CallableAgent[] {
  return current.some((agent) => agent.agent_instance_id === agentId)
    ? current.filter((agent) => agent.agent_instance_id !== agentId)
    : [...current, { agent_instance_id: agentId, invocation_mode: "autonomous" }];
}

/** Changes how one stored agent is asked, leaving the others untouched. */
export function setInvocationMode(
  current: readonly CallableAgent[],
  agentId: string,
  mode: InvocationMode,
): CallableAgent[] {
  return current.map((agent) => (agent.agent_instance_id === agentId ? { ...agent, invocation_mode: mode } : agent));
}

/** The connectors an agent reaches, by their catalog names. */
export function connectorNames(instance: ManagedAgentInstanceSummary | undefined): string[] {
  return Object.values(instance?.selected_capability_names ?? {}).filter(Boolean);
}
