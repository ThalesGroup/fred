// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useTranslation } from "react-i18next";
import { Dialog } from "@shared/molecules/Dialog/Dialog";
import { ProcessChangeList } from "./ProcessChangeList";
import type { ProcessChange } from "./processTypes";
import styles from "./ProcessDialogs.module.css";

export interface PublishProcessDialogProps {
  open: boolean;
  processName: string;
  /** The version this publication creates. */
  version: number;
  changes: ProcessChange[];
  /** `process/` agents projects will be offered to create; publishing creates none. */
  agentsToProposeCount: number;
  /** Projects associated with the previous version; they stay on it. */
  projectsOnPrevious: number;
  busy?: boolean;
  confirmDisabled?: boolean;
  error?: string;
  onCancel: () => void;
  onPublish: () => void;
}

/** F5: what the new version changes, and that it becomes immutable. */
export function PublishProcessDialog({
  open,
  processName,
  version,
  changes,
  agentsToProposeCount,
  projectsOnPrevious,
  busy = false,
  confirmDisabled = false,
  error,
  onCancel,
  onPublish,
}: PublishProcessDialogProps) {
  const { t } = useTranslation();
  const previous = version - 1;
  return (
    <Dialog
      open={open}
      title={t("rework.processes.publish.title", { version })}
      confirmLabel={t("rework.processes.publish.confirm")}
      cancelLabel={t("rework.processes.backToEditor")}
      onConfirm={onPublish}
      onCancel={onCancel}
      confirmDisabled={confirmDisabled}
      busy={busy}
      maxWidth={560}
    >
      <div className={styles.body}>
        <span className={styles.muted}>{processName}</span>
        {previous > 0 ? (
          <ProcessChangeList
            title={t("rework.processes.publish.changesSince", { version: previous })}
            changes={changes}
          />
        ) : (
          <span className={styles.text}>{t("rework.processes.publish.first")}</span>
        )}
        {agentsToProposeCount > 0 && (
          <span className={styles.text}>
            {t("rework.processes.publish.agentsProposed", { count: agentsToProposeCount })}
          </span>
        )}
        <span className={styles.muted}>
          {[
            projectsOnPrevious > 0 &&
              t("rework.processes.publish.projectsStay", { count: projectsOnPrevious, version: previous }),
            t("rework.processes.publish.immutable"),
          ]
            .filter(Boolean)
            .join(" ")}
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
