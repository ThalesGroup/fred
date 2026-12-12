// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

// The project overview's tabs and the data of its Activité tab: pure helpers over
// the analytics, agent turns, members, Wiki and agent reads the page makes.

import type {
  AgentTurns,
  AnalyticsQuery,
  AnalyticsResponse,
  SpaceMember,
  WikiPageSummary,
} from "../../../../slices/controlPlane/controlPlaneOpenApi";
import type { TimeRange } from "@shared/molecules/TimeRangeSelector/timeRange.types";

export type OverviewTab = "process" | "activity";

/** The process tab exists only with a process, and then comes first. */
export function overviewTabs(hasProcess: boolean): OverviewTab[] {
  return hasProcess ? ["process", "activity"] : ["activity"];
}

/** The tab the person picked while it exists, else the first one. */
export function selectedTab(tabs: OverviewTab[], chosen: OverviewTab | null): OverviewTab {
  return chosen && tabs.includes(chosen) ? chosen : tabs[0];
}

export const ACTIVITY_PERIODS = [7, 30, 90] as const;
export type ActivityPeriod = (typeof ACTIVITY_PERIODS)[number];

const DAY_MS = 24 * 60 * 60 * 1000;

/** A rolling window of whole days ending now. */
export function periodRange(days: number, now = Date.now()): TimeRange {
  return { since: new Date(now - days * DAY_MS).toISOString(), until: new Date(now).toISOString() };
}

/** Tokens of one project over the period: one request, read with Analyst or Owner. */
export function projectActivityQueries(range: TimeRange, spaceId: string): AnalyticsQuery[] {
  const base = {
    scope: { kind: "space", id: spaceId },
    time: { since: range.since, until: range.until, timezone: "UTC" },
  } as const;
  return [
    { ...base, name: "total", measures: ["usage.total_tokens"] },
    { ...base, name: "series", measures: ["usage.total_tokens"], group_by: ["time"] },
    { ...base, name: "agent_tokens", measures: ["usage.total_tokens"], group_by: ["agent"], limit: 100 },
  ];
}

export interface ActiveAgent {
  id: string;
  name: string;
  turns?: bigint;
  tokens?: bigint;
}

const exact = (value: string | undefined) => (value !== undefined && /^\d+$/.test(value) ? BigInt(value) : undefined);

/**
 * Agents ranked by turns then tokens. Every member reads the turns; tokens come
 * from the analytics only its readers get. A counter left out stays unknown, never zero.
 */
export function mostActiveAgents(
  turns: readonly AgentTurns[] | undefined,
  results: AnalyticsResponse["results"] | undefined,
  names: ReadonlyMap<string, string> = new Map(),
  limit = 5,
): ActiveAgent[] {
  const agents = new Map<string, ActiveAgent>();
  const agent = (id: string, displayName?: string | null) => {
    const found = agents.get(id) ?? { id, name: names.get(id) ?? displayName ?? id };
    agents.set(id, found);
    return found;
  };
  for (const row of turns ?? []) agent(row.agent_instance_id, row.display_name).turns = BigInt(row.turns);
  for (const row of results?.agent_tokens?.rows ?? []) {
    const d = row.dimensions;
    if (d.kind !== "agent") continue;
    agent(d.agent_instance_id, d.display_name).tokens = exact(row.values["usage.total_tokens"]);
  }
  const order = (value?: bigint) => value ?? -1n;
  return [...agents.values()]
    .filter((agent) => (agent.turns ?? 0n) > 0n || (agent.tokens ?? 0n) > 0n)
    .sort((a, b) => {
      const turns = order(b.turns) - order(a.turns);
      if (turns !== 0n) return turns > 0n ? 1 : -1;
      const tokens = order(b.tokens) - order(a.tokens);
      return tokens === 0n ? a.name.localeCompare(b.name) : tokens > 0n ? 1 : -1;
    })
    .slice(0, limit);
}

/** The members who joined last come first; a membership without a date goes last. */
export function recentMembers(members: readonly SpaceMember[], limit = 5): SpaceMember[] {
  const joined = (member: SpaceMember) => (member.joined_at ? Date.parse(member.joined_at) : -Infinity);
  return [...members].sort((a, b) => joined(b) - joined(a) || a.user.id.localeCompare(b.user.id)).slice(0, limit);
}

/** Ordinary Wiki pages only: no rules page, no attached file, as the projects list counts them. */
export function wikiActivity(pages: readonly WikiPageSummary[], limit = 5) {
  const ordinary = pages.filter((page) => page.kind === "page");
  const recent = ordinary
    .filter((page) => !!page.updated_at)
    .sort((a, b) => Date.parse(b.updated_at!) - Date.parse(a.updated_at!));
  return { count: ordinary.length, lastActivity: recent[0]?.updated_at ?? undefined, recent: recent.slice(0, limit) };
}
