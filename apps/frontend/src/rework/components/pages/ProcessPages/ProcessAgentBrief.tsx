// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import IconButton from "@shared/atoms/IconButton/IconButton";
import { Dialog } from "@shared/molecules/Dialog/Dialog";
import styles from "./ProcessAgentBrief.module.css";

/**
 * The brief of an agent to create, read-only: its first two lines, and a button
 * opening the whole text in a dialog when those lines cut it.
 */
export function ProcessAgentBrief({ name, brief }: { name: string; brief: string }) {
  const { t } = useTranslation();
  const textRef = useRef<HTMLSpanElement | null>(null);
  const [clamped, setClamped] = useState(false);
  const [open, setOpen] = useState(false);

  useLayoutEffect(() => {
    const node = textRef.current;
    if (!node) return;
    const measure = () => setClamped(node.scrollHeight > node.clientHeight);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [brief]);

  const close = () => setOpen(false);
  return (
    <span className={styles.brief}>
      <span ref={textRef} className={styles.text}>
        {brief}
      </span>
      {clamped && (
        <IconButton
          variant="icon"
          size="medium"
          color="on-surface-retreat"
          icon={{ category: "outlined", type: "article" }}
          title={t("rework.processes.editor.readBrief")}
          onClick={() => setOpen(true)}
        />
      )}
      <Dialog
        open={open}
        title={name}
        confirmLabel={t("common.close")}
        cancelLabel={t("common.close")}
        hideConfirm
        initialFocus="dialog"
        maxWidth={640}
        onConfirm={close}
        onCancel={close}
      >
        <span className={styles.full}>{brief}</span>
      </Dialog>
    </span>
  );
}
