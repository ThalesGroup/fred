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

import TextArea from "@shared/atoms/TextArea/TextArea.tsx";
import TextInput from "@shared/atoms/TextInput/TextInput.tsx";
import ButtonGroup from "@shared/atoms/ButtonGroup/ButtonGroup.tsx";
import Switch from "@shared/atoms/Switch/Switch.tsx";
import { IconType } from "@shared/utils/Type.ts";
import { capabilityPreparingKey, WORD_TEMPLATE_POLICY_BLOCKED } from "@shared/utils/capabilityPreparing.ts";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { useDispatch } from "react-redux";
import { setCapabilityBaseUrls } from "../../../../../common/capabilityRoutingSlice.ts";
import type {
  AgentTemplateSummary,
  CapabilityCatalogEntry,
  ManagedAgentFieldSpec,
  ManagedAgentInstanceSummary,
} from "../../../../../slices/controlPlane/controlPlaneOpenApi.ts";
import { useUsersByIdsQuery } from "../../../../../slices/controlPlane/controlPlaneApiEnhancements.ts";
import { userDisplayName } from "@core/utils/userDisplayName.ts";
import { reservedTagInPromptField } from "@rework/utils/promptValidation";
import { TuningFieldRenderer } from "./TuningFieldRenderer.tsx";
import { CapabilityCard, CapabilityConfigForm } from "./CapabilityCard/CapabilityCard.tsx";
import { SimpleCapabilitiesView } from "./SimpleCapabilitiesView/SimpleCapabilitiesView.tsx";
import type { CapabilitySelectionState } from "./toolPackLogic.ts";
import {
  BETA_CAPABILITY_IDS,
  CAP_DOCUMENT_ACCESS,
  CAP_PPT_BUILDER,
  CAP_PPT_FILLER,
  CAP_TEAM_WIKI,
  CAP_WORD_TEMPLATE,
  DOC_ACCESS_ATTACHMENTS,
  DOC_ACCESS_TEAM_DOCUMENTS,
  type ToolPack,
} from "./toolPacks.ts";
import { PptFillerPackOptions } from "../../../../features/capabilities/ppt_filler/PptFillerPackOptions.tsx";
import { PptBuilderConfigForm } from "../../../../features/capabilities/ppt_builder/PptBuilderConfigForm.tsx";
import { DocumentAccessPackOptions } from "./DocumentAccessPackOptions/DocumentAccessPackOptions.tsx";
import { RecommendedModelField } from "./RecommendedModelField/RecommendedModelField.tsx";
import { helpPagePath } from "@rework/features/helpCenter/content";
import { isHelpLang } from "@rework/features/helpCenter/manifest";
import styles from "./AgentFormBody.module.css";
import type { StagedAssetFile } from "../../../../features/capabilities/types.ts";
import { BetaBadge } from "@shared/atoms/BetaBadge/BetaBadge";
import { TOUR_ANCHORS } from "@rework/features/onboarding/tourAnchors";

export type SectionKey = "general" | "prompts" | "tools" | "commitments";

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

const SECTION_ORDER: SectionKey[] = ["general", "prompts", "tools", "commitments"];

const SECTION_LABEL_KEYS: Record<SectionKey, string> = {
  general: "rework.teams.formAgent.sections.general",
  prompts: "rework.teams.formAgent.sections.prompts",
  tools: "rework.teams.formAgent.sections.tools",
  commitments: "rework.teams.formAgent.sections.commitments",
};

const SECTION_ICONS: Record<SectionKey, { category: "outlined"; type: IconType }> = {
  general: { category: "outlined", type: "tune" },
  prompts: { category: "outlined", type: "chat" },
  tools: { category: "outlined", type: "build" },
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

function formatRelativeDate(dateStr: string | null | undefined): string {
  if (!dateStr) return "";
  const date = new Date(dateStr);
  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));
  if (diffDays === 0) return "today";
  if (diffDays === 1) return "yesterday";
  if (diffDays < 30) return `${diffDays} days ago`;
  const diffMonths = Math.floor(diffDays / 30);
  if (diffMonths === 1) return "1 month ago";
  if (diffMonths < 12) return `${diffMonths} months ago`;
  return `${Math.floor(diffMonths / 12)} year(s) ago`;
}

type AgentFormBodyProps = {
  mode: "create" | "edit";
  templates: AgentTemplateSummary[];
  templateId: string;
  displayName: string;
  role: string;
  description: string;
  usageStatement: string;
  /** Chat profile new conversations start on; null follows the team default. */
  recommendedChatProfileId: string | null;
  tuningFieldValues: Record<string, unknown>;
  /** Capabilities selected directly in this form. */
  effectiveCapabilityIds: string[];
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
  onRecommendedChatProfileIdChange: (v: string | null) => void;
  onTuningChange: (key: string, value: unknown) => void;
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
  recommendedChatProfileId,
  tuningFieldValues,
  effectiveCapabilityIds,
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
  onRecommendedChatProfileIdChange,
  onTuningChange,
  onCapabilitySelectionReplace,
  onCapabilityConfigChange,
  onCapabilityAssetFileChange,
  onCapabilityBlockingErrorChange,
  draftRevision = 0,
}: AgentFormBodyProps) {
  const { t, i18n } = useTranslation();
  const uiLang = i18n.language.split("-")[0];
  const helpLang = isHelpLang(uiLang) ? uiLang : "fr";
  const dispatch = useDispatch();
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

  // Resolve audit uids (created_by / updated_by) to display names (#1952).
  const auditUids = Array.from(
    new Set([editInstance?.created_by, editInstance?.updated_by].filter((uid): uid is string => Boolean(uid))),
  );
  const { data: auditUsers = [] } = useUsersByIdsQuery({ ids: auditUids }, { skip: auditUids.length === 0 });
  const auditUserById = new Map(auditUsers.map((summary) => [summary.id, summary]));

  const selectedTemplate = templates.find((tpl) => tpl.template_id === templateId);
  const templateMissing = mode === "edit" && !selectedTemplate;
  const capabilities = selectedTemplate?.available_capabilities ?? [];
  const requiredIds = new Set(selectedTemplate?.inherited_capability_ids);
  // False: `capabilities` are included with the agent, always on, only configured.
  const supportsCapabilities = selectedTemplate?.supports_capabilities ?? true;

  // Pre-save capability routing (RFC §9.1): custom config widgets may call
  // their capability's own pod routes (e.g. ppt_filler's stateless /analyze,
  // #1903) BEFORE any session exists, so the per-capability base URLs are
  // populated here straight from the template catalog — the template-bound
  // counterpart of the prep-time population in `useChatSse`.
  useEffect(() => {
    if (capabilities.length === 0) return;
    dispatch(setCapabilityBaseUrls(Object.fromEntries(capabilities.map((entry) => [entry.id, entry.route_base_url]))));
  }, [dispatch, capabilities]);

  // #1975 (RFC §3.9): a platform-suspended instance renders its broken
  // capability in an error state with plain-language text and the two fix paths
  // (untick/reset the capability and re-save, or contact a platform admin). A
  // successful save re-validates every active slice and clears the suspension —
  // there is no second clearing mechanism. The offending capability id is only
  // derivable for the availability reasons (a selected id the template no
  // longer advertises, including MCP capabilities, which are FGA/team-gated
  // like every other capability); `capability_config_invalid` names no id (the
  // pod's 422 wording is not carried on the summary), so its message is generic.
  const suspensionReason = mode === "edit" ? editInstance?.suspension_reason : undefined;
  const availableCapabilityIds = new Set(capabilities.map((c) => c.id));
  const missingCapabilityIds =
    suspensionReason === "capability_unavailable" || suspensionReason === "capability_access_revoked"
      ? (editInstance?.selected_capability_ids ?? []).filter((id) => !availableCapabilityIds.has(id))
      : [];
  const suspensionTitle =
    suspensionReason === "capability_pending"
      ? t("rework.teams.formAgent.suspended.pendingTitle")
      : t("rework.teams.formAgent.suspended.title");
  const suspensionMessage = (() => {
    if (!suspensionReason) return undefined;
    const capabilityList = missingCapabilityIds.join(", ") || "—";
    // Pending clears on its own once the capability reports ready.
    if (suspensionReason === "capability_pending") {
      const detail = editInstance?.suspension_detail;
      if (detail === WORD_TEMPLATE_POLICY_BLOCKED) return t("rework.agentCard.wordTemplateBlocked");
      if (detail) return t("rework.teams.formAgent.suspended.pendingFailed", { detail });
      const preparingKey = editInstance && capabilityPreparingKey(editInstance, (key) => i18n.exists(key));
      return preparingKey
        ? t("rework.teams.formAgent.suspended.pendingDetail", { detail: t(preparingKey) })
        : t("rework.teams.formAgent.suspended.pending");
    }
    if (suspensionReason === "capability_config_invalid") {
      return t("rework.teams.formAgent.suspended.configInvalid");
    }
    if (suspensionReason === "capability_access_revoked") {
      return t("rework.teams.formAgent.suspended.accessRevoked", { capabilities: capabilityList });
    }
    return t("rework.teams.formAgent.suspended.unavailable", { capabilities: capabilityList });
  })();

  const visibleFields = (selectedTemplate?.default_tuning_fields ?? []).filter((f) => !f.ui?.hide);
  const promptFields = visibleFields.filter((f) => routeField(f) === "prompts");
  const generalFields = visibleFields.filter((f) => routeField(f) === "general");

  const visibleSections = SECTION_ORDER.filter((s) => {
    if (s === "prompts") return promptFields.length > 0;
    return true; // general, tools and commitments always have content
  });

  const effectiveSection = visibleSections.includes(activeSection) ? activeSection : (visibleSections[0] ?? "general");
  const activeSectionIndex = Math.max(0, visibleSections.indexOf(effectiveSection));

  const nameError = nameTaken
    ? t("rework.teams.formAgent.fields.name.taken")
    : submitAttempted && !displayName.trim()
      ? t("rework.teams.formAgent.fields.name.label")
      : undefined;
  const usageStatementError =
    submitAttempted && !usageStatement.trim() ? t("rework.teams.formAgent.fields.usageStatement.label") : undefined;

  // Effective value (current input or declared default) of every tuning field,
  // across sections — drives `ui.visible_when` even when the gating field lives
  // in another section.
  const effectiveTuningValues = Object.fromEntries(
    (selectedTemplate?.default_tuning_fields ?? []).map((f) => [f.key, tuningFieldValues[f.key] ?? f.default]),
  );

  // A reserved system-prompt tag is refused by the backend (422) whichever way
  // it is submitted; say so while typing rather than after the round-trip.
  const fieldError = (field: ManagedAgentFieldSpec): string | undefined => {
    const value = tuningFieldValues[field.key];
    const reservedTag = reservedTagInPromptField(field, value);
    if (reservedTag) return t("rework.promptEditor.reservedTag", { tag: reservedTag });
    return submitAttempted && field.required && !value ? `${field.title} is required` : undefined;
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
        allValues={effectiveTuningValues}
        pickerExplicit={promptPickerExplicit[field.key] ?? null}
        onPickerExplicitChange={(v) => setPromptPickerExplicit((prev) => ({ ...prev, [field.key]: v }))}
        error={fieldError(field)}
      />
    ));

  const documentSources = capabilityConfigValues[CAP_DOCUMENT_ACCESS];
  const lockedDocumentSource = !requiredIds.has(CAP_DOCUMENT_ACCESS)
    ? undefined
    : documentSources?.[DOC_ACCESS_ATTACHMENTS] === false
      ? DOC_ACCESS_TEAM_DOCUMENTS
      : documentSources?.[DOC_ACCESS_TEAM_DOCUMENTS] === false
        ? DOC_ACCESS_ATTACHMENTS
        : undefined;

  // One capability's `config_fields` form, shared by the Advanced cards and the
  // Simple view's included capabilities.
  const renderConfigForm = (capability: CapabilityCatalogEntry) =>
    (capability.config_fields ?? []).length > 0 && (
      <CapabilityConfigForm
        capability={capability}
        runtimeId={selectedTemplate?.source_runtime_id}
        configFields={capability.config_fields ?? []}
        configValues={capabilityConfigValues[capability.id] ?? {}}
        savedConfigValues={editInstance?.capability_config?.[capability.id]?.config}
        disabled={isSubmitting}
        lockedFieldKey={capability.id === CAP_DOCUMENT_ACCESS ? lockedDocumentSource : undefined}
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

  // Per-pack options for the Simple capabilities view — each wired to the same
  // capability config/asset state the Advanced view writes, so the two stay in
  // sync. Only offered when the team can actually use the backing capability.
  const renderPackOptions = (pack: ToolPack) => {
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
    // Team wiki → the capability's own `mode` field, rendered by the same
    // renderer the Advanced card uses so the two views share one control and one
    // set of labels. Read from the live manifest rather than restated here.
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
    // PowerPoint → the same mandatory-template upload as the Advanced ppt_filler
    // card, wired to the same config/asset/blocking-error state so Save is gated
    // identically.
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

      {suspensionMessage && (
        <div className={styles.suspensionBanner} role="alert">
          <strong>{suspensionTitle}</strong> {suspensionMessage}
        </div>
      )}

      {!templateMissing && (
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
                fullWidth
                aria-label={t("rework.teams.formAgent.sections.aria")}
                selectedIndex={activeSectionIndex}
                onSelectedIndexChange={(i) => onSectionChange(visibleSections[i] as SectionKey)}
                items={visibleSections.map((s) => ({
                  label: t(SECTION_LABEL_KEYS[s]),
                  icon: SECTION_ICONS[s],
                  hasError: errorSections.has(s),
                  "data-tour": SECTION_TAB_ANCHORS[s],
                  onClick: () => onSectionChange(s),
                }))}
              />
            </div>
          </div>

          <div className={styles.sectionContent} data-tour={SECTION_CONTENT_ANCHORS[effectiveSection]}>
            {effectiveSection === "general" && (
              <>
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
                <RecommendedModelField
                  teamId={teamId}
                  value={recommendedChatProfileId}
                  onChange={onRecommendedChatProfileIdChange}
                  disabled={isSubmitting}
                />
                {renderFieldList(generalFields)}
              </>
            )}
            {effectiveSection === "prompts" && renderFieldList(promptFields)}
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
                {capabilityView === "simple" ? (
                  <SimpleCapabilitiesView
                    availableIds={availableCapabilityIds}
                    supportsCapabilities={supportsCapabilities}
                    includedCapabilities={capabilities}
                    requiredIds={requiredIds}
                    renderIncludedOptions={renderIncludedOptions}
                    selection={{ selectedCapabilityIds: effectiveCapabilityIds, capabilityConfigValues }}
                    disabled={isSubmitting}
                    onSelectionChange={onCapabilitySelectionReplace}
                    renderPackOptions={renderPackOptions}
                  />
                ) : (
                  <ul className={styles.toolsList}>
                    {capabilities.map((capability) => {
                      const name = t(capability.name, { defaultValue: capability.name });
                      const description = t(capability.description, { defaultValue: capability.description });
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
                      const required = requiredIds.has(capability.id);
                      const checked = effectiveCapabilityIds.includes(capability.id);
                      const toggle = () => {
                        onCapabilitySelectionReplace({
                          selectedCapabilityIds: checked
                            ? effectiveCapabilityIds.filter((id) => id !== capability.id)
                            : [...effectiveCapabilityIds, capability.id],
                          capabilityConfigValues,
                        });
                      };
                      return (
                        <CapabilityCard
                          key={capability.id}
                          name={name}
                          platformDefault={required}
                          description={
                            required
                              ? `${description} ${t("rework.teams.formAgent.capabilities.inheritedHint")}`
                              : description
                          }
                          checked={checked}
                          disabled={isSubmitting || required}
                          onToggle={toggle}
                          badge={BETA_CAPABILITY_IDS.has(capability.id) && <BetaBadge />}
                          subForm={checked && renderConfigForm(capability)}
                        />
                      );
                    })}
                  </ul>
                )}
              </>
            )}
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
              </>
            )}
          </div>
        </>
      )}

      {mode === "edit" && editInstance?.created_by && (
        <p className={styles.metadataFooter}>
          {t("rework.teams.formAgent.createdBy", {
            user: userDisplayName(editInstance.created_by, auditUserById.get(editInstance.created_by)),
          })}
          {editInstance.created_at && ` · ${formatRelativeDate(editInstance.created_at)}`}
          {editInstance.updated_by && (
            <>
              {" — "}
              {t("rework.teams.formAgent.updatedBy", {
                user: userDisplayName(editInstance.updated_by, auditUserById.get(editInstance.updated_by)),
              })}
              {editInstance.updated_at && ` · ${formatRelativeDate(editInstance.updated_at)}`}
            </>
          )}
        </p>
      )}
    </div>
  );
}
