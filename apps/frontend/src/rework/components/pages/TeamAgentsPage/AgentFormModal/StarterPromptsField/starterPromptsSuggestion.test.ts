// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it, vi } from "vitest";
import { INSTANCE } from "../../weaverAgentFixtures";
import { buildStarterPromptsRequest, starterPromptsOutdated } from "./starterPromptsSuggestion";

vi.mock("../../../../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  useSuggestStarterPromptsMutation: () => [vi.fn()],
}));

const KEY = "prompts.system";
const saved = {
  ...INSTANCE,
  starter_prompts: ["Quel temps ?"],
  starter_prompts_auto: true,
  tuning_field_values: { [KEY]: "Tu es un météorologue." },
  selected_capability_ids: ["web"],
};
const next = { auto: true, systemPrompt: "Tu es un météorologue.", selectedCapabilityIds: ["web"] };

describe("starterPromptsOutdated", () => {
  it("rewrites automatic prompts only when their sources changed or they are missing", () => {
    expect(starterPromptsOutdated(next, saved, KEY)).toBe(false);
    expect(starterPromptsOutdated({ ...next, systemPrompt: "Tu es un climatologue." }, saved, KEY)).toBe(true);
    expect(starterPromptsOutdated({ ...next, selectedCapabilityIds: [] }, saved, KEY)).toBe(true);
    expect(starterPromptsOutdated(next, { ...saved, starter_prompts: [] }, KEY)).toBe(true);
    expect(starterPromptsOutdated(next, { ...saved, starter_prompts_auto: false }, KEY)).toBe(true);
    expect(starterPromptsOutdated(next, undefined, KEY)).toBe(true);
  });

  it("never writes them in manual mode or without a system prompt", () => {
    expect(starterPromptsOutdated({ ...next, auto: false }, undefined, KEY)).toBe(false);
    expect(starterPromptsOutdated({ ...next, systemPrompt: "  " }, undefined, KEY)).toBe(false);
  });
});

it("describes only the selected capabilities, in the author's language", () => {
  const request = buildStarterPromptsRequest(
    {
      spaceId: "space",
      templateId: "template",
      systemPrompt: "  Tu es un météorologue.  ",
      agentName: "Météo",
      agentDescription: "",
      capabilities: [
        { id: "web", name: "cap.web", description: "cap.web.description" },
        { id: "docs", name: "cap.docs" },
      ],
      selectedCapabilityIds: ["web"],
    },
    "fr-FR",
    (key) => `t:${key}`,
  );
  expect(request).toEqual({
    system_prompt: "Tu es un météorologue.",
    language: "fr",
    agent_name: "Météo",
    agent_description: null,
    capabilities: [{ id: "web", name: "t:cap.web", description: "t:cap.web.description" }],
  });
});
