// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useDispatch } from "react-redux";
import Button from "@shared/atoms/Button/Button";
import { Dialog } from "@shared/molecules/Dialog/Dialog";
import type { store } from "../../../../../common/store";
import { enhancedControlPlaneApi } from "../../../../../slices/controlPlane/controlPlaneApiEnhancements";
import type { ListConversationTracesApiArg } from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import { readOnce } from "../../../../core/utils/readOnce";
import styles from "./ConversationTraces.module.css";
import { TRACE_TRANSLATION_PREFIX } from "./traceControls";
import {
  downloadFilteredTraceArchive,
  exportErrorKey,
  TraceExportError,
  traceExportBundleLimitMiB,
} from "./traceExport";

type ExportFilters = Omit<ListConversationTracesApiArg, "cursor" | "limit">;

export function FilteredTraceExportButton({ filters, disabled }: { filters: ExportFilters; disabled: boolean }) {
  const { t } = useTranslation(undefined, { keyPrefix: TRACE_TRANSLATION_PREFIX });
  const dispatch = useDispatch<typeof store.dispatch>();
  const exportRequest = useRef<AbortController | null>(null);
  const [scope, setScope] = useState<ExportFilters | null>(null);
  const [phase, setPhase] = useState<"catalog" | { done: number; total: number }>();
  const [error, setError] = useState<{ key: ReturnType<typeof exportErrorKey>; sessionId?: string }>();
  useEffect(() => () => exportRequest.current?.abort(), []);

  function close() {
    exportRequest.current?.abort();
    exportRequest.current = null;
    setScope(null);
    setPhase(undefined);
  }

  async function startExport() {
    if (!scope || exportRequest.current) return;
    const request = new AbortController();
    exportRequest.current = request;
    setError(undefined);
    setPhase("catalog");
    const { listConversationTraces } = enhancedControlPlaneApi.endpoints;
    try {
      await downloadFilteredTraceArchive(
        (cursor, limit) =>
          readOnce((options) => dispatch(listConversationTraces.initiate({ ...scope, cursor, limit }, options))),
        (done, total) => {
          if (!request.signal.aborted) setPhase({ done, total });
        },
        request.signal,
      );
      if (!request.signal.aborted) setScope(null);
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
        setPhase(undefined);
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
        icon={{ category: "outlined", type: "download" }}
        disabled={disabled}
        onClick={() => {
          setError(undefined);
          setScope({ ...filters, until: filters.until ?? new Date().toISOString() });
        }}
      >
        {t("exportAll")}
      </Button>
      <Dialog
        open={scope !== null}
        title={t("exportAllTitle")}
        maxWidth={520}
        initialFocus="dialog"
        confirmLabel={t("exportMode.masked_content.label")}
        confirmIcon={{ category: "outlined", type: "download" }}
        confirmDisabled={Boolean(phase)}
        onConfirm={() => void startExport()}
        cancelLabel={t("cancel")}
        dismissible={!phase}
        onCancel={close}
      >
        <p>{t("exportAllHelp")}</p>
        {phase && (
          <p role="status">
            {phase === "catalog"
              ? t("exportAllFinding")
              : phase.done === phase.total
                ? t("exportPreparing")
                : t("exportAllProgress", phase)}
          </p>
        )}
        {error && (
          <p className={styles.error} role="alert">
            {t(error.key, { limit: traceExportBundleLimitMiB, sessionId: error.sessionId })}
          </p>
        )}
      </Dialog>
    </>
  );
}
