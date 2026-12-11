// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useConversationTraceAccess } from "@core/hooks/useConversationTraceAccess";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import Button from "@shared/atoms/Button/Button";
import { downloadFile } from "../../../../../utils/downloadUtils";
import { TRACE_TRANSLATION_PREFIX } from "./traceControls";
import {
  downloadTraceArchives,
  exportErrorKey,
  requestTraceArchive,
  TraceExportError,
  traceExportBundleLimitMiB,
  type TraceContentExportMode,
} from "./traceExport";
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
  const { organizationId } = useConversationTraceAccess();
  const [targets, setTargets] = useState<{ sessionIds: string[]; canExportFull: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number }>();
  const [error, setError] = useState<{ key: ReturnType<typeof exportErrorKey>; sessionId?: string }>();
  const exportRequest = useRef<AbortController | null>(null);
  useEffect(() => () => exportRequest.current?.abort(), []);

  function close() {
    exportRequest.current?.abort();
    exportRequest.current = null;
    setTargets(null);
    setBusy(false);
    setProgress(undefined);
  }

  async function startExport(mode: TraceContentExportMode) {
    if (exportRequest.current || !targets || (mode === "shared_content" && !targets.canExportFull)) return;
    const request = new AbortController();
    exportRequest.current = request;
    setBusy(true);
    setError(undefined);
    try {
      if (targets.sessionIds.length > 100) {
        await downloadTraceArchives(
          organizationId,
          targets.sessionIds,
          mode,
          (done, total) => {
            if (!request.signal.aborted) setProgress({ done, total });
          },
          request.signal,
        );
      } else {
        const { blob, filename } = await requestTraceArchive(
          organizationId,
          { session_ids: targets.sessionIds, mode },
          request.signal,
        );
        request.signal.throwIfAborted();
        downloadFile(blob, filename);
      }
      if (!request.signal.aborted) setTargets(null);
    } catch (error) {
      if (!request.signal.aborted) {
        setError({
          key: exportErrorKey(error),
          sessionId: error instanceof TraceExportError ? error.sessionId : undefined,
        });
      }
    } finally {
      if (!request.signal.aborted) {
        exportRequest.current = null;
        setBusy(false);
        setProgress(undefined);
      }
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
        status={
          progress && progress.done < progress.total
            ? t("exportAllProgress", progress)
            : busy
              ? t("exportPreparing")
              : undefined
        }
        error={error ? t(error.key, { limit: traceExportBundleLimitMiB, sessionId: error.sessionId }) : undefined}
        cancelWhilePreparing
        onChoose={(mode) => void startExport(mode)}
        onClose={close}
      />
    </>
  );
}
