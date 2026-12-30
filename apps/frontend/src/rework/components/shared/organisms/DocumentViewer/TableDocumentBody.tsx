// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { SpreadsheetView } from "@rework/features/capabilities/spreadsheet/SpreadsheetPane";
import type { SpreadsheetPreview } from "@rework/features/capabilities/spreadsheet/types";
import { fetchAuthedBlob } from "../../../../../utils/downloadUtils";
import styles from "./DocumentViewer.module.css";

type Result = SpreadsheetPreview | "tooLarge" | "unavailable";

export default function TableDocumentBody({
  fileName,
  sourceUrl,
  onError,
  onLoaded,
}: {
  fileName: string;
  sourceUrl: string;
  onError?: (error: unknown) => void;
  onLoaded?: () => void;
}) {
  const { t, i18n } = useTranslation();
  const [result, setResult] = useState<Result>();
  const callbacks = useRef({ onError, onLoaded });
  callbacks.current = { onError, onLoaded };
  useEffect(() => {
    const abort = new AbortController();
    let worker: Worker | undefined;
    let timeout: number | undefined;
    function stop() {
      abort.abort();
      worker?.terminate();
      window.clearTimeout(timeout);
    }
    function finish(value: Result) {
      if (abort.signal.aborted) return;
      stop();
      setResult(value);
      if (value === "unavailable") callbacks.current.onError?.(new Error("table_preview_unavailable"));
      else callbacks.current.onLoaded?.();
    }
    async function load() {
      const blob = await fetchAuthedBlob(sourceUrl, { signal: abort.signal, maxBytes: 8 * 1024 * 1024 });
      if (abort.signal.aborted) return;
      worker = new Worker(new URL("./tablePreview.worker.ts", import.meta.url), { type: "module" });
      worker.onmessage = (event: MessageEvent<Result>) => finish(event.data);
      worker.onerror = () => finish("unavailable");
      timeout = window.setTimeout(() => finish("tooLarge"), 15000);
      worker.postMessage(new File([blob], fileName));
    }
    void load().catch((error) => finish(error instanceof RangeError ? "tooLarge" : "unavailable"));
    return stop;
  }, [sourceUrl, fileName]);

  if (!result)
    return (
      <p role="status" className={styles.loading}>
        {t("rework.resources.preview.loading")}
      </p>
    );
  if (result === "tooLarge")
    return (
      <p role="status" className={styles.unavailable}>
        {t("rework.resources.preview.tableLimit")}
      </p>
    );
  if (result === "unavailable")
    return onError ? null : <p role="alert">{t("chatbot.sessionAttachments.previewError")}</p>;
  return (
    <div className={styles.tableBody}>
      <SpreadsheetView preview={result} locale={i18n.language} />
    </div>
  );
}
