// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useTranslation } from "react-i18next";
import type { ProcessChange } from "./processTypes";
import styles from "./ProcessDialogs.module.css";

/** A titled list of changes: kind, what it targets, details and, for a change to confirm, its consequence. */
export function ProcessChangeList({ title, changes }: { title: string; changes: ProcessChange[] }) {
  const { t } = useTranslation();
  if (changes.length === 0) return null;
  return (
    <section className={styles.section} aria-label={title}>
      <span className={styles.kicker}>{title}</span>
      <ul className={styles.changes}>
        {changes.map((change, index) => (
          <li key={`${change.kind}-${change.target}-${index}`} className={styles.change}>
            <span className={styles.changeLine}>
              <span className={styles.changeKind}>
                {t(`rework.processes.changeKinds.${change.kind}`, { defaultValue: change.kind })}
              </span>
              <span>{change.target}</span>
              {change.detail && <span className={styles.muted}>{change.detail}</span>}
            </span>
            {change.consequence && <span className={styles.muted}>{change.consequence}</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}
