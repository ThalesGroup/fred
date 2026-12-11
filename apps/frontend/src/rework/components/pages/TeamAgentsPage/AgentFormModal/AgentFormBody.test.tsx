// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { act, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { expect, it, vi } from "vitest";
import { AgentFormBody } from "./AgentFormBody";
import { CAP_TABULAR } from "./toolPacks";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "fr" } }),
}));
vi.mock("react-redux", () => ({ useDispatch: () => vi.fn() }));
vi.mock("./RecommendedModelField/RecommendedModelField", () => ({ RecommendedModelField: () => null }));
vi.mock("../../../../features/capabilities/configWidgetRegistry", () => ({ configWidgetFor: () => undefined }));
vi.mock("../../../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  usePromptCatalogQuery: () => ({}),
  useAgentMemoryQuery: () => ({}),
  useListPromptCategoriesQuery: () => ({}),
  useLazyGetPromptQuery: () => [vi.fn(), {}],
}));
vi.mock("@shared/molecules/DocumentLibraryScopePicker/DocumentLibraryScopePicker", () => ({
  DocumentLibraryScopePicker: ({
    value,
    onChange,
    showDocuments,
  }: {
    value: { folderIds: string[] };
    onChange: (value: { folderIds: string[]; documentIds: string[] }) => void;
    showDocuments: boolean;
  }) => (
    <button
      data-testid="folders"
      data-documents={showDocuments}
      onClick={() => onChange({ folderIds: ["folder-a"], documentIds: [] })}
    >
      {value.folderIds.join(",")}
    </button>
  ),
}));

function baseProps(): Omit<
  ComponentProps<typeof AgentFormBody>,
  "capabilityConfigValues" | "onCapabilityConfigChange"
> {
  return {
    mode: "edit",
    templateId: "template",
    displayName: "Analyst",
    role: "",
    description: "",
    usageStatement: "",
    usageValidated: false,
    onUsageValidatedChange: vi.fn(),
    starterPrompts: {
      value: [],
      onChange: vi.fn(),
      assistant: true,
      auto: true,
      onAutoChange: vi.fn(),
      canGenerate: false,
      onGenerate: vi.fn(),
    },
    templates: [
      {
        template_id: "template",
        source_agent_id: "assistant",
        source_runtime_id: "pod",
        status: "available",
        display_name: "Assistant",
        description: "Assistant",
        category: "general",
        capabilities: [],
        default_capability_ids: [],
        required_capability_ids: [],
        default_tuning_fields: [],
        supports_hitl: false,
        supports_conversation_fork: false,
        supports_managed_mcp: true,
        tags: [],
        team_instantiable: true,
        supports_capabilities: true,
        available_capabilities: [
          {
            id: CAP_TABULAR,
            name: "Tabular",
            description: "CSV",
            config_fields: [
              { key: bindingKey, type: "boolean", title: "mcp.servers.tabular.libraryBinding.title", default: false },
              {
                key: foldersKey,
                type: "array",
                title: "Folders",
                default: [],
                ui: { widget: "document_libraries", visible_when: bindingKey },
              },
            ],
          },
        ],
      },
    ],
    tuningFieldValues: {},
    selectedCapabilityIds: [CAP_TABULAR],
    capabilityAssetFiles: {},
    isSubmitting: false,
    submitAttempted: false,
    activeSection: "tools",
    errorSections: new Set(),
    teamId: "space",
    recommendedModel: null,
    onRecommendedModelChange: vi.fn(),
    onSectionChange: vi.fn(),
    onDisplayNameChange: vi.fn(),
    onRoleChange: vi.fn(),
    onDescriptionChange: vi.fn(),
    onUsageStatementChange: vi.fn(),
    onTuningChange: vi.fn(),
    onCapabilitySelectionChange: vi.fn(),
    onCapabilitySelectionReplace: vi.fn(),
    onCapabilityAssetFileChange: vi.fn(),
    onCapabilityBlockingErrorChange: vi.fn(),
  };
}

const bindingKey = "chat_options.libraries_binding";
const foldersKey = "chat_options.bound_library_ids";

it.each([false, true])("edits and reopens tabular restrictions in both views (required: %s)", (required) => {
  const container = document.createElement("div");
  let root = createRoot(container);
  let config: Record<string, unknown> = {};
  const props = baseProps();
  props.templates[0].required_capability_ids = required ? [CAP_TABULAR] : [];
  const render = () =>
    root.render(
      <MemoryRouter>
        <AgentFormBody
          {...props}
          capabilityConfigValues={{ [CAP_TABULAR]: config }}
          onCapabilityConfigChange={(id, key, value) => {
            expect(id).toBe(CAP_TABULAR);
            config = { ...config, [key]: value };
            render();
          }}
        />
      </MemoryRouter>,
    );
  const bindingToggle = () =>
    Array.from(container.querySelectorAll<HTMLInputElement>("input[type=checkbox]")).find((input) =>
      input.closest("label")?.parentElement?.textContent?.includes("mcp.servers.tabular.libraryBinding.title"),
    );
  act(render);
  expect(container.textContent).toContain("mcp.servers.tabular.libraryBinding.title");
  expect(container.querySelector('[data-testid="folders"]')).toBeNull();
  act(() => bindingToggle()?.click());
  expect(config[bindingKey]).toBe(true);
  act(() => container.querySelector<HTMLButtonElement>('[data-testid="folders"]')?.click());
  expect(config[foldersKey]).toEqual(["folder-a"]);
  expect(container.querySelector('[data-testid="folders"]')?.getAttribute("data-documents")).toBe("false");
  act(() => root.unmount());
  root = createRoot(container);
  act(render);
  expect(container.querySelector('[data-testid="folders"]')?.textContent).toBe("folder-a");
  act(() =>
    container
      .querySelector<HTMLInputElement>('input[aria-label="rework.teams.formAgent.capabilities.viewToggle.aria"]')
      ?.click(),
  );
  expect(container.querySelector('[data-testid="folders"]')?.textContent).toBe("folder-a");
  act(() => bindingToggle()?.click());
  expect(config[bindingKey]).toBe(false);
  expect(container.querySelector('[data-testid="folders"]')).toBeNull();
  expect(config[foldersKey]).toEqual(["folder-a"]);
  act(() => root.unmount());
});

it("toggles Marketplace visibility from anywhere on its card, once", () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  const onDiscoverableChange = vi.fn();
  act(() =>
    root.render(
      <MemoryRouter>
        <AgentFormBody
          {...baseProps()}
          activeSection="general"
          discoverable={false}
          onDiscoverableChange={onDiscoverableChange}
          capabilityConfigValues={{}}
          onCapabilityConfigChange={vi.fn()}
        />
      </MemoryRouter>,
    ),
  );
  const description = [...container.querySelectorAll("span")].find(
    (span) => span.textContent === "rework.resourceDiscovery.visibilityHint",
  )!;
  act(() => description.click());
  expect(onDiscoverableChange).toHaveBeenLastCalledWith(true);
  act(() => container.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
  expect(onDiscoverableChange).toHaveBeenCalledTimes(2);
  act(() => root.unmount());
});

it("shows incomplete organization tools while keeping selected guidance removable", () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  const props = baseProps();
  props.templates[0].available_capabilities = [
    { id: "business_process", name: "Organization", description: "Workspaces", config_fields: [] },
  ];
  const replace = vi.fn();
  act(() =>
    root.render(
      <MemoryRouter>
        <AgentFormBody
          {...props}
          selectedCapabilityIds={["business_process"]}
          onCapabilitySelectionReplace={replace}
          capabilityConfigValues={{}}
          onCapabilityConfigChange={vi.fn()}
        />
      </MemoryRouter>,
    ),
  );
  const toggle = [...container.querySelectorAll<HTMLButtonElement>('[role="switch"]')].find((item) =>
    item.textContent?.includes("capability.business_process.name"),
  )!;
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  expect(container.querySelector('[aria-label="Beta"]')).not.toBeNull();
  expect(container.textContent).toContain("rework.workspace.incompletePack");
  const prepare = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (item) => item.textContent === "rework.workspace.prepareTools",
  )!;
  expect(prepare.disabled).toBe(true);
  act(() => toggle.click());
  expect(replace).toHaveBeenCalledWith({ selectedCapabilityIds: [], capabilityConfigValues: {} });
  act(() =>
    container
      .querySelector<HTMLInputElement>('input[aria-label="rework.teams.formAgent.capabilities.viewToggle.aria"]')!
      .click(),
  );
  expect(container.querySelector('[aria-label="Beta"]')).not.toBeNull();
  act(() => root.unmount());
});

it("shows who reviewed the Engagement, a legacy review, or why the agent waits", () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  const onUsageValidatedChange = vi.fn();
  const saved = {
    usage_statement: "Use",
    usage_validated_at: "2026-12-01T10:05:00",
    usage_validated_by: "bob",
    usage_validated_by_name: "Bob Martin",
  } as ComponentProps<typeof AgentFormBody>["editInstance"];
  const render = (usageValidated: boolean, editInstance = saved, usageStatement = "Use") =>
    act(() =>
      root.render(
        <MemoryRouter>
          <AgentFormBody
            {...baseProps()}
            activeSection="commitments"
            usageStatement={usageStatement}
            usageValidated={usageValidated}
            onUsageValidatedChange={onUsageValidatedChange}
            editInstance={editInstance}
            capabilityConfigValues={{}}
            onCapabilityConfigChange={vi.fn()}
          />
        </MemoryRouter>,
      ),
    );
  const review = "rework.teams.formAgent.fields.usageStatement.review";
  render(true);
  expect(container.textContent).toContain(`${review}.validatedBy`);
  render(true, { ...saved!, usage_validated_by: null });
  expect(container.textContent).toContain(`${review}.legacy`);
  // An edited text no longer carries the saved review: checked again, it shows the coming stamp.
  render(true, saved, "Edited");
  expect(container.textContent).toContain(`${review}.validatedBy`);
  render(false);
  expect(container.textContent).toContain(`${review}.pending`);
  const checkbox = container.querySelector('input[type="checkbox"]') as HTMLInputElement;
  act(() => checkbox.click());
  expect(onUsageValidatedChange).toHaveBeenCalledWith(true);
  act(() => root.unmount());
});
