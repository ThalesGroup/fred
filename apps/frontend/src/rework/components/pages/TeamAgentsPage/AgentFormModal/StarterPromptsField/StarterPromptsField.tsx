// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import Button from "@shared/atoms/Button/Button.tsx";
import Icon from "@shared/atoms/Icon/Icon.tsx";
import Switch from "@shared/atoms/Switch/Switch.tsx";
import TextArea from "@shared/atoms/TextArea/TextArea.tsx";
import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import styles from "./StarterPromptsField.module.css";

/** Same limits as the Control Plane, which trims and drops blank entries. */
const MAX_STARTER_PROMPTS = 3;
const MAX_STARTER_PROMPT_CHARS = 200;

type StarterPromptsFieldProps = {
  value: string[];
  /** A prompt written, edited or removed by the author, in manual mode. */
  onChange: (value: string[]) => void;
  /** False when the creation assistant cannot write this template's prompts: manual only. */
  assistant: boolean;
  /** The creation assistant writes the prompts when the agent is saved. */
  auto: boolean;
  onAutoChange: (auto: boolean) => void;
  /** Writes the prompts now, in manual mode; false while there is no system prompt to read. */
  canGenerate: boolean;
  onGenerate: () => void;
  disabled?: boolean;
};

/** Index of the open card; `value.length` is a new card not yet in `value`. */
type Editing = { index: number; draft: string } | null;

/**
 * Cards are read-only until opened, one at a time. A card's Save commits it to
 * the form; the agent itself is still saved by the form's own button.
 */
export function StarterPromptsField({
  value,
  onChange,
  assistant,
  auto,
  onAutoChange,
  canGenerate,
  onGenerate,
  disabled,
}: StarterPromptsFieldProps) {
  const { t } = useTranslation();
  const autoId = useId();
  const [editing, setEditing] = useState<Editing>(null);
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  // Where focus lands once a card closes: that card, or the add button when it is gone.
  const focusAfterClose = useRef<number | "add" | null>(null);
  const locked = assistant && auto;
  const isNew = editing?.index === value.length;
  const cardCount = value.length + (isNew ? 1 : 0);

  const openIndex = editing?.index;
  useEffect(() => {
    if (openIndex !== undefined) {
      input.current?.focus();
      return;
    }
    const target = focusAfterClose.current;
    focusAfterClose.current = null;
    if (target === null) return;
    const selector = target === "add" ? "[data-starter-add]" : `[data-starter-card="${target}"]`;
    root.current?.querySelector<HTMLButtonElement>(selector)?.focus();
  }, [openIndex]);

  const close = (focus: number | "add") => {
    focusAfterClose.current = focus;
    setEditing(null);
  };
  const save = () => {
    if (!editing) return;
    const text = editing.draft.trim();
    if (!text) return;
    onChange(isNew ? [...value, text] : value.map((item, i) => (i === editing.index ? text : item)));
    close(editing.index);
  };
  const cancel = () => editing && close(isNew ? "add" : editing.index);
  const remove = () => {
    if (!editing) return;
    if (!isNew) onChange(value.filter((_, i) => i !== editing.index));
    close("add");
  };

  const renderEditor = (index: number) => (
    <li key={index} className={styles.card}>
      <TextArea
        ref={input}
        label={t("rework.teams.formAgent.starterPrompts.itemLabel", { index: index + 1 })}
        hideLabel
        rows={2}
        placeholder={t("rework.teams.formAgent.starterPrompts.itemLabel", { index: index + 1 })}
        value={editing?.draft ?? ""}
        maxLength={MAX_STARTER_PROMPT_CHARS}
        onChange={(event) => setEditing({ index, draft: event.target.value })}
        // Enter adds a line break; only Save commits the card.
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            // The card closes, not the whole form dialog.
            event.stopPropagation();
            cancel();
          }
        }}
        disabled={disabled}
      />
      <div className={styles.actions}>
        {!isNew && (
          <Button color="error" variant="text" size="small" onClick={remove} disabled={disabled}>
            {t("rework.teams.formAgent.starterPrompts.remove")}
          </Button>
        )}
        <span className={styles.spacer} />
        <Button color="primary" variant="outlined" size="small" onClick={cancel} disabled={disabled}>
          {t("rework.teams.formAgent.starterPrompts.cancel")}
        </Button>
        <Button
          color="primary"
          variant="filled"
          size="small"
          onClick={save}
          disabled={disabled || !editing?.draft.trim()}
        >
          {t("rework.teams.formAgent.starterPrompts.save")}
        </Button>
      </div>
    </li>
  );

  return (
    <div className={styles.root} ref={root}>
      <div className={styles.header}>
        <span className={styles.title}>{t("rework.teams.formAgent.starterPrompts.title")}</span>
        {assistant && (
          <span className={styles.autoToggle}>
            <label htmlFor={autoId}>{t("rework.teams.formAgent.starterPrompts.auto")}</label>
            <Switch
              id={autoId}
              size="small"
              checked={auto}
              onChange={(event) => onAutoChange(event.target.checked)}
              disabled={disabled}
            />
          </span>
        )}
        <span className={styles.spacer} />
        {assistant && !auto && (
          <Button
            color="primary"
            variant="outlined"
            size="small"
            icon={{ category: "outlined", type: "auto_awesome" }}
            onClick={onGenerate}
            disabled={disabled || !canGenerate}
          >
            {t("rework.teams.formAgent.starterPrompts.generate")}
          </Button>
        )}
        <Button
          data-starter-add
          color="primary"
          variant="filled"
          size="small"
          icon={{ category: "outlined", type: "add" }}
          onClick={() => setEditing({ index: value.length, draft: "" })}
          disabled={disabled || auto || cardCount >= MAX_STARTER_PROMPTS}
        >
          {t("rework.teams.formAgent.starterPrompts.add")}
        </Button>
      </div>
      {assistant && auto && cardCount === 0 && (
        <span className={styles.hint}>{t("rework.teams.formAgent.starterPrompts.autoHint")}</span>
      )}
      {cardCount > 0 && (
        <ul className={styles.list}>
          {value.map((prompt, index) =>
            editing?.index === index ? (
              renderEditor(index)
            ) : locked ? (
              // Automatic prompts are the assistant's: read only until the mode is turned off.
              <li key={index} className={`${styles.view} ${styles.locked}`}>
                <span className={styles.viewText}>{prompt}</span>
              </li>
            ) : (
              <li key={index}>
                <button
                  type="button"
                  data-starter-card={index}
                  className={styles.view}
                  onClick={() => setEditing({ index, draft: prompt })}
                  aria-label={t("rework.teams.formAgent.starterPrompts.edit", { prompt })}
                  disabled={disabled}
                >
                  <span className={styles.viewText}>{prompt}</span>
                  <span className={styles.viewIcon}>
                    <Icon category="outlined" type="edit" />
                  </span>
                </button>
              </li>
            ),
          )}
          {isNew && renderEditor(value.length)}
        </ul>
      )}
    </div>
  );
}
