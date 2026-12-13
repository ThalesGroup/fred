// Copyright Thales 2026
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import { type KeyboardEvent, useCallback, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { TOUR_ANCHORS } from "@rework/features/onboarding/tourAnchors";
import styles from "./SessionTitleEditor.module.css";

interface SessionTitleEditorProps {
  disabled?: boolean;
  title: string;
  onCommit: (title: string) => void;
  maxLength?: number;
}

type TitleFocusReturn = "save" | "cancel" | null;

export function SessionTitleEditor({ title, onCommit, disabled, maxLength = 120 }: SessionTitleEditorProps) {
  const { t } = useTranslation();
  const untitled = t("chatbot.sessionTitleEditor.untitled");
  const singleLineTitle = title.replace(/[\r\n]+/g, " ").trim();
  const displayTitle = singleLineTitle || untitled;
  const [edit, setEdit] = useState<{ draft?: string } | null>(null);
  const draft = edit?.draft ?? singleLineTitle;
  const returnFocus = useRef<TitleFocusReturn>(null);

  const focusTitle = useCallback((button: HTMLButtonElement | null) => {
    if (!button || !returnFocus.current) return;
    if (returnFocus.current === "save") button.dataset.titleSaved = "";
    returnFocus.current = null;
    button.focus({ preventScroll: true });
  }, []);

  const focusEditor = useCallback((input: HTMLInputElement | null) => {
    if (!input) return;
    input.focus({ preventScroll: true });
    input.setSelectionRange(0, 0);
    input.scrollLeft = 0;
  }, []);

  const finishEdit = (restoreFocus: TitleFocusReturn = null) => {
    returnFocus.current = restoreFocus;
    setEdit(null);
    const trimmed = edit?.draft?.trim();
    if (restoreFocus !== "cancel" && trimmed && trimmed !== singleLineTitle) onCommit(trimmed);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || (event.key !== "Enter" && event.key !== "Escape")) return;
    event.preventDefault();
    finishEdit(event.key === "Enter" ? "save" : "cancel");
  };

  return edit !== null ? (
    <span className={styles.editor}>
      <span className={`${styles.control} ${styles.measure}`} aria-hidden="true">
        {draft || untitled}
      </span>
      <input
        ref={focusEditor}
        disabled={disabled}
        type="text"
        className={`${styles.control} ${styles.field}`}
        data-tour={TOUR_ANCHORS.chatTitleEditor}
        aria-label={t("chatbot.sessionTitleEditor.inputAria")}
        value={draft}
        placeholder={untitled}
        maxLength={maxLength}
        size={1}
        enterKeyHint="done"
        onChange={(event) => setEdit({ draft: event.currentTarget.value })}
        onKeyDown={handleKeyDown}
        onBlur={() => {
          if (!returnFocus.current) finishEdit();
        }}
      />
    </span>
  ) : (
    <button
      ref={focusTitle}
      disabled={disabled}
      type="button"
      className={`${styles.control} ${styles.trigger}`}
      data-tour={TOUR_ANCHORS.chatTitle}
      aria-label={t("chatbot.sessionTitleEditor.editAria", { title: displayTitle })}
      onClick={() => setEdit({})}
      onBlur={(event) => {
        delete event.currentTarget.dataset.titleSaved;
      }}
    >
      {displayTitle}
    </button>
  );
}
