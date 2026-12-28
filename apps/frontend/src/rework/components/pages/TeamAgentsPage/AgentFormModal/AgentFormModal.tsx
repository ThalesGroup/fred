import { useTourIsRunning } from "@rework/features/onboarding/runTour";
import { CREATE_AGENT_TOUR, RAG_TOUR } from "@rework/features/onboarding/tours";
import { TOUR_ANCHORS } from "@rework/features/onboarding/tourAnchors";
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
import SettingsModal from "@shared/organisms/SettingsModal/SettingsModal.tsx";
import { useMemo, useLayoutEffect, useCallback, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useFrontendProperties } from "../../../../../hooks/useFrontendProperties.ts";
import type {
  AgentTemplateSummary,
  ModelOfferKey,
  ManagedAgentInstanceSummary,
} from "../../../../../slices/controlPlane/controlPlaneOpenApi.ts";
import type { FieldSpec as ManagedAgentFieldSpec } from "../../../../../slices/runtime/runtimeOpenApi";
import { CreationAssistantDialog } from "./CreationAssistantDialog/CreationAssistantDialog";
import { applyRecommendedCapabilities, type AppliedDraft } from "./CreationAssistantDialog/creationAssistant";
import { AgentFormBody, type SectionKey } from "./AgentFormBody.tsx";
import {
  StarterPromptsProgressDialog,
  starterPromptsAssistantAvailable,
  starterPromptsSource,
  useSuggestStarterPrompts,
} from "./StarterPromptsField/starterPromptsSuggestion";
import { Dialog } from "@shared/molecules/Dialog/Dialog";
import { useToast } from "@shared/molecules/Toast/ToastProvider";

import ServiceNotice from "@shared/molecules/ServiceNotice/ServiceNotice";
import styles from "./AgentFormModal.module.css";
import { TemplateBrowser } from "./TemplateBrowser/TemplateBrowser.tsx";
import { applyDocumentAccessConfigChange, isDocumentSourceSelected } from "./toolPackLogic.ts";
import { CAP_DOCUMENT_ACCESS, DOC_ACCESS_TEAM_DOCUMENTS } from "./toolPacks.ts";
import { reservedTagInPromptField } from "@rework/utils/promptValidation";
import { engagementValidated, hasTuningChanges } from "../weaverAgents";
import { isAgentNameTaken } from "../agentNames.ts";
import type { StagedAssetFile } from "../../../../features/capabilities/types.ts";

export type AgentFormPayload = {
  templateId: string;
  displayName: string;
  role: string;
  description: string;
  usageStatement: string;
  /** A person reviewed the Engagement text: only then can the agent be enabled. */
  usageValidated: boolean;
  starterPrompts: string[];
  /** The creation assistant writes the starter prompts when the agent is saved. */
  starterPromptsAuto: boolean;
  discoverable?: boolean;
  recommendedModel: ModelOfferKey | null;
  tuningFieldValues: Record<string, unknown>;
  /** Explicit list of active capability ids ([] = none active). */
  selectedCapabilityIds: string[];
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
  checkingAccess?: boolean;
  loadErrorMessage?: string;
  mode: "create" | "edit";
  teamName?: string;
  teamId?: string;
  collectiveSpace?: boolean;
  templates: AgentTemplateSummary[];
  editInstance?: ManagedAgentInstanceSummary;
  onClose: () => void;
  onSubmit: (payload: AgentFormPayload) => Promise<void>;
  onDelete?: () => void;
  /** Normalized display names already used in the space, excluding the edited agent. */
  takenNames?: ReadonlySet<string>;
};

type FormState = {
  templateId: string;
  displayName: string;
  role: string;
  description: string;
  usageStatement: string;
  usageValidated: boolean;
  starterPrompts: string[];
  starterPromptsAuto: boolean;
  discoverable?: boolean;
  recommendedModel: ModelOfferKey | null;
  tuningValues: Record<string, unknown>;
  selectedCapabilityIds: string[];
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

/** Selectable capabilities require explicit activation; fixed dependencies stay visible. */
export function defaultCapabilitySelection(template: AgentTemplateSummary | undefined): string[] {
  return template?.supports_capabilities ? [] : (template?.default_capability_ids ?? []);
}

/** Tuning values a NEW instance of `template` starts with, in the UI language. */
function defaultTuningValues(template: AgentTemplateSummary | undefined, lang: string): Record<string, unknown> {
  return Object.fromEntries(
    ((template?.default_tuning_fields ?? []) as ManagedAgentFieldSpec[])
      .filter((f) => f.default_by_lang?.[lang] != null || (f.default !== null && f.default !== undefined))
      .map((f) => [f.key, f.default_by_lang?.[lang] ?? f.default]),
  );
}

/**
 * Keep saved tuning and selections intact. The page sends only changed fields
 * on edit, including when a catalog no longer exposes a saved capability.
 */
export function buildAgentFormSubmitPayload(
  form: FormState,
  selectedTemplate: AgentTemplateSummary | undefined,
): AgentFormPayload {
  const activeIds = new Set([...form.selectedCapabilityIds, ...(selectedTemplate?.required_capability_ids ?? [])]);
  return {
    templateId: form.templateId,
    displayName: form.displayName.trim(),
    role: form.role,
    description: form.description,
    usageStatement: form.usageStatement,
    usageValidated: form.usageValidated,
    starterPrompts: form.starterPrompts.map((prompt) => prompt.trim()).filter(Boolean),
    starterPromptsAuto: form.starterPromptsAuto,
    discoverable: form.discoverable,
    recommendedModel: form.recommendedModel,
    tuningFieldValues: form.tuningValues,
    selectedCapabilityIds: form.selectedCapabilityIds,
    capabilityConfigValues: form.capabilityConfigValues,
    capabilityAssetFiles: Object.fromEntries(
      Object.entries(form.capabilityAssetFiles)
        .filter(([id]) => activeIds.has(id))
        .map(([id, slots]) => [
          id,
          Object.fromEntries(
            Object.entries(slots).filter(
              ([, file]) => file instanceof File || (Array.isArray(file) && file.length > 0),
            ),
          ) as Record<string, StagedAssetFile>,
        ])
        .filter(([, slots]) => Object.keys(slots).length > 0),
    ),
    templateHasCapabilities: (selectedTemplate?.available_capabilities.length ?? 0) > 0,
  };
}

/**
 * Unwraps the persisted per-capability `{schema_version, config}` envelopes into
 * the flat `{ [capabilityId]: config }` shape the edit form renders and mutates.
 * Saved envelopes are preserved by omission in metadata PATCH requests.
 */
export function extractCapabilityConfigValues(
  storedConfig: ManagedAgentInstanceSummary["capability_config"],
): Record<string, Record<string, unknown>> {
  if (!storedConfig) return {};
  return Object.fromEntries(
    Object.entries(storedConfig).map(([id, envelope]) => {
      const config = (envelope as { config?: Record<string, unknown> })?.config ?? {};
      return [id, config];
    }),
  );
}

const NO_NAMES: ReadonlySet<string> = new Set();

export default function AgentFormModal({
  isOpen,
  isSubmitting,
  checkingAccess = false,
  loadErrorMessage,
  mode,
  teamName,
  teamId,
  templates,
  editInstance,
  onClose,
  onSubmit,
  onDelete,
  takenNames = NO_NAMES,
  collectiveSpace = false,
}: AgentFormModalProps) {
  const { t, i18n } = useTranslation();
  const { showWarn } = useToast();
  // Keep the assistant's local draft during a recheck, but pause all writes.
  const actionsDisabled = isSubmitting || checkingAccess;
  const { agentsNicknameSingular } = useFrontendProperties();

  // step 1 = choose template, step 2 = configure. Edit mode always starts at 2.
  const isRagCreation = useTourIsRunning(RAG_TOUR.id) && mode === "create";
  const isAgentCreationTour = useTourIsRunning(CREATE_AGENT_TOUR.id);
  const templateChoices = useMemo(
    () =>
      isRagCreation
        ? templates.filter(
            (template) =>
              template.status !== "dependency_unavailable" &&
              template.available_capabilities.some((cap) => cap.id === CAP_DOCUMENT_ACCESS),
          )
        : templates,
    [isRagCreation, templates],
  );
  const submittingRef = useRef(false);
  const [submissionInFlight, setSubmissionInFlight] = useState(false);
  const [assistantOpen, setAssistantOpen] = useState(false);
  const [appliedDrafts, setAppliedDrafts] = useState(0);
  const [step, setStep] = useState<1 | 2>(1);

  const [form, setForm] = useState<FormState>({
    templateId: "",
    displayName: "",
    role: "",
    description: "",
    usageStatement: "",
    usageValidated: false,
    starterPrompts: [],
    starterPromptsAuto: true,
    recommendedModel: null,
    tuningValues: {},
    selectedCapabilityIds: [],
    capabilityConfigValues: {},
    capabilityAssetFiles: {},
    capabilityBlockingErrors: {},
  });
  const [submitAttempted, setSubmitAttempted] = useState(false);
  const [activeSection, setActiveSection] = useState<SectionKey>("general");
  // Display-name conflicts are shown after blur or submit. SQL remains authoritative
  // for names outside this catalog and concurrent creation/rename.
  const [displayNameChecked, setDisplayNameChecked] = useState(false);

  const initializedDraft = useRef<string | null>(null);
  const [draftRevision, setDraftRevision] = useState<number | null>(null);
  useLayoutEffect(() => {
    const draftIdentity = `${teamId ?? ""}/${mode}/${editInstance?.agent_instance_id ?? ""}`;
    if (isOpen && initializedDraft.current === draftIdentity) return;
    initializedDraft.current = isOpen ? draftIdentity : null;
    setAssistantOpen(false);
    setDraftRevision(isOpen && mode === "edit" ? (editInstance?.configuration_revision ?? null) : null);
    setDisplayNameChecked(isOpen);
    if (!isOpen) {
      setSubmitAttempted(false);
      setActiveSection("general");
      return;
    }
    if (mode === "edit" && editInstance) {
      setForm({
        templateId: editInstance.template_id,
        displayName: editInstance.display_name,
        role: editInstance.role,
        description: editInstance.description ?? "",
        usageStatement: editInstance.usage_statement ?? "",
        usageValidated: engagementValidated(editInstance),
        starterPrompts: editInstance.starter_prompts,
        starterPromptsAuto: editInstance.starter_prompts_auto,
        discoverable: editInstance.discoverable,
        recommendedModel: editInstance.recommended_model ?? null,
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
        usageValidated: false,
        starterPrompts: [],
        starterPromptsAuto: true,
        recommendedModel: null,
        tuningValues: {},
        selectedCapabilityIds: [],
        capabilityConfigValues: {},
        capabilityAssetFiles: {},
        capabilityBlockingErrors: {},
      });
      setStep(1);
    }
  }, [isOpen, mode, editInstance, teamId]);

  const handleTemplateSelect = useCallback(
    (id: string) => {
      setAssistantOpen(false);
      const tpl = templates.find((t) => t.template_id === id);
      const lang = i18n.language.split("-")[0];
      setForm({
        templateId: id,
        displayName: tpl?.display_name ?? "",
        role: "",
        description: tpl?.description_by_lang?.[lang] ?? tpl?.description ?? "",
        usageStatement: "",
        usageValidated: false,
        starterPrompts: [],
        // Automatic only where the creation assistant can write them.
        starterPromptsAuto: starterPromptsAssistantAvailable(tpl),
        recommendedModel: null,
        tuningValues: defaultTuningValues(tpl, lang),
        selectedCapabilityIds: defaultCapabilitySelection(tpl),
        capabilityConfigValues: {},
        capabilityAssetFiles: {},
        capabilityBlockingErrors: {},
      });
      setActiveSection("general");
      setSubmitAttempted(false);
      setDisplayNameChecked(true);
      setStep(2);
    },
    [templates, i18n.language],
  );

  useLayoutEffect(() => {
    if (isOpen && mode === "create" && step === 1 && templateChoices.length === 1)
      handleTemplateSelect(templateChoices[0].template_id);
  }, [isOpen, mode, step, templateChoices, handleTemplateSelect]);

  const handleTuningChange = (key: string, value: unknown) => {
    setForm((prev) => ({ ...prev, tuningValues: { ...prev.tuningValues, [key]: value } }));
  };

  const handleCapabilityConfigChange = (capabilityId: string, key: string, value: unknown) => {
    if (capabilityId === CAP_DOCUMENT_ACCESS) {
      setForm((previous) => {
        const next = applyDocumentAccessConfigChange(previous, key, value);
        return {
          ...previous,
          ...next,
          selectedCapabilityIds: [
            ...previous.selectedCapabilityIds.filter((id) => requiredIds.has(id)),
            ...next.selectedCapabilityIds.filter((id) => !requiredIds.has(id)),
          ],
        };
      });
      return;
    }
    setForm((prev) => ({
      ...prev,
      capabilityConfigValues: {
        ...prev.capabilityConfigValues,
        [capabilityId]: { ...prev.capabilityConfigValues[capabilityId], [key]: value },
      },
    }));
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

  const selectedTemplate = templates.find((tpl) => tpl.template_id === form.templateId);
  const requiredIds = new Set(selectedTemplate?.required_capability_ids ?? []);
  const activeCapabilityIds = [...new Set([...form.selectedCapabilityIds, ...requiredIds])];
  // Policy is displayed, never written back as an author selection. Existing manual choices survive.
  const replaceCapabilitySelection = (next: Pick<FormState, "selectedCapabilityIds" | "capabilityConfigValues">) =>
    setForm((previous) => ({
      ...previous,
      ...next,
      selectedCapabilityIds: [
        ...previous.selectedCapabilityIds.filter((id) => requiredIds.has(id)),
        ...next.selectedCapabilityIds.filter((id) => !requiredIds.has(id)),
      ],
    }));
  const validateTuning =
    mode === "create" || hasTuningChanges(form.tuningValues, editInstance?.tuning_field_values ?? {});
  const missingRequiredTeamDocuments =
    isRagCreation &&
    !isDocumentSourceSelected(
      {
        selectedCapabilityIds: activeCapabilityIds,
        capabilityConfigValues: form.capabilityConfigValues,
      },
      DOC_ACCESS_TEAM_DOCUMENTS,
    );
  const requiredFields = ((selectedTemplate?.default_tuning_fields ?? []) as ManagedAgentFieldSpec[]).filter(
    (f) => validateTuning && f.required && !f.ui?.hide,
  );
  const missingRequired = requiredFields.some(
    (f) =>
      form.tuningValues[f.key] === undefined || form.tuningValues[f.key] === null || form.tuningValues[f.key] === "",
  );
  // Mirrors the backend's 422 on reserved system-prompt tags (AgentFormBody
  // shows the message under the field); saving would only bounce.
  const reservedTagFields = ((selectedTemplate?.default_tuning_fields ?? []) as ManagedAgentFieldSpec[]).filter(
    (f) => validateTuning && !f.ui?.hide && reservedTagInPromptField(f, form.tuningValues[f.key]) !== null,
  );
  const nameTaken = isAgentNameTaken(form.displayName, takenNames);
  const showNameTaken = nameTaken && (displayNameChecked || submitAttempted);
  const engagementValid = !!form.usageStatement.trim() && (mode === "edit" || form.usageValidated);
  const isFormValid =
    !!form.templateId &&
    selectedTemplate?.status !== "dependency_unavailable" &&
    !!form.displayName.trim() &&
    engagementValid &&
    !missingRequired &&
    !missingRequiredTeamDocuments &&
    reservedTagFields.length === 0 &&
    !nameTaken;
  // Our own save moves the revision while the form waits for the starter prompts.
  const revisionChanged =
    !isSubmitting &&
    mode === "edit" &&
    draftRevision !== null &&
    editInstance !== undefined &&
    draftRevision !== editInstance.configuration_revision;
  const canSave = isFormValid && !actionsDisabled && !revisionChanged && !submissionInFlight;

  // Every section holding a blocking problem, computed once: the tab badges
  // (after a submit attempt) and the tab the failed submit jumps to read it.
  const sectionsWithErrors = new Set<SectionKey>([
    ...requiredFields
      .filter(
        (f) =>
          form.tuningValues[f.key] === undefined ||
          form.tuningValues[f.key] === null ||
          form.tuningValues[f.key] === "",
      )
      .map((f) => sectionOfField(f)),
    ...reservedTagFields.map((f) => sectionOfField(f)),
    ...(!form.displayName.trim() || nameTaken ? (["general"] as const) : []),
    ...(!engagementValid ? (["commitments"] as const) : []),
  ]);
  const errorSections = submitAttempted ? sectionsWithErrors : new Set<SectionKey>();

  const handleSubmit = async () => {
    if (submittingRef.current) return;
    setSubmitAttempted(true);
    if (!canSave) {
      const firstErrorSection = (["general", "prompts", "tools", "commitments"] as const).find((s) =>
        sectionsWithErrors.has(s),
      );
      if (activeSection === "commitments" && mode === "create" && !engagementValid) return;
      if (firstErrorSection) setActiveSection(firstErrorSection);
      return;
    }
    submittingRef.current = true;
    setSubmissionInFlight(true);
    try {
      await onSubmit(buildAgentFormSubmitPayload(form, selectedTemplate));
    } finally {
      submittingRef.current = false;
      setSubmissionInFlight(false);
    }
  };

  const handleClose = () => {
    if (!submittingRef.current) onClose();
  };
  const promptKey = selectedTemplate?.creation_assistant_prompt_key;
  const promptsSource = starterPromptsSource(teamId, selectedTemplate, {
    displayName: form.displayName,
    description: form.description,
    tuningValues: form.tuningValues,
    selectedCapabilityIds: form.selectedCapabilityIds,
  });
  const suggestStarterPrompts = useSuggestStarterPrompts();
  const [generatingStarterPrompts, setGeneratingStarterPrompts] = useState(false);
  const [confirmReplacePrompts, setConfirmReplacePrompts] = useState(false);
  const generateStarterPrompts = async () => {
    setConfirmReplacePrompts(false);
    if (!promptsSource || generatingStarterPrompts) return;
    setGeneratingStarterPrompts(true);
    const prompts = await suggestStarterPrompts(promptsSource);
    setGeneratingStarterPrompts(false);
    // A failure leaves the cards as they were; the author can try again.
    if (prompts) setForm((prev) => ({ ...prev, starterPrompts: prompts }));
    else showWarn({ summary: t("rework.teams.formAgent.starterPrompts.failed") });
  };
  const assistantAvailable = !!teamId && !!promptKey && selectedTemplate?.status !== "dependency_unavailable";
  const applyDraft = (draft: AppliedDraft) => {
    if (!assistantAvailable || actionsDisabled || revisionChanged) return;
    setForm((previous) => {
      const selection = draft.capabilityIds
        ? applyRecommendedCapabilities(
            draft.capabilityIds,
            previous,
            new Set(selectedTemplate?.available_capabilities.map((capability) => capability.id)),
          )
        : previous;
      return {
        ...previous,
        ...(draft.name !== undefined ? { displayName: draft.name } : {}),
        ...(draft.role !== undefined ? { role: draft.role } : {}),
        ...(draft.description !== undefined ? { description: draft.description } : {}),
        // A drafted Engagement is a new text: it needs its own review.
        ...(draft.usageStatement !== undefined ? { usageStatement: draft.usageStatement, usageValidated: false } : {}),
        ...(draft.systemPrompt !== undefined && promptKey
          ? { tuningValues: { ...previous.tuningValues, [promptKey]: draft.systemPrompt } }
          : {}),
        capabilityConfigValues: selection.capabilityConfigValues,
        selectedCapabilityIds: [
          ...previous.selectedCapabilityIds.filter((id) => requiredIds.has(id)),
          ...selection.selectedCapabilityIds.filter((id) => !requiredIds.has(id)),
        ],
      };
    });
    setDisplayNameChecked(false);
    setAppliedDrafts((revision) => revision + 1);
    setAssistantOpen(false);
  };

  const assistantButton = (
    <Button
      color="primary"
      variant="tonal"
      size="small"
      icon={{ category: "outlined", type: "auto_awesome" }}
      className={styles.assistantButton}
      title={!assistantAvailable ? t("rework.teams.formAgent.creationAssistant.errors.unsupported") : undefined}
      onClick={() => setAssistantOpen(true)}
      data-tour={TOUR_ANCHORS.agentAssistant}
      disabled={!assistantAvailable || actionsDisabled || revisionChanged || isRagCreation || isAgentCreationTour}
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
    <>
      <SettingsModal
        isOpen={isOpen}
        onClose={mode === "create" ? undefined : handleClose}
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
              onClick={handleClose}
              disabled={submissionInFlight}
            >
              {t("rework.cancel")}
            </Button>
            {step === 2 && (
              <Button
                color={submitAttempted && !isFormValid ? "warning" : "primary"}
                variant="filled"
                size="medium"
                data-tour={TOUR_ANCHORS.agentSubmit}
                disabled={
                  showNameTaken ||
                  actionsDisabled ||
                  revisionChanged ||
                  submissionInFlight ||
                  missingRequiredTeamDocuments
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
        {loadErrorMessage && <ServiceNotice icon="info" title={loadErrorMessage} />}
        {revisionChanged && <ServiceNotice icon="info" title={t("rework.teams.formAgent.changedWhileEditing")} />}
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
            starterPrompts={{
              value: form.starterPrompts,
              // Any prompt the author writes, edits or removes ends the automatic mode.
              onChange: (v) => setForm((prev) => ({ ...prev, starterPrompts: v, starterPromptsAuto: false })),
              auto: form.starterPromptsAuto,
              onAutoChange: (auto) => setForm((prev) => ({ ...prev, starterPromptsAuto: auto })),
              assistant: !!teamId && starterPromptsAssistantAvailable(selectedTemplate),
              canGenerate: !!promptsSource,
              onGenerate: () => {
                if (form.starterPrompts.length > 0) setConfirmReplacePrompts(true);
                else void generateStarterPrompts();
              },
            }}
            discoverable={mode === "edit" && collectiveSpace ? (form.discoverable ?? false) : undefined}
            onDiscoverableChange={(discoverable) => setForm((prev) => ({ ...prev, discoverable }))}
            recommendedModel={form.recommendedModel}
            onRecommendedModelChange={(value) => setForm((prev) => ({ ...prev, recommendedModel: value }))}
            tuningFieldValues={form.tuningValues}
            selectedCapabilityIds={activeCapabilityIds}
            capabilityConfigValues={form.capabilityConfigValues}
            capabilityAssetFiles={form.capabilityAssetFiles}
            isSubmitting={actionsDisabled}
            submitAttempted={submitAttempted}
            activeSection={activeSection}
            onSectionChange={setActiveSection}
            errorSections={errorSections}
            editInstance={editInstance}
            teamId={teamId}
            nameTaken={showNameTaken}
            onDisplayNameChange={(v) => {
              setForm((prev) => ({ ...prev, displayName: v }));
              setDisplayNameChecked(false);
            }}
            onDisplayNameBlur={() => setDisplayNameChecked(true)}
            onRoleChange={(v) => setForm((prev) => ({ ...prev, role: v }))}
            onDescriptionChange={(v) => setForm((prev) => ({ ...prev, description: v }))}
            // Any edit of the text withdraws the review shown for the previous one.
            onUsageStatementChange={(v) => setForm((prev) => ({ ...prev, usageStatement: v, usageValidated: false }))}
            usageValidated={form.usageValidated}
            onUsageValidatedChange={(usageValidated) => setForm((prev) => ({ ...prev, usageValidated }))}
            onTuningChange={handleTuningChange}
            onCapabilitySelectionChange={(ids) =>
              replaceCapabilitySelection({
                selectedCapabilityIds: ids,
                capabilityConfigValues: form.capabilityConfigValues,
              })
            }
            onCapabilitySelectionReplace={replaceCapabilitySelection}
            onCapabilityConfigChange={handleCapabilityConfigChange}
            onCapabilityAssetFileChange={handleCapabilityAssetFileChange}
            onCapabilityBlockingErrorChange={handleCapabilityBlockingErrorChange}
            draftRevision={appliedDrafts}
          />
        )}
      </SettingsModal>
      <StarterPromptsProgressDialog open={isOpen && generatingStarterPrompts} />
      <Dialog
        open={isOpen && confirmReplacePrompts}
        title={t("rework.teams.formAgent.starterPrompts.replace.title")}
        confirmLabel={t("rework.teams.formAgent.starterPrompts.replace.confirm")}
        onConfirm={() => void generateStarterPrompts()}
        onCancel={() => setConfirmReplacePrompts(false)}
      >
        <span>{t("rework.teams.formAgent.starterPrompts.replace.body")}</span>
      </Dialog>
      {isOpen && assistantAvailable && !isSubmitting && !revisionChanged && selectedTemplate && teamId && promptKey && (
        <CreationAssistantDialog
          key={`${teamId}/${form.templateId}/${mode}/${editInstance?.agent_instance_id ?? ""}`}
          open={assistantOpen}
          checkingAccess={checkingAccess}
          spaceId={teamId}
          templateId={form.templateId}
          capabilities={selectedTemplate.supports_capabilities ? selectedTemplate.available_capabilities : []}
          hasPromptField
          current={{
            name: form.displayName,
            role: form.role,
            description: form.description,
            usageStatement: form.usageStatement,
            systemPrompt:
              typeof form.tuningValues[promptKey] === "string" ? (form.tuningValues[promptKey] as string) : "",
            capabilityIds: form.selectedCapabilityIds,
            capabilityConfigValues: form.capabilityConfigValues,
          }}
          onApply={applyDraft}
          onClose={() => setAssistantOpen(false)}
        />
      )}
    </>
  );
}
