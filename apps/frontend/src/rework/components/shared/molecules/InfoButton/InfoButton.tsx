// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import IconButton from "@shared/atoms/IconButton/IconButton";
import { Dialog } from "@shared/molecules/Dialog/Dialog";
import styles from "./InfoButton.module.css";

/** Contextual help using the same dialog as the home page's impact explanation. */
export default function InfoButton({ title, children }: { title: string; children: ReactNode }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <>
      <IconButton
        size="small"
        variant="icon"
        color="on-surface-retreat"
        icon={{ category: "outlined", type: "info" }}
        aria-label={t("common.about", { subject: title })}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      />
      <Dialog
        open={open}
        title={title}
        maxWidth={560}
        hideCancel
        confirmLabel={t("common.gotIt")}
        onConfirm={() => setOpen(false)}
        onCancel={() => setOpen(false)}
      >
        <div className={styles.content}>{children}</div>
      </Dialog>
    </>
  );
}
