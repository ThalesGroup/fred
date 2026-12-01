// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useId } from "react";
import { useTranslation } from "react-i18next";
import Icon from "@shared/atoms/Icon/Icon";
import { Dialog } from "@shared/molecules/Dialog/Dialog";
import styles from "./ConversationTraces.module.css";
import { TRACE_TRANSLATION_PREFIX } from "./traceControls";
import { traceContentExportModes, type TraceContentExportMode } from "./traceExport";

/** Present the same evidence choices for individual, selected, and filtered trace exports. */
export function TraceExportDialog({
  open,
  title,
  help,
  canExportFull = true,
  status,
  error,
  cancelWhilePreparing = false,
  onChoose,
  onClose,
}: {
  open: boolean;
  title: string;
  help: string;
  canExportFull?: boolean;
  status?: string;
  error?: string;
  cancelWhilePreparing?: boolean;
  onChoose: (mode: TraceContentExportMode) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation(undefined, { keyPrefix: TRACE_TRANSLATION_PREFIX });
  const optionId = useId();
  const busy = Boolean(status);

  return (
    <Dialog
      open={open}
      title={title}
      maxWidth={560}
      initialFocus="dialog"
      hideConfirm
      hideCancel={busy && !cancelWhilePreparing}
      confirmLabel=""
      onConfirm={() => {}}
      cancelLabel={t("cancel")}
      dismissible={!busy}
      onCancel={onClose}
    >
      <p>{help}</p>
      <div className={styles.exportOptions}>
        {traceContentExportModes.map((mode) => {
          const blocked = mode === "shared_content" && !canExportFull;
          const id = optionId + "-" + mode;
          return (
            <button
              key={mode}
              className={styles.exportOption}
              type="button"
              disabled={busy || blocked}
              aria-labelledby={id + "-label"}
              aria-describedby={id + "-help"}
              onClick={() => onChoose(mode)}
            >
              <span className={styles.exportOptionIcon}>
                <Icon type={mode === "masked_content" ? "visibility_off" : "download"} />
              </span>
              <span id={id + "-label"} className={styles.exportOptionLabel}>
                {t(`exportMode.${mode}.label`)}
              </span>
              <span id={id + "-help"} className={styles.help}>
                {t(`exportMode.${mode}.help`)}
                {blocked && <span className={styles.exportOptionReason}>{t("exportFullUnavailable")}</span>}
              </span>
            </button>
          );
        })}
      </div>
      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
      {status && <p role="status">{status}</p>}
    </Dialog>
  );
}
