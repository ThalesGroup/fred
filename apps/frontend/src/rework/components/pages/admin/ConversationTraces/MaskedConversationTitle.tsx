// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useTranslation } from "react-i18next";
import styles from "./ConversationTraces.module.css";
import { TRACE_TRANSLATION_PREFIX } from "./traceControls";

const placeholderTitles = ["Velari monten", "Nerali vesta lomire", "Alven sorali nemorin", "Saveli norum talin vera"];

export function MaskedConversationTitle({ sessionId }: { sessionId: string }) {
  const { t } = useTranslation(undefined, { keyPrefix: TRACE_TRANSLATION_PREFIX });
  const label = t("maskedConversation");
  // Use the session ID to keep the synthetic title stable across views and refreshes.
  const placeholder = placeholderTitles[(sessionId.codePointAt(0) ?? 0) % placeholderTitles.length];

  return (
    <span className={styles.maskedTitle} title={label}>
      <span className={styles.visuallyHidden}>{label}</span>
      <span className={styles.maskedTitleText} aria-hidden="true">
        {placeholder}
      </span>
    </span>
  );
}
