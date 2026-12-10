// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useState } from "react";
import { useTranslation } from "react-i18next";
import ButtonGroup from "@shared/atoms/ButtonGroup/ButtonGroup";
import StatusBadge from "@shared/atoms/StatusBadge/StatusBadge";
import type { ProcessSummary } from "../../../../slices/controlPlane/controlPlaneOpenApi";
import styles from "./ProcessList.module.css";

type ProcessFilter = "all" | "published" | "drafts";
const FILTERS: ProcessFilter[] = ["all", "published", "drafts"];
const matches = (process: ProcessSummary, filter: ProcessFilter) =>
  filter === "all" || (filter === "published") === (process.latest_version !== null);

/** The team's processes (E1): a filter, then one row per process; a row opens the editor. */
export function ProcessList({ processes, onOpen }: { processes: ProcessSummary[]; onOpen: (id: string) => void }) {
  const { t } = useTranslation();
  const [filter, setFilter] = useState<ProcessFilter>("all");
  const shown = processes.filter((process) => matches(process, filter));
  return (
    <div className={styles.list}>
      <ButtonGroup
        variant="radio"
        size="small"
        color="secondary"
        aria-label={t("rework.processes.list.filterLabel")}
        selectedIndex={FILTERS.indexOf(filter)}
        onSelectedIndexChange={(index) => setFilter(FILTERS[index])}
        items={FILTERS.map((item) => {
          const count = processes.filter((process) => matches(process, item)).length;
          return {
            label: t(`rework.processes.list.filters.${item}`),
            badge: { count, label: t(`rework.processes.list.filters.${item}`) + ` (${count})` },
          };
        })}
      />
      <section className={styles.section} aria-labelledby="team-processes-title">
        <h2 id="team-processes-title" className={styles.sectionTitle}>
          {t("rework.processes.list.teamSection")}
        </h2>
        <div className={styles.header} aria-hidden="true">
          <span>{t("rework.processes.list.columns.process")}</span>
          <span>{t("rework.processes.list.columns.structure")}</span>
          <span>{t("rework.processes.list.columns.version")}</span>
          <span>{t("rework.processes.list.columns.usedBy")}</span>
        </div>
        <ul className={styles.rows}>
          {shown.map((process) => (
            <li key={process.id}>
              <button type="button" className={styles.row} onClick={() => onOpen(process.id)}>
                <span className={styles.main}>
                  <span className={styles.name}>{process.name}</span>
                  {process.description && <span className={styles.description}>{process.description}</span>}
                </span>
                <span className={styles.cell}>
                  {t("rework.processes.list.structure", {
                    phases: t("rework.processes.count.phases", { count: process.phases_count }),
                    agents: t("rework.processes.count.agents", { count: process.agents_count }),
                  })}
                </span>
                <span className={styles.versions}>
                  {process.latest_version !== null && (
                    <span className={styles.cell}>
                      {t("rework.processes.list.published", { version: process.latest_version })}
                    </span>
                  )}
                  {(process.latest_version === null || process.draft_changed_since_publish) && (
                    <span className={styles.draft}>
                      {t("rework.processes.list.draft", { version: (process.latest_version ?? 0) + 1 })}
                    </span>
                  )}
                  {!process.draft_valid && <StatusBadge tone="warning" label={t("rework.processes.list.invalid")} />}
                </span>
                <span className={process.projects_count > 0 ? styles.cell : styles.draft}>
                  {process.latest_version === null
                    ? t("rework.processes.list.notPublished")
                    : process.projects_count > 0
                      ? t("rework.processes.count.projects", { count: process.projects_count })
                      : t("rework.processes.list.noProject")}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
