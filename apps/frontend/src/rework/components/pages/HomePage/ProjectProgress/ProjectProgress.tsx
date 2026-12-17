// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import ProgressBar from "@shared/atoms/ProgressBar/ProgressBar";
import StatusBadge from "@shared/atoms/StatusBadge/StatusBadge";
import SpaceAvatar from "@shared/molecules/SpaceAvatar/SpaceAvatar";
import { relativeTime } from "@rework/features/tasks/taskLabels";
import type { ProjectProgress as HomeProjectProgress } from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import section from "../HomeSection.module.scss";
import styles from "./ProjectProgress.module.scss";

/** The person's projects that follow a process, each row opening its progress page. */
export default function ProjectProgress({
  projects,
  isLoading = false,
  isError = false,
}: {
  projects?: HomeProjectProgress[];
  isLoading?: boolean;
  isError?: boolean;
}) {
  const { t } = useTranslation();
  const title = t("rework.home.projects.title");
  const rows = (projects ?? []).slice(0, 5);
  return (
    <section className={section.card} aria-label={title}>
      <div className={section.head}>
        <h2 className={section.title}>{title}</h2>
      </div>
      {isError ? (
        <span role="alert" className={section.status}>
          {t("rework.home.projects.error")}
        </span>
      ) : isLoading ? (
        <span role="status" className={section.status}>
          {t("common.loading")}
        </span>
      ) : rows.length === 0 ? (
        <span className={section.status}>{t("rework.home.projects.empty")}</span>
      ) : (
        <ul className={styles.list}>
          {rows.map((project) => {
            const running = project.status === "running";
            const step =
              !running || project.phase_name == null
                ? t(`rework.home.projects.status.${project.status}`)
                : [
                    t("rework.home.projects.phase", {
                      index: project.phase_index,
                      count: project.phase_count,
                      name: project.phase_name,
                    }),
                    project.activity_name,
                  ]
                    .filter(Boolean)
                    .join(" · ");
            return (
              <li key={project.space_id}>
                <Link to={`/team/${project.space_id}/overview`} className={styles.row}>
                  <SpaceAvatar id={project.space_id} name={project.space_name} />
                  <span className={styles.main}>
                    <span className={styles.heading}>
                      <span className={styles.name}>{project.space_name}</span>
                      <span className={styles.process}>{project.process_name}</span>
                      <span className={styles.time}>{relativeTime(new Date(project.changed_at).getTime(), t)}</span>
                    </span>
                    <span className={styles.step}>{step}</span>
                    <ProgressBar
                      theme={project.status === "done" ? "success" : project.status === "no_go" ? "error" : "primary"}
                      current={project.progress}
                      max={1}
                      aria-label={t("rework.home.projects.progress", { name: project.space_name })}
                    />
                    {running && project.pending_checkpoint_name && (
                      <span className={styles.checkpoint}>
                        <StatusBadge
                          tone="warning"
                          label={t("rework.home.projects.checkpoint", { name: project.pending_checkpoint_name })}
                        />
                      </span>
                    )}
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
