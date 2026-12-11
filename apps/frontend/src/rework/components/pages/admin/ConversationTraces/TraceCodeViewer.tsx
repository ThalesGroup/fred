// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import Button from "@shared/atoms/Button/Button";
import { CodeBlock } from "@shared/molecules/CodeBlock/CodeBlock";
import { Dialog } from "@shared/molecules/Dialog/Dialog";
import { TRACE_TRANSLATION_PREFIX, useTraceCopy } from "./traceControls";
import styles from "./ConversationTraces.module.css";

export function TraceCodeViewer({
  label,
  language,
  copyText,
  toolbarActions,
  children,
}: {
  label: string;
  language: "json" | "text";
  copyText?: string;
  toolbarActions?: ReactNode;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const { copied, copy } = useTraceCopy();
  const contents = (
    <div className={styles.traceViewer}>
      <div className={styles.traceViewerToolbar}>
        <span>{language === "json" ? "JSON" : t(`${TRACE_TRANSLATION_PREFIX}.fullscreen.text`)}</span>
        <div className={styles.traceViewerActions}>
          {toolbarActions}
          <Button
            size="2xs"
            variant="text"
            color="on-surface"
            aria-label={t("common.copyCode")}
            disabled={copyText === undefined}
            onClick={() => copyText !== undefined && void copy(copyText)}
          >
            {t(copied ? "common.copied" : "common.copy")}
          </Button>
          <Button
            size="2xs"
            variant="text"
            color="on-surface"
            icon={{ category: "outlined", type: expanded ? "fullscreen_exit" : "fullscreen" }}
            aria-label={t(`${TRACE_TRANSLATION_PREFIX}.fullscreen.${expanded ? "exit" : "enter"}`, { label })}
            aria-haspopup="dialog"
            onClick={() => setExpanded(!expanded)}
          >
            {t(`${TRACE_TRANSLATION_PREFIX}.fullscreen.${expanded ? "exit" : "enter"}`, { label })}
          </Button>
        </div>
      </div>
      <div className={styles.traceViewerBody}>{children}</div>
    </div>
  );
  return (
    <>
      {!expanded && contents}
      <Dialog
        open={expanded}
        title={label}
        maxWidth={1400}
        hideConfirm
        confirmLabel=""
        onConfirm={() => {}}
        onCancel={() => setExpanded(false)}
        cancelLabel={t(`${TRACE_TRANSLATION_PREFIX}.cancel`)}
      >
        {expanded && contents}
      </Dialog>
    </>
  );
}

export function TraceTextContent({ code, label }: { code: string; label: string }) {
  return (
    <div role="region" aria-label={label} data-trace-navigation="code">
      <CodeBlock code={code} hideCopy />
    </div>
  );
}

export function TraceText({
  code,
  label,
  language = "text",
  toolbarActions,
}: {
  code: string;
  label: string;
  language?: "json" | "text";
  toolbarActions?: ReactNode;
}) {
  return (
    <TraceCodeViewer label={label} language={language} copyText={code} toolbarActions={toolbarActions}>
      <TraceTextContent code={code} label={label} />
    </TraceCodeViewer>
  );
}
