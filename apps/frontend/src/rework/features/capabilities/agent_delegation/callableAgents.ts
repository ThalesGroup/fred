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
// which agents this one may ask, and how. A project agent may also ask the
// agents of its team; Control Plane lists them and resolves each callee's space.

import type { AgentProfile, SpaceKind } from "../../../../slices/controlPlane/controlPlaneOpenApi";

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
 * Agents this one may ask among those Control Plane lists as callable (active,
 * of its space or an ancestor): served by the same runtime (a callee runs in
 * the caller's pod), and never itself.
 */
export function callableAgentCandidates(
  profiles: readonly AgentProfile[],
  { selfId, runtimeId }: { selfId?: string; runtimeId?: string },
): AgentProfile[] {
  return profiles.filter(
    (profile) => profile.agent_instance_id !== selfId && (!runtimeId || profile.runtime_id === runtimeId),
  );
}

export interface CallableAgentGroup {
  spaceId: string;
  spaceName: string;
  spaceKind: SpaceKind;
  /** The agent's own space, listed first. */
  own: boolean;
  agents: AgentProfile[];
}

/** Candidates by space, in the order Control Plane gives: own space first, then its ancestors. */
export function groupBySpace(profiles: readonly AgentProfile[], ownSpaceId: string | undefined): CallableAgentGroup[] {
  const groups: CallableAgentGroup[] = [];
  for (const profile of profiles) {
    let group = groups.find((candidate) => candidate.spaceId === profile.space_id);
    if (!group) {
      group = {
        spaceId: profile.space_id,
        spaceName: profile.space_name,
        spaceKind: profile.space_kind,
        own: profile.space_id === ownSpaceId,
        agents: [],
      };
      groups.push(group);
    }
    group.agents.push(profile);
  }
  return groups.sort((a, b) => Number(b.own) - Number(a.own));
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
export function connectorNames(profile: AgentProfile | undefined): string[] {
  return (profile?.connector_names ?? []).filter(Boolean);
}
