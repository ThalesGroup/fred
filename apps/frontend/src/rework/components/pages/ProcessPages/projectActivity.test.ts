// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from "vitest";
import type {
  AnalyticsResult,
  SpaceMember,
  WikiPageSummary,
} from "../../../../slices/controlPlane/controlPlaneOpenApi";
import {
  mostActiveAgents,
  overviewTabs,
  periodRange,
  projectActivityQueries,
  recentMembers,
  selectedTab,
  wikiActivity,
} from "./projectActivity";

describe("overview tabs", () => {
  it("opens on the process when the project has one", () => {
    const tabs = overviewTabs(true);
    expect(tabs).toEqual(["process", "activity"]);
    expect(selectedTab(tabs, null)).toBe("process");
    expect(selectedTab(tabs, "activity")).toBe("activity");
  });

  it("opens on the activity without a process, whatever was picked before", () => {
    const tabs = overviewTabs(false);
    expect(tabs).toEqual(["activity"]);
    expect(selectedTab(tabs, null)).toBe("activity");
    expect(selectedTab(tabs, "process")).toBe("activity");
  });
});

describe("activity data", () => {
  it("reads one project's tokens over a rolling window", () => {
    const range = periodRange(7, Date.parse("2026-12-11T12:00:00Z"));
    expect(range).toEqual({ since: "2026-12-04T12:00:00.000Z", until: "2026-12-11T12:00:00.000Z" });
    const queries = projectActivityQueries(range, "p1");
    expect(queries.map((query) => query.name)).toEqual(["total", "series", "agent_tokens"]);
    expect(queries.every((query) => query.scope.kind === "space" && query.scope.id === "p1")).toBe(true);
  });

  const agentRow = (id: string, measure: string, value: string, name: string | null = null) => ({
    dimensions: { kind: "agent" as const, agent_instance_id: id, space_id: "p1", display_name: name },
    values: { [measure]: value },
  });
  const result = (rows: ReturnType<typeof agentRow>[]) => ({ rows }) as unknown as AnalyticsResult;

  it("ranks agents by turns then tokens, preferring their current name", () => {
    const agents = mostActiveAgents(
      [
        { agent_instance_id: "a", display_name: "Old A", turns: 3 },
        { agent_instance_id: "b", display_name: "B", turns: 12 },
      ],
      {
        agent_tokens: result([
          agentRow("a", "usage.total_tokens", "900"),
          agentRow("b", "usage.total_tokens", "100"),
          agentRow("c", "usage.total_tokens", "50", "C"),
          agentRow("d", "usage.total_tokens", "0", "D"),
        ]),
      },
      new Map([["a", "Analyste"]]),
    );
    expect(agents.map((agent) => [agent.name, agent.turns, agent.tokens])).toEqual([
      ["B", 12n, 100n],
      ["Analyste", 3n, 900n],
      ["C", undefined, 50n],
    ]);
  });

  it("ranks agents by turns alone for a member who cannot read tokens", () => {
    const agents = mostActiveAgents(
      [
        { agent_instance_id: "a", display_name: null, turns: 2 },
        { agent_instance_id: "b", display_name: "B", turns: 5 },
      ],
      undefined,
    );
    expect(agents.map((agent) => [agent.name, agent.turns, agent.tokens])).toEqual([
      ["B", 5n, undefined],
      ["a", 2n, undefined],
    ]);
  });

  it("lists the members who joined last first", () => {
    const member = (id: string, joined_at?: string) => ({ user: { id }, roles: ["member"], joined_at }) as SpaceMember;
    const members = recentMembers(
      [
        member("anne", "2026-11-01T00:00:00Z"),
        member("undated"),
        member("bruno", "2026-12-10T00:00:00Z"),
        member("chloe", "2026-12-01T00:00:00Z"),
      ],
      3,
    );
    expect(members.map((item) => item.user.id)).toEqual(["bruno", "chloe", "anne"]);
  });

  it("counts ordinary Wiki pages and lists the latest edited first", () => {
    const page = (id: string, kind: string, updated_at: string | null) =>
      ({ page_id: id, kind, slug: id, title: id, updated_at, updated_by: "u", position: 0 }) as WikiPageSummary;
    const wiki = wikiActivity(
      [
        page("rules", "rules", "2026-12-10T00:00:00Z"),
        page("old", "page", "2026-12-01T00:00:00Z"),
        page("new", "page", "2026-12-09T00:00:00Z"),
        page("file", "file", "2026-12-11T00:00:00Z"),
        page("never", "page", null),
      ],
      2,
    );
    expect(wiki.count).toBe(3);
    expect(wiki.lastActivity).toBe("2026-12-09T00:00:00Z");
    expect(wiki.recent.map((item) => item.page_id)).toEqual(["new", "old"]);
  });
});
