// @vitest-environment happy-dom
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

// The creation assistant's single entry point: the form header button, and
// what applying a draft writes into the form.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AgentTemplateSummary,
  ManagedAgentInstanceSummary,
} from "../../../../../slices/controlPlane/controlPlaneOpenApi";

const h = vi.hoisted(() => ({
  body: vi.fn(),
  dialog: vi.fn(),
}));

vi.mock("./StarterPromptsField/starterPromptsSuggestion", async (importActual) => ({
  ...(await importActual<typeof import("./StarterPromptsField/starterPromptsSuggestion")>()),
  useSuggestStarterPrompts: () => vi.fn(),
  StarterPromptsProgressDialog: () => null,
}));
vi.mock("@shared/molecules/Toast/ToastProvider", () => ({ useToast: () => ({ showWarn: vi.fn() }) }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }),
}));
// Model reads are outside these form interaction tests; keep them isolated from Redux.
vi.mock("../../../../../slices/legacyControlPlane/legacyControlPlaneApiEnhancements.ts", () => ({
  useTeamRoutingPolicyQuery: () => ({ currentData: undefined, isError: false }),
  useAvailableModelProfilesQuery: () => ({ currentData: undefined, isError: false }),
}));
vi.mock("../../../../../hooks/useFrontendProperties.ts", () => ({
  useFrontendProperties: () => ({ agentsNicknameSingular: "agent" }),
}));
vi.mock("./AgentFormBody.tsx", () => ({
  AgentFormBody: (props: Record<string, unknown>) => {
    h.body(props);
    return <div data-testid="form-body" />;
  },
}));
vi.mock("./TemplateBrowser/TemplateBrowser.tsx", () => ({
  TemplateBrowser: ({ onSelect }: { onSelect: (id: string) => void }) => (
    <button onClick={() => onSelect("runtime:agent")}>pick-template</button>
  ),
}));
vi.mock("./CreationAssistantDialog/CreationAssistantDialog.tsx", () => ({
  CreationAssistantDialog: (props: { open: boolean }) => {
    h.dialog(props);
    return props.open ? <div data-testid="assistant-dialog" /> : null;
  },
}));

import AgentFormModal from "./AgentFormModal";

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const TEMPLATE = {
  template_id: "runtime:agent",
  display_name: "Template name",
  creation_assistant_prompt_key: "prompts.system",
  supports_capabilities: true,
  description: "Template description",
  default_capability_ids: [],
  available_capabilities: [{ id: "team_wiki" }, { id: "html_artifact" }],
  default_tuning_fields: [{ key: "prompts.system", type: "prompt", title: "Prompt", default: "" }],
} as unknown as AgentTemplateSummary;

const INSTANCE = {
  template_id: "runtime:agent",
  agent_instance_id: "instance-1",
  configuration_revision: 1,
  display_name: "Existing",
  role: "Old role",
  description: "",
  usage_statement: "",
  tuning_field_values: { "prompts.system": "Old prompt" },
  selected_capability_ids: [],
} as unknown as ManagedAgentInstanceSummary;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  h.body.mockReset();
  h.dialog.mockReset();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.getElementById("modal-portal")?.remove();
});

function render(mode: "create" | "edit", template = TEMPLATE, instance = INSTANCE, isSubmitting = false) {
  const onClose = vi.fn();
  act(() => {
    root.render(
      <AgentFormModal
        isOpen
        isSubmitting={isSubmitting}
        mode={mode}
        teamId="team-1"
        templates={[template]}
        editInstance={mode === "edit" ? instance : undefined}
        onClose={onClose}
        onSubmit={vi.fn()}
      />,
    );
  });
  return onClose;
}

const assistantButton = () =>
  [...document.querySelectorAll("button")].find((node) =>
    node.textContent?.includes("rework.teams.formAgent.creationAssistant.open"),
  ) as HTMLButtonElement;
const lastBodyProps = () => h.body.mock.lastCall?.[0] as Record<string, unknown>;
describe("Weaver creation assistant", () => {
  it("only cancels agent creation with the Cancel button", () => {
    const onClose = render("create");
    const backdrop = document.querySelector<HTMLElement>('[aria-labelledby="agent-form-modal-title"]')!;
    act(() => {
      backdrop.click();
      backdrop.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(onClose).not.toHaveBeenCalled();
    const cancel = [...backdrop.querySelectorAll("button")].find((node) => node.textContent === "rework.cancel")!;
    act(() => cancel.click());
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("automatically selects the sole eligible template", () => {
    render("create");
    expect([...document.querySelectorAll("button")].some((node) => node.textContent === "pick-template")).toBe(false);
    expect(assistantButton().disabled).toBe(false);
    expect(lastBodyProps().starterPrompts).toMatchObject({ value: [], auto: true, assistant: true });
    act(() => assistantButton().click());
    expect(h.dialog.mock.lastCall?.[0]).toMatchObject({ open: true, spaceId: "team-1", templateId: "runtime:agent" });
  });
  it("applies only selected draft values to the canonical field and preserves unrelated form values", () => {
    render("edit");
    const props = h.dialog.mock.lastCall?.[0] as unknown as { onApply: (draft: object) => void };
    act(() => props.onApply({ name: "New name", systemPrompt: "New prompt" }));
    expect(lastBodyProps()).toMatchObject({
      displayName: "New name",
      role: "Old role",
      tuningFieldValues: { "prompts.system": "New prompt" },
    });
  });
  it("applies identity, prompt and capabilities together without overwriting the generated fields", () => {
    render("edit");
    const props = h.dialog.mock.lastCall?.[0] as unknown as { onApply: (draft: object) => void };
    act(() =>
      props.onApply({
        name: "Draft name",
        role: "Draft role",
        description: "Draft description",
        systemPrompt: "Draft prompt",
        capabilityIds: ["team_wiki"],
      }),
    );
    expect(lastBodyProps()).toMatchObject({
      displayName: "Draft name",
      role: "Draft role",
      description: "Draft description",
      tuningFieldValues: { "prompts.system": "Draft prompt" },
      selectedCapabilityIds: ["team_wiki"],
      usageStatement: "",
    });
  });
  it.each([{ manual: [] }, { manual: ["team_wiki"] }])(
    "keeps required tools separate from the draft recommendation ($manual)",
    ({ manual }) => {
      const saved = { ...INSTANCE, selected_capability_ids: manual };
      render("edit", { ...TEMPLATE, required_capability_ids: ["team_wiki"] }, saved);
      const props = h.dialog.mock.lastCall?.[0] as unknown as { onApply: (draft: object) => void };
      act(() => props.onApply({ capabilityIds: ["team_wiki", "html_artifact"] }));
      render("edit", { ...TEMPLATE, required_capability_ids: [] }, saved);
      expect(lastBodyProps().selectedCapabilityIds).toEqual([...manual, "html_artifact"]);
    },
  );
  it("keeps all document picker changes batched in one event on a required tool", () => {
    render("edit", { ...TEMPLATE, required_capability_ids: ["document_access"] });
    const change = lastBodyProps().onCapabilityConfigChange as (id: string, key: string, value: unknown) => void;
    act(() => {
      change("document_access", "bind_libraries", true);
      change("document_access", "library_tag_ids", ["folder"]);
      change("document_access", "document_uids", ["document"]);
    });
    expect(lastBodyProps().capabilityConfigValues).toMatchObject({
      document_access: { bind_libraries: true, library_tag_ids: ["folder"], document_uids: ["document"] },
    });
  });
  it("fills the Engagement tab from a ticked usage statement and hands the current one to the assistant", () => {
    render("edit");
    expect(h.dialog.mock.lastCall?.[0]).toMatchObject({ current: { usageStatement: "" } });
    const props = h.dialog.mock.lastCall?.[0] as unknown as { onApply: (draft: object) => void };
    act(() => props.onApply({ usageStatement: "Purpose: HR answers." }));
    expect(lastBodyProps()).toMatchObject({ usageStatement: "Purpose: HR answers.", role: "Old role" });
  });
  it("unmounts the assistant when writing becomes unavailable or the saved revision changes", () => {
    render("edit");
    act(() => assistantButton().click());
    expect(document.querySelector('[data-testid="assistant-dialog"]')).not.toBeNull();
    render("edit", TEMPLATE, INSTANCE, true);
    expect(document.querySelector('[data-testid="assistant-dialog"]')).toBeNull();
    render("edit");
    render("edit", TEMPLATE, { ...INSTANCE, configuration_revision: 2 });
    expect(document.querySelector('[data-testid="assistant-dialog"]')).toBeNull();
    expect(assistantButton().disabled).toBe(true);
  });
  it("closes the assistant when mode or edited instance changes", () => {
    render("edit");
    act(() => assistantButton().click());
    render("edit", TEMPLATE, { ...INSTANCE, agent_instance_id: "instance-2" });
    expect(document.querySelector('[data-testid="assistant-dialog"]')).toBeNull();
    act(() => assistantButton().click());
    render("create");
    expect(document.querySelector('[data-testid="assistant-dialog"]')).toBeNull();
  });
  it("does not infer eligibility from tuning fields when the server omits the canonical key", () => {
    render("edit", { ...TEMPLATE, creation_assistant_prompt_key: null });
    expect(assistantButton().disabled).toBe(true);
    expect(h.dialog).not.toHaveBeenCalled();
  });
  it("uses the server key even when another prompt field is present", () => {
    render("edit", { ...TEMPLATE, creation_assistant_prompt_key: "prompts.custom" });
    const props = h.dialog.mock.lastCall?.[0] as unknown as { onApply: (draft: object) => void };
    act(() => props.onApply({ systemPrompt: "Custom" }));
    expect(lastBodyProps().tuningFieldValues).toEqual({ "prompts.system": "Old prompt", "prompts.custom": "Custom" });
  });
});
