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
  title: string;
  onCommit: (title: string) => void;
  maxLength?: number;
}

export function SessionTitleEditor({ title, onCommit, maxLength = 120 }: SessionTitleEditorProps) {
  const { t } = useTranslation();
  const untitled = t("chatbot.sessionTitleEditor.untitled");
  const displayTitle = title || untitled;
  const [editing, setEditing] = useState(false);
  const returnFocus = useRef(false);

  const focusTitle = useCallback((button: HTMLButtonElement | null) => {
    if (!button || !returnFocus.current) return;
    returnFocus.current = false;
    button.focus({ preventScroll: true });
  }, []);

  const finishEdit = (value?: string, restoreFocus = false) => {
    returnFocus.current = restoreFocus;
    setEditing(false);
    const trimmed = value?.trim();
    if (trimmed && trimmed !== title) onCommit(trimmed);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || (event.key !== "Enter" && event.key !== "Escape")) return;
    event.preventDefault();
    finishEdit(event.key === "Enter" ? event.currentTarget.value : undefined, true);
  };

  return editing ? (
    <input
      type="text"
      className={`${styles.control} ${styles.input}`}
      data-tour={TOUR_ANCHORS.chatTitleEditor}
      aria-label={t("chatbot.sessionTitleEditor.inputAria")}
      defaultValue={title}
      placeholder={untitled}
      size={Math.min(28, Math.max(12, title.length + 1))}
      maxLength={maxLength}
      autoFocus
      onKeyDown={handleKeyDown}
      onBlur={(event) => {
        if (!returnFocus.current) finishEdit(event.currentTarget.value);
      }}
    />
  ) : (
    <button
      ref={focusTitle}
      type="button"
      className={`${styles.control} ${styles.trigger}`}
      data-tour={TOUR_ANCHORS.chatTitle}
      aria-label={t("chatbot.sessionTitleEditor.editAria", { title: displayTitle })}
      onClick={() => setEditing(true)}
    >
      {displayTitle}
    </button>
  );
}
