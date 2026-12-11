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

// End to end through the real modal, form body and assistant dialog: what the
// user sees in the form fields after applying a draft. Only network hooks are mocked.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AgentTemplateSummary,
  AvailableModelProfileList,
  ManagedAgentInstanceSummary,
  TeamRoutingPolicy,
} from "../../../../../slices/controlPlane/controlPlaneOpenApi";

const draftAgent = vi.fn();
const modelRead = vi.hoisted(() => ({
  policy: undefined as TeamRoutingPolicy | undefined,
  models: undefined as AvailableModelProfileList | undefined,
  modelsError: false,
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { defaultValue?: string }) => opts?.defaultValue ?? key,
    i18n: { language: "en" },
  }),
}));
vi.mock("react-redux", () => ({ useDispatch: () => vi.fn() }));
vi.mock("@shared/molecules/Toast/ToastProvider", () => ({
  useToast: () => ({ showError: vi.fn(), showSuccess: vi.fn(), showInfo: vi.fn() }),
}));
vi.mock("../../../../../hooks/useFrontendProperties.ts", () => ({
  useFrontendProperties: () => ({ agentsNicknameSingular: "agent" }),
}));
vi.mock("../../../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  useDraftAgentMutation: () => [draftAgent],
  useUsersByIdsQuery: () => ({ data: [] }),
  useTeamRoutingPolicyQuery: () => ({ currentData: modelRead.policy }),
  useAvailableModelProfilesQuery: () => ({ currentData: modelRead.models, isError: modelRead.modelsError }),
}));
vi.mock("../../../../../slices/controlPlane/controlPlaneApiEnhancements.ts", () => ({
  useDraftAgentMutation: () => [draftAgent],
  useUsersByIdsQuery: () => ({ data: [] }),
  useTeamRoutingPolicyQuery: () => ({ currentData: modelRead.policy }),
  useAvailableModelProfilesQuery: () => ({ currentData: modelRead.models, isError: modelRead.modelsError }),
}));
vi.mock("../../../../../slices/controlPlane/controlPlaneOpenApi.ts", () => ({
  useGetContextPromptsEarlyControlPlaneV1TeamsTeamIdPromptsContextGetQuery: () => ({ data: [] }),
  useGetTeamPromptCategoriesControlPlaneV1TeamsTeamIdPromptCategoriesGetQuery: () => ({ data: [] }),
  useLazyGetTeamPromptControlPlaneV1TeamsTeamIdPromptsPromptIdGetQuery: () => [vi.fn(), { isLoading: false }],
  usePostRecordPromptUseControlPlaneV1TeamsTeamIdPromptsPromptIdUsePostMutation: () => [vi.fn()],
}));
// CodeMirror does not run under happy-dom; a textarea shows the same value.
vi.mock("@shared/molecules/PromptEditor/PromptEditor", () => ({
  PROMPT_EDITOR_ROWS: 15,
  PromptEditor: ({ value, onChange }: { value: string; onChange: (next: string) => void }) => (
    <textarea data-testid="prompt-editor" value={value} onChange={(e) => onChange(e.target.value)} />
  ),
}));
vi.mock("@shared/molecules/PromptEditor/PromptEditor.tsx", () => ({
  PROMPT_EDITOR_ROWS: 15,
  PromptEditor: ({ value, onChange }: { value: string; onChange: (next: string) => void }) => (
    <textarea data-testid="prompt-editor" value={value} onChange={(e) => onChange(e.target.value)} />
  ),
}));

import AgentFormModal from "./AgentFormModal";

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const KEY = "rework.teams.formAgent.creationAssistant";

const TEMPLATE = {
  template_id: "runtime:agent",
  display_name: "Template name",
  description: "Template description",
  default_capability_ids: [],
  available_capabilities: [
    { id: "team_wiki", name: "Wiki", description: "", route_base_url: "" },
    { id: "html_artifact", name: "HTML", description: "", route_base_url: "" },
  ],
  default_tuning_fields: [
    { key: "prompts.system", type: "prompt", title: "Prompt", default: "", ui: { group: "Prompts" } },
  ],
} as unknown as AgentTemplateSummary;

const DRAFT = {
  name: "Assistant RH",
  role: "Répond aux questions RH",
  description: "Aide les salariés sur les congés.",
  system_prompt: "You answer HR questions.",
  capability_ids: ["team_wiki"],
};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  modelRead.policy = undefined;
  modelRead.models = undefined;
  modelRead.modelsError = false;
  draftAgent.mockReset();
  draftAgent.mockReturnValue({ unwrap: () => Promise.resolve(DRAFT), abort: vi.fn() });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.getElementById("modal-portal")?.remove();
});

const buttonWith = (text: string) =>
  [...document.querySelectorAll("button")].find((node) => node.textContent?.includes(text)) as HTMLButtonElement;

async function click(text: string) {
  await act(async () => {
    buttonWith(text).click();
  });
}

function typeInto(node: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  act(() => {
    setter.call(node, value);
    node.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const inputLabelled = (label: string) => {
  const node = [...document.querySelectorAll("label")].find((l) => l.textContent?.startsWith(label));
  return document.getElementById(node!.htmlFor) as HTMLInputElement | HTMLTextAreaElement;
};

function renderModal(takenNames: ReadonlySet<string> = new Set(), template = TEMPLATE) {
  const onSubmit = vi.fn().mockResolvedValue(undefined);
  act(() => {
    root.render(
      <MemoryRouter>
        <AgentFormModal
          isOpen
          isSubmitting={false}
          mode="create"
          teamId="team-1"
          takenNames={takenNames}
          templates={[template]}
          onClose={vi.fn()}
          onSubmit={onSubmit}
        />
      </MemoryRouter>,
    );
  });
  return onSubmit;
}

const EDIT_INSTANCE = {
  agent_instance_id: "agent-1",
  template_id: TEMPLATE.template_id,
  display_name: "Existing agent",
  role: "Existing agent",
  usage_statement: "Internal use only.",
  recommended_chat_profile_id: "chat.stored",
} as ManagedAgentInstanceSummary;

function renderEditModal(onSubmit: (payload: unknown) => Promise<void>) {
  act(() => {
    root.render(
      <AgentFormModal
        isOpen
        isSubmitting={false}
        mode="edit"
        teamId="team-1"
        templates={[TEMPLATE]}
        editInstance={EDIT_INSTANCE}
        onClose={vi.fn()}
        onSubmit={onSubmit}
      />,
    );
  });
}

async function applyDraftThroughDialog() {
  await click(`${KEY}.open`);
  const dialogs = document.querySelectorAll('[role="dialog"]');
  typeInto(dialogs[dialogs.length - 1].querySelector("textarea") as HTMLTextAreaElement, "An HR helper");
  await click(`${KEY}.generate`);
  await click(`${KEY}.apply`);
}

describe("AgentFormModal + creation assistant (real body and dialog)", () => {
  it("waits for model reads and clears an unavailable recommendation even after switching tabs", async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    renderEditModal(onSubmit);

    expect(buttonWith("rework.save").disabled).toBe(true);
    await click("rework.teams.formAgent.sections.prompts");
    modelRead.policy = { team_id: "team-1", version: 1, disabled_model_ids: [] };
    modelRead.models = {
      profiles: [{ profile_id: "chat.default", capability_id: "model__default", name: "default" }],
      effective_default_profile_id: "chat.default",
    };
    renderEditModal(onSubmit);

    expect(buttonWith("rework.save").disabled).toBe(false);
    await click("rework.save");
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ recommendedChatProfileId: null }));
  });

  it("keeps a selectable recommendation pinned when saving the agent", async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    modelRead.policy = { team_id: "team-1", version: 1, disabled_model_ids: [] };
    modelRead.models = {
      profiles: [{ profile_id: "chat.stored", capability_id: "model__available", name: "available" }],
      effective_default_profile_id: "chat.stored",
    };
    renderEditModal(onSubmit);

    await click("rework.save");
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ recommendedChatProfileId: "chat.stored" }));
  });

  it("keeps the stored recommendation when models cannot be checked", async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    modelRead.modelsError = true;
    modelRead.policy = { team_id: "team-1", version: 1, disabled_model_ids: [] };
    modelRead.models = {
      profiles: [{ profile_id: "chat.default", capability_id: "model__default", name: "default" }],
      effective_default_profile_id: "chat.default",
    };
    renderEditModal(onSubmit);

    expect(document.body.textContent).toContain("rework.teams.formAgent.fields.recommendedModel.loadError");
    await click("rework.save");
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ recommendedChatProfileId: "chat.stored" }));
  });

  it("shows the applied draft in the visible form fields", async () => {
    renderModal();
    expect(inputLabelled("rework.teams.formAgent.fields.name.label").value).toBe("Template name");

    await applyDraftThroughDialog();
    // Seeded values are not the user's: no overwrite confirmation, the dialog just closes.
    expect(document.body.textContent).not.toContain(`${KEY}.overwrite.title`);
    expect(buttonWith(`${KEY}.apply`)).toBeUndefined();

    expect(inputLabelled("rework.teams.formAgent.fields.name.label").value).toBe(DRAFT.name);
    expect(inputLabelled("rework.teams.formAgent.fields.role.label").value).toBe(DRAFT.role);
    expect(inputLabelled("rework.teams.formAgent.fields.description.label").value).toBe(DRAFT.description);

    await click("rework.teams.formAgent.sections.prompts");
    expect((document.querySelector('[data-testid="prompt-editor"]') as HTMLTextAreaElement).value).toBe(
      DRAFT.system_prompt,
    );
  });

  it("checks an applied assistant name even after the user edits the name field", async () => {
    const onSubmit = renderModal(new Set([DRAFT.name.toLowerCase()]));
    const name = inputLabelled("rework.teams.formAgent.fields.name.label") as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    act(() => {
      setter.call(name, "Custom name");
      name.dispatchEvent(new Event("input", { bubbles: true }));
    });

    await applyDraftThroughDialog();
    await click(`${KEY}.overwrite.confirm`);

    expect(name.value).toBe(DRAFT.name);
    expect(document.body.textContent).toContain("rework.teams.formAgent.fields.name.taken");
    expect(buttonWith("rework.create").disabled).toBe(true);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("submits the applied name and capabilities", async () => {
    const onSubmit = renderModal();
    await applyDraftThroughDialog();

    await click("rework.teams.formAgent.sections.commitments");
    typeInto(
      inputLabelled("rework.teams.formAgent.fields.usageStatement.label") as HTMLTextAreaElement,
      "Internal use only.",
    );
    await click("rework.create");

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit.mock.calls[0][0]).toMatchObject({
      displayName: DRAFT.name,
      selectedCapabilityIds: ["team_wiki"],
    });
  });

  it("saves a pack exclusion and an inherited tool's custom settings", async () => {
    const onSubmit = renderModal(undefined, {
      ...TEMPLATE,
      inherited_capability_ids: ["spreadsheet", "document_extract"],
      available_capabilities: [
        {
          id: "spreadsheet",
          version: "1",
          name: "Spreadsheet",
          description: "Generate spreadsheets",
          icon: "table_chart",
        },
        {
          id: "document_extract",
          version: "1",
          name: "Extract information",
          description: "Read a document",
          icon: "find_in_page",
          config_fields: [{ key: "require_confirmation", type: "boolean", title: "Confirm extraction", default: true }],
        },
      ],
    });

    await click("rework.teams.formAgent.sections.tools");
    const spreadsheet = buttonWith("rework.teams.formAgent.capabilities.packs.spreadsheet.title");
    expect(spreadsheet.getAttribute("aria-checked")).toBe("true");
    act(() => spreadsheet.click());
    expect(spreadsheet.getAttribute("aria-checked")).toBe("false");

    act(() =>
      document
        .querySelector<HTMLInputElement>('input[aria-label="rework.teams.formAgent.capabilities.viewToggle.aria"]')!
        .click(),
    );
    expect(document.querySelector<HTMLInputElement>('input[aria-label="Spreadsheet"]')!.checked).toBe(false);
    const confirmation = [...document.querySelectorAll("label")]
      .find((label) => label.textContent?.includes("Confirm extraction"))!
      .querySelector<HTMLInputElement>("input")!;
    expect(confirmation.checked).toBe(true);
    act(() => confirmation.click());

    await click("rework.teams.formAgent.sections.commitments");
    typeInto(
      inputLabelled("rework.teams.formAgent.fields.usageStatement.label") as HTMLTextAreaElement,
      "Internal use.",
    );
    await click("rework.create");
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        selectedCapabilityIds: ["document_extract"],
        excludedInheritedCapabilityIds: ["spreadsheet"],
        capabilityConfigValues: { document_extract: { require_confirmation: false } },
      }),
    );
  });

  it.each([true, false])(
    "preserves the Advanced diagram choice (%s) when applying suggested tools",
    async (checked) => {
      const onSubmit = renderModal(undefined, {
        ...TEMPLATE,
        inherited_capability_ids: ["technical_diagram"],
        available_capabilities: [
          ...(TEMPLATE.available_capabilities ?? []),
          {
            id: "technical_diagram",
            version: "1",
            name: "Technical diagrams",
            description: "Editable draw.io diagrams",
            icon: "schema",
          },
        ],
      });

      await click("rework.teams.formAgent.sections.tools");
      const advanced = document.querySelector<HTMLInputElement>(
        'input[aria-label="rework.teams.formAgent.capabilities.viewToggle.aria"]',
      )!;
      act(() => advanced.click());
      const diagram = () => document.querySelector<HTMLInputElement>('input[aria-label="Technical diagrams"]')!;
      expect(diagram().checked).toBe(true);
      if (!checked) act(() => diagram().click());

      await applyDraftThroughDialog();
      expect(diagram().checked).toBe(checked);

      await click("rework.teams.formAgent.sections.commitments");
      typeInto(
        inputLabelled("rework.teams.formAgent.fields.usageStatement.label") as HTMLTextAreaElement,
        "Internal use.",
      );
      await click("rework.create");
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({
          selectedCapabilityIds: ["team_wiki"],
          excludedInheritedCapabilityIds: checked ? undefined : ["technical_diagram"],
        }),
      );
    },
  );
});
