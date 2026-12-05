// Copyright Thales 2026
// Licensed under the Apache License, Version 2.0.

import { describe, expect, it } from "vitest";
import type { ManagedAgentInstanceSummary } from "../../slices/controlPlane/controlPlaneOpenApi";
import { agentMentions, findMentions, mentionQueryOf, mentionableAgents } from "./agentMentions";

function instance(overrides: Partial<ManagedAgentInstanceSummary>): ManagedAgentInstanceSummary {
  return { status: "enabled", capability_config: {}, ...overrides } as ManagedAgentInstanceSummary;
}

const LEGAL = instance({ agent_instance_id: "legal", display_name: "Legal", description: "Checks clauses." });
const LEGAL_OPS = instance({ agent_instance_id: "legal-ops", display_name: "Legal ops" });
const OFF = instance({ agent_instance_id: "off", display_name: "Off", status: "disabled" });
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
const ALL = [CALLER, LEGAL, LEGAL_OPS, OFF];

describe("mentionableAgents", () => {
  it("lists the active callable agents of both modes, by their current name", () => {
    expect(mentionableAgents(CALLER, ALL)).toEqual([
      { id: "legal", name: "Legal", description: "Checks clauses." },
      { id: "legal-ops", name: "Legal ops", description: undefined },
    ]);
  });

  it("offers nothing when delegation is not enabled on the agent", () => {
    expect(mentionableAgents({ ...CALLER, selected_capability_ids: [] }, ALL)).toEqual([]);
    expect(mentionableAgents(undefined, ALL)).toEqual([]);
  });
});

describe("findMentions", () => {
  const agents = mentionableAgents(CALLER, ALL);

  it("finds each delimited @Name, the longest name first", () => {
    const text = "@Legal ops, then ask @Legal.";
    expect(findMentions(text, agents).map(({ from, to, agent }) => [from, to, agent.id])).toEqual([
      [0, 10, "legal-ops"],
      [21, 27, "legal"],
    ]);
    expect(agentMentions(`${text} @Legal`, agents)).toEqual([
      { kind: "agent", id: "legal-ops" },
      { kind: "agent", id: "legal" },
    ]);
  });

  it("ignores an @ glued to a word or a name that runs on", () => {
    expect(findMentions("mail@Legal @Legalese", agents)).toEqual([]);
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
