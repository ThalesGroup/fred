// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
import { act, type ReactNode, type InputHTMLAttributes } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { ModelCatalogForm } from "./ModelCatalogForm";
import { ModelMetadataDialog } from "./ModelMetadataDialog";
import { ModelReasoningTest, suggestReasoning } from "./ModelReasoningTest";
import type {
  ModelInventory,
  ModelMetadata,
  StoredModelOffer,
} from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import type { ReasoningFormatResult, TestReasoningApiResponse } from "../../../../../slices/runtime/runtimeOpenApi";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const h = vi.hoisted(() => ({
  test: vi.fn(),
  testResult: undefined as TestReasoningApiResponse | undefined,
  effective: undefined as ReasoningFormatResult | undefined,
  preview: vi.fn(),
  create: vi.fn(() => ({ unwrap: () => Promise.resolve("new-source") })),
  update: vi.fn(() => ({ unwrap: () => Promise.resolve() })),
  metadata: vi.fn(() => ({ unwrap: () => Promise.resolve<ModelMetadata>({}) })),
  refresh: vi.fn(() => ({ unwrap: () => Promise.resolve() })),
}));
vi.mock("../../../../../slices/runtime/runtimeOpenApi", () => ({
  runtimeApi: {
    injectEndpoints: () => ({
      usePreviewModelReasoningQuery: (request: unknown) => {
        h.preview(request);
        return { currentData: h.effective };
      },
      useTestModelReasoningMutation: () => [h.test, { data: h.testResult, isLoading: false }],
    }),
  },
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("../../ProcessPages/ProcessYamlEditor", () => ({
  ProcessYamlEditor: ({
    value,
    onChange,
    ariaLabel,
  }: {
    value: string;
    onChange: (text: string) => void;
    ariaLabel: string;
  }) => <textarea aria-label={ariaLabel} value={value} onChange={(event) => onChange(event.target.value)} />,
}));
vi.mock("@shared/molecules/Toast/ToastProvider", () => ({ useToast: () => ({ showError: vi.fn() }) }));
vi.mock("@shared/atoms/TextInput/TextInput", () => ({
  default: ({
    label,
    explanation: _explanation,
    compact: _compact,
    size: _size,
    icon,
    showCharacterCount: _showCharacterCount,
    ...props
  }: Omit<InputHTMLAttributes<HTMLInputElement>, "size"> & {
    label?: string;
    explanation?: string;
    compact?: boolean;
    size?: string;
    icon?: { type: string };
    showCharacterCount?: boolean;
  }) => (
    <label>
      {label}
      <input aria-label={label} data-icon={icon?.type} {...props} />
    </label>
  ),
}));
vi.mock("@shared/molecules/Select/Select", () => ({
  default: ({
    label,
    ariaLabel,
    value,
    options,
    onChange,
    disabled,
  }: {
    label?: string;
    ariaLabel?: string;
    value: string;
    options: { value: string; label: string }[];
    onChange: (value: string) => void;
    disabled?: boolean;
  }) => (
    <select
      aria-label={ariaLabel ?? label}
      value={value}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value)}
    >
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  ),
}));
vi.mock("../../../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  useCreateModelCatalogMutation: () => [h.create, { isLoading: false }],
  useUpdateModelCatalogMutation: () => [h.update, { isLoading: false }],
  useReplaceModelComplementsMutation: () => [h.metadata, { isLoading: false }],
  useRefreshModelSourceMutation: () => [h.refresh, { isLoading: false }],
}));
let root: Root;
let host: HTMLDivElement;
const render = async (node: ReactNode) => {
  host = document.createElement("div");
  host.className = "fred-ui";
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(node));
};
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  h.testResult = undefined;
  h.effective = undefined;
  vi.clearAllMocks();
});
async function input(suffix: string, value: string) {
  const element = host.querySelector<HTMLInputElement>(`input[aria-label$=".${suffix}"]`)!;
  await changeInput(element, value);
}

async function changeInput(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value")!.set!.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function metadataValue(field: string) {
  return host.querySelector<HTMLInputElement | HTMLSelectElement>(
    `[aria-label*="fields.${field} -"][aria-label$=".value"]`,
  )!;
}

function effortBox(level: string) {
  return host.querySelector<HTMLInputElement>(`input[id$="-effort-${level}"]`)!;
}

async function openTab(index: number) {
  await act(async () => host.querySelectorAll<HTMLButtonElement>('[role="tab"]')[index].click());
}

async function selectMetadata(field: string, value: string) {
  const control = metadataValue(field);
  if (control instanceof HTMLInputElement && control.type === "checkbox") {
    if (!value)
      await act(async () =>
        host
          .querySelector<HTMLButtonElement>(`button[aria-label*="fields.${field} -"][aria-label$=".resetField"]`)!
          .click(),
      );
    else if (control.checked !== (value === "true")) await act(async () => control.click());
    return;
  }
  const select = metadataValue(field) as HTMLSelectElement;
  await act(async () => {
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

it("registers a write-only token, visible catalogue identity and explicit inference root", async () => {
  const created = vi.fn();
  await render(<ModelCatalogForm organizationId="org" onCreated={created} onClose={() => {}} />);
  const save = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent === "common.save",
  )!;
  expect(save.disabled).toBe(true);
  await input("name", "My provider");
  await input("url", "https://models.invalid/v1/models");
  await input("apiRoot", "https://inference.invalid/v1");
  expect(host.querySelector('input[aria-label$=".platformTermsUrl"]')).toBeNull();
  await input("token", "synthetic-token");
  await input("metadataProvider", "example-registry-id");
  expect(host.querySelector<HTMLInputElement>('input[type="password"]')!.value).toBe("synthetic-token");
  await act(async () => save.click());
  expect(h.create).toHaveBeenCalledWith({
    organizationId: "org",
    createModelCatalog: {
      name: "My provider",
      url: "https://models.invalid/v1/models",
      api_root: "https://inference.invalid/v1",
      token: "synthetic-token",
      dialect: "openai_compatible",
      wire: "openai_chat",
      metadata_provider: "example-registry-id",
    },
  });
  expect(h.refresh).toHaveBeenCalledWith({ organizationId: "org", sourceId: "new-source" });
  expect(created).toHaveBeenCalledWith("new-source");
});

it("registers a single model without a catalogue URL", async () => {
  await render(<ModelCatalogForm organizationId="org" singleModel onCreated={() => {}} onClose={() => {}} />);
  expect(host.querySelector('input[aria-label$=".url"]')).toBeNull();
  const save = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent === "common.save",
  )!;
  await input("name", "Test provider");
  await input("apiRoot", "https://inference.invalid/v1");
  await input("token", "synthetic-token");
  expect(save.disabled).toBe(true);
  await input("modelId", "test/embeddings");
  const usage = host.querySelector<HTMLSelectElement>('select[aria-label$=".modelUse"]')!;
  await act(async () => {
    usage.value = "embedding";
    usage.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await act(async () => save.click());
  expect(h.create).toHaveBeenCalledExactlyOnceWith({
    organizationId: "org",
    createModelCatalog: {
      name: "Test provider",
      model: { id: "test/embeddings", usage: "embedding" },
      api_root: "https://inference.invalid/v1",
      token: "synthetic-token",
      dialect: "openai_compatible",
      wire: "openai_chat",
    },
  });
  expect(h.refresh).toHaveBeenCalledExactlyOnceWith({ organizationId: "org", sourceId: "new-source" });
});

it("defaults to Responses for the official OpenAI API and lets the user choose Chat Completions", async () => {
  await render(<ModelCatalogForm organizationId="org" singleModel onCreated={() => {}} onClose={() => {}} />);
  await input("name", "OpenAI");
  await input("modelId", "gpt");
  await input("apiRoot", "https://api.openai.com/v1");
  await input("token", "synthetic-token");
  const wire = host.querySelector<HTMLSelectElement>('select[aria-label$=".wire"]')!;
  expect(wire.value).toBe("openai_responses");
  await act(async () => {
    wire.value = "openai_chat";
    wire.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await act(async () =>
    [...host.querySelectorAll("button")].find((button) => button.textContent === "common.save")!.click(),
  );
  expect(h.create).toHaveBeenCalledWith(
    expect.objectContaining({
      createModelCatalog: expect.objectContaining({ dialect: "openai", wire: "openai_chat" }),
    }),
  );
});

it.each(["", "synthetic-replacement"])(
  "saves with the original revision and refreshes on token rotation (%j)",
  async (token) => {
    const source = {
      name: "Old",
      url: "https://models.invalid/models",
      api_root: "https://inference.invalid/v1",
      dialect: "openai",
      wire: "openai_responses",
      managed: true,
      observation: { source_id: "s", source_revision: 8 },
    } as ModelInventory;
    await render(<ModelCatalogForm organizationId="org" source={source} onCreated={() => {}} onClose={() => {}} />);
    expect(host.querySelector<HTMLInputElement>('input[type="password"]')!.value).toBe("");
    for (const [field, value] of [
      ["url", source.url],
      ["apiRoot", source.api_root],
      ["dialect", "OpenAI"],
    ]) {
      const control = host.querySelector<HTMLInputElement>(`input[aria-label$=".${field}"]`);
      expect(control?.value).toBe(value);
      expect(control?.readOnly).toBe(true);
      expect(control?.disabled).toBe(false);
      expect(control?.dataset.icon).toBe("lock");
    }
    const wire = host.querySelector<HTMLSelectElement>('select[aria-label$=".wire"]');
    expect(wire?.value).toBe("openai_responses");
    expect(wire?.disabled).toBe(false);
    await input("name", "Renamed");
    if (token) await input("token", token);
    await act(async () =>
      root.render(
        <ModelCatalogForm
          organizationId="org"
          source={{ ...source, name: "Changed elsewhere", observation: { ...source.observation, source_revision: 9 } }}
          onCreated={() => {}}
          onClose={() => {}}
        />,
      ),
    );
    await act(async () =>
      [...host.querySelectorAll<HTMLButtonElement>("button")]
        .find((button) => button.textContent === "common.save")!
        .click(),
    );
    expect(h.update).toHaveBeenCalledWith({
      organizationId: "org",
      sourceId: "s",
      updateModelCatalog: { name: "Renamed", expected_revision: 8, token: token || undefined },
    });
    if (token) expect(h.refresh).toHaveBeenCalledExactlyOnceWith({ organizationId: "org", sourceId: "s" });
    else expect(h.refresh).not.toHaveBeenCalled();
  },
);

it("clears a saved registry ID without offering a platform terms field", async () => {
  const source = {
    name: "Example gateway",
    metadata_provider: "example-registry-id",
    platform_terms_url: "https://example.org/terms",
    managed: true,
    observation: { source_id: "s", source_revision: 8 },
  } as ModelInventory;
  await render(<ModelCatalogForm organizationId="org" source={source} onCreated={() => {}} onClose={() => {}} />);
  const field = host.querySelector<HTMLInputElement>('input[aria-label$=".metadataProvider"]')!;
  expect(field.value).toBe("example-registry-id");
  await changeInput(field, "");
  const save = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent === "common.save",
  )!;
  expect(host.querySelector('input[aria-label$=".platformTermsUrl"]')).toBeNull();
  expect(host.querySelector('input[value="https://example.org/terms"]')).toBeNull();
  await act(async () => save.click());
  expect(h.update).toHaveBeenCalledWith({
    organizationId: "org",
    sourceId: "s",
    updateModelCatalog: {
      name: "Example gateway",
      expected_revision: 8,
      token: undefined,
      metadata_provider: null,
    },
  });
  expect(h.refresh).not.toHaveBeenCalled();
});

it.each(["create", "edit"] as const)("can turn off models.dev in %s mode", async (mode) => {
  const source =
    mode === "edit"
      ? ({
          name: "Test",
          managed: true,
          models_dev_enabled: true,
          observation: { source_id: "s", source_revision: 8 },
        } as ModelInventory)
      : undefined;
  await render(<ModelCatalogForm organizationId="org" source={source} onCreated={() => {}} onClose={() => {}} />);
  if (!source) {
    await input("name", "Test");
    await input("url", "https://models.invalid/v1/models");
    await input("apiRoot", "https://models.invalid/v1");
    await input("token", "synthetic-token");
  }
  const sync = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  expect(sync.checked).toBe(true);
  await act(async () => sync.click());
  expect(host.querySelector<HTMLInputElement>('input[aria-label$=".metadataProvider"]')?.disabled).toBe(true);
  await act(async () =>
    [...host.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent === "common.save")!
      .click(),
  );
  const mutation = source ? h.update : h.create;
  expect(mutation).toHaveBeenCalledWith(
    expect.objectContaining({
      [source ? "updateModelCatalog" : "createModelCatalog"]: expect.objectContaining({ models_dev_enabled: false }),
    }),
  );
  if (source) expect(h.refresh).not.toHaveBeenCalled();
  else expect(h.refresh).toHaveBeenCalledExactlyOnceWith({ organizationId: "org", sourceId: "new-source" });
});

it("places the read-only provider name and editable platform name first", async () => {
  const detected: ModelMetadata = { display_name: "Provider name", provenance: { display_name: "provider" } };
  const offer: StoredModelOffer = {
    source_id: "s",
    wire: "openai_chat",
    upstream_model_id: "provider/model",
    advertised: true,
    selectable: true,
    first_seen_at: "2026-01-01",
    last_seen_at: "2026-01-01",
    metadata: detected,
    detected_metadata: detected,
    metadata_complements: {},
    metadata_revision: 4,
  };
  await render(<ModelMetadataDialog organizationId="org" offer={offer} onClose={() => {}} />);
  const [providerName, platformName] = host.querySelectorAll<HTMLInputElement>("input, select");
  const providerLabel = providerName.labels?.[0];
  expect(providerLabel?.textContent).toContain("metadata.providerName");
  expect(providerLabel?.closest("div")?.textContent).toContain("metadata.origins.provider");
  expect(providerName.value).toBe("Provider name");
  expect(providerName.readOnly).toBe(true);
  expect(providerName.dataset.icon).toBeUndefined();
  expect(platformName).toBe(metadataValue("display_name"));
  expect(platformName.value).toBe("Provider name");
  expect(platformName.disabled || platformName.readOnly).toBe(false);
  expect(host.textContent).toContain("metadata.origins.platform");
  expect(host.textContent?.match(/metadata\.origins\.provider/g)).toHaveLength(1);
  await changeInput(platformName, "Weaver name");
  expect(providerName.value).toBe("Provider name");
  const save = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent === "common.save",
  )!;
  await act(async () => save.click());
  expect(h.metadata).toHaveBeenCalledExactlyOnceWith({
    organizationId: "org",
    sourceId: "s",
    replaceModelComplements: {
      expected_revision: 4,
      upstream_model_id: "provider/model",
      values: { display_name: "Weaver name" },
    },
  });
});

it("resets persisted complements in place and saves subsequent edits against the new revision", async () => {
  const offer: StoredModelOffer = {
    source_id: "s",
    wire: "openai_chat",
    upstream_model_id: "model",
    advertised: true,
    selectable: true,
    first_seen_at: "2026-01-01",
    last_seen_at: "2026-01-01",
    metadata: { chat: true, max_output_tokens: 100, display_name: "Custom name" },
    detected_metadata: {
      chat: true,
      max_output_tokens: 100,
      provenance: { chat: "provider", max_output_tokens: "provider" },
    },
    metadata_complements: { vision: null, display_name: "Custom name" },
    metadata_revision: 4,
  };
  const onClose = vi.fn();
  await render(<ModelMetadataDialog organizationId="org" offer={offer} onClose={onClose} />);
  const dialog = host.querySelector('[role="dialog"]')!;
  expect(dialog.getAttribute("aria-modal")).toBe("true");
  expect(dialog.textContent).toContain("metadata.details - Custom name");
  expect(host.querySelector<HTMLInputElement>('input[aria-label*="fields.max_output_tokens"]')?.value).toBe("100");
  expect(host.querySelector<HTMLInputElement>('input[aria-label*="fields.max_output_tokens"]')?.disabled).toBe(true);
  expect(metadataValue("chat").disabled).toBe(true);
  expect(metadataValue("embedding").disabled).toBe(true);
  expect(metadataValue("vision").value).toBe("");
  h.metadata.mockReturnValueOnce({
    unwrap: () => Promise.resolve({ ...offer.detected_metadata, vision: true }),
  });
  const reset = [...host.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
    button.textContent?.endsWith(".reset"),
  )!;
  await act(async () => reset.click());
  expect(h.metadata).toHaveBeenCalledWith({
    organizationId: "org",
    sourceId: "s",
    replaceModelComplements: { expected_revision: 4, upstream_model_id: "model", values: {} },
  });
  expect(onClose).not.toHaveBeenCalled();
  expect(host.querySelector('[role="dialog"]')).toBe(dialog);
  expect(dialog.textContent).toContain("metadata.details - model");
  expect(metadataValue("vision").value).toBe("true");
  expect(metadataValue("display_name").value).toBe("model");
  await selectMetadata("vision", "false");
  await selectMetadata("tool_calling", "true");
  const save = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent === "common.save",
  )!;
  await act(async () => save.click());
  expect(h.metadata).toHaveBeenLastCalledWith({
    organizationId: "org",
    sourceId: "s",
    replaceModelComplements: {
      expected_revision: 5,
      upstream_model_id: "model",
      values: { vision: false, tool_calling: true },
    },
  });
  expect(onClose).toHaveBeenCalledOnce();
});

it("closes the properties dialog from the header button", async () => {
  const offer: StoredModelOffer = {
    source_id: "s",
    wire: "openai_chat",
    upstream_model_id: "model",
    advertised: true,
    selectable: true,
    first_seen_at: "2026-01-01",
    last_seen_at: "2026-01-01",
    metadata: {},
    detected_metadata: {},
    metadata_complements: {},
    metadata_revision: 0,
  };
  const onClose = vi.fn();
  await render(<ModelMetadataDialog organizationId="org" offer={offer} onClose={onClose} />);
  const title = host.querySelector('[role="dialog"]')!.getAttribute("aria-labelledby");
  const close = document
    .getElementById(title!)!
    .parentElement!.querySelector<HTMLButtonElement>('button[aria-label="common.close"]')!;
  await act(async () => close.click());
  expect(onClose).toHaveBeenCalledOnce();
});

it("shows the model license and platform terms next to the properties title", async () => {
  const license = { name: "MIT", url: "https://example.org/mit" };
  const metadata = { license, provenance: { license: "models_dev" } };
  const platformTermsUrl = "https://example.org/terms";
  const offer: StoredModelOffer = {
    source_id: "s",
    wire: "openai_chat",
    upstream_model_id: "model",
    advertised: true,
    selectable: true,
    first_seen_at: "2026-01-01",
    last_seen_at: "2026-01-01",
    metadata,
    detected_metadata: metadata,
    metadata_complements: {},
    metadata_revision: 0,
  };
  await render(
    <ModelMetadataDialog organizationId="org" offer={offer} platformTermsUrl={platformTermsUrl} onClose={() => {}} />,
  );
  const titleId = host.querySelector('[role="dialog"]')!.getAttribute("aria-labelledby")!;
  const header = document.getElementById(titleId)!.parentElement!;
  const modelLink = header.querySelector(`a[href="${license.url}"]`);
  expect(modelLink?.textContent).toBe("MIT");
  expect(modelLink?.getAttribute("aria-label")).toContain("metadata.origins.models_dev");
  expect(header.querySelector(`a[href="${platformTermsUrl}"]`)?.textContent).toMatch(/catalogs\.platformTermsBadge$/);
  expect(host.querySelectorAll('input[type="url"]')).toHaveLength(0);
});

it("displays the detected name-only license and preserves stored complements", async () => {
  const license = { name: "Apache-2.0" };
  const offer: StoredModelOffer = {
    source_id: "s",
    wire: "openai_chat",
    upstream_model_id: "model",
    advertised: true,
    selectable: true,
    first_seen_at: "2026-01-01",
    last_seen_at: "2026-01-01",
    metadata: { license: { name: "User input" }, provenance: { license: "manual" } },
    detected_metadata: { license, provenance: { license: "models_dev" } },
    metadata_complements: { license: { name: "User input" } },
    metadata_revision: 0,
  };
  await render(<ModelMetadataDialog organizationId="org" offer={offer} onClose={() => {}} />);
  const titleId = host.querySelector('[role="dialog"]')!.getAttribute("aria-labelledby")!;
  const header = document.getElementById(titleId)!.parentElement!;
  expect(header.textContent).toContain("Apache-2.0");
  expect(header.textContent).not.toContain("User input");
  expect(header.querySelector("a")).toBeNull();
  await selectMetadata("chat", "true");
  const save = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent === "common.save",
  )!;
  await act(async () => save.click());
  expect(h.metadata).toHaveBeenCalledWith({
    organizationId: "org",
    sourceId: "s",
    replaceModelComplements: {
      expected_revision: 0,
      upstream_model_id: "model",
      values: { license: { name: "User input" }, chat: true },
    },
  });
});

it("shows automatic and saved manual values in their fields and restores detection when the override is cleared", async () => {
  const offer: StoredModelOffer = {
    source_id: "s",
    wire: "openai_chat",
    upstream_model_id: "gpt-6.1-sol",
    advertised: true,
    selectable: true,
    first_seen_at: "2026-01-01",
    last_seen_at: "2026-01-01",
    metadata: { context_window_tokens: 64000, reasoning: false, vision: false },
    detected_metadata: {
      context_window_tokens: 1050000,
      reasoning: true,
      vision: false,
      reasoning_efforts: ["none", "low", "medium", "high", "xhigh", "max"],
      provenance: { context_window_tokens: "models_dev", reasoning: "models_dev", vision: "provider" },
    },
    metadata_complements: { context_window_tokens: 64000, reasoning: false },
    metadata_revision: 7,
  };
  await render(<ModelMetadataDialog organizationId="org" offer={offer} onClose={() => {}} />);
  const value = metadataValue;
  expect(value("context_window_tokens")?.value).toBe("64000");
  expect(value("vision")?.value).toBe("false");
  expect(value("vision")?.disabled).toBe(true);
  expect(value("reasoning")?.value).toBe("false");
  expect(effortBox("low").checked).toBe(true);
  expect(effortBox("medium").checked).toBe(true);
  expect(effortBox("high").checked).toBe(true);
  expect(effortBox("xhigh").checked).toBe(true);
  expect(effortBox("max").checked).toBe(true);
  expect(effortBox("low").disabled).toBe(false);
  expect(effortBox("minimal")).toBeNull();
  expect(host.textContent).not.toContain("metadata.unsupportedLevels");
  const reset = host.querySelector<HTMLButtonElement>(
    'button[aria-label*="fields.context_window_tokens -"][aria-label$=".resetField"]',
  )!;
  await act(async () => reset.click());
  expect(value("context_window_tokens")?.value).toBe("1050000");
  expect(value("context_window_tokens")?.disabled).toBe(false);
  expect(
    host.querySelector('button[aria-label*="fields.context_window_tokens -"][aria-label$=".resetField"]'),
  ).toBeNull();
  const save = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent === "common.save",
  )!;
  await act(async () => save.click());
  expect(h.metadata).toHaveBeenCalledWith({
    organizationId: "org",
    sourceId: "s",
    replaceModelComplements: { expected_revision: 7, upstream_model_id: "gpt-6.1-sol", values: { reasoning: false } },
  });
});

it("keeps generation in identity and reads and writes independently in the Thinking tab", async () => {
  const detected: ModelMetadata = { reasoning_transport: "reasoning_content", reasoning_replay: "none" };
  const offer: StoredModelOffer = {
    source_id: "s",
    wire: "openai_chat",
    upstream_model_id: "model",
    advertised: true,
    selectable: true,
    first_seen_at: "2026-01-01",
    last_seen_at: "2026-01-01",
    metadata: detected,
    detected_metadata: detected,
    metadata_complements: {},
    metadata_revision: 2,
  };
  await render(<ModelMetadataDialog organizationId="org" offer={offer} onClose={() => {}} />);
  expect([...host.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent?.split(".").pop())).toEqual([
    "identity",
    "sending",
    "reasoningTitle",
  ]);
  const dialog = host.querySelector('[role="dialog"]')!;
  expect(dialog.className).toContain("propertiesDialog");
  expect(dialog.querySelector('[data-scroll-mode="children"]')).not.toBeNull();
  expect(metadataValue("reasoning_transport")).toBeNull();
  const section = host.querySelector('section[aria-labelledby$="-reasoning"]')!;
  expect(section.querySelector("h3")?.textContent).toContain("metadata.generation");
  function checkHints(parent: Element, fields: string[]) {
    const groups = [...parent.querySelectorAll('[role="group"]')];
    expect(groups).toHaveLength(fields.length);
    for (const [index, field] of fields.entries()) {
      const group = groups[index];
      expect(group.getAttribute("aria-label")).toContain(`metadata.fields.${field}`);
      const hint = document.getElementById(group.getAttribute("aria-describedby")!);
      expect(hint?.textContent).toContain(
        field === "reasoning_replay" ? "metadata.optionHints.none" : `metadata.hints.${field}`,
      );
    }
  }
  checkHints(section, ["reasoning", "reasoning_required", "reasoning_efforts", "reasoning_default"]);
  await openTab(1);
  expect(metadataValue("reasoning")).toBeNull();
  expect(metadataValue("reasoning_transport")).toBeNull();
  await openTab(2);
  expect(host.querySelector('[role="dialog"]')).toBe(dialog);
  expect(metadataValue("reasoning")).toBeNull();
  expect(metadataValue("reasoning_default")).toBeNull();
  checkHints(host.querySelector('section[aria-labelledby$="-exchange"]')!, [
    "reasoning_transport",
    "reasoning_write_transport",
    "reasoning_replay",
  ]);
  expect(metadataValue("reasoning_transport").value).toBe("reasoning_content");
  const write = metadataValue("reasoning_write_transport") as HTMLSelectElement;
  expect(write.value).toBe("");
  expect(write.options[0].textContent).toContain("metadata.sameAsRead");
  expect([...write.options].map((option) => option.value)).not.toContain("text_tags");
  await selectMetadata("reasoning_write_transport", "reasoning");
  expect(metadataValue("reasoning_transport").value).toBe("reasoning_content");
  await selectMetadata("reasoning_transport", "content_blocks");
  expect(write.value).toBe("reasoning");
  expect(metadataValue("reasoning_replay").value).toBe("none");
  expect([...(metadataValue("reasoning_replay") as HTMLSelectElement).options].map((option) => option.value)).toEqual([
    "",
    "auto",
    "none",
  ]);
  await selectMetadata("reasoning_replay", "auto");
  expect(host.textContent).toContain("choices[0].delta.content[]");
  expect(host.textContent).toContain("messages[].reasoning");
  const save = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent === "common.save",
  )!;
  await act(async () => save.click());
  expect(h.metadata).toHaveBeenCalledExactlyOnceWith({
    organizationId: "org",
    sourceId: "s",
    replaceModelComplements: {
      expected_revision: 2,
      upstream_model_id: "model",
      values: {
        reasoning_transport: "content_blocks",
        reasoning_write_transport: "reasoning",
        reasoning_replay: "auto",
      },
    },
  });
});

it("edits a single control per property, validates numeric limits and persists cleared values as unknown", async () => {
  const offer: StoredModelOffer = {
    source_id: "s",
    wire: "openai_chat",
    upstream_model_id: "model",
    advertised: true,
    selectable: true,
    first_seen_at: "2026-01-01",
    last_seen_at: "2026-01-01",
    metadata: { context_window_tokens: 64000, tool_calling: true },
    detected_metadata: {
      context_window_tokens: 64000,
      tool_calling: true,
      reasoning_efforts: ["low", "high", "max"],
      provenance: { context_window_tokens: "models_dev", tool_calling: "models_dev" },
    },
    metadata_complements: {},
    metadata_revision: 2,
  };
  await render(<ModelMetadataDialog organizationId="org" offer={offer} onClose={() => {}} />);
  expect(host.querySelectorAll('[aria-label$=".value"]')).toHaveLength(13);
  expect(host.querySelectorAll('input[type="checkbox"]')).toHaveLength(11);
  expect(host.textContent).not.toContain("metadata.fields.license");
  expect(host.textContent).not.toContain("catalogs.platformTermsBadge");
  expect(host.querySelector('[aria-label$=".mode"]')).toBeNull();
  const save = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent === "common.save",
  )!;
  await changeInput(metadataValue("context_window_tokens") as HTMLInputElement, "-1");
  expect(save.disabled).toBe(true);
  await changeInput(metadataValue("context_window_tokens") as HTMLInputElement, "");
  expect(save.disabled).toBe(false);
  await selectMetadata("tool_calling", "false");
  await selectMetadata("audio_transcription", "true");
  await openTab(2);
  await selectMetadata("reasoning_transport", "reasoning");
  await openTab(0);
  await act(async () => effortBox("high").click());
  const defaultSelect = metadataValue("reasoning_default") as HTMLSelectElement;
  expect([...defaultSelect.options].map((o) => o.value)).toEqual(["", "low", "max"]);
  await selectMetadata("reasoning_default", "max");
  await act(async () => effortBox("max").click());
  expect(defaultSelect.value).toBe("low");
  expect(save.disabled).toBe(false);
  await act(async () => effortBox("max").click());
  await selectMetadata("reasoning_default", "max");
  expect(save.disabled).toBe(false);
  await changeInput(metadataValue("display_name") as HTMLInputElement, "My model");
  await act(async () => save.click());
  expect(h.metadata).toHaveBeenLastCalledWith({
    organizationId: "org",
    sourceId: "s",
    replaceModelComplements: {
      expected_revision: 2,
      upstream_model_id: "model",
      values: {
        context_window_tokens: null,
        tool_calling: false,
        audio_transcription: true,
        reasoning_transport: "reasoning",
        reasoning_replay: "auto",
        reasoning_efforts: ["low", "max"],
        reasoning_default: "max",
        display_name: "My model",
      },
    },
  });
  await selectMetadata("tool_calling", "");
  await selectMetadata("audio_transcription", "");
  await openTab(2);
  await selectMetadata("reasoning_transport", "");
  await openTab(0);
  await selectMetadata("reasoning_default", "");
  await act(async () => effortBox("low").click());
  await act(async () => effortBox("max").click());
  await changeInput(metadataValue("display_name") as HTMLInputElement, "");
  await act(async () => save.click());
  expect(h.metadata).toHaveBeenLastCalledWith({
    organizationId: "org",
    sourceId: "s",
    replaceModelComplements: {
      expected_revision: 2,
      upstream_model_id: "model",
      values: {
        context_window_tokens: null,
        reasoning_transport: null,
        reasoning_replay: "auto",
        reasoning_efforts: [],
        reasoning_default: null,
        display_name: null,
      },
    },
  });
});

it("validates the YAML draft, adds nested keys and saves custom fields with automatic replay", async () => {
  const offer: StoredModelOffer = {
    source_id: "s",
    wire: "openai_chat",
    upstream_model_id: "demo",
    advertised: true,
    selectable: true,
    first_seen_at: "2026-01-01",
    last_seen_at: "2026-01-01",
    metadata: { chat: true },
    detected_metadata: { chat: true, request_parameters: { temperature: 0 } },
    metadata_complements: {},
    metadata_revision: 0,
  };
  await render(<ModelMetadataDialog organizationId="org" offer={offer} onClose={() => {}} />);
  await openTab(1);
  const yamlEditor = () => host.querySelector<HTMLTextAreaElement>('textarea[aria-label$=".parameters.title"]')!;
  expect(yamlEditor().value).toContain("temperature: 0");
  expect(yamlEditor().value).toContain("chat_template_kwargs: {}");
  expect(host.textContent).toContain("parallel_tool_calls");
  expect(host.textContent).not.toContain("parameters.all");
  expect(host.textContent).not.toContain("parameters.hint");
  const togglePreview = () =>
    [...host.querySelectorAll("button")].find((b) => /parameters\.(preview|edit)$/.test(b.textContent ?? ""))!;
  await act(async () => togglePreview().click());
  expect(JSON.parse(host.querySelector("pre")!.textContent!)).toEqual({ temperature: 0 });
  await act(async () => togglePreview().click());
  const editor = yamlEditor();
  const save = [...host.querySelectorAll("button")].find((b) => b.textContent === "common.save")!;
  for (const invalid of ["tools: []", "x: [", "top_p: 5", "auth: value", "a: &a [*a]", "x: 1\nx: 2"]) {
    await changeInput(editor, invalid);
    expect(save.disabled, invalid).toBe(true);
  }
  await changeInput(editor, "temperature: 0\nchat_template_kwargs: {}\nextra: 5");
  await input("catalog", "preserve");
  const add = host.querySelector<HTMLButtonElement>('button[aria-label$=".parameters.insert"]')!;
  expect(add.textContent).toContain("preserve_thinking");
  await act(async () => add.click());
  expect(editor.value).toContain("preserve_thinking: true");
  await openTab(2);
  await selectMetadata("reasoning_transport", "custom");
  await input("customField", "tool_calls");
  expect(save.disabled).toBe(true);
  await input("customField", "analysis_text");
  expect(host.textContent).toContain("choices[0].delta.analysis_text");
  expect(host.textContent).toContain("messages[].analysis_text");
  await selectMetadata("reasoning_write_transport", "reasoning_content");
  expect(host.textContent).toContain("choices[0].delta.analysis_text");
  expect(host.textContent).toContain("messages[].reasoning_content");
  expect(metadataValue("reasoning_replay").value).toBe("auto");
  expect(save.disabled).toBe(false);
  await openTab(0);
  await act(async () => save.click());
  expect(h.metadata).toHaveBeenCalledWith(
    expect.objectContaining({
      replaceModelComplements: expect.objectContaining({
        values: {
          request_parameters: { temperature: 0, extra: 5, chat_template_kwargs: { preserve_thinking: true } },
          reasoning_transport: "field:analysis_text",
          reasoning_write_transport: "reasoning_content",
          reasoning_replay: "auto",
        },
      }),
    }),
  );
});

it("limits server references to Responses and explains unknown chat formats", async () => {
  const offer = {
    source_id: "s",
    wire: "openai_responses",
    upstream_model_id: "demo",
    metadata: { reasoning: true },
    detected_metadata: { reasoning: true },
    metadata_complements: {},
    metadata_revision: 0,
  } as StoredModelOffer;
  await render(<ModelMetadataDialog organizationId="org" offer={offer} onClose={() => {}} />);
  await openTab(1);
  const yaml = host.querySelector<HTMLTextAreaElement>('textarea[aria-label$=".parameters.title"]')!;
  expect(yaml.value.trim()).toBe("chat_template_kwargs: {}");
  await act(async () =>
    [...host.querySelectorAll("button")].find((b) => b.textContent?.endsWith("parameters.preview"))!.click(),
  );
  expect(JSON.parse(host.querySelector("pre")!.textContent!)).toEqual({});
  await openTab(2);
  const choices = (field: string) => [...(metadataValue(field) as HTMLSelectElement).options].map((o) => o.value);
  expect(host.textContent).toContain("output[]");
  expect(host.textContent).toContain("metadata.responsesDefault");
  expect(metadataValue("reasoning_transport")).toBeNull();
  expect(metadataValue("reasoning_write_transport")).toBeNull();
  expect(choices("reasoning_replay")).toEqual(["", "auto", "server_reference", "none"]);
  await selectMetadata("reasoning_replay", "auto");
  expect(host.textContent).toContain("metadata.optionHints.opaque_items");
  expect(host.textContent).toContain("input[].encrypted_content");
  await selectMetadata("reasoning_replay", "server_reference");
  expect(host.textContent).toContain("previous_response_id");
  expect(host.textContent).not.toContain("input[].encrypted_content");
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!.click());
  expect(choices("reasoning_transport")).toEqual(["", "responses"]);
  expect(choices("reasoning_write_transport")).toEqual(["", "responses"]);
  expect(metadataValue("reasoning_replay").value).toBe("server_reference");
  await act(async () =>
    root.render(
      <ModelMetadataDialog
        key="chat"
        organizationId="org"
        offer={{ ...offer, wire: "openai_chat" }}
        onClose={() => {}}
      />,
    ),
  );
  await openTab(2);
  expect(metadataValue("reasoning_transport")).not.toBeNull();
  expect(metadataValue("reasoning_write_transport")).not.toBeNull();
  await selectMetadata("reasoning_replay", "auto");
  expect(host.textContent).toContain("metadata.noFormat");
});

it("keeps reasoning settings out of the usage-only dialog", async () => {
  const offer: StoredModelOffer = {
    source_id: "s",
    wire: "openai_chat",
    upstream_model_id: "model",
    advertised: true,
    selectable: true,
    first_seen_at: "2026-01-01",
    last_seen_at: "2026-01-01",
    metadata: { reasoning: true, reasoning_transport: "reasoning_content" },
    detected_metadata: { reasoning: true, reasoning_transport: "reasoning_content" },
    metadata_complements: {},
    metadata_revision: 0,
  };
  await render(<ModelMetadataDialog organizationId="org" offer={offer} usageOnly onClose={() => {}} />);
  expect(host.querySelectorAll('input[type="checkbox"]')).toHaveLength(4);
  expect(host.textContent).not.toContain("metadata.reasoningTitle");
  expect(metadataValue("reasoning_write_transport")).toBeNull();
});

it("keeps provider effort limits read-only and restricts the default to allowed levels", async () => {
  const detected: ModelMetadata = {
    reasoning: true,
    reasoning_efforts: ["low", "medium", "max"],
    provenance: { reasoning_efforts: "provider" },
  };
  await render(
    <ModelMetadataDialog
      organizationId="org"
      onClose={() => {}}
      offer={{
        source_id: "s",
        wire: "openai_chat",
        upstream_model_id: "limited",
        advertised: true,
        selectable: true,
        first_seen_at: "2026-01-01",
        last_seen_at: "2026-01-01",
        metadata: detected,
        detected_metadata: detected,
        metadata_complements: { reasoning_efforts: ["low", "xhigh"] },
        metadata_revision: 0,
      }}
    />,
  );
  expect(effortBox("medium").checked).toBe(true);
  expect(effortBox("medium").disabled).toBe(true);
  expect(effortBox("max").checked).toBe(true);
  expect(effortBox("max").disabled).toBe(true);
  expect(effortBox("high")).toBeNull();
  expect(effortBox("xhigh")).toBeNull();
  const levels = metadataValue("reasoning_default") as HTMLSelectElement;
  expect([...levels.options].map((o) => o.value)).toEqual(["", "low", "medium", "max"]);
});

const probeAction = (name: string) =>
  [...host.querySelectorAll("button")].find((b) => b.textContent?.endsWith(`probe.${name}`));

async function openProbe(
  wire: "openai_chat" | "openai_responses",
  settings: ModelMetadata & { reasoning_origins?: Record<string, string> } = {},
) {
  const source = {
    api_root: "https://openrouter.ai/api/v1",
    dialect: "openai_compatible",
    observation: { source_id: "s", source_revision: 2, snapshot_revision: 3 },
  } as ModelInventory;
  const offer = {
    source_id: "s",
    upstream_model_id: "test",
    wire,
    uses: { chat: true },
    selectable: true,
    metadata: { reasoning: true, ...settings },
    detected_metadata: { reasoning: true },
    metadata_revision: 4,
    metadata_complements: settings,
  } as StoredModelOffer;
  await render(
    <ModelMetadataDialog
      organizationId="org"
      source={source}
      offer={offer}
      testUrl="/pod/agents/reasoning-test"
      permitted
      onClose={() => {}}
    />,
  );
  await openTab(2);
}

it("detects on demand, applies the observed Chat field to the draft and keeps both formats editable", async () => {
  await openProbe("openai_chat");
  expect(h.test).not.toHaveBeenCalled();
  await act(async () => probeAction("detect")!.click());
  expect(h.test).toHaveBeenCalledTimes(1);
  expect(h.test.mock.calls[0][0].body).toMatchObject({ detect_only: true, values: {} });
  h.testResult = { status: "detected", turns: [{ received: "reasoning_content" }] };
  await openTab(0);
  await openTab(2);
  expect(host.textContent).toContain("choices[0].delta.reasoning_content");
  expect(host.textContent).toContain("messages[].reasoning_content");
  expect(host.textContent).toContain("probe.unverified");
  expect(metadataValue("reasoning_transport").value).toBe("");
  expect(probeAction("apply")).toBeUndefined();
  await act(async () => probeAction("applyDetected")!.click());
  expect(metadataValue("reasoning_transport").value).toBe("reasoning_content");
  expect(metadataValue("reasoning_replay").value).toBe("auto");
  expect(metadataValue("reasoning_transport").closest('[role="group"]')?.textContent).toContain("origins.detected");
  expect(metadataValue("reasoning_replay").closest('[role="group"]')?.textContent).toContain("origins.automatic");
  await selectMetadata("reasoning_write_transport", "reasoning");
  expect(metadataValue("reasoning_write_transport").value).toBe("reasoning");
  expect(metadataValue("reasoning_write_transport").closest('[role="group"]')?.textContent).toContain("origins.manual");
  expect(h.metadata).not.toHaveBeenCalled();
});

it("shows native tool-dependent formats and confirms an identical observation without creating overrides", async () => {
  h.effective = { read_transport: "reasoning", target: "reasoning", requires_tools: true };
  h.testResult = { status: "detected", turns: [{ received: "reasoning" }] };
  await openProbe("openai_chat");
  expect(h.preview).toHaveBeenLastCalledWith({
    url: "/pod/agents/reasoning-test",
    body: expect.objectContaining({ hostname: "openrouter.ai", upstream_model_id: "test", wire: "openai_chat" }),
  });
  expect(metadataValue("reasoning_transport").value).toBe("reasoning");
  expect(metadataValue("reasoning_replay").value).toBe("auto");
  expect(host.textContent).toContain("metadata.requiresTools");
  expect(host.textContent).toContain("metadata.withTools");
  expect(host.textContent).not.toContain("metadata.matchesDefaults");
  expect(host.textContent).toContain("probe.status.alreadyUsed");
  expect(host.textContent).toContain("probe.unchanged");
  expect(host.textContent).not.toContain("probe.proposedWrite");
  expect(host.textContent?.match(/origins\.automatic/g)).toHaveLength(3);
  expect(probeAction("applyDetected")).toBeUndefined();
  expect(probeAction("apply")).toBeUndefined();
  expect(h.test).not.toHaveBeenCalled();
  expect(h.metadata).not.toHaveBeenCalled();
});

it("reports an equivalent override on opening without reclassifying it or saving the native default", async () => {
  h.effective = { read_transport: "reasoning", target: "reasoning", requires_tools: true };
  await openProbe("openai_chat", { reasoning_transport: "reasoning", reasoning_replay: "auto" });
  expect(host.textContent).toContain("metadata.matchesDefaults");
  expect(host.textContent).toContain("metadata.withTools");
  expect(metadataValue("reasoning_transport").closest('[role="group"]')?.textContent).toContain("origins.manual");
  expect(probeAction("apply")).toBeUndefined();
  expect(h.test).not.toHaveBeenCalled();
  expect(h.metadata).not.toHaveBeenCalled();
});

it("restores a saved detection and resets its attribution per field", async () => {
  await openProbe("openai_chat", {
    reasoning_transport: "reasoning_content",
    reasoning_replay: "auto",
    reasoning_origins: { reasoning_transport: "detected", reasoning_replay: "automatic" },
  });
  const readGroup = () => metadataValue("reasoning_transport").closest('[role="group"]')!;
  expect(readGroup().textContent).toContain("origins.detected");
  await act(async () => readGroup().querySelector<HTMLButtonElement>('button[aria-label$=".resetFormat"]')!.click());
  expect(readGroup().textContent).toContain("origins.automatic");
  expect(metadataValue("reasoning_transport").value).toBe("");
  expect(metadataValue("reasoning_replay").value).toBe("auto");
  expect(h.metadata).not.toHaveBeenCalled();
});

it.each([null, "reasoning_content"])(
  "distinguishes a read match from an inactive or different write target (%s)",
  async (target) => {
    h.effective = { read_transport: "reasoning", target, requires_tools: false };
    h.testResult = { status: "detected", turns: [{ received: "reasoning" }] };
    await openProbe("openai_chat", {
      reasoning_transport: "reasoning",
      ...(target ? { reasoning_write_transport: target, reasoning_replay: "auto" } : { reasoning_replay: "none" }),
    });
    expect(host.textContent).toContain("probe.status.alreadyRead");
    expect(host.textContent).not.toContain("probe.status.alreadyUsed");
    expect(host.textContent).toContain(target ? "messages[].reasoning_content" : "probe.replayOff");
    expect(probeAction("applyDetected")).toBeUndefined();
  },
);

it("keeps the detected origin across a save and removes it when the administrator edits the field", async () => {
  h.testResult = { status: "detected", turns: [{ received: "reasoning_content" }] };
  await openProbe("openai_chat");
  await act(async () => probeAction("applyDetected")!.click());
  const save = [...host.querySelectorAll("button")].find((b) => b.textContent === "common.save")!;
  await act(async () => save.click());
  expect(h.metadata).toHaveBeenLastCalledWith(
    expect.objectContaining({
      replaceModelComplements: expect.objectContaining({
        values: {
          reasoning_transport: "reasoning_content",
          reasoning_replay: "auto",
          reasoning_origins: { reasoning_transport: "detected", reasoning_replay: "automatic" },
        },
      }),
    }),
  );
  await selectMetadata("reasoning_transport", "reasoning");
  expect(metadataValue("reasoning_transport").closest('[role="group"]')?.textContent).toContain("origins.manual");
  await act(async () => probeAction("test")!.click());
  expect(h.test.mock.calls[0][0].body.values).toEqual({ reasoning_transport: "reasoning", reasoning_replay: "auto" });
  await act(async () => save.click());
  expect(h.metadata).toHaveBeenLastCalledWith(
    expect.objectContaining({
      replaceModelComplements: expect.objectContaining({
        values: {
          reasoning_transport: "reasoning",
          reasoning_replay: "auto",
          reasoning_origins: { reasoning_replay: "automatic" },
        },
      }),
    }),
  );
});

it("replaces a previous read guess only on request, preserving an explicit write field and disabled replay", async () => {
  h.testResult = { status: "detected", turns: [{ received: "content_blocks" }] };
  await openProbe("openai_chat", {
    reasoning_transport: "reasoning",
    reasoning_write_transport: "field:prior",
    reasoning_replay: "none",
  });
  expect(host.textContent).toContain("messages[].prior");
  expect(host.textContent).toContain("probe.replayOff");
  await act(async () => probeAction("applyDetected")!.click());
  expect(metadataValue("reasoning_transport").value).toBe("content_blocks");
  expect(metadataValue("reasoning_replay").value).toBe("none");
  expect(host.textContent).toContain("messages[].prior");
  expect(h.test).not.toHaveBeenCalled();
  expect(h.metadata).not.toHaveBeenCalled();
});

it("shows a verified encrypted round trip without requiring a second reasoning block or saving the trial", async () => {
  h.testResult = {
    status: "verified",
    turns: [{ received: "opaque" }, { received: "none" }],
    sent: true,
    sent_path: "input[].encrypted_content",
    accepted: true,
  };
  await openProbe("openai_responses");
  expect(probeAction("detect")).toBeUndefined();
  await act(async () => probeAction("preview")!.click());
  expect(h.test.mock.calls[0][0].body.values).toEqual({ reasoning_transport: "responses", reasoning_replay: "auto" });
  expect(metadataValue("reasoning_replay").value).toBe("");
  const status = host.querySelector('[role="status"]')!;
  expect(status.textContent).toContain("probe.status.transportVerified");
  expect(status.textContent).toContain("check_circle");
  expect(status.textContent).toContain("output[].encrypted_content");
  expect(status.textContent).toContain("input[].encrypted_content");
  expect(status.textContent).not.toContain("probe.turn");
  await selectMetadata("reasoning_replay", "none");
  expect(probeAction("preview")).toBeUndefined();
  await act(async () => probeAction("test")!.click());
  expect(h.test.mock.calls[1][0].body.values).toEqual({ reasoning_replay: "none" });
  expect(h.metadata).not.toHaveBeenCalled();
});

it("does not turn a token count into a replay success or detected strategy", async () => {
  h.testResult = { status: "missing", turns: [{ received: "tokens_only" }] };
  await openProbe("openai_chat");
  expect(host.textContent).toContain("probe.status.tokensOnly");
  expect(probeAction("applyDetected")).toBeUndefined();
  expect(host.querySelector('[role="status"] strong')).toBeNull();
});

it("suggests exchange formats from the effective API and catalogue facts, never from a model alias", async () => {
  const source = {
    api_root: "https://openrouter.ai/api/v1",
    dialect: "openai_compatible",
    observation: { source_id: "s", source_revision: 2, snapshot_revision: 3 },
  } as ModelInventory;
  const offer = {
    source_id: "s",
    upstream_model_id: "opaque-alias",
    wire: "openai_chat",
    uses: { chat: true },
    selectable: true,
    metadata: { reasoning: true },
    detected_metadata: { reasoning: true },
    metadata_revision: 4,
    metadata_complements: { display_name: "Custom", reasoning_write_transport: "reasoning_content" },
  } as StoredModelOffer;
  const generic = { ...source, api_root: "https://openrouter.ai.invalid/v1" };
  expect(suggestReasoning(generic, offer, true)).toBeUndefined();
  expect(suggestReasoning(source, offer, false)).toBeUndefined();
  expect(suggestReasoning(source, { ...offer, wire: "openai_responses" }, true)).toMatchObject({
    read: "responses",
    write: "responses",
    replay: "auto",
  });
  expect(suggestReasoning({ ...generic, dialect: "mistral" }, offer, true)).toMatchObject({ read: "content_blocks" });
  expect(suggestReasoning({ ...generic, api_root: "https://integrate.api.nvidia.com/v1" }, offer, true)).toMatchObject({
    read: "reasoning_content",
  });
  const detected_metadata = {
    reasoning: true,
    reasoning_transport: "reasoning_content",
    provenance: { reasoning_transport: "models_dev" },
  };
  expect(suggestReasoning(source, { ...offer, detected_metadata }, true)).toMatchObject({
    read: "reasoning_content",
    origin: "models_dev",
    detected: true,
  });
  expect(suggestReasoning(source, { ...offer, detected_metadata, wire: "openai_responses" }, true)).toBeUndefined();
  await render(
    <ModelMetadataDialog
      organizationId="org"
      source={source}
      offer={offer}
      testUrl="/pod/agents/reasoning-test"
      permitted
      onClose={() => {}}
    />,
  );
  await openTab(2);
  expect(h.test).not.toHaveBeenCalled();
  await act(async () => probeAction("apply")!.click());
  expect(metadataValue("reasoning_transport").value).toBe("reasoning");
  expect(metadataValue("reasoning_write_transport").value).toBe("reasoning_content");
  expect(metadataValue("reasoning_replay").value).toBe("auto");
  expect(h.test).not.toHaveBeenCalled();
  await selectMetadata("reasoning_replay", "none");
  await act(async () => probeAction("test")!.click());
  expect(h.test).toHaveBeenCalledExactlyOnceWith({
    url: "/pod/agents/reasoning-test",
    body: {
      key: { source_id: "s", upstream_model_id: "opaque-alias" },
      organization_id: "org",
      source_revision: 2,
      snapshot_revision: 3,
      metadata_revision: 4,
      values: {
        reasoning_transport: "reasoning",
        reasoning_write_transport: "reasoning_content",
        reasoning_replay: "none",
      },
    },
  });
  expect(h.metadata).not.toHaveBeenCalled();
});

it("marks the same ABSENT reply as a recall failure with Thinking and a valid control without Thinking", async () => {
  const source = { api_root: "https://openrouter.ai/api/v1" } as ModelInventory;
  const offer = { wire: "openai_chat", uses: { chat: true }, detected_metadata: {} } as StoredModelOffer;
  h.testResult = {
    status: "recall_failed",
    sent_path: "messages[].reasoning_content",
    turns: [{ received: "reasoning" }],
    sent: true,
    accepted: true,
    recall_with_thinking: "absent",
    recall_without_thinking: "absent",
    tools_declared: true,
  };
  await render(
    <ModelReasoningTest
      source={source}
      offer={offer}
      enabled
      canTest
      url="/pod/agents/reasoning-test"
      body={{
        organization_id: "org",
        key: { source_id: "s", upstream_model_id: "model" },
        source_revision: 1,
        snapshot_revision: 1,
        metadata_revision: 0,
        values: {},
      }}
      apply={() => {}}
    />,
  );
  const findBadge = (mode: string) =>
    [...host.querySelectorAll("span")].find((item) => item.textContent?.includes(mode));
  expect(findBadge("probe.withThinking")?.className).toContain("toneError");
  expect(findBadge("probe.withoutThinking")?.className).toContain("toneSuccess");
  expect(findBadge("probe.withThinking")?.textContent).toContain("probe.recall.absent");
  expect(findBadge("probe.withoutThinking")?.textContent).toContain("probe.recall.expectedAbsence");
  expect(host.textContent).toContain("probe.status.recall_failed");
  expect(host.textContent).toContain("probe.toolsDeclared");
  expect(host.textContent).toContain("choices[0].delta.reasoning");
  expect(host.textContent).toContain("messages[].reasoning_content");
});
