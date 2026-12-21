// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

// The head of both process editors (team process, project draft): the
// navigation panel toggle, the process name as the page title, and on the right
// a discreet status before the page's actions.

import type { ReactNode } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import Button from "@shared/atoms/Button/Button";
import { BetaBadge } from "@shared/atoms/BetaBadge/BetaBadge";
import { PageNavPanelToggle } from "../ManagedChatPage/ChatNavPanelToggle";
import type { useProcessAssistant } from "./useProcessAssistant";
import { SAVE_STATUS_KEYS, type DraftSaveStatus } from "./useDraftAutosave";
import styles from "./ProcessPages.module.css";

export interface ProcessEditorHeadProps {
  title: string;
  /** Validity and save state, joined; omitted when there is nothing to say. */
  status?: string;
  /** Rendered between the toggle and the title (the team editor's way back). */
  leading?: ReactNode;
  actions: ReactNode;
}

export function ProcessEditorHead({ title, status, leading, actions }: ProcessEditorHeadProps) {
  return (
    <header className={styles.editorHead}>
      <PageNavPanelToggle />
      {leading}
      <h1 className={styles.editorTitle}>{title}</h1>
      <BetaBadge />
      <div className={styles.editorActions}>
        {status && <span className={styles.editorStatus}>{status}</span>}
        {actions}
      </div>
    </header>
  );
}

/** "YAML invalide · Enregistré": validity only when it blocks, then the save state. */
export function processEditorStatus(
  t: TFunction,
  { invalid, saveStatus, assistantBusy }: { invalid: boolean; saveStatus?: DraftSaveStatus; assistantBusy: boolean },
) {
  const save = saveStatus
    ? assistantBusy
      ? t("rework.processes.assistant.working")
      : t(SAVE_STATUS_KEYS[saveStatus])
    : undefined;
  return [invalid && t("rework.processes.editor.invalid"), save].filter(Boolean).join(" · ") || undefined;
}

/** Opens the assistant panel, or closes it like the panel's own cross; closing gives the focus back here. */
export function AssistantToggle({ assistant }: { assistant: ReturnType<typeof useProcessAssistant> }) {
  const { t } = useTranslation();
  return assistant.open ? (
    <Button
      color="primary"
      variant="outlined"
      size="small"
      icon={{ category: "outlined", type: "auto_awesome", filled: false }}
      onClick={assistant.close}
    >
      {t("rework.processes.assistant.close")}
    </Button>
  ) : (
    <Button
      ref={assistant.triggerRef}
      color="primary"
      variant="outlined"
      size="small"
      icon={{ category: "outlined", type: "auto_awesome", filled: false }}
      onClick={assistant.show}
    >
      {t("rework.processes.assistant.open")}
    </Button>
  );
}
