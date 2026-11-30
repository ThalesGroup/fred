// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import Button from "@shared/atoms/Button/Button.tsx";
import { DeleteIconButton } from "@shared/atoms/DeleteIconButton/DeleteIconButton";
import TextInput from "@shared/atoms/TextInput/TextInput.tsx";
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import styles from "./StarterPromptsField.module.css";

/** Same limits as the Control Plane, which trims and drops blank entries. */
export const MAX_STARTER_PROMPTS = 3;
export const MAX_STARTER_PROMPT_CHARS = 120;

type StarterPromptsFieldProps = {
  value: string[];
  onChange: (value: string[]) => void;
  disabled?: boolean;
};

export function StarterPromptsField({ value, onChange, disabled }: StarterPromptsFieldProps) {
  const { t } = useTranslation();
  const inputs = useRef<(HTMLInputElement | null)[]>([]);
  const focusIndex = useRef<number | null>(null);

  // A new card takes focus so the author types right away.
  useEffect(() => {
    if (focusIndex.current === null) return;
    inputs.current[focusIndex.current]?.focus();
    focusIndex.current = null;
  }, [value.length]);

  const update = (index: number, text: string) => onChange(value.map((item, i) => (i === index ? text : item)));
  const remove = (index: number) => onChange(value.filter((_, i) => i !== index));
  const add = () => {
    focusIndex.current = value.length;
    onChange([...value, ""]);
  };

  return (
    <div className={styles.root}>
      <span className={styles.title}>{t("rework.teams.formAgent.starterPrompts.title")}</span>
      {value.length > 0 && (
        <ul className={styles.list}>
          {value.map((prompt, index) => (
            <li key={index} className={styles.card}>
              <div className={styles.field}>
                <TextInput
                  ref={(element) => {
                    inputs.current[index] = element;
                  }}
                  aria-label={t("rework.teams.formAgent.starterPrompts.itemLabel", { index: index + 1 })}
                  placeholder={t("rework.teams.formAgent.starterPrompts.placeholder")}
                  value={prompt}
                  maxLength={MAX_STARTER_PROMPT_CHARS}
                  onChange={(event) => update(index, event.target.value)}
                  disabled={disabled}
                />
              </div>
              <DeleteIconButton
                title={t("rework.teams.formAgent.starterPrompts.remove")}
                aria-label={t("rework.teams.formAgent.starterPrompts.remove")}
                onClick={() => remove(index)}
                disabled={disabled}
              />
            </li>
          ))}
        </ul>
      )}
      {value.length < MAX_STARTER_PROMPTS && (
        <Button
          className={styles.add}
          color="primary"
          variant="text"
          size="small"
          icon={{ category: "outlined", type: "add" }}
          onClick={add}
          disabled={disabled}
        >
          {t("rework.teams.formAgent.starterPrompts.add")}
        </Button>
      )}
    </div>
  );
}
