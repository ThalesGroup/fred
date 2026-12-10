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

import Button from "@shared/atoms/Button/Button.tsx";
import ServiceNotice from "@shared/molecules/ServiceNotice/ServiceNotice.tsx";
import SettingsModal from "@shared/organisms/SettingsModal/SettingsModal.tsx";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useFrontendProperties } from "../../../../../hooks/useFrontendProperties.ts";
import {
  useAvailableModelProfilesQuery,
  useTeamRoutingPolicyQuery,
} from "../../../../../slices/controlPlane/controlPlaneApiEnhancements.ts";
import type {
  AgentTemplateSummary,
  ManagedAgentFieldSpec,
  ManagedAgentInstanceSummary,
} from "../../../../../slices/controlPlane/controlPlaneOpenApi.ts";
import { AgentFormBody, type SectionKey } from "./AgentFormBody.tsx";
import { CreationAssistantDialog } from "./CreationAssistantDialog/CreationAssistantDialog.tsx";
import {
  type AppliedDraft,
  applyRecommendedCapabilities,
  type DraftTargets,
  findSystemPromptField,
} from "./CreationAssistantDialog/creationAssistant.ts";
import styles from "./AgentFormModal.module.css";
import { TemplateBrowser } from "./TemplateBrowser/TemplateBrowser.tsx";
import {
  applyDocumentAccessConfigChange,
  type CapabilitySelectionState,
  isDocumentSourceSelected,
  normalizeDocumentAccessConfig,
} from "./toolPackLogic.ts";
import { CAP_DOCUMENT_ACCESS, DOC_ACCESS_TEAM_DOCUMENTS } from "./toolPacks.ts";
import { reservedTagInPromptField } from "@rework/utils/promptValidation";
import { isAgentNameTaken } from "../agentNames.ts";
import type { StagedAssetFile } from "../../../../features/capabilities/types.ts";
import { TOUR_ANCHORS } from "@rework/features/onboarding/tourAnchors";
import { useTourIsRunning } from "@rework/features/onboarding/runTour";
import { CREATE_AGENT_TOUR, RAG_TOUR } from "@rework/features/onboarding/tours";

export type AgentFormPayload = {
  templateId: string;
  displayName: string;
  role: string;
  description: string;
  usageStatement: string;
  /** Chat profile new conversations start on; null follows the team default. */
  recommendedChatProfileId: string | null;
  tuningFieldValues: Record<string, unknown>;
  /** Capabilities selected directly in this form. */
  selectedCapabilityIds: string[];
  excludedInheritedCapabilityIds?: string[];
  /** Per-capability config values: outer key = capability id, inner key = config_fields[].key. */
  capabilityConfigValues: Record<string, Record<string, unknown>>;
  /**
   * Pending capability asset uploads (outer key = capability id, inner key =
   * AssetSlot.key, #1903). Non-empty → the caller must use the multipart
   * `with-assets` save endpoints so the files travel INSIDE the atomic save.
   * Only files for ACTIVE capabilities are included.
   */
  capabilityAssetFiles: Record<string, Record<string, StagedAssetFile>>;
  /**
   * True when the chosen template advertises at least one capability. When false
   * the caller omits capability fields from the request so a plain edit of a
   * capability-less agent never triggers the backend's live-pod capability
   * re-validation.
   */
  templateHasCapabilities: boolean;
};

type AgentFormModalProps = {
  isOpen: boolean;
  isSubmitting: boolean;
  mode: "create" | "edit";
  teamName?: string;
  teamId?: string;
  templates: AgentTemplateSummary[];
  editInstance?: ManagedAgentInstanceSummary;
  onClose: () => void;
  onSubmit: (payload: AgentFormPayload) => Promise<void>;
  onDelete?: () => void;
  /** Normalised names of the team's other agents (see agentNames.ts). */
  takenNames?: ReadonlySet<string>;
};

type FormState = {
  templateId: string;
  displayName: string;
  role: string;
  description: string;
  usageStatement: string;
  recommendedChatProfileId: string | null;
  tuningValues: Record<string, unknown>;
  selectedCapabilityIds: string[];
  excludedInheritedCapabilityIds?: string[];
  capabilityConfigValues: Record<string, Record<string, unknown>>;
  /** Pending capability asset files (capability id -> AssetSlot.key -> File(s)). */
  capabilityAssetFiles: Record<string, Record<string, StagedAssetFile | undefined>>;
  /** Save-blocking problems reported by capability config widgets (null = none). */
  capabilityBlockingErrors: Record<string, string | null>;
};

/** Mirrors AgentFormBody's routeField — only "Prompts" gets its own tab, everything else lands in "general". */
function sectionOfField(field: ManagedAgentFieldSpec): SectionKey {
  const g = (field.ui?.group ?? "").toLowerCase().trim();
  return g === "prompts" ? "prompts" : "general";
}

/**
 * The capability ids `template` advertises to THIS team.
 *
 * Server-side, `available_capabilities` is already filtered to what the team
 * `can_use` (CAPAB-01), so this set doubles as the authorization boundary: an
 * admin-gated capability the team is not enabled for is simply absent. Both
 * the default seeding and the submit payload narrow through it, so the two
 * cannot drift apart.
 */
function advertisedCapabilityIds(template: AgentTemplateSummary | undefined): Set<string> {
  return new Set((template?.available_capabilities ?? []).map((cap) => cap.id));
}

/**
 * The capabilities a save activates: the ticked ones the template advertises,
 * or, for a template without free selection, every capability included with
 * it (the backend ignores a selection there, so the form never offers one).
 */
function activeCapabilityIds(selectedIds: string[], template: AgentTemplateSummary | undefined): string[] {
  const advertised = advertisedCapabilityIds(template);
  if (template?.supports_capabilities === false) return [...advertised];
  return selectedIds.filter((id) => advertised.has(id));
}

function effectiveCapabilitySelection(
  form: FormState,
  inheritedIds: readonly string[],
  originalExclusions: readonly string[],
): CapabilitySelectionState {
  const excluded = new Set(form.excludedInheritedCapabilityIds ?? originalExclusions);
  return {
    selectedCapabilityIds: [
      ...new Set([...form.selectedCapabilityIds, ...inheritedIds.filter((id) => !excluded.has(id))]),
    ],
    capabilityConfigValues: form.capabilityConfigValues,
  };
}

function applyCapabilitySelection(
  form: FormState,
  selection: CapabilitySelectionState,
  inheritedIds: readonly string[],
  originalExclusions: readonly string[],
): FormState {
  const selected = new Set(selection.selectedCapabilityIds);
  const excluded = new Set(form.excludedInheritedCapabilityIds ?? originalExclusions);
  for (const id of inheritedIds) {
    if (!selected.has(id)) {
      excluded.add(id);
      continue;
    }
    excluded.delete(id);
    // Saving custom settings makes an inherited tool an explicit selection.
    if (!form.selectedCapabilityIds.includes(id) && !Object.keys(selection.capabilityConfigValues[id] ?? {}).length) {
      selected.delete(id);
    }
  }
  return {
    ...form,
    ...selection,
    selectedCapabilityIds: [...selected],
    excludedInheritedCapabilityIds:
      excluded.size === originalExclusions.length && originalExclusions.every((id) => excluded.has(id))
        ? undefined
        : [...excluded],
  };
}

/**
 * The capabilities a NEW instance of `template` starts with ticked: its
 * declared defaults, narrowed to what it advertises.
 *
 * Because `advertisedCapabilityIds` is already `can_use`-filtered, a default
 * the team is not enabled for is neither seeded nor rendered — there is no
 * pre-ticked box the save would 403 on, and no second authorization signal is
 * needed on the wire.
 *
 * Why this exists at all: the form always submits an explicit `capability_ids`
 * for a template that has capabilities, and the backend reads an explicit `[]`
 * as "none" — which bypasses its own template-default path. Seeding here is
 * what makes a template's declared defaults actually reach a new instance.
 */
export function defaultCapabilitySelection(template: AgentTemplateSummary | undefined): string[] {
  const advertised = advertisedCapabilityIds(template);
  const defaults = new Set(template?.default_capability_ids ?? []);
  return [...defaults].filter((id) => advertised.has(id));
}

/** Tuning values a NEW instance of `template` starts with, in the UI language. */
function defaultTuningValues(template: AgentTemplateSummary | undefined, lang: string): Record<string, unknown> {
  return Object.fromEntries(
    (template?.default_tuning_fields ?? [])
      .filter((f) => f.default_by_lang?.[lang] != null || (f.default !== null && f.default !== undefined))
      .map((f) => [f.key, f.default_by_lang?.[lang] ?? f.default]),
  );
}

/**
 * What the creation assistant would replace. On create, a value still equal to
 * the template's seed counts as empty: the user did not write it, so replacing
 * it needs no confirmation. On edit, every value is the saved agent's.
 */
export function draftTargets(
  form: Pick<
    FormState,
    "displayName" | "role" | "description" | "tuningValues" | "selectedCapabilityIds" | "capabilityConfigValues"
  >,
  template: AgentTemplateSummary | undefined,
  lang: string,
  promptKey: string | undefined,
  mode: "create" | "edit",
): DraftTargets {
  const unlessSeed = (value: string, seed: string | undefined) =>
    mode === "create" && value.trim() === (seed ?? "").trim() ? "" : value;
  const seedPrompt = promptKey ? defaultTuningValues(template, lang)[promptKey] : undefined;
  const prompt = promptKey ? String(form.tuningValues[promptKey] ?? "") : "";
  const protectedTools = new Set(template?.inherited_capability_ids);
  const capabilityIds = form.selectedCapabilityIds.filter((id) => !protectedTools.has(id));
  const seedCapabilities = defaultCapabilitySelection(template).filter((id) => !protectedTools.has(id));
  const sameAsSeed =
    mode === "create" &&
    capabilityIds.length === seedCapabilities.length &&
    seedCapabilities.every((id) => capabilityIds.includes(id));
  return {
    name: unlessSeed(form.displayName, template?.display_name),
    role: form.role,
    description: unlessSeed(form.description, template?.description_by_lang?.[lang] ?? template?.description ?? ""),
    systemPrompt: unlessSeed(prompt, seedPrompt === undefined || seedPrompt === null ? "" : String(seedPrompt)),
    capabilityIds: sameAsSeed ? [] : capabilityIds,
    capabilityConfigValues: form.capabilityConfigValues,
  };
}

/**
 * Builds the submit payload using the selected template contract so stale
 * capability keys from previous UI versions cannot leak into create or edit
 * requests.
 */
export function buildAgentFormSubmitPayload(
  form: FormState,
  selectedTemplate: AgentTemplateSummary | undefined,
  originalExclusions: readonly string[] = [],
): AgentFormPayload {
  const availableCapabilityIds = advertisedCapabilityIds(selectedTemplate);
  const stagedAssetFiles = new Map(
    Object.entries(form.capabilityAssetFiles)
      .map(
        ([id, slots]) =>
          [
            id,
            Object.fromEntries(
              Object.entries(slots).filter(
                ([, file]) => file instanceof File || (Array.isArray(file) && file.length > 0),
              ),
            ) as Record<string, StagedAssetFile>,
          ] as const,
      )
      .filter(([, slots]) => Object.keys(slots).length > 0),
  );
  // A pending upload pins the inherited capability only when it is saved.
  const excluded = new Set(form.excludedInheritedCapabilityIds ?? originalExclusions);
  const inheritedWithAssets = (selectedTemplate?.inherited_capability_ids ?? []).filter(
    (id) => !excluded.has(id) && stagedAssetFiles.has(id),
  );
  const effectiveCapabilityIds = activeCapabilityIds(
    [...new Set([...form.selectedCapabilityIds, ...inheritedWithAssets])],
    selectedTemplate,
  );
  const effectiveCapabilityConfig = Object.fromEntries(
    Object.entries(form.capabilityConfigValues).filter(([id]) => effectiveCapabilityIds.includes(id)),
  );
  const effectiveAssetFiles = Object.fromEntries(
    [...stagedAssetFiles].filter(([id]) => effectiveCapabilityIds.includes(id)),
  );

  return {
    templateId: form.templateId,
    displayName: form.displayName.trim(),
    role: form.role.trim(),
    description: form.description.trim(),
    usageStatement: form.usageStatement.trim(),
    recommendedChatProfileId: form.recommendedChatProfileId,
    tuningFieldValues: form.tuningValues,
    selectedCapabilityIds: effectiveCapabilityIds,
    excludedInheritedCapabilityIds: form.excludedInheritedCapabilityIds,
    capabilityConfigValues: effectiveCapabilityConfig,
    capabilityAssetFiles: effectiveAssetFiles,
    templateHasCapabilities: availableCapabilityIds.size > 0,
  };
}

/**
 * Unwraps the persisted per-capability `{schema_version, config}` envelopes into
 * the flat `{ [capabilityId]: config }` shape the edit form renders and mutates.
 * Legacy `document_access` keys are read as its two sources.
 */
export function extractCapabilityConfigValues(
  storedConfig: ManagedAgentInstanceSummary["capability_config"],
): Record<string, Record<string, unknown>> {
  if (!storedConfig) return {};
  return Object.fromEntries(
    Object.entries(storedConfig).map(([id, envelope]) => {
      const config = (envelope as { config?: Record<string, unknown> })?.config ?? {};
      return [id, id === CAP_DOCUMENT_ACCESS ? normalizeDocumentAccessConfig(config) : config];
    }),
  );
}

const NO_NAMES: ReadonlySet<string> = new Set();

export default function AgentFormModal({
  isOpen,
  isSubmitting,
  mode,
  teamName,
  teamId,
  templates,
  editInstance,
  onClose,
  onSubmit,
  onDelete,
  takenNames = NO_NAMES,
}: AgentFormModalProps) {
  const { t, i18n } = useTranslation();
  const { agentsNicknameSingular } = useFrontendProperties();
  const isRagTour = useTourIsRunning(RAG_TOUR.id);
  const isAgentCreationTour = useTourIsRunning(CREATE_AGENT_TOUR.id);
  const isRagCreation = mode === "create" && isRagTour;
  const templateChoices = useMemo(
    () =>
      isRagCreation
        ? templates.filter(
            (template) =>
              template.status !== "unavailable" &&
              template.available_capabilities?.some((capability) => capability.id === CAP_DOCUMENT_ACCESS),
          )
        : templates,
    [isRagCreation, templates],
  );

  // step 1 = choose template, step 2 = configure. Edit mode always starts at 2.
  const [step, setStep] = useState<1 | 2>(1);

  const [form, setForm] = useState<FormState>({
    templateId: "",
    displayName: "",
    role: "",
    description: "",
    usageStatement: "",
    recommendedChatProfileId: null,
    tuningValues: {},
    selectedCapabilityIds: [],
    capabilityConfigValues: {},
    capabilityAssetFiles: {},
    capabilityBlockingErrors: {},
  });
  const [submitAttempted, setSubmitAttempted] = useState(false);
  const [submissionInFlight, setSubmissionInFlight] = useState(false);
  const submittingRef = useRef(false);
  const [activeSection, setActiveSection] = useState<SectionKey>("general");
  const [assistantOpen, setAssistantOpen] = useState(false);
  const [draftRevision, setDraftRevision] = useState(0);
  // The name is checked when the field is left, never while typing; a name the
  // form filled in itself (template, edited agent) counts as checked.
  const [nameChecked, setNameChecked] = useState(false);
  const skipModelRead = !isOpen || !teamId;
  const { currentData: routingPolicy, isError: routingPolicyError } = useTeamRoutingPolicyQuery(
    { teamId: teamId ?? "" },
    { skip: skipModelRead },
  );
  const { currentData: availableModels, isError: availableModelsError } = useAvailableModelProfilesQuery(
    { teamId: teamId ?? "" },
    { skip: skipModelRead },
  );

  useLayoutEffect(() => {
    setNameChecked(isOpen);
    if (!isOpen) {
      setSubmitAttempted(false);
      setActiveSection("general");
      setAssistantOpen(false);
      return;
    }
    if (mode === "edit" && editInstance) {
      setForm({
        templateId: editInstance.template_id,
        displayName: editInstance.display_name,
        role: editInstance.role,
        description: editInstance.description ?? "",
        usageStatement: editInstance.usage_statement ?? "",
        recommendedChatProfileId: editInstance.recommended_chat_profile_id ?? null,
        tuningValues: (editInstance.tuning_field_values as Record<string, unknown>) ?? {},
        selectedCapabilityIds: editInstance.selected_capability_ids ?? [],
        // capability_config stores the {schema_version, config} envelope per id;
        // the form edits the inner `config` object only.
        capabilityConfigValues: extractCapabilityConfigValues(editInstance.capability_config),
        capabilityAssetFiles: {},
        capabilityBlockingErrors: {},
      });
      setStep(2);
    } else {
      setForm({
        templateId: "",
        displayName: "",
        role: "",
        description: "",
        usageStatement: "",
        recommendedChatProfileId: null,
        tuningValues: {},
        selectedCapabilityIds: [],
        capabilityConfigValues: {},
        capabilityAssetFiles: {},
        capabilityBlockingErrors: {},
      });
      setStep(1);
    }
  }, [isOpen, mode, editInstance]);

  const handleTemplateSelect = useCallback(
    (id: string) => {
      const tpl = templates.find((t) => t.template_id === id);
      const lang = i18n.language.split("-")[0];
      setForm({
        templateId: id,
        displayName: tpl?.display_name ?? "",
        role: "",
        description: tpl?.description_by_lang?.[lang] ?? tpl?.description ?? "",
        usageStatement: "",
        recommendedChatProfileId: null,
        tuningValues: defaultTuningValues(tpl, lang),
        selectedCapabilityIds: defaultCapabilitySelection(tpl),
        capabilityConfigValues: {},
        capabilityAssetFiles: {},
        capabilityBlockingErrors: {},
      });
      setActiveSection("general");
      setSubmitAttempted(false);
      setNameChecked(true);
      setStep(2);
    },
    [templates, i18n.language],
  );

  useLayoutEffect(() => {
    if (isOpen && mode === "create" && step === 1 && templateChoices.length === 1) {
      handleTemplateSelect(templateChoices[0].template_id);
    }
  }, [isOpen, mode, step, templateChoices, handleTemplateSelect]);

  const handleTuningChange = (key: string, value: unknown) => {
    setForm((prev) => ({ ...prev, tuningValues: { ...prev.tuningValues, [key]: value } }));
  };

  const selectedTemplate = templates.find((tpl) => tpl.template_id === form.templateId);
  const inheritedIds = selectedTemplate?.inherited_capability_ids ?? [];
  const originalExclusions = editInstance?.excluded_inherited_capability_ids ?? [];

  const handleCapabilityConfigChange = (capabilityId: string, key: string, value: unknown) => {
    setForm((prev) => {
      const current = effectiveCapabilitySelection(prev, inheritedIds, originalExclusions);
      const updated =
        capabilityId === CAP_DOCUMENT_ACCESS
          ? applyDocumentAccessConfigChange(current, key, value)
          : {
              ...current,
              capabilityConfigValues: {
                ...current.capabilityConfigValues,
                [capabilityId]: { ...current.capabilityConfigValues[capabilityId], [key]: value },
              },
            };
      return applyCapabilitySelection(prev, updated, inheritedIds, originalExclusions);
    });
  };

  const handleCapabilityAssetFileChange = (capabilityId: string, slotKey: string, file: StagedAssetFile | null) => {
    setForm((prev) => ({
      ...prev,
      capabilityAssetFiles: {
        ...prev.capabilityAssetFiles,
        [capabilityId]: { ...prev.capabilityAssetFiles[capabilityId], [slotKey]: file ?? undefined },
      },
    }));
  };

  const handleCapabilityBlockingErrorChange = (capabilityId: string, message: string | null) => {
    setForm((prev) =>
      prev.capabilityBlockingErrors[capabilityId] === message
        ? prev
        : {
            ...prev,
            capabilityBlockingErrors: { ...prev.capabilityBlockingErrors, [capabilityId]: message },
          },
    );
  };

  const protectedTools = new Set(inheritedIds);
  const effectiveSelection = effectiveCapabilitySelection(form, inheritedIds, originalExclusions);
  const effectiveCapabilityIds = activeCapabilityIds(effectiveSelection.selectedCapabilityIds, selectedTemplate);
  const missingRequiredTeamDocuments =
    isRagCreation &&
    !isDocumentSourceSelected(
      {
        selectedCapabilityIds: effectiveCapabilityIds,
        capabilityConfigValues: form.capabilityConfigValues,
      },
      DOC_ACCESS_TEAM_DOCUMENTS,
    );
  const requiredFields = (selectedTemplate?.default_tuning_fields ?? []).filter((f) => f.required && !f.ui?.hide);
  const missingRequired = requiredFields.some((f) => !form.tuningValues[f.key]);
  // Mirrors the backend's 422 on reserved system-prompt tags (AgentFormBody
  // shows the message under the field); saving would only bounce.
  const reservedTagFields = (selectedTemplate?.default_tuning_fields ?? []).filter(
    (f) => !f.ui?.hide && reservedTagInPromptField(f, form.tuningValues[f.key]) !== null,
  );
  // A capability config widget may block the save (e.g. ppt_filler while its
  // mandatory template is missing, #1903) — only ACTIVE capabilities count.
  const capabilityBlocked = effectiveCapabilityIds.some((id) => !!form.capabilityBlockingErrors[id]);
  const nameTaken = nameChecked && isAgentNameTaken(form.displayName, takenNames);
  const recommendedProfile = availableModels?.profiles?.find(
    (profile) => profile.profile_id === form.recommendedChatProfileId,
  );
  const recommendationReadComplete =
    !!routingPolicy && !!availableModels && !routingPolicyError && !availableModelsError;
  const unavailableRecommendation =
    recommendationReadComplete &&
    form.recommendedChatProfileId !== null &&
    (!recommendedProfile || (routingPolicy?.disabled_model_ids ?? []).includes(recommendedProfile.capability_id));
  const recommendedChatProfileId = unavailableRecommendation ? null : form.recommendedChatProfileId;
  const recommendationReadPending =
    form.recommendedChatProfileId !== null &&
    !recommendationReadComplete &&
    !routingPolicyError &&
    !availableModelsError;
  const isFormValid =
    !!form.templateId &&
    !!form.displayName.trim() &&
    !!form.usageStatement.trim() &&
    !missingRequired &&
    reservedTagFields.length === 0 &&
    !capabilityBlocked &&
    !missingRequiredTeamDocuments &&
    !nameTaken &&
    !recommendationReadPending;
  const canSave = isFormValid && !isSubmitting && !submissionInFlight;

  // Every section holding a blocking problem, computed once: the tab badges
  // (after a submit attempt) and the tab the failed submit jumps to read it.
  const sectionsWithErrors = new Set<SectionKey>([
    ...requiredFields.filter((f) => !form.tuningValues[f.key]).map((f) => sectionOfField(f)),
    ...reservedTagFields.map((f) => sectionOfField(f)),
    ...(!form.displayName.trim() || nameTaken ? (["general"] as const) : []),
    ...(capabilityBlocked || missingRequiredTeamDocuments ? (["tools"] as const) : []),
    ...(!form.usageStatement.trim() ? (["commitments"] as const) : []),
  ]);
  const errorSections = submitAttempted ? sectionsWithErrors : new Set<SectionKey>();

  const handleSubmit = async () => {
    if (submittingRef.current) return;
    setSubmitAttempted(true);
    if (!canSave) {
      const firstErrorSection = (["general", "prompts", "tools", "commitments"] as const).find((s) =>
        sectionsWithErrors.has(s),
      );
      if (firstErrorSection) setActiveSection(firstErrorSection);
      return;
    }
    submittingRef.current = true;
    setSubmissionInFlight(true);
    try {
      await onSubmit(
        buildAgentFormSubmitPayload({ ...form, recommendedChatProfileId }, selectedTemplate, originalExclusions),
      );
    } finally {
      submittingRef.current = false;
      setSubmissionInFlight(false);
    }
  };

  const handleClose = () => {
    if (submittingRef.current || isSubmitting) return;
    onClose();
  };

  // The assistant drafts the template's main prompt field and picks among the
  // capabilities the template advertises to this team.
  const lang = i18n.language.split("-")[0];
  const promptField = findSystemPromptField((selectedTemplate?.default_tuning_fields ?? []).filter((f) => !f.ui?.hide));
  const templateCapabilities =
    selectedTemplate?.supports_capabilities === false
      ? []
      : (selectedTemplate?.available_capabilities ?? []).filter((capability) => !protectedTools.has(capability.id));
  const assistantReady = !!selectedTemplate && !!teamId;

  const applyDraft = (draft: AppliedDraft) => {
    if (draft.name !== undefined) setNameChecked(true);
    setForm((prev) => {
      const next = { ...prev };
      if (draft.name !== undefined) next.displayName = draft.name;
      if (draft.role !== undefined) next.role = draft.role;
      if (draft.description !== undefined) next.description = draft.description;
      if (draft.systemPrompt !== undefined && promptField) {
        next.tuningValues = { ...prev.tuningValues, [promptField.key]: draft.systemPrompt };
      }
      if (draft.capabilityIds && selectedTemplate?.supports_capabilities !== false) {
        const proposed = applyRecommendedCapabilities(
          draft.capabilityIds,
          prev,
          new Set(templateCapabilities.map((cap) => cap.id)),
        );
        next.selectedCapabilityIds = [
          ...proposed.selectedCapabilityIds,
          ...prev.selectedCapabilityIds.filter((id) => protectedTools.has(id)),
        ];
        next.capabilityConfigValues = proposed.capabilityConfigValues;
      }
      return next;
    });
    setDraftRevision((revision) => revision + 1);
    setAssistantOpen(false);
  };

  const assistantButton = (
    <Button
      color="primary"
      variant="tonal"
      size="small"
      icon={{ category: "outlined", type: "auto_awesome" }}
      className={styles.assistantButton}
      onClick={() => setAssistantOpen(true)}
      data-tour={TOUR_ANCHORS.agentAssistant}
      disabled={!assistantReady || isSubmitting || isRagCreation || isAgentCreationTour}
    >
      {t("rework.teams.formAgent.creationAssistant.open")}
    </Button>
  );

  const title =
    mode === "edit"
      ? t("rework.teams.formAgent.titleEdit", { agent: editInstance?.display_name ?? "" })
      : t("rework.teams.formAgent.titleCreate", { agentsNicknameSingular });

  const teamLabel = teamName || t("rework.sidebar.team.userTeam");
  const subtitle = selectedTemplate
    ? t("rework.teams.formAgent.subtitleWithTemplate", { team: teamLabel, template: selectedTemplate.display_name })
    : t("rework.teams.formAgent.subtitle", { team: teamLabel });

  return (
    <SettingsModal
      isOpen={isOpen}
      onClose={handleClose}
      id="agent-form-modal"
      tourAnchor={TOUR_ANCHORS.agentModal}
      cardClassName={styles.card}
      title={title}
      subtitle={subtitle}
      actions={
        <>
          {/* Not on the template step: the assistant cannot pick a template from a description yet. */}
          {step === 2 && selectedTemplate && assistantButton}
          <Button
            color="primary"
            variant="outlined"
            size="medium"
            disabled={isSubmitting || submissionInFlight}
            onClick={handleClose}
          >
            {t("rework.cancel")}
          </Button>
          {step === 2 && (
            <Button
              data-tour={TOUR_ANCHORS.agentSubmit}
              color={submitAttempted && !isFormValid ? "warning" : "primary"}
              variant="filled"
              size="medium"
              disabled={
                missingRequiredTeamDocuments ||
                nameTaken ||
                recommendationReadPending ||
                isSubmitting ||
                submissionInFlight
              }
              onClick={handleSubmit}
            >
              {mode === "edit" ? t("rework.save") : t("rework.create")}
            </Button>
          )}
        </>
      }
      footer={
        mode === "edit" && onDelete ? (
          <Button color="error" variant="outlined" size="medium" onClick={onDelete}>
            {t("rework.delete")}
          </Button>
        ) : undefined
      }
    >
      {step === 2 && missingRequiredTeamDocuments && (
        <div data-tour={TOUR_ANCHORS.agentTeamDocumentsRequired} role="status">
          <ServiceNotice compact color="info" title={t("rework.onboarding.rag.capabilities.requiredToCreate")} />
        </div>
      )}
      {step === 1 ? (
        <TemplateBrowser templates={templateChoices} selectedId={form.templateId} onSelect={handleTemplateSelect} />
      ) : (
        <AgentFormBody
          mode={mode}
          templates={templates}
          templateId={form.templateId}
          displayName={form.displayName}
          role={form.role}
          description={form.description}
          usageStatement={form.usageStatement}
          recommendedChatProfileId={recommendedChatProfileId}
          tuningFieldValues={form.tuningValues}
          selectedCapabilityIds={form.selectedCapabilityIds}
          effectiveCapabilityIds={effectiveCapabilityIds}
          capabilityConfigValues={form.capabilityConfigValues}
          capabilityAssetFiles={form.capabilityAssetFiles}
          isSubmitting={isSubmitting}
          submitAttempted={submitAttempted}
          activeSection={activeSection}
          onSectionChange={setActiveSection}
          errorSections={errorSections}
          editInstance={editInstance}
          teamId={teamId}
          nameTaken={nameTaken}
          onDisplayNameChange={(v) => {
            setForm((prev) => ({ ...prev, displayName: v }));
            setNameChecked(false);
          }}
          onDisplayNameBlur={() => setNameChecked(true)}
          onRoleChange={(v) => setForm((prev) => ({ ...prev, role: v }))}
          onDescriptionChange={(v) => setForm((prev) => ({ ...prev, description: v }))}
          onUsageStatementChange={(v) => setForm((prev) => ({ ...prev, usageStatement: v }))}
          onRecommendedChatProfileIdChange={(v) => setForm((prev) => ({ ...prev, recommendedChatProfileId: v }))}
          onTuningChange={handleTuningChange}
          onCapabilitySelectionReplace={(next) =>
            setForm((prev) => applyCapabilitySelection(prev, next, inheritedIds, originalExclusions))
          }
          onCapabilityConfigChange={handleCapabilityConfigChange}
          onCapabilityAssetFileChange={handleCapabilityAssetFileChange}
          onCapabilityBlockingErrorChange={handleCapabilityBlockingErrorChange}
          draftRevision={draftRevision}
        />
      )}
      {assistantReady && teamId && (
        <CreationAssistantDialog
          open={assistantOpen}
          teamId={teamId}
          templateId={form.templateId}
          capabilities={templateCapabilities}
          hasPromptField={!!promptField}
          current={draftTargets(form, selectedTemplate, lang, promptField?.key, mode)}
          onApply={applyDraft}
          onClose={() => setAssistantOpen(false)}
        />
      )}
    </SettingsModal>
  );
}
