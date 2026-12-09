// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { writeRichClipboard } from "@rework/utils/clipboardUtils";
import Button from "@shared/atoms/Button/Button";
import IconButton from "@shared/atoms/IconButton/IconButton";
import { TRACE_TRANSLATION_PREFIX } from "./traceControls";
import styles from "./ConversationTraces.module.css";

const fullscreenKey = `${TRACE_TRANSLATION_PREFIX}.fullscreen`;

export function TraceCodeViewer({
  label,
  language,
  copyText,
  toolbarLeading,
  toolbarActions,
  children,
}: {
  label: string;
  language: "json" | "text";
  copyText?: string;
  toolbarLeading?: ReactNode;
  toolbarActions?: ReactNode;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const inline = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [content] = useState(() => document.createElement("div"));
  const [inlineHeight, setInlineHeight] = useState<number>();
  const [fullscreenError, setFullscreenError] = useState(false);
  const [copiedText, setCopiedText] = useState<string>();
  const fullscreen = inlineHeight !== undefined;
  const toggleLabel = t(`${fullscreenKey}.${fullscreen ? "exit" : "enter"}`, { label });

  useLayoutEffect(() => {
    inline.current?.append(content);
    return () => content.remove();
  }, [content]);

  function restoreInline() {
    inline.current?.append(content);
    setInlineHeight(undefined);
    trigger.current?.focus({ preventScroll: true });
  }

  function toggleFullscreen(button: HTMLButtonElement) {
    const modal = dialog.current;
    if (!modal || !inline.current) return;
    if (modal.open) {
      modal.close();
      return;
    }
    setFullscreenError(false);
    trigger.current = button;
    const height = inline.current.getBoundingClientRect().height;
    // Move the portal target so the editor stays mounted when the dialog opens.
    modal.append(content);
    try {
      modal.showModal();
      setInlineHeight(height);
      button.focus({ preventScroll: true });
    } catch {
      restoreInline();
      setFullscreenError(true);
    }
  }

  return (
    <>
      <div ref={inline} style={{ minHeight: inlineHeight }} />
      <dialog ref={dialog} className={styles.traceFullscreen} aria-label={label} onClose={restoreInline} />
      {createPortal(
        <div className={styles.traceViewer}>
          <div className={styles.traceViewerToolbar}>
            {toolbarLeading ?? <span>{language === "json" ? "JSON" : t(`${fullscreenKey}.text`)}</span>}
            <div className={styles.traceViewerActions}>
              {toolbarActions}
              <Button
                type="button"
                size="2xs"
                variant="text"
                color="on-surface"
                aria-label={t("common.copyCode")}
                disabled={copyText === undefined}
                onClick={async () => {
                  if (copyText !== undefined && (await writeRichClipboard("", copyText))) setCopiedText(copyText);
                }}
              >
                {copyText !== undefined && copiedText === copyText ? t("common.copied") : t("common.copy")}
              </Button>
              <IconButton
                variant="icon"
                size="2xs"
                color="on-surface"
                icon={{ type: fullscreen ? "fullscreen_exit" : "fullscreen" }}
                aria-label={toggleLabel}
                title={toggleLabel}
                aria-haspopup={fullscreen ? undefined : "dialog"}
                onClick={(event) => toggleFullscreen(event.currentTarget)}
              />
            </div>
          </div>
          {fullscreenError && (
            <p role="alert" className={styles.error}>
              {t(`${fullscreenKey}.error`)}
            </p>
          )}
          <div className={styles.traceViewerBody}>{children}</div>
        </div>,
        content,
      )}
    </>
  );
}

export function TraceTextContent({ code, label }: { code: string; label: string }) {
  return (
    <pre tabIndex={0} role="region" aria-label={label} data-trace-navigation="code" className={styles.traceText}>
      <code>{code}</code>
    </pre>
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
