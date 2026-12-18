// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useState } from "react";
import { useTranslation } from "react-i18next";
import Icon from "@shared/atoms/Icon/Icon";
import { PatchNoteDialog } from "@shared/molecules/PatchNoteDialog/PatchNoteDialog";
import { usePatchNoteHistory } from "@rework/features/announcements/usePatchNoteHistory";
import styles from "./WhatsNewTile.module.scss";

/** The latest patch note's title; the tile opens the same history as the profile menu's "What's new". */
export default function WhatsNewTile() {
  const { t } = useTranslation();
  const { notes } = usePatchNoteHistory();
  const [open, setOpen] = useState(false);
  if (!notes.length) return null;
  return (
    <>
      <button type="button" className={styles.tile} aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <span className={styles.icon} aria-hidden="true">
          <Icon category="outlined" type="new_releases" />
        </span>
        <span className={styles.text}>
          <span className={styles.label}>{t("rework.home.whatsNew")}</span>
          <span className={styles.title}>{notes[0].title}</span>
        </span>
        <span className={styles.chevron} aria-hidden="true">
          <Icon category="outlined" type="chevron_right" />
        </span>
      </button>
      <PatchNoteDialog open={open} notes={notes} onClose={() => setOpen(false)} />
    </>
  );
}
