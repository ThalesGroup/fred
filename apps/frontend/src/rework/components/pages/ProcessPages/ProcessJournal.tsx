// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useTranslation } from "react-i18next";
import type { ProcessEventEntry } from "../../../../slices/controlPlane/controlPlaneOpenApi";
import styles from "./ProcessPages.module.css";

/** The project's process journal, newest first: what happened, on what, by whom, and the comment. */
export function ProcessJournal({
  entries,
  labels,
  personName,
}: {
  entries: ProcessEventEntry[];
  labels: Map<string, string>;
  personName: (subject: string) => string;
}) {
  const { t, i18n } = useTranslation();
  if (entries.length === 0) return null;
  const date = new Intl.DateTimeFormat(i18n.language, { dateStyle: "short", timeStyle: "short" });
  return (
    <section className={styles.journal} aria-labelledby="process-journal-title">
      <span id="process-journal-title" className={styles.journalTitle}>
        {t("rework.processes.journal.title")}
      </span>
      <ul className={styles.journalList}>
        {entries.map((entry) => (
          <li key={entry.id} className={styles.journalEntry}>
            <span>
              {t(`rework.processes.journal.kinds.${entry.kind}`, { defaultValue: entry.kind })}
              {entry.target && ` · ${labels.get(entry.target) ?? entry.target}`}
            </span>
            <span className={styles.journalMeta}>
              {personName(entry.actor)} · {date.format(new Date(entry.at))}
            </span>
            {entry.comment && <span className={styles.journalMeta}>« {entry.comment} »</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}
