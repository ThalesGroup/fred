// Copyright Thales 2026
// Licensed under the Apache License, Version 2.0.

import type { TFunction } from "i18next";
import { describe, expect, it } from "vitest";
import type { AgentProfile, ManagedAgentInstanceSummary } from "../../slices/controlPlane/controlPlaneOpenApi";
import { isMentionTokenAt, mentionHint, mentionQueryOf, mentionableAgents, placeMentions } from "./agentMentions";

function instance(overrides: Partial<ManagedAgentInstanceSummary>): ManagedAgentInstanceSummary {
  return { status: "enabled", capability_config: {}, ...overrides } as ManagedAgentInstanceSummary;
}

function profile(id: string, name: string, overrides: Partial<AgentProfile> = {}): AgentProfile {
  return {
    agent_instance_id: id,
    display_name: name,
    description: null,
    runtime_id: "fred-agents",
    space_id: "project",
    space_name: "Tender",
    space_kind: "project",
    role: "",
    connector_names: [],
    ...overrides,
  };
}

const CALLER = instance({
  agent_instance_id: "caller",
  display_name: "Caller",
  selected_capability_ids: ["agent_delegation"],
  capability_config: {
    // The saved envelope, as the agent list returns it.
    agent_delegation: {
      schema_version: "0.1.0",
      config: {
        callable_agents: [
          { agent_instance_id: "legal", invocation_mode: "autonomous" },
          { agent_instance_id: "legal-ops", invocation_mode: "on_request" },
          { agent_instance_id: "off", invocation_mode: "on_request" },
          { agent_instance_id: "gone", invocation_mode: "on_request" },
        ],
      },
    },
  },
});
// The space's callable agents: "legal" belongs to the project's team; a disabled
// agent ("off") or a deleted one ("gone") is not callable, so it is not listed.
// Control Plane lists the own space first, then its ancestors.
const ALL = [
  profile("legal-ops", "Legal ops"),
  profile("legal", "Legal", {
    description: "Checks clauses.",
    role: "Contract review",
    space_id: "team",
    space_name: "Bids",
    space_kind: "team",
  }),
];

describe("mentionableAgents", () => {
  it("lists the active callable agents of both modes, by their current name, own space first", () => {
    expect(mentionableAgents(CALLER, ALL)).toEqual([
      {
        id: "legal-ops",
        name: "Legal ops",
        description: null,
        icon: "smart_toy",
        space: { id: "project", name: "Tender", kind: "project" },
      },
      {
        id: "legal",
        name: "Legal",
        description: "Checks clauses.",
        // The icon its card shows, guessed from what it does.
        icon: "gavel",
        space: { id: "team", name: "Bids", kind: "team" },
      },
    ]);
  });

  it("lists every agent of the space by default, never the agent itself", () => {
    const byDefault = instance({
      agent_instance_id: "caller",
      selected_capability_ids: ["agent_delegation"],
      capability_config: { agent_delegation: { schema_version: "0.1.0", config: {} } },
    });
    const extra = profile("finance", "Finance");
    const ids = mentionableAgents(byDefault, [...ALL, profile("caller", "Caller"), extra]).map((agent) => agent.id);
    expect(ids).toEqual(["legal-ops", "finance", "legal"]);
  });

  it("lists only the picks with specific agents", () => {
    const specific = instance({
      agent_instance_id: "caller",
      selected_capability_ids: ["agent_delegation"],
      capability_config: {
        agent_delegation: {
          schema_version: "0.1.0",
          config: { scope: "selected", callable_agents: [{ agent_instance_id: "legal" }] },
        },
      },
    });
    expect(mentionableAgents(specific, ALL).map((agent) => agent.id)).toEqual(["legal"]);
  });

  it("offers nothing when delegation is not enabled on the agent", () => {
    expect(mentionableAgents({ ...CALLER, selected_capability_ids: [] }, ALL)).toEqual([]);
    expect(mentionableAgents(undefined, ALL)).toEqual([]);
  });
});

describe("placeMentions, by name", () => {
  const agents = mentionableAgents(CALLER, ALL);
  const all = agents.map((agent) => ({ kind: "agent", id: agent.id }));

  it("finds each delimited @Name, the longest name first", () => {
    const text = "@Legal ops, then ask @Legal.";
    expect(placeMentions(text, all, agents).map(({ from, to, agent }) => [from, to, agent.id])).toEqual([
      [0, 10, "legal-ops"],
      [21, 27, "legal"],
    ]);
  });

  it("ignores an @ glued to a word or a name that runs on", () => {
    expect(placeMentions("mail@Legal @Legalese", all, agents)).toEqual([]);
  });
});

describe("isMentionTokenAt", () => {
  it("accepts an @Name followed by punctuation, not one glued to a word", () => {
    expect(isMentionTokenAt("Ask @Legal, now", 4, "Legal")).toBe(true);
    expect(isMentionTokenAt("Ask @Legalese", 4, "Legal")).toBe(false);
    expect(isMentionTokenAt("mail@Legal", 4, "Legal")).toBe(false);
    expect(isMentionTokenAt("Ask @Lgal", 4, "Legal")).toBe(false);
  });
});

describe("placeMentions", () => {
  // Two agents named alike, one in the project, one in its team.
  const twins = [
    { id: "legal-project", name: "Legal" },
    { id: "legal-team", name: "Legal" },
  ];

  it("badges the agent the message mentioned when two share its name", () => {
    expect(
      placeMentions("@Legal hi", [{ kind: "agent", id: "legal-team" }], twins).map((token) => token.agent.id),
    ).toEqual(["legal-team"]);
  });

  it("gives each same-name mention its agent, in the order they were mentioned", () => {
    const mentions = [
      { kind: "agent", id: "legal-team" },
      { kind: "agent", id: "legal-project" },
    ];
    expect(placeMentions("@Legal and @Legal", mentions, twins).map((token) => token.agent.id)).toEqual([
      "legal-team",
      "legal-project",
    ]);
  });

  it("badges only as many @Name as the message mentioned, in order", () => {
    const mentions = [
      { kind: "agent", id: "legal-project" },
      { kind: "agent", id: "legal-team" },
      { kind: "agent", id: "legal-project" },
    ];
    expect(
      placeMentions("@Legal @Legal @Legal @Legal", mentions, twins).map(({ from, agent }) => [from, agent.id]),
    ).toEqual([
      [0, "legal-project"],
      [7, "legal-team"],
      [14, "legal-project"],
    ]);
    // A typed @Name never picked stays plain text.
    expect(placeMentions("@Legal then @Legal", [{ kind: "agent", id: "legal-team" }], twins)).toHaveLength(1);
  });

  it("places nothing for an agent the message did not mention", () => {
    expect(placeMentions("@Legal hi", [{ kind: "document", id: "legal-team" }], twins)).toEqual([]);
  });
});

describe("mentionHint", () => {
  const t = ((key: string, values?: { name?: string }) => `${key}(${values?.name ?? ""})`) as unknown as TFunction;

  it("tells two same-name agents apart by their space", () => {
    expect(
      mentionHint(t, {
        name: "Legal",
        description: " Reviews clauses ",
        space: { id: "t1", name: "Research", kind: "team" },
      }),
    ).toBe("Legal\nchatbot.mentions.groups.team(Research)\nReviews clauses");
    expect(mentionHint(t, { name: "Legal" })).toBe("Legal");
  });
});

describe("mentionQueryOf", () => {
  it("reads the word after an @ at the caret", () => {
    expect(mentionQueryOf("Ask @le")).toEqual({ query: "le", start: 4 });
    expect(mentionQueryOf("@")).toEqual({ query: "", start: 0 });
    expect(mentionQueryOf("Ask @le now", 7)).toEqual({ query: "le", start: 4 });
    expect(mentionQueryOf("mail@le")).toBeNull();
    expect(mentionQueryOf("@Legal ")).toBeNull();
  });
});

describe("stored mention occurrences", () => {
  it("keeps renamed, repeated and same-name identities at the picked positions", () => {
    const text = "@Legal typed; @Legal then @Legal and @Renamed";
    const mentions = [
      {
        kind: "agent",
        id: "team",
        occurrences: [
          { name: "Legal", draft_offset: 14 },
          { name: "Renamed", draft_offset: 37 },
        ],
      },
      { kind: "agent", id: "project", occurrences: [{ name: "Legal", draft_offset: 26 }] },
    ];
    expect(
      placeMentions(text, mentions, [
        { id: "team", name: "Renamed" },
        { id: "project", name: "Legal" },
      ]).map(({ from, agent }) => [from, agent.id, agent.name]),
    ).toEqual([
      [14, "team", "Legal"],
      [26, "project", "Legal"],
      [37, "team", "Renamed"],
    ]);
  });

  it("renders the historical label without a current catalog and ignores invalid snapshots", () => {
    const mentions = [{ kind: "agent", id: "gone", occurrences: [{ name: "Legal", draft_offset: 3 }] }];
    expect(placeMentions("😀 @Legal", mentions, []).map(({ from, agent }) => [from, agent.id, agent.name])).toEqual([
      [3, "gone", "Legal"],
    ]);
    expect(placeMentions("😀 @Legal", [{ ...mentions[0], kind: "wiki_page" }], [])).toEqual([]);
    expect(placeMentions("@Other @Legal", mentions, [{ id: "gone", name: "Legal" }])).toEqual([]);
  });
});
