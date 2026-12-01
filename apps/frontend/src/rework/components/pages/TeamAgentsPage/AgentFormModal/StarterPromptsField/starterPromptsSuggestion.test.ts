// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it, vi } from "vitest";
import { INSTANCE, TEMPLATE } from "../../weaverAgentFixtures";
import {
  buildStarterPromptsRequest,
  rewriteStarterPrompts,
  starterPromptsOutdated,
  starterPromptsSource,
} from "./starterPromptsSuggestion";

vi.mock("../../../../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  useSuggestStarterPromptsMutation: () => [vi.fn()],
}));

const KEY = "prompts.system";
const template = {
  ...TEMPLATE,
  creation_assistant_prompt_key: KEY,
  available_capabilities: [
    { id: "web", name: "cap.web", description: "cap.web.description" },
    { id: "docs", name: "cap.docs" },
  ],
};
const agent = {
  displayName: "Météo",
  description: "",
  tuningValues: { [KEY]: "  Tu es un météorologue.  " },
  selectedCapabilityIds: ["web"],
};
const source = starterPromptsSource("space", template, agent)!;
const saved = {
  ...INSTANCE,
  starter_prompts: ["Quel temps ?"],
  starter_prompts_auto: true,
  tuning_field_values: { [KEY]: "Tu es un météorologue." },
  selected_capability_ids: ["web"],
};

describe("starterPromptsSource", () => {
  it("needs a space, the assistant and a system prompt", () => {
    expect(source.systemPrompt.trim()).toBe("Tu es un météorologue.");
    expect(starterPromptsSource(undefined, template, agent)).toBeNull();
    expect(starterPromptsSource("space", { ...template, creation_assistant_prompt_key: null }, agent)).toBeNull();
    expect(starterPromptsSource("space", { ...template, status: "dependency_unavailable" }, agent)).toBeNull();
    expect(starterPromptsSource("space", template, { ...agent, tuningValues: { [KEY]: "  " } })).toBeNull();
  });
});

describe("starterPromptsOutdated", () => {
  const edited = (patch: Partial<typeof agent>) => starterPromptsSource("space", template, { ...agent, ...patch });

  it("rewrites automatic prompts only when their sources changed or they are missing", () => {
    expect(starterPromptsOutdated(true, source, saved)).toBe(false);
    expect(starterPromptsOutdated(true, edited({ tuningValues: { [KEY]: "Tu es un climatologue." } }), saved)).toBe(
      true,
    );
    expect(starterPromptsOutdated(true, edited({ selectedCapabilityIds: [] }), saved)).toBe(true);
    expect(starterPromptsOutdated(true, source, { ...saved, starter_prompts: [] })).toBe(true);
    expect(starterPromptsOutdated(true, source, { ...saved, starter_prompts_auto: false })).toBe(true);
    expect(starterPromptsOutdated(true, source, undefined)).toBe(true);
  });

  it("never writes them in manual mode or without a source", () => {
    expect(starterPromptsOutdated(false, source, undefined)).toBe(false);
    expect(starterPromptsOutdated(true, null, undefined)).toBe(false);
  });
});

it("describes only the selected capabilities, in the author's language", () => {
  expect(buildStarterPromptsRequest(source, "fr-FR", (key) => `t:${key}`)).toEqual({
    system_prompt: "Tu es un météorologue.",
    language: "fr",
    agent_name: "Météo",
    agent_description: null,
    capabilities: [{ id: "web", name: "t:cap.web", description: "t:cap.web.description" }],
  });
});

describe("rewriteStarterPrompts", () => {
  it("stores new prompts and reports success", async () => {
    const store = vi.fn().mockResolvedValue(undefined);
    expect(await rewriteStarterPrompts(async () => ["Quel temps ?"], store)).toBe(true);
    expect(store).toHaveBeenCalledWith(["Quel temps ?"]);
  });

  it("keeps the saved prompts when the assistant fails and reports a failed store", async () => {
    const store = vi.fn().mockRejectedValue(new Error("offline"));
    expect(await rewriteStarterPrompts(async () => null, store)).toBe(false);
    expect(store).not.toHaveBeenCalled();
    expect(await rewriteStarterPrompts(async () => ["Quel temps ?"], store)).toBe(false);
  });
});
