// Copyright Thales 2026
// Licensed under the Apache License, Version 2.0.

// Mentions of callable agents in a chat message (#3799). The composer offers
// the agents the current agent may ask; an `@Name` of one of them in the line
// is a mention, sent as `mentioned_agent_ids` beside the text.

import type { ManagedAgentInstanceSummary } from "../../slices/controlPlane/controlPlaneOpenApi";

export interface MentionableAgent {
  id: string;
  name: string;
  description?: string | null;
}

export interface MentionToken {
  from: number;
  to: number;
  agent: MentionableAgent;
}

const CAPABILITY_ID = "agent_delegation";

/** The agents the current agent may ask, whatever their invocation mode,
 *  named as the space lists them now. None when delegation is off. */
export function mentionableAgents(
  agent: ManagedAgentInstanceSummary | undefined,
  instances: readonly ManagedAgentInstanceSummary[] | undefined,
): MentionableAgent[] {
  if (!agent?.selected_capability_ids?.includes(CAPABILITY_ID)) return [];
  // Saved capability config is an envelope: `{schema_version, config}`.
  const envelope = agent.capability_config?.[CAPABILITY_ID] as { config?: { callable_agents?: unknown } } | undefined;
  const listed = envelope?.config?.callable_agents;
  if (!Array.isArray(listed)) return [];
  return listed.flatMap((item: unknown) => {
    const id = (item as { agent_instance_id?: unknown } | null)?.agent_instance_id;
    const instance = instances?.find((candidate) => candidate.agent_instance_id === id);
    return instance && instance.status === "enabled"
      ? [{ id: instance.agent_instance_id, name: instance.display_name, description: instance.description }]
      : [];
  });
}

/** The `@` query under the caret: an `@` at the start or after whitespace,
 *  followed by the word typed so far. */
export function mentionQueryOf(value: string, caret = value.length): { query: string; start: number } | null {
  const match = /(?:^|\s)@([^\s@]*)$/.exec(value.slice(0, caret));
  if (!match) return null;
  return { query: match[1], start: caret - match[1].length - 1 };
}

/** Every `@Name` of a known agent, delimited by whitespace or a text boundary
 *  before and by anything but a letter, digit or `_` after. Longer names win. */
export function findMentions(text: string, agents: readonly MentionableAgent[]): MentionToken[] {
  const byLength = [...agents].sort((a, b) => b.name.length - a.name.length);
  const tokens: MentionToken[] = [];
  for (let index = text.indexOf("@"); index >= 0; index = text.indexOf("@", index + 1)) {
    if (index > 0 && !/\s/.test(text[index - 1])) continue;
    const agent = byLength.find((candidate) => {
      const end = index + 1 + candidate.name.length;
      return (
        candidate.name.length > 0 &&
        text.slice(index + 1, end) === candidate.name &&
        (end === text.length || !/[\p{L}\p{N}_]/u.test(text[end]))
      );
    });
    if (agent) {
      tokens.push({ from: index, to: index + 1 + agent.name.length, agent });
      index += agent.name.length;
    }
  }
  return tokens;
}

/** The agents a message mentions, once each, in the order of the line. */
export function mentionedAgentIds(text: string, agents: readonly MentionableAgent[]): string[] {
  return [...new Set(findMentions(text, agents).map((token) => token.agent.id))];
}
