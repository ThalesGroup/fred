// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useTranslation } from "react-i18next";
import Icon from "@shared/atoms/Icon/Icon";
import type { ProcessDiagnostic } from "./processTypes";
import styles from "./ProcessChecksPanel.module.css";

/** "Vérifications": the server's errors then warnings; a line number moves the editor's cursor there. */
export function ProcessChecksPanel({
  diagnostics,
  onSelectLine,
}: {
  diagnostics: ProcessDiagnostic[];
  onSelectLine?: (line: number) => void;
}) {
  const { t } = useTranslation();
  const sorted = [...diagnostics].sort((a, b) =>
    a.severity === b.severity ? (a.line ?? 0) - (b.line ?? 0) : a.severity === "error" ? -1 : 1,
  );
  return (
    <section className={styles.panel} aria-label={t("rework.processes.checks.title")}>
      <span className={styles.title}>{t("rework.processes.checks.title")}</span>
      {sorted.length === 0 ? (
        <span className={styles.row}>
          <span className={`${styles.icon} ${styles.ok}`}>
            <Icon category="outlined" type="check_circle" />
          </span>
          {t("rework.processes.checks.none")}
        </span>
      ) : (
        <ul className={styles.list}>
          {sorted.map((diagnostic, index) => (
            <li key={`${diagnostic.path}-${diagnostic.rule}-${index}`} className={styles.row}>
              <span className={`${styles.icon} ${diagnostic.severity === "error" ? styles.error : styles.warning}`}>
                <Icon
                  category="outlined"
                  type={diagnostic.severity === "error" ? "error" : "warning"}
                  accessibleName={t(`rework.processes.checks.${diagnostic.severity}`)}
                />
              </span>
              <span className={styles.message}>
                {diagnostic.message}
                {diagnostic.suggestions && diagnostic.suggestions.length > 0 && (
                  <span className={styles.suggestions}>
                    {t("rework.processes.checks.suggestions", { values: diagnostic.suggestions.join(", ") })}
                  </span>
                )}
              </span>
              {diagnostic.line != null &&
                (onSelectLine ? (
                  <button type="button" className={styles.line} onClick={() => onSelectLine(diagnostic.line!)}>
                    {t("rework.processes.checks.line", { line: diagnostic.line })}
                  </button>
                ) : (
                  <span className={styles.line}>{t("rework.processes.checks.line", { line: diagnostic.line })}</span>
                ))}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
