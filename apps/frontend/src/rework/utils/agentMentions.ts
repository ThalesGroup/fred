// Copyright Thales 2026
// Licensed under the Apache License, Version 2.0.

// Mentions of callable agents in a chat message (#3799). The composer offers
// the agents the current agent may ask; picking one in the `@` menu writes its
// `@Name` in the line and makes it a mention, sent beside the text as
// `mentions` of kind `agent`. A typed `@Name` nobody picked stays plain text.

import type {
  AgentProfile,
  ManagedAgentInstanceSummary,
  SpaceKind,
} from "../../slices/controlPlane/controlPlaneOpenApi";
import type { Mention } from "../../slices/runtime/runtimeOpenApi";
import type { MaterialIconType } from "@shared/utils/Type";
import { resolveAgentIcon } from "@shared/utils/agentIcon";
import type { TFunction } from "i18next";

/** The mention kind of a callable agent; other kinds (documents, wiki pages,
 *  knowledge bases) are kept as sent and shown only once a reader knows them. */
export const AGENT_MENTION = "agent";

const MENTION_ICONS: Record<string, MaterialIconType> = { [AGENT_MENTION]: "auto_awesome" };

/** The icon of a mention chip, by kind. */
export function mentionIcon(kind: string): MaterialIconType {
  return MENTION_ICONS[kind] ?? "link";
}

export interface MentionableAgent {
  id: string;
  name: string;
  description?: string | null;
  /** The agent's own icon, the one its card shows. */
  icon?: MaterialIconType;
  /** The space the agent belongs to: its own, its team, its organization. */
  space?: { id: string; name: string; kind: SpaceKind };
}

/** The space an agent belongs to, as the `@` menu heads its section. */
export function agentSpaceLabel(t: TFunction, space: NonNullable<MentionableAgent["space"]>): string {
  return t(`chatbot.mentions.groups.${space.kind}`, { name: space.name });
}

/** The hover hint of a mentioned agent: its name, its space (two agents may
 *  share a name), its description. */
export function mentionHint(t: TFunction, agent: Pick<MentionableAgent, "name" | "description" | "space">): string {
  return [agent.name, agent.space && agentSpaceLabel(t, agent.space), agent.description?.trim()]
    .filter(Boolean)
    .join("\n");
}

export interface MentionToken {
  from: number;
  to: number;
  agent: MentionableAgent;
}

const CAPABILITY_ID = "agent_delegation";

/** The agents the current agent may ask, whatever their invocation mode: every
 *  agent Control Plane lists as callable in the conversation's space now (its own
 *  and, for a project, its team's), itself excluded. None when delegation is off. */
export function mentionableAgents(
  agent: ManagedAgentInstanceSummary | undefined,
  callable: readonly AgentProfile[] | undefined,
  /** The configured default agent icon, as agent cards fall back to it. */
  defaultIcon = "smart_toy",
): MentionableAgent[] {
  if (!agent?.selected_capability_ids?.includes(CAPABILITY_ID)) return [];
  // Saved capability config is an envelope: `{schema_version, config}`.
  const envelope = agent.capability_config?.[CAPABILITY_ID] as
    | { config?: { scope?: unknown; callable_agents?: unknown } }
    | undefined;
  // By default every agent at its disposal where it is called; else the listed ones.
  const listed =
    envelope?.config?.scope === "selected"
      ? new Set(
          (Array.isArray(envelope.config.callable_agents) ? envelope.config.callable_agents : []).map(
            (item: unknown) => (item as { agent_instance_id?: unknown } | null)?.agent_instance_id,
          ),
        )
      : null;
  const agents: MentionableAgent[] = (callable ?? [])
    .filter((profile) => profile.agent_instance_id !== agent.agent_instance_id)
    .filter((profile) => listed === null || listed.has(profile.agent_instance_id))
    .map((profile) => ({
      id: profile.agent_instance_id,
      name: profile.display_name,
      description: profile.description,
      icon: resolveAgentIcon(profile, defaultIcon),
      space: { id: profile.space_id, name: profile.space_name, kind: profile.space_kind },
    }));
  // By space, in the order Control Plane lists them: own space first, then its ancestors.
  const spaceOrder = [...new Set((callable ?? []).map((profile) => profile.space_id))];
  const rank = (agent: MentionableAgent) => spaceOrder.indexOf(agent.space?.id ?? "");
  return agents.sort((a, b) => rank(a) - rank(b));
}

/** The `@` query under the caret: an `@` at the start or after whitespace,
 *  followed by the word typed so far. */
export function mentionQueryOf(value: string, caret = value.length): { query: string; start: number } | null {
  const match = /(?:^|\s)@([^\s@]*)$/.exec(value.slice(0, caret));
  if (!match) return null;
  return { query: match[1], start: caret - match[1].length - 1 };
}

/** Whether `@name` stands at `from`: after whitespace or a text boundary,
 *  and followed by anything but a letter, digit or `_`. */
export function isMentionTokenAt(text: string, from: number, name: string): boolean {
  const end = from + 1 + name.length;
  return (
    name.length > 0 &&
    text.slice(from, end) === `@${name}` &&
    (from === 0 || /\s/.test(text[from - 1])) &&
    (end === text.length || !/[\p{L}\p{N}_]/u.test(text[end]))
  );
}

/** Every `@Name` of a known agent in a text. Longer names win. */
function findMentions(text: string, agents: readonly MentionableAgent[]): MentionToken[] {
  const byLength = [...agents].sort((a, b) => b.name.length - a.name.length);
  const tokens: MentionToken[] = [];
  for (let index = text.indexOf("@"); index >= 0; index = text.indexOf("@", index + 1)) {
    const agent = byLength.find((candidate) => isMentionTokenAt(text, index, candidate.name));
    if (agent) {
      tokens.push({ from: index, to: index + 1 + agent.name.length, agent });
      index += agent.name.length;
    }
  }
  return tokens;
}

/** Restore exact picks from their historical labels and draft positions.
 * Older messages without snapshots can only be placed by their current names. */
export function placeMentions(
  text: string,
  mentions: readonly Mention[] | undefined,
  agents: readonly MentionableAgent[],
): MentionToken[] {
  const selected = (mentions ?? []).filter((mention) => mention.kind === AGENT_MENTION);
  const tokens = selected.flatMap((mention) => {
    if (!Array.isArray(mention.occurrences)) return [];
    return mention.occurrences.flatMap((occurrence) => {
      if (
        typeof occurrence?.name !== "string" ||
        !Number.isInteger(occurrence.draft_offset) ||
        occurrence.draft_offset < 0 ||
        !isMentionTokenAt(text, occurrence.draft_offset, occurrence.name)
      )
        return [];
      return [
        {
          from: occurrence.draft_offset,
          to: occurrence.draft_offset + 1 + occurrence.name.length,
          agent: { ...agents.find((agent) => agent.id === mention.id), id: mention.id, name: occurrence.name },
        },
      ];
    });
  });
  const unplaced = selected
    .filter((mention) => mention.occurrences == null)
    .flatMap((mention) => agents.find((agent) => agent.id === mention.id) ?? []);
  for (const token of findMentions(text, unplaced)) {
    if (tokens.some((placed) => placed.from < token.to && token.from < placed.to)) continue;
    const index = unplaced.findIndex((agent) => agent.name === token.agent.name);
    if (index >= 0) tokens.push({ ...token, agent: unplaced.splice(index, 1)[0] });
  }
  // Malformed overlapping snapshots must not duplicate text in the transcript.
  return tokens
    .sort((a, b) => a.from - b.from)
    .filter((token, index, sorted) => index === 0 || token.from >= sorted[index - 1].to);
}

/** Move presentation offsets with a normalized draft; identities stay unchanged. */
export function shiftMentions(mentions: Mention[] | undefined, offset: number): Mention[] | undefined {
  if (!offset) return mentions;
  return mentions?.map((mention) => ({
    ...mention,
    occurrences: mention.occurrences?.map((occurrence) => ({
      ...occurrence,
      draft_offset: occurrence.draft_offset + offset,
    })),
  }));
}

/** The mentions stored with a message, dropping malformed entries. */
export function storedMentions(raw: unknown): Mention[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return raw.filter(
    (item): item is Mention =>
      typeof item?.kind === "string" && typeof item?.id === "string" && item.kind !== "" && item.id !== "",
  );
}
