// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useTranslation } from "react-i18next";
import styles from "./StarterPromptTiles.module.css";

type StarterPromptTilesProps = {
  prompts: string[] | undefined;
  /** Fills the composer; the user still reviews and sends the message. */
  onPick: (prompt: string) => void;
  disabled?: boolean;
};

/** The agent's starter prompts, shown under the composer of an empty conversation. */
export function StarterPromptTiles({ prompts, onPick, disabled }: StarterPromptTilesProps) {
  const { t } = useTranslation();
  if (!prompts?.length) return null;
  return (
    // The chat's initial composer stretches its children: the wrapper keeps the list's own width.
    <div>
      <ul className={styles.tiles} aria-label={t("chatbot.starterPrompts.ariaLabel")}>
        {prompts.map((prompt, index) => (
          <li key={index}>
            <button type="button" className={styles.tile} onClick={() => onPick(prompt)} disabled={disabled}>
              <span className={styles.label}>{t("chatbot.starterPrompts.label")}</span>
              <span className={styles.text}>{prompt}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
