// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import {
  buildAgentFormSubmitPayload,
  defaultCapabilitySelection,
  extractCapabilityConfigValues,
} from "./AgentFormModal";
import { agentErrorText, createAgentRequest, updateAgentRequest, resolveAgentSpace } from "../weaverAgents";
import { INSTANCE, SPACES, TEMPLATE } from "../weaverAgentFixtures";

const form = () => ({
  templateId: TEMPLATE.template_id,
  displayName: INSTANCE.display_name,
  role: INSTANCE.role,
  description: INSTANCE.description ?? "",
  usageStatement: INSTANCE.usage_statement,
  usageValidated: true,
  starterPrompts: INSTANCE.starter_prompts,
  starterPromptsAuto: INSTANCE.starter_prompts_auto,
  recommendedModel: INSTANCE.recommended_model ?? null,
  tuningValues: INSTANCE.tuning_field_values,
  selectedCapabilityIds: INSTANCE.selected_capability_ids ?? [],
  capabilityConfigValues: {},
  capabilityAssetFiles: {},
  capabilityBlockingErrors: {},
});
describe("Weaver form fidelity", () => {
  it("keeps unchanged tuning objects by reference and omits every unchanged PATCH field", () => {
    const payload = buildAgentFormSubmitPayload(form(), TEMPLATE);
    expect(payload.tuningFieldValues).toBe(INSTANCE.tuning_field_values);
    expect(updateAgentRequest(payload, INSTANCE)).toEqual({});
  });
  it.each(["Eva", "Équipe de rédaction", "東京 助手", "مساعد"])(
    "creates %s without a technical name",
    (displayName) => {
      const payload = buildAgentFormSubmitPayload({ ...form(), displayName }, TEMPLATE);
      expect(payload).not.toHaveProperty("logicalName");
      const request = createAgentRequest(payload);
      expect(request.display_name).toBe(displayName);
      expect(request).not.toHaveProperty("logical_name");
    },
  );
  it("creates enabled only when the Engagement was reviewed", () => {
    expect(createAgentRequest(buildAgentFormSubmitPayload(form(), TEMPLATE)).usage_validated).toBe(true);
    const unreviewed = buildAgentFormSubmitPayload({ ...form(), usageValidated: false }, TEMPLATE);
    expect(createAgentRequest(unreviewed).usage_validated).toBe(false);
  });
  it("sends the review with a changed Engagement and when the review changes", () => {
    const reviewed = buildAgentFormSubmitPayload({ ...form(), usageStatement: "New use" }, TEMPLATE);
    expect(updateAgentRequest(reviewed, INSTANCE)).toEqual({ usage_statement: "New use", usage_validated: true });
    const unreviewed = buildAgentFormSubmitPayload(
      { ...form(), usageStatement: "New use", usageValidated: false },
      TEMPLATE,
    );
    expect(updateAgentRequest(unreviewed, INSTANCE)).toEqual({ usage_statement: "New use", usage_validated: false });
    const pending = { ...INSTANCE, usage_validated_at: null, usage_validated_by: null };
    expect(updateAgentRequest(buildAgentFormSubmitPayload(form(), TEMPLATE), pending)).toEqual({
      usage_validated: true,
    });
  });
  it("omits tuning when an edit is reverted before a metadata save", () => {
    const payload = buildAgentFormSubmitPayload(
      { ...form(), displayName: "New", tuningValues: { ...INSTANCE.tuning_field_values } },
      TEMPLATE,
    );
    expect(updateAgentRequest(payload, INSTANCE)).toEqual({ display_name: "New" });
  });
  it("does not replace a null description with an empty string in a metadata-only edit", () => {
    const saved = { ...INSTANCE, description: null };
    const payload = buildAgentFormSubmitPayload({ ...form(), description: "", displayName: "New" }, TEMPLATE);
    expect(updateAgentRequest(payload, saved)).toEqual({ display_name: "New" });
  });
  it("sends trimmed starter prompts only when they changed", () => {
    const payload = buildAgentFormSubmitPayload({ ...form(), starterPrompts: ["  Quel temps ?  ", " "] }, TEMPLATE);
    expect(payload.starterPrompts).toEqual(["Quel temps ?"]);
    expect(updateAgentRequest(payload, INSTANCE)).toEqual({ starter_prompts: ["Quel temps ?"] });
    expect(updateAgentRequest(payload, { ...INSTANCE, starter_prompts: ["Quel temps ?"] })).toEqual({});
    expect(createAgentRequest(payload).starter_prompts).toEqual(["Quel temps ?"]);
  });
  it("sends the starter prompts mode only when it changed", () => {
    const manual = buildAgentFormSubmitPayload({ ...form(), starterPromptsAuto: false }, TEMPLATE);
    expect(updateAgentRequest(manual, INSTANCE)).toEqual({ starter_prompts_auto: false });
    expect(updateAgentRequest(manual, { ...INSTANCE, starter_prompts_auto: false })).toEqual({});
    expect(createAgentRequest(manual).starter_prompts_auto).toBe(false);
  });
  it("sends an explicit empty tuning map only when the user changed tuning", () => {
    const payload = buildAgentFormSubmitPayload({ ...form(), tuningValues: {} }, TEMPLATE);
    expect(updateAgentRequest(payload, INSTANCE)).toEqual({ tuning_field_values: {} });
  });
  it("starts selectable templates empty and retains fixed dependencies", () => {
    expect(defaultCapabilitySelection({ ...TEMPLATE, default_capability_ids: ["unconnected"] })).toEqual([]);
    expect(
      defaultCapabilitySelection({
        ...TEMPLATE,
        supports_capabilities: false,
        default_capability_ids: ["unconnected"],
      }),
    ).toEqual(["unconnected"]);
  });
  it("submits required tool settings and files without turning the tool into a manual selection", () => {
    const file = new File(["template"], "template.pptx");
    const payload = buildAgentFormSubmitPayload(
      {
        ...form(),
        selectedCapabilityIds: [],
        capabilityConfigValues: { ppt_builder: { notes: true } },
        capabilityAssetFiles: { ppt_builder: { template: file }, dormant: { template: file } },
      },
      { ...TEMPLATE, required_capability_ids: ["ppt_builder"] },
    );
    expect(payload.capabilityAssetFiles).toEqual({ ppt_builder: { template: file } });
    expect(createAgentRequest(payload)).toMatchObject({
      capability_ids: [],
      capability_config_values: { ppt_builder: { notes: true } },
    });
  });
  it("retains selection and configuration even if the catalog no longer advertises them", () => {
    const payload = buildAgentFormSubmitPayload(
      { ...form(), selectedCapabilityIds: ["unknown"], capabilityConfigValues: { unknown: { retained: true } } },
      TEMPLATE,
    );
    expect(createAgentRequest(payload)).toMatchObject({
      capability_ids: ["unknown"],
      capability_config_values: { unknown: { retained: true } },
    });
  });
  it("reads saved corpus values and omits capabilities from a metadata edit", () => {
    const config = { team_documents: true, attachments: false, document_uids: [], bind_libraries: false };
    const saved = {
      ...INSTANCE,
      selected_capability_ids: ["document_access"],
      capability_config: {
        document_access: { schema_version: "0.2.0", config },
      },
    };
    const values = extractCapabilityConfigValues(saved.capability_config);
    expect(values.document_access).toEqual(config);
    const payload = buildAgentFormSubmitPayload(
      {
        ...form(),
        displayName: "Renamed",
        selectedCapabilityIds: saved.selected_capability_ids,
        capabilityConfigValues: values,
      },
      TEMPLATE,
    );
    expect(updateAgentRequest(payload, saved)).toEqual({ display_name: "Renamed" });
    expect(saved.capability_config.document_access.config).toEqual(config);
  });
  it("resolves organization and project spaces, but not personal-shaped legacy ids", () => {
    const project = { ...SPACES[0], kind: "project" as const };
    expect(resolveAgentSpace([project], project.id)).toBe(project);
    const organization = { ...SPACES[0], kind: "organization" as const };
    expect(resolveAgentSpace([organization], organization.id)).toBe(organization);
    expect(resolveAgentSpace(SPACES, "personal-reader")).toBeUndefined();
    expect(resolveAgentSpace(SPACES, "personal")?.id).toBe(SPACES[1].id);
  });
});

it.each([
  { bind_libraries: true, library_tag_ids: ["folder"], document_uids: ["doc"] },
  { bind_libraries: true, library_tag_ids: [], document_uids: [] },
  { bind_libraries: false, library_tag_ids: [], document_uids: null },
])("round-trips document restrictions through create, reopen and update: %j", (config) => {
  const template = { ...TEMPLATE, supports_capabilities: true };
  const payload = buildAgentFormSubmitPayload(
    {
      ...form(),
      selectedCapabilityIds: ["document_access"],
      capabilityConfigValues: { document_access: config },
    },
    template,
  );
  expect(createAgentRequest(payload).capability_config_values?.document_access).toEqual(config);
  const saved = { ...INSTANCE, capability_config: { document_access: { schema_version: "0.3.0", config } } };
  const reopened = extractCapabilityConfigValues(saved.capability_config);
  expect(reopened.document_access).toEqual(config);
  expect(
    updateAgentRequest({ ...payload, templateHasCapabilities: true, capabilityConfigValues: reopened }, saved)
      .capability_config_values?.document_access,
  ).toEqual(config);
});

it("persists removal of a missing MCP connection even when no offer remains in the catalog", () => {
  const saved = { ...INSTANCE, selected_capability_ids: ["managed-mcp:unresolved"] };
  const retained = buildAgentFormSubmitPayload(
    { ...form(), selectedCapabilityIds: saved.selected_capability_ids },
    TEMPLATE,
  );
  expect(updateAgentRequest(retained, saved)).not.toHaveProperty("capability_ids");
  expect(updateAgentRequest({ ...retained, selectedCapabilityIds: [] }, saved).capability_ids).toEqual([]);
});

it("localizes unavailable-capability errors without displaying internal references", async () => {
  const { createInstance } = await import("i18next");
  const fr = await import("../../../../../locales/fr/translation.json");
  const i18n = createInstance();
  await i18n.init({ lng: "fr", resources: { fr: { translation: fr.default } } });
  const text = agentErrorText(
    {
      status: 422,
      data: {
        code: "agent_capability_unavailable",
        detail: "Capability managed-mcp:8cfd2a56-2d35-4d18-b67c-5e42b0a9c122 is not enabled.",
      },
    },
    i18n.t,
  );
  expect(text).toContain("connexion sélectionnée est indisponible");
  expect(text).not.toContain("managed-mcp:");
});

it("saves a canonical model recommendation, and clears it only on an explicit edit", () => {
  const recommendation = { source_id: "source", upstream_model_id: "chat" };
  const payload = buildAgentFormSubmitPayload({ ...form(), recommendedModel: recommendation }, TEMPLATE);
  expect(createAgentRequest(payload).recommended_model).toEqual(recommendation);
  const saved = { ...INSTANCE, recommended_model: recommendation };
  expect(updateAgentRequest(payload, saved)).not.toHaveProperty("recommended_model");
  expect(updateAgentRequest({ ...payload, recommendedModel: null }, saved).recommended_model).toBeNull();
});

it("sends an explicit discovery edit but never opts a new agent into discovery", () => {
  const payload = buildAgentFormSubmitPayload({ ...form(), discoverable: true }, TEMPLATE);
  expect(updateAgentRequest(payload, INSTANCE)).toEqual({ discoverable: true });
  expect(createAgentRequest(payload)).not.toHaveProperty("discoverable");
  expect(updateAgentRequest({ ...payload, discoverable: false }, INSTANCE)).toEqual({});
});
