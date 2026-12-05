// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { Spinner } from "@shared/atoms/Spinner/Spinner";
import { Dialog } from "@shared/molecules/Dialog/Dialog";
import { useTranslation } from "react-i18next";
import { useSuggestStarterPromptsMutation } from "../../../../../../slices/controlPlane/controlPlaneApiEnhancements";
import type {
  AgentTemplateSummary,
  ManagedAgentInstanceSummary,
  StarterPromptsRequest,
} from "../../../../../../slices/controlPlane/controlPlaneOpenApi";
import { capabilitySelectionChanged } from "../../weaverAgents";
import { assistantLanguage, capabilityCandidates } from "../CreationAssistantDialog/creationAssistant";
import styles from "./StarterPromptsField.module.css";

/** What the creation assistant reads to write the starter prompts. */
export type StarterPromptsSource = {
  spaceId: string;
  templateId: string;
  promptKey: string;
  systemPrompt: string;
  agentName: string;
  agentDescription: string;
  /** The template's capabilities; only the selected ones are described. */
  capabilities: AgentTemplateSummary["available_capabilities"];
  selectedCapabilityIds: string[];
};

/** True when the creation assistant can write this template's starter prompts at all. */
export function starterPromptsAssistantAvailable(template: AgentTemplateSummary | undefined): boolean {
  return !!template?.creation_assistant_prompt_key && template.status !== "dependency_unavailable";
}

/** The agent as edited, or null when the assistant cannot write its prompts (no system prompt). */
export function starterPromptsSource(
  spaceId: string | undefined,
  template: AgentTemplateSummary | undefined,
  agent: {
    displayName: string;
    description: string;
    tuningValues: Record<string, unknown>;
    selectedCapabilityIds: string[];
  },
): StarterPromptsSource | null {
  const promptKey = template?.creation_assistant_prompt_key;
  if (!spaceId || !template || !promptKey || !starterPromptsAssistantAvailable(template)) return null;
  const value = agent.tuningValues[promptKey];
  const systemPrompt = typeof value === "string" ? value : "";
  if (!systemPrompt.trim()) return null;
  return {
    spaceId,
    templateId: template.template_id,
    promptKey,
    systemPrompt,
    agentName: agent.displayName,
    agentDescription: agent.description,
    capabilities: template.available_capabilities,
    selectedCapabilityIds: agent.selectedCapabilityIds,
  };
}

export function buildStarterPromptsRequest(
  source: StarterPromptsSource,
  language: string,
  translate: (key: string) => string,
): StarterPromptsRequest {
  const selected = new Set(source.selectedCapabilityIds);
  return {
    system_prompt: source.systemPrompt.trim(),
    language: assistantLanguage(language),
    agent_name: source.agentName.trim() || null,
    agent_description: source.agentDescription.trim() || null,
    capabilities: capabilityCandidates(
      source.capabilities.filter((capability) => selected.has(capability.id)),
      translate,
    ),
  };
}

/**
 * In automatic mode, a save writes the prompts again when there are none yet or
 * when what they are drawn from changed: the system prompt or the capabilities.
 */
export function starterPromptsOutdated(
  auto: boolean,
  source: StarterPromptsSource | null,
  saved: ManagedAgentInstanceSummary | undefined,
): boolean {
  if (!auto || !source) return false;
  if (!saved || !saved.starter_prompts_auto || saved.starter_prompts.length === 0) return true;
  const savedPrompt = saved.tuning_field_values?.[source.promptKey];
  return (
    (typeof savedPrompt === "string" ? savedPrompt : "").trim() !== source.systemPrompt.trim() ||
    capabilitySelectionChanged(source.selectedCapabilityIds, saved.selected_capability_ids ?? [])
  );
}

/**
 * Asks for new prompts, then stores them. The saved ones stay until new ones
 * exist; false when either step failed, which is never retried.
 */
export async function rewriteStarterPrompts(
  suggest: () => Promise<string[] | null>,
  store: (prompts: string[]) => Promise<unknown>,
): Promise<boolean> {
  const prompts = await suggest();
  if (!prompts) return false;
  try {
    await store(prompts);
    return true;
  } catch {
    return false;
  }
}

/** Asks the creation assistant; null when it fails. */
export function useSuggestStarterPrompts() {
  const { t, i18n } = useTranslation();
  const [suggest] = useSuggestStarterPromptsMutation();
  return async (source: StarterPromptsSource): Promise<string[] | null> => {
    try {
      const result = await suggest({
        spaceId: source.spaceId,
        templateId: encodeURIComponent(source.templateId),
        starterPromptsRequest: buildStarterPromptsRequest(source, i18n.language, (key) =>
          t(key, { defaultValue: key }),
        ),
      }).unwrap();
      return result.starter_prompts;
    } catch {
      return null;
    }
  };
}

/** Shown while the creation assistant writes the prompts; it cannot be dismissed. */
export function StarterPromptsProgressDialog({ open }: { open: boolean }) {
  const { t } = useTranslation();
  return (
    <Dialog
      open={open}
      title={t("rework.teams.formAgent.starterPrompts.progress.title")}
      confirmLabel=""
      onConfirm={() => {}}
      onCancel={() => {}}
      hideConfirm
      hideCancel
      busy
      dismissible={false}
      initialFocus="dialog"
    >
      <span className={styles.progress} role="status">
        <Spinner size={20} decorative />
        <span>{t("rework.teams.formAgent.starterPrompts.progress.body")}</span>
      </span>
    </Dialog>
  );
}
