// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import Button from "@shared/atoms/Button/Button";
import Icon from "@shared/atoms/Icon/Icon";
import { Dialog } from "@shared/molecules/Dialog/Dialog";
import type { TraceExportMode } from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import { downloadFile } from "../../../../../utils/downloadUtils";
import styles from "./ConversationTraces.module.css";
import { TRACE_TRANSLATION_PREFIX } from "./traceControls";
import { exportErrorKey, requestTraceArchive } from "./traceExport";

const modes = ["masked_content", "shared_content"] as const satisfies readonly TraceExportMode[];
type ExportMode = (typeof modes)[number];

export function TraceExportButton({
  sessionIds,
  hasSharedContent,
  single,
  disabled,
}: {
  sessionIds: string[];
  hasSharedContent: boolean;
  single?: boolean;
  disabled?: boolean;
}) {
  const { t } = useTranslation(undefined, { keyPrefix: TRACE_TRANSLATION_PREFIX });
  const optionId = useId();
  const [targets, setTargets] = useState<{ sessionIds: string[]; canExportFull: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ReturnType<typeof exportErrorKey>>();

  async function startExport(mode: ExportMode) {
    if (busy || !targets || (mode === "shared_content" && !targets.canExportFull)) return;
    setBusy(true);
    setError(undefined);
    try {
      const { blob, filename } = await requestTraceArchive({ session_ids: targets.sessionIds, mode });
      downloadFile(blob, filename);
      setTargets(null);
    } catch (error) {
      setError(exportErrorKey(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Button
        type="button"
        aria-haspopup="dialog"
        color="on-surface"
        size="small"
        variant="outlined"
        icon={single ? undefined : { category: "outlined", type: "download" }}
        disabled={disabled || !sessionIds.length}
        onClick={() => {
          setError(undefined);
          setTargets({ sessionIds, canExportFull: sessionIds.length > 1 || hasSharedContent });
        }}
      >
        {t(single ? "exportShort" : "exportSelected")}
      </Button>
      <Dialog
        open={targets !== null}
        title={t("exportTitle")}
        maxWidth={560}
        initialFocus="dialog"
        hideConfirm
        hideCancel={busy}
        confirmLabel=""
        onConfirm={() => {}}
        cancelLabel={t("cancel")}
        dismissible={!busy}
        onCancel={() => {
          if (!busy) setTargets(null);
        }}
      >
        <p>{t("exportHelp", { count: targets?.sessionIds.length ?? 0 })}</p>
        <div className={styles.exportOptions}>
          {modes.map((mode) => {
            const blocked = mode === "shared_content" && !targets?.canExportFull;
            const id = optionId + "-" + mode;
            return (
              <button
                key={mode}
                className={styles.exportOption}
                type="button"
                disabled={busy || blocked}
                aria-labelledby={id + "-label"}
                aria-describedby={id + "-help"}
                onClick={() => void startExport(mode)}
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
            {t(error)}
          </p>
        )}
        {busy && <p role="status">{t("exportPreparing")}</p>}
      </Dialog>
    </>
  );
}
