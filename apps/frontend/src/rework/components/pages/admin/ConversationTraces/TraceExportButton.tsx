// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useState } from "react";
import { useTranslation } from "react-i18next";
import Button from "@shared/atoms/Button/Button";
import { downloadFile } from "../../../../../utils/downloadUtils";
import { TRACE_TRANSLATION_PREFIX } from "./traceControls";
import { exportErrorKey, requestTraceArchive, type TraceContentExportMode } from "./traceExport";
import { TraceExportDialog } from "./TraceExportDialog";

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
  const [targets, setTargets] = useState<{ sessionIds: string[]; canExportFull: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ReturnType<typeof exportErrorKey>>();

  async function startExport(mode: TraceContentExportMode) {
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
      <TraceExportDialog
        open={targets !== null}
        title={t("exportTitle")}
        help={t("exportHelp", { count: targets?.sessionIds.length ?? 0 })}
        canExportFull={targets?.canExportFull}
        status={busy ? t("exportPreparing") : undefined}
        error={error ? t(error) : undefined}
        onChoose={(mode) => void startExport(mode)}
        onClose={() => {
          if (!busy) setTargets(null);
        }}
      />
    </>
  );
}
