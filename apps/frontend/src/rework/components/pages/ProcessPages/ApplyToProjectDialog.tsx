// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Dialog } from "@shared/molecules/Dialog/Dialog";
import { ProcessItem } from "./ProcessItem";
import { ProcessChangeList } from "./ProcessChangeList";
import type { ProcessCorpusPlan } from "../../../../slices/controlPlane/controlPlaneOpenApi";
import type { ProcessApplyPlan } from "./processTypes";
import styles from "./ProcessDialogs.module.css";

export interface ApplyToProjectDialogProps {
  open: boolean;
  projectName: string;
  /** Source team process, to say it stays unchanged. */
  sourceName?: string;
  plan: ProcessApplyPlan;
  busy?: boolean;
  error?: string;
  onCancel: () => void;
  /** Keys of the `process/` agents still listed: the server creates them in the project. */
  onApply: (createAgents: string[]) => void;
}

/** "Crée 3 dossiers … et 1 page …" then "Renomme …", leaving out what is zero. */
function corpusLine(corpus: ProcessCorpusPlan, t: (key: string, options?: Record<string, unknown>) => string) {
  const sentence = (verb: string, folders: number, pages: number) => {
    const parts = [
      folders > 0 && t(`rework.processes.apply.${verb}Folders`, { count: folders }),
      pages > 0 && t(`rework.processes.apply.${verb}Pages`, { count: pages }),
    ].filter(Boolean);
    return parts.length > 0
      ? t(`rework.processes.apply.${verb}`, { items: parts.join(t("rework.processes.apply.and")) })
      : null;
  };
  return [
    sentence("create", corpus.folders_created, corpus.pages_created),
    sentence("rename", corpus.folders_renamed, corpus.pages_renamed),
  ]
    .filter(Boolean)
    .join(" ");
}

/** F4: the draft's changes for a running project, and the project agents to create. */
export function ApplyToProjectDialog({
  open,
  projectName,
  sourceName,
  plan,
  busy = false,
  error,
  onCancel,
  onApply,
}: ApplyToProjectDialogProps) {
  const { t } = useTranslation();
  const [removed, setRemoved] = useState<Set<string>>(new Set());
  const agents = plan.agents_to_create.filter((agent) => !removed.has(agent.key));
  const count = plan.direct.length + plan.to_confirm.length;
  const blocked = plan.refused.length > 0;
  const corpus = corpusLine(plan.corpus, t);
  return (
    <Dialog
      open={open}
      title={t("rework.processes.apply.title")}
      confirmLabel={t("rework.processes.apply.confirm")}
      cancelLabel={t("rework.processes.backToEditor")}
      confirmDisabled={blocked}
      onConfirm={() => onApply(agents.map((agent) => agent.key))}
      onCancel={onCancel}
      busy={busy}
      maxWidth={640}
      dividers
    >
      <div className={styles.body}>
        <span className={styles.muted}>
          {[
            projectName,
            // Only the project's folders and pages to lay out: no "0 changes".
            (count > 0 || !corpus) && t("rework.processes.apply.changes", { count }),
            plan.to_confirm.length > 0 && t("rework.processes.apply.toConfirmCount", { count: plan.to_confirm.length }),
            plan.agents_to_create.length > 0 &&
              t("rework.processes.apply.agentsCount", { count: plan.agents_to_create.length }),
          ]
            .filter(Boolean)
            .join(" · ")}
        </span>
        {corpus && <span className={styles.muted}>{corpus}</span>}
        <ProcessChangeList title={t("rework.processes.apply.refused")} changes={plan.refused} />
        <ProcessChangeList title={t("rework.processes.apply.toConfirm")} changes={plan.to_confirm} />
        {plan.agents_to_create.length > 0 && (
          <section className={styles.section} aria-label={t("rework.processes.apply.agentsTitle")}>
            <span className={styles.kicker}>{t("rework.processes.apply.agentsTitle")}</span>
            {agents.length === 0 ? (
              <span className={styles.muted}>{t("rework.processes.apply.noAgent")}</span>
            ) : (
              agents.map((agent) => (
                <ProcessItem
                  key={agent.key}
                  icon="smart_toy"
                  name={agent.name}
                  secondary={agent.mission}
                  removeLabel={t("rework.processes.editor.remove", { name: agent.name })}
                  onRemove={() => setRemoved((current) => new Set(current).add(agent.key))}
                />
              ))
            )}
            <span className={styles.muted}>{t("rework.processes.apply.agentsHelp")}</span>
          </section>
        )}
        <ProcessChangeList title={t("rework.processes.apply.direct")} changes={plan.direct} />
        <span className={styles.muted}>
          {sourceName
            ? t("rework.processes.apply.onlyProjectFrom", { source: sourceName })
            : t("rework.processes.apply.onlyProject")}
        </span>
        {error && (
          <span role="alert" className={styles.error}>
            {error}
          </span>
        )}
      </div>
    </Dialog>
  );
}
