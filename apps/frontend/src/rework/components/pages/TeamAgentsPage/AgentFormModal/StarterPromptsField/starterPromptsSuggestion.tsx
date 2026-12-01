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
import styles from "./StarterPromptsField.module.css";

/** What the creation assistant reads to write the starter prompts. */
export type StarterPromptsSource = {
  spaceId: string;
  templateId: string;
  systemPrompt: string;
  agentName: string;
  agentDescription: string;
  /** The template's capabilities; only the selected ones are described. */
  capabilities: AgentTemplateSummary["available_capabilities"];
  selectedCapabilityIds: string[];
};

export function buildStarterPromptsRequest(
  source: StarterPromptsSource,
  language: string,
  translate: (key: string) => string,
): StarterPromptsRequest {
  const selected = new Set(source.selectedCapabilityIds);
  return {
    system_prompt: source.systemPrompt.trim(),
    language: language.split("-")[0] || "en",
    agent_name: source.agentName.trim() || null,
    agent_description: source.agentDescription.trim() || null,
    capabilities: source.capabilities
      .filter((capability) => selected.has(capability.id))
      .map((capability) => ({
        id: capability.id,
        name: translate(capability.name),
        description: capability.description ? translate(capability.description) : "",
      })),
  };
}

const sameIds = (a: string[], b: string[]) => a.length === b.length && a.every((id) => b.includes(id));

/**
 * In automatic mode, a save writes the prompts again when there are none yet or
 * when what they are drawn from changed: the system prompt or the capabilities.
 */
export function starterPromptsOutdated(
  next: { auto: boolean; systemPrompt: string; selectedCapabilityIds: string[] },
  saved: ManagedAgentInstanceSummary | undefined,
  promptKey: string | null | undefined,
): boolean {
  if (!next.auto || !next.systemPrompt.trim()) return false;
  if (!saved || !saved.starter_prompts_auto || saved.starter_prompts.length === 0) return true;
  const savedPrompt = promptKey ? saved.tuning_field_values?.[promptKey] : undefined;
  return (
    (typeof savedPrompt === "string" ? savedPrompt : "").trim() !== next.systemPrompt.trim() ||
    !sameIds(next.selectedCapabilityIds, saved.selected_capability_ids ?? [])
  );
}

/** Asks the creation assistant; null when it fails, which is never retried. */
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
        <Spinner size={20} />
        <span>{t("rework.teams.formAgent.starterPrompts.progress.body")}</span>
      </span>
    </Dialog>
  );
}
