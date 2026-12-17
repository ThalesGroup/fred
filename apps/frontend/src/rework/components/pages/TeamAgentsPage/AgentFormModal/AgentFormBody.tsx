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

import { RecommendedModelField } from "./RecommendedModelField/RecommendedModelField";
import type { ModelOfferKey } from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import { useAgentMemoryQuery } from "../../../../../slices/controlPlane/controlPlaneApiEnhancements";
import TextArea from "@shared/atoms/TextArea/TextArea.tsx";
import Checkbox from "@shared/atoms/Checkbox/Checkbox.tsx";
import { formatLocalDate, formatLocalTime } from "@rework/utils/formatDateTime";
import TextInput from "@shared/atoms/TextInput/TextInput.tsx";
import Button from "@shared/atoms/Button/Button";
import ButtonGroup from "@shared/atoms/ButtonGroup/ButtonGroup.tsx";
import { SwitchRow } from "@shared/molecules/SwitchRow/SwitchRow";
import Switch from "@shared/atoms/Switch/Switch.tsx";
import { IconType } from "@shared/utils/Type.ts";
import { type ComponentProps, useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { useDispatch } from "react-redux";
import { Link } from "react-router-dom";
import { setCapabilityBaseUrls } from "../../../../../common/capabilityRoutingSlice.ts";
import type {
  AgentTemplateSummary,
  ManagedAgentInstanceSummary,
} from "../../../../../slices/controlPlane/controlPlaneOpenApi.ts";
import type {
  CapabilityCatalogEntry,
  FieldSpec as ManagedAgentFieldSpec,
} from "../../../../../slices/runtime/runtimeOpenApi";
import { reservedTagInPromptField } from "@rework/utils/promptValidation";
import { KeyCloakService } from "../../../../../security/KeycloakService";
import { TuningFieldRenderer } from "./TuningFieldRenderer.tsx";
import { StarterPromptsField } from "./StarterPromptsField/StarterPromptsField.tsx";
import { CapabilityCard, CapabilityConfigForm } from "./CapabilityCard/CapabilityCard.tsx";
import StatusBadge from "@shared/atoms/StatusBadge/StatusBadge";
import { SimpleCapabilitiesView } from "./SimpleCapabilitiesView/SimpleCapabilitiesView.tsx";
import { applyPackToggle, isDocumentSourceSelected, type CapabilitySelectionState } from "./toolPackLogic.ts";
import {
  BETA_CAPABILITY_IDS,
  CAP_DOCUMENT_ACCESS,
  CAP_BUSINESS_PROCESS,
  DOC_ACCESS_ATTACHMENTS,
  CAP_MEMORY,
  CAP_PPT_BUILDER,
  CAP_PPT_FILLER,
  CAP_TEAM_WIKI,
  CAP_TABULAR,
  CAP_WORD_TEMPLATE,
  CAP_AGENT_DELEGATION,
  DOC_ACCESS_TEAM_DOCUMENTS,
  type ToolPack,
} from "./toolPacks.ts";
import { PptFillerPackOptions } from "../../../../features/capabilities/ppt_filler/PptFillerPackOptions.tsx";
import { PptBuilderConfigForm } from "../../../../features/capabilities/ppt_builder/PptBuilderConfigForm.tsx";
import { DocumentAccessPackOptions } from "./DocumentAccessPackOptions/DocumentAccessPackOptions.tsx";
import { MemorySection } from "./MemorySection/MemorySection.tsx";

import { helpPagePath } from "@rework/features/helpCenter/content";
import { isHelpLang } from "@rework/features/helpCenter/manifest";
import styles from "./AgentFormBody.module.css";
import { relativeTime } from "@rework/features/tasks/taskLabels";
import type { StagedAssetFile } from "../../../../features/capabilities/types.ts";
import { BetaBadge } from "@shared/atoms/BetaBadge/BetaBadge";
import { TOUR_ANCHORS } from "@rework/features/onboarding/tourAnchors";

export type SectionKey = "general" | "prompts" | "tools" | "memory" | "commitments";

// Guided-tour anchors on the content of the sections a tour waits for the user to open.
const SECTION_CONTENT_ANCHORS: Partial<Record<SectionKey, string>> = {
  general: TOUR_ANCHORS.agentGeneral,
  prompts: TOUR_ANCHORS.agentInstructions,
  tools: TOUR_ANCHORS.agentCapabilities,
  commitments: TOUR_ANCHORS.agentCommitments,
};

const SECTION_TAB_ANCHORS: Partial<Record<SectionKey, string>> = {
  prompts: TOUR_ANCHORS.agentPromptsTab,
  tools: TOUR_ANCHORS.agentCapabilitiesTab,
  commitments: TOUR_ANCHORS.agentCommitmentsTab,
};

const SECTION_ORDER: SectionKey[] = ["general", "prompts", "tools", "memory", "commitments"];

const SECTION_LABEL_KEYS: Record<SectionKey, string> = {
  general: "rework.teams.formAgent.sections.general",
  prompts: "rework.teams.formAgent.sections.prompts",
  tools: "rework.teams.formAgent.sections.tools",
  memory: "rework.teams.formAgent.sections.memory",
  commitments: "rework.teams.formAgent.sections.commitments",
};

const SECTION_ICONS: Record<SectionKey, { category: "outlined"; type: IconType }> = {
  general: { category: "outlined", type: "tune" },
  prompts: { category: "outlined", type: "chat" },
  tools: { category: "outlined", type: "build" },
  memory: { category: "outlined", type: "neurology" },
  commitments: { category: "outlined", type: "shield" },
};

/**
 * Only `ui.group === "Prompts"` gets its own tab; every other declared group
 * (Settings, Credentials, Document reading, Mindmap, Grounding, Comparison,
 * Fallback, ...) folds into "General" alongside name/role/description. This
 * keeps the 4-tab layout compatible with the existing template `ui.group`
 * taxonomy without requiring any template-side changes.
 */
function routeField(field: ManagedAgentFieldSpec): "prompts" | "general" {
  const g = (field.ui?.group ?? "").toLowerCase().trim();
  return g === "prompts" ? "prompts" : "general";
}

type AgentFormBodyProps = {
  mode: "create" | "edit";
  templates: AgentTemplateSummary[];
  templateId: string;
  displayName: string;
  role: string;
  description: string;
  usageStatement: string;
  /** A person reviewed the Engagement text; only then can the agent be enabled. */
  usageValidated: boolean;
  onUsageValidatedChange: (value: boolean) => void;
  /** The starter prompts editor, except its disabled state. */
  starterPrompts: Omit<ComponentProps<typeof StarterPromptsField>, "disabled">;
  discoverable?: boolean;
  onDiscoverableChange?: (value: boolean) => void;
  tuningFieldValues: Record<string, unknown>;
  /** Explicit list of active capability ids ([] = none active). */
  selectedCapabilityIds: string[];
  /** Per-capability config values: outer key = capability id, inner key = config_fields[].key. */
  capabilityConfigValues: Record<string, Record<string, unknown>>;
  /** Pending capability asset files: outer key = capability id, inner key = AssetSlot.key (#1903). */
  capabilityAssetFiles: Record<string, Record<string, StagedAssetFile | undefined>>;
  isSubmitting: boolean;
  submitAttempted: boolean;
  activeSection: SectionKey;
  onSectionChange: (s: SectionKey) => void;
  errorSections: Set<SectionKey>;
  editInstance?: ManagedAgentInstanceSummary;
  teamId?: string;
  /** Another agent of the team has this name; shown once the name field was left. */
  nameTaken?: boolean;
  onDisplayNameChange: (v: string) => void;
  onDisplayNameBlur?: () => void;
  onRoleChange: (v: string) => void;
  onDescriptionChange: (v: string) => void;
  onUsageStatementChange: (v: string) => void;
  recommendedModel: ModelOfferKey | null;
  onRecommendedModelChange: (value: ModelOfferKey | null) => void;
  onTuningChange: (key: string, value: unknown) => void;
  onCapabilitySelectionChange: (ids: string[]) => void;
  /** Atomic replacement of the whole capability selection (ids + config) —
   *  used by the Simple "packs" view, which flips several at once. */
  onCapabilitySelectionReplace: (next: CapabilitySelectionState) => void;
  onCapabilityConfigChange: (capabilityId: string, key: string, value: unknown) => void;
  onCapabilityAssetFileChange: (capabilityId: string, slotKey: string, file: StagedAssetFile | null) => void;
  onCapabilityBlockingErrorChange: (capabilityId: string, message: string | null) => void;
  /** Bumped when the creation assistant fills the form: prompt fields show the editor again. */
  draftRevision?: number;
};

export function AgentFormBody({
  mode,
  templates,
  templateId,
  displayName,
  role,
  description,
  usageStatement,
  usageValidated,
  onUsageValidatedChange,
  starterPrompts,
  discoverable,
  onDiscoverableChange,
  recommendedModel,
  onRecommendedModelChange,
  tuningFieldValues,
  selectedCapabilityIds,
  capabilityConfigValues,
  capabilityAssetFiles,
  isSubmitting,
  submitAttempted,
  activeSection,
  onSectionChange,
  errorSections,
  editInstance,
  teamId,
  nameTaken = false,
  onDisplayNameChange,
  onDisplayNameBlur,
  onRoleChange,
  onDescriptionChange,
  onUsageStatementChange,
  onTuningChange,
  onCapabilitySelectionChange,
  onCapabilitySelectionReplace,
  onCapabilityConfigChange,
  onCapabilityAssetFileChange,
  onCapabilityBlockingErrorChange,
  draftRevision = 0,
}: AgentFormBodyProps) {
  const { t, i18n } = useTranslation();
  const dispatch = useDispatch();
  const uiLang = i18n.language.split("-")[0];
  const helpLang = isHelpLang(uiLang) ? uiLang : "fr";
  // Simple = new "capability packs" view (default); Advanced = the flat
  // per-capability list. UI-only, reset to Simple on each mount (#2220).
  const [capabilityView, setCapabilityView] = useState<"simple" | "advanced">("simple");

  // Prompt-picker mode per field key, kept here (this body stays mounted across
  // section switches) so a field the user emptied doesn't auto-reopen the
  // library when they leave and return to the Prompts section (#bug).
  const [promptPickerExplicit, setPromptPickerExplicit] = useState<Record<string, boolean | null>>({});
  useEffect(() => {
    if (draftRevision > 0) setPromptPickerExplicit({});
  }, [draftRevision]);

  const selectedTemplate = templates.find((tpl) => tpl.template_id === templateId);
  const templateMissing = mode === "edit" && !selectedTemplate;
  const capabilities = (selectedTemplate?.available_capabilities ?? []) as CapabilityCatalogEntry[];
  // False: `capabilities` are included with the agent, always on, only configured.
  const availableCapabilityIds = new Set(capabilities.map((item) => item.id));
  const supportsCapabilities = selectedTemplate?.supports_capabilities ?? true;
  const requiredIds = new Set(selectedTemplate?.required_capability_ids ?? []);
  const unavailableCapabilities = selectedCapabilityIds.filter((id) => !availableCapabilityIds.has(id));

  // Config widgets may call their capability's own pod routes before any
  // session exists, so the base URLs come straight from the template catalog.
  useEffect(() => {
    if (capabilities.length === 0) return;
    dispatch(
      setCapabilityBaseUrls(
        Object.fromEntries(
          capabilities
            .filter((entry) => !entry.id.startsWith("managed-mcp:"))
            .map((entry) => [entry.id, entry.route_base_url]),
        ),
      ),
    );
  }, [dispatch, capabilities]);

  const visibleFields = ((selectedTemplate?.default_tuning_fields ?? []) as ManagedAgentFieldSpec[]).filter(
    (f) => !f.ui?.hide,
  );
  const promptFields = visibleFields.filter((f) => routeField(f) === "prompts");
  const generalFields = visibleFields.filter((f) => routeField(f) === "general");

  // Who created and last edited the agent, on one line.
  const authorship =
    mode === "edit" && editInstance?.created_by
      ? [
          t("rework.teams.formAgent.createdBy", {
            user: editInstance.created_by_name ?? t("rework.mcp.authorUnavailable"),
          }) + (editInstance.created_at ? ` · ${relativeTime(Date.parse(editInstance.created_at), t)}` : ""),
          editInstance.updated_by &&
            t("rework.teams.formAgent.updatedBy", {
              user: editInstance.updated_by_name ?? t("rework.mcp.authorUnavailable"),
            }) + (editInstance.updated_at ? ` · ${relativeTime(Date.parse(editInstance.updated_at), t)}` : ""),
        ]
          .filter(Boolean)
          .join(" — ")
      : "";

  const memoryScope =
    // Saved and still selected: notes are written live, so not before the agent has Memory.
    mode === "edit" &&
    teamId &&
    editInstance &&
    (editInstance.selected_capability_ids?.includes(CAP_MEMORY) || requiredIds.has(CAP_MEMORY)) &&
    selectedCapabilityIds.includes(CAP_MEMORY)
      ? { spaceId: teamId, agentInstanceId: editInstance.agent_instance_id }
      : undefined;
  // The Memory tab shows how many members' proposals wait (same cache entry as the section).
  const { currentData: memory } = useAgentMemoryQuery(
    {
      spaceId: memoryScope?.spaceId ?? "",
      agentInstanceId: memoryScope?.agentInstanceId ?? "",
      includeForgotten: true,
    },
    { skip: !memoryScope },
  );
  const pendingProposals = memory?.proposals.filter((proposal) => !proposal.decision).length ?? 0;

  const visibleSections = SECTION_ORDER.filter((s) => {
    // Notes belong to a saved agent; they are managed live, outside Save.
    if (s === "memory") return memoryScope !== undefined;
    return true; // general, tools and commitments always have content
  });

  // Starter prompts remain available even without a template instruction field.
  const effectiveSection = visibleSections.includes(activeSection) ? activeSection : "general";
  const activeSectionIndex = Math.max(0, visibleSections.indexOf(effectiveSection));

  const nameError = nameTaken
    ? t("rework.teams.formAgent.fields.name.taken")
    : submitAttempted && !displayName.trim()
      ? t("rework.teams.formAgent.fields.name.label")
      : undefined;
  const usageStatementError =
    submitAttempted && !usageStatement.trim() ? t("rework.teams.formAgent.fields.usageStatement.label") : undefined;
  const reviewId = useId();
  // The saved review still describes this text: show who gave it and when.
  const savedReviewAt =
    usageValidated && usageStatement === editInstance?.usage_statement ? editInstance.usage_validated_at : null;
  // Checking the box shows the coming stamp at once, so the card keeps its height.
  const [checkedAt, setCheckedAt] = useState<Date | null>(null);
  const toggleReview = (value: boolean) => {
    setCheckedAt(value ? new Date() : null);
    onUsageValidatedChange(value);
  };
  const reviewDate = savedReviewAt ? new Date(savedReviewAt) : null;
  const stamp = (user: string, date: Date) =>
    t("rework.teams.formAgent.fields.usageStatement.review.validatedBy", {
      user,
      date: formatLocalDate(date, false),
      time: formatLocalTime(date, false),
    });
  const reviewStatus = !usageValidated
    ? t("rework.teams.formAgent.fields.usageStatement.review.pending")
    : reviewDate && editInstance?.usage_validated_by
      ? stamp(editInstance.usage_validated_by_name ?? t("rework.mcp.authorUnavailable"), reviewDate)
      : reviewDate
        ? t("rework.teams.formAgent.fields.usageStatement.review.legacy")
        : stamp(
            KeyCloakService.GetUserFullName() ?? KeyCloakService.GetUserName() ?? t("rework.mcp.authorUnavailable"),
            checkedAt ?? new Date(),
          );

  // Effective value (current input or declared default) of every tuning field,
  // across sections — drives `ui.visible_when` even when the gating field lives
  // in another section.
  const effectiveTuningValues = Object.fromEntries(
    (selectedTemplate?.default_tuning_fields ?? []).map((f) => [
      f.key,
      mode === "edit" ? tuningFieldValues[f.key] : (tuningFieldValues[f.key] ?? f.default),
    ]),
  );

  // A reserved system-prompt tag is refused by the backend (422) whichever way
  // it is submitted; say so while typing rather than after the round-trip.
  const fieldError = (field: ManagedAgentFieldSpec): string | undefined => {
    const value = tuningFieldValues[field.key];
    const reservedTag = reservedTagInPromptField(field, value);
    if (reservedTag) return t("rework.promptEditor.reservedTag", { tag: reservedTag });
    return submitAttempted && field.required && (value === undefined || value === null || value === "")
      ? `${field.title} is required`
      : undefined;
  };

  const renderFieldList = (fields: ManagedAgentFieldSpec[]) =>
    fields.map((field) => (
      <TuningFieldRenderer
        key={field.key}
        field={field}
        value={tuningFieldValues[field.key]}
        onChange={onTuningChange}
        disabled={isSubmitting}
        teamId={teamId}
        useDefaults={mode === "create"}
        allValues={effectiveTuningValues}
        pickerExplicit={promptPickerExplicit[field.key] ?? null}
        onPickerExplicitChange={(v) => setPromptPickerExplicit((prev) => ({ ...prev, [field.key]: v }))}
        error={fieldError(field)}
      />
    ));

  // One capability's `config_fields` form, shared by the Advanced cards and the
  // Simple view's included capabilities.
  const renderConfigForm = (capability: CapabilityCatalogEntry) =>
    (capability.config_fields ?? []).length > 0 && (
      <CapabilityConfigForm
        capability={capability}
        runtimeId={selectedTemplate?.source_runtime_id}
        configFields={capability.config_fields ?? []}
        configValues={capabilityConfigValues[capability.id] ?? {}}
        disabled={isSubmitting}
        teamId={teamId}
        agentInstanceId={editInstance?.agent_instance_id}
        agentDisplayName={editInstance?.display_name}
        assetFiles={capabilityAssetFiles[capability.id] ?? {}}
        onConfigChange={(key, val) => onCapabilityConfigChange(capability.id, key, val)}
        onAssetFileChange={(slotKey, file) => onCapabilityAssetFileChange(capability.id, slotKey, file)}
        onBlockingErrorChange={(message) => onCapabilityBlockingErrorChange(capability.id, message)}
      />
    );

  // Simple view of an included capability: document access keeps the same
  // library-binding control as the Team documents pack.
  const renderIncludedOptions = (capability: CapabilityCatalogEntry) =>
    capability.id === CAP_DOCUMENT_ACCESS ? (
      <DocumentAccessPackOptions
        configValues={capabilityConfigValues[CAP_DOCUMENT_ACCESS] ?? {}}
        onConfigChange={(key, value) => onCapabilityConfigChange(CAP_DOCUMENT_ACCESS, key, value)}
        teamId={teamId}
        disabled={isSubmitting}
      />
    ) : (
      renderConfigForm(capability)
    );

  // Per-pack options for the Simple view, wired to the same capability state
  // as the Advanced view and offered only when the backing capability is available.
  const renderPackOptions = (pack: ToolPack) => {
    if (pack.id === CAP_BUSINESS_PROCESS) {
      const selection = { selectedCapabilityIds, capabilityConfigValues };
      const ready =
        isDocumentSourceSelected(selection, DOC_ACCESS_ATTACHMENTS) &&
        isDocumentSourceSelected(selection, DOC_ACCESS_TEAM_DOCUMENTS) &&
        selectedCapabilityIds.includes(CAP_TEAM_WIKI) &&
        capabilityConfigValues[CAP_TEAM_WIKI]?.mode === "read_write";
      if (ready) return undefined;
      return (
        <div>
          <p role="status">{t("rework.workspace.incompletePack")}</p>
          <Button
            color="primary"
            variant="text"
            size="small"
            disabled={
              isSubmitting ||
              !availableCapabilityIds.has(CAP_DOCUMENT_ACCESS) ||
              !availableCapabilityIds.has(CAP_TEAM_WIKI)
            }
            onClick={() => onCapabilitySelectionReplace(applyPackToggle(pack, true, selection, availableCapabilityIds))}
          >
            {t("rework.workspace.prepareTools")}
          </Button>
        </div>
      );
    }
    // Library binding only narrows the team documents, so only that pack offers it.
    if (pack.documentSource === DOC_ACCESS_TEAM_DOCUMENTS && availableCapabilityIds.has(CAP_DOCUMENT_ACCESS)) {
      return (
        <DocumentAccessPackOptions
          configValues={capabilityConfigValues[CAP_DOCUMENT_ACCESS] ?? {}}
          onConfigChange={(key, value) => onCapabilityConfigChange(CAP_DOCUMENT_ACCESS, key, value)}
          teamId={teamId}
          disabled={isSubmitting}
        />
      );
    }
    // Packs backed by one capability whose own settings fit under the switch.
    if (pack.id === CAP_TABULAR || pack.id === CAP_MEMORY) {
      const capability = capabilities.find((entry) => entry.id === pack.id);
      return capability ? renderConfigForm(capability) : undefined;
    }
    // Team wiki: the capability's own `mode` field, read from the live manifest.
    if (pack.enablesCapabilityIds.includes(CAP_TEAM_WIKI) && availableCapabilityIds.has(CAP_TEAM_WIKI)) {
      const modeField = capabilities
        .find((capability) => capability.id === CAP_TEAM_WIKI)
        ?.config_fields?.find((field) => field.key === "mode");
      if (!modeField) return undefined;
      return (
        <TuningFieldRenderer
          field={modeField}
          value={capabilityConfigValues[CAP_TEAM_WIKI]?.[modeField.key]}
          onChange={(key, value) => onCapabilityConfigChange(CAP_TEAM_WIKI, key, value)}
          disabled={isSubmitting}
          teamId={teamId}
        />
      );
    }
    // PowerPoint: the same mandatory-template upload as the Advanced card, so Save is gated identically.
    if (pack.enablesCapabilityIds.includes(CAP_PPT_FILLER) && availableCapabilityIds.has(CAP_PPT_FILLER)) {
      return (
        <PptFillerPackOptions
          disabled={isSubmitting}
          teamId={teamId}
          agentInstanceId={editInstance?.agent_instance_id}
          agentDisplayName={editInstance?.display_name}
          configValues={capabilityConfigValues[CAP_PPT_FILLER] ?? {}}
          assetFiles={capabilityAssetFiles[CAP_PPT_FILLER] ?? {}}
          onAssetFileChange={(slotKey, file) => onCapabilityAssetFileChange(CAP_PPT_FILLER, slotKey, file)}
          onBlockingErrorChange={(message) => onCapabilityBlockingErrorChange(CAP_PPT_FILLER, message)}
        />
      );
    }
    // Reuse the Advanced card's form to manage the template library in Simple view.
    if (pack.enablesCapabilityIds.includes(CAP_WORD_TEMPLATE) && availableCapabilityIds.has(CAP_WORD_TEMPLATE)) {
      const capability = capabilities.find((entry) => entry.id === CAP_WORD_TEMPLATE);
      return capability ? renderConfigForm(capability) || undefined : undefined;
    }
    // Agent delegation: the callable agents picker of the Advanced card.
    if (pack.enablesCapabilityIds.includes(CAP_AGENT_DELEGATION) && availableCapabilityIds.has(CAP_AGENT_DELEGATION)) {
      const capability = capabilities.find((entry) => entry.id === CAP_AGENT_DELEGATION);
      return capability ? renderConfigForm(capability) || undefined : undefined;
    }
    // Presentation builder uses the same widget as the Advanced card.
    if (pack.enablesCapabilityIds.includes(CAP_PPT_BUILDER) && availableCapabilityIds.has(CAP_PPT_BUILDER)) {
      return (
        <PptBuilderConfigForm
          disabled={isSubmitting}
          teamId={teamId}
          agentInstanceId={editInstance?.agent_instance_id}
          configValues={capabilityConfigValues[CAP_PPT_BUILDER] ?? {}}
          onConfigChange={(key, value) => onCapabilityConfigChange(CAP_PPT_BUILDER, key, value)}
          assetFiles={capabilityAssetFiles[CAP_PPT_BUILDER] ?? {}}
          onAssetFileChange={(slotKey, file) => onCapabilityAssetFileChange(CAP_PPT_BUILDER, slotKey, file)}
        />
      );
    }
    return undefined;
  };

  return (
    <div className={styles.body} data-tour={TOUR_ANCHORS.agentFormBody}>
      {/* Absorbs Chrome's username+password credential heuristic away from real form fields */}
      <input
        type="text"
        autoComplete="username"
        aria-hidden="true"
        className={styles.credentialHoneypot}
        tabIndex={-1}
        readOnly
      />
      <input
        type="password"
        autoComplete="new-password"
        aria-hidden="true"
        className={styles.credentialHoneypot}
        tabIndex={-1}
        readOnly
      />
      {templateMissing && (
        <p className={styles.templateUnavailableNotice}>{t("rework.teams.formAgent.templateUnavailable")}</p>
      )}

      {
        <>
          {errorSections.size > 0 && (
            <div className={styles.validationBanner} role="alert">
              {t("rework.teams.formAgent.validation.requiredFields")}
            </div>
          )}

          <div className={styles.tabStrip}>
            <div className={styles.tabGroup}>
              <ButtonGroup
                key={visibleSections.join(",")}
                size="small"
                color="secondary"
                variant="radio"
                aria-label={t("rework.teams.formAgent.sections.aria")}
                selectedIndex={activeSectionIndex}
                onSelectedIndexChange={(i) => onSectionChange(visibleSections[i] as SectionKey)}
                items={visibleSections.map((s) => ({
                  label: t(SECTION_LABEL_KEYS[s]),
                  icon: SECTION_ICONS[s],
                  hasError: errorSections.has(s),
                  badge:
                    s === "memory"
                      ? {
                          count: pendingProposals,
                          label: t("capability.memory.proposal.tabBadge", { count: pendingProposals }),
                        }
                      : undefined,
                  "data-tour": SECTION_TAB_ANCHORS[s],
                  onClick: () => onSectionChange(s),
                }))}
              />
            </div>
          </div>

          <div className={styles.sectionContent} data-tour={SECTION_CONTENT_ANCHORS[effectiveSection]}>
            {effectiveSection === "general" && (
              <>
                {authorship && <span className={styles.authorship}>{authorship}</span>}
                <div className={styles.fieldRow}>
                  <TextInput
                    label={t("rework.teams.formAgent.fields.name.label")}
                    value={displayName}
                    title={displayName}
                    onChange={(e) => onDisplayNameChange(e.target.value)}
                    onBlur={onDisplayNameBlur}
                    maxLength={255}
                    required
                    disabled={isSubmitting}
                    error={nameError}
                  />
                  <TextInput
                    label={t("rework.teams.formAgent.fields.role.label")}
                    placeholder={displayName}
                    value={role}
                    title={role}
                    onChange={(e) => onRoleChange(e.target.value)}
                    maxLength={255}
                    disabled={isSubmitting}
                  />
                </div>
                <TextArea
                  label={t("rework.teams.formAgent.fields.description.label")}
                  value={description}
                  title={description}
                  onChange={(e) => onDescriptionChange(e.target.value)}
                  rows={3}
                  maxLength={500}
                  disabled={isSubmitting}
                />
                {discoverable !== undefined && onDiscoverableChange && (
                  // The whole card toggles; clicks on the switch or its label already do.
                  <div
                    className={styles.optionCard}
                    data-disabled={isSubmitting || undefined}
                    onClick={(event) => {
                      if (isSubmitting || (event.target as HTMLElement).closest("label, input")) return;
                      onDiscoverableChange(!discoverable);
                    }}
                  >
                    <SwitchRow
                      label={t("rework.resourceDiscovery.visible")}
                      description={t("rework.resourceDiscovery.visibilityHint")}
                      checked={discoverable}
                      disabled={isSubmitting}
                      onChange={onDiscoverableChange}
                    />
                  </div>
                )}
                <RecommendedModelField
                  teamId={teamId}
                  value={recommendedModel}
                  onChange={onRecommendedModelChange}
                  disabled={isSubmitting}
                />
                {renderFieldList(generalFields)}
              </>
            )}
            {effectiveSection === "prompts" && (
              <>
                {renderFieldList(promptFields)}
                <StarterPromptsField {...starterPrompts} disabled={isSubmitting} />
              </>
            )}
            {effectiveSection === "tools" && (
              <>
                <div className={styles.capabilitiesHeader}>
                  <div className={styles.capabilitiesTitleGroup}>
                    <h2 className={styles.capabilitiesTitle}>{t("rework.teams.formAgent.capabilities.header")}</h2>
                    <Link
                      className={styles.learnMoreLink}
                      to={helpPagePath(helpLang, "features", "capabilities")}
                      target="_blank"
                      rel="opener"
                    >
                      {t("rework.teams.formAgent.capabilities.learnMore")}
                    </Link>
                  </div>
                  <label className={styles.advancedToggle}>
                    <span>{t("rework.teams.formAgent.capabilities.viewToggle.advanced")}</span>
                    <Switch
                      size="small"
                      checked={capabilityView === "advanced"}
                      onChange={() => setCapabilityView(capabilityView === "advanced" ? "simple" : "advanced")}
                      disabled={isSubmitting}
                      aria-label={t("rework.teams.formAgent.capabilities.viewToggle.aria")}
                    />
                  </label>
                </div>
                {unavailableCapabilities.length > 0 && (
                  <ul className={styles.toolsList}>
                    {unavailableCapabilities.map((id) => {
                      const external = id.startsWith("managed-mcp:");
                      const storedName = editInstance?.selected_capability_names?.[id];
                      const name = external
                        ? (storedName ?? t("rework.mcp.connectionUnavailable"))
                        : storedName
                          ? t(storedName, { defaultValue: storedName })
                          : t("rework.teams.formAgent.capabilities.unavailableName");
                      const unavailable = t("rework.teams.formAgent.capabilities.included.unavailableTooltip");
                      return supportsCapabilities ? (
                        <CapabilityCard
                          key={id}
                          name={name}
                          description={external ? t("rework.mcp.unavailableSelection") : unavailable}
                          checked
                          disabled={isSubmitting}
                          onToggle={() =>
                            onCapabilitySelectionChange(selectedCapabilityIds.filter((selected) => selected !== id))
                          }
                        />
                      ) : (
                        <CapabilityCard
                          key={id}
                          name={name}
                          description={external ? t("rework.mcp.dependencyUnavailable") : unavailable}
                          included
                        />
                      );
                    })}
                  </ul>
                )}
                {capabilityView === "simple" ? (
                  <SimpleCapabilitiesView
                    availableIds={availableCapabilityIds}
                    supportsCapabilities={supportsCapabilities}
                    requiredIds={requiredIds}
                    includedCapabilities={capabilities}
                    managedCapabilities={capabilities.filter((c) => c.id.startsWith("managed-mcp:"))}
                    renderIncludedOptions={(capability) =>
                      requiredIds.has(capability.id) ? renderConfigForm(capability) : renderIncludedOptions(capability)
                    }
                    selection={{ selectedCapabilityIds, capabilityConfigValues }}
                    disabled={isSubmitting}
                    onSelectionChange={onCapabilitySelectionReplace}
                    renderPackOptions={renderPackOptions}
                  />
                ) : (
                  <ul className={styles.toolsList}>
                    {capabilities.map((capability) => {
                      const managed = capability.id.startsWith("managed-mcp:");
                      const name = managed ? capability.name : t(capability.name, { defaultValue: capability.name });
                      const description = managed
                        ? capability.description
                        : t(capability.description, { defaultValue: capability.description });
                      if (!supportsCapabilities) {
                        return (
                          <CapabilityCard
                            key={capability.id}
                            name={name}
                            description={description}
                            included
                            subForm={renderConfigForm(capability)}
                          />
                        );
                      }
                      const checked = selectedCapabilityIds.includes(capability.id);
                      const toggle = () => {
                        const next = checked
                          ? selectedCapabilityIds.filter((id) => id !== capability.id)
                          : [...selectedCapabilityIds, capability.id];
                        onCapabilitySelectionChange(next);
                      };
                      return (
                        <CapabilityCard
                          key={capability.id}
                          name={name}
                          description={description}
                          checked={checked}
                          disabled={isSubmitting || requiredIds.has(capability.id)}
                          required={requiredIds.has(capability.id)}
                          onToggle={toggle}
                          badge={
                            managed ? (
                              <StatusBadge label={t("rework.mcp.origin")} tone="neutral" />
                            ) : (
                              BETA_CAPABILITY_IDS.has(capability.id) && <BetaBadge />
                            )
                          }
                          subForm={checked && renderConfigForm(capability)}
                        />
                      );
                    })}
                  </ul>
                )}
              </>
            )}
            {effectiveSection === "memory" && memoryScope && <MemorySection {...memoryScope} />}
            {effectiveSection === "commitments" && (
              <>
                <p className={styles.commitmentsIntro}>{t("rework.teams.formAgent.fields.usageStatement.intro")}</p>
                <TextArea
                  label={t("rework.teams.formAgent.fields.usageStatement.label")}
                  placeholder={t("rework.teams.formAgent.fields.usageStatement.placeholder")}
                  value={usageStatement}
                  onChange={(e) => onUsageStatementChange(e.target.value)}
                  rows={8}
                  required
                  disabled={isSubmitting}
                  error={usageStatementError}
                />
                {/* The whole card toggles the review; the checkbox stays the keyboard control. */}
                <div
                  className={styles.engagementReview}
                  data-disabled={isSubmitting || undefined}
                  onClick={(event) => {
                    if (isSubmitting || (event.target as HTMLElement).closest(`.${styles.engagementCheckbox}`)) return;
                    toggleReview(!usageValidated);
                  }}
                >
                  <Checkbox
                    id={reviewId}
                    className={styles.engagementCheckbox}
                    checked={usageValidated}
                    disabled={isSubmitting}
                    aria-labelledby={`${reviewId}-label`}
                    aria-describedby={reviewStatus ? `${reviewId}-status` : undefined}
                    onChange={(event) => toggleReview(event.target.checked)}
                  />
                  <div className={styles.engagementText}>
                    <span id={`${reviewId}-label`} className={styles.engagementCheckLabel}>
                      {t("rework.teams.formAgent.fields.usageStatement.review.checkbox")}
                    </span>
                    {reviewStatus && (
                      <span id={`${reviewId}-status`} className={styles.engagementReviewStatus}>
                        {reviewStatus}
                      </span>
                    )}
                  </div>
                </div>
              </>
            )}
          </div>
        </>
      }
    </div>
  );
}
