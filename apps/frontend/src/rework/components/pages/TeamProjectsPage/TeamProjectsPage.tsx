// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useState } from "react";
import { useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import Button from "@shared/atoms/Button/Button";
import Select from "@shared/molecules/Select/Select";
import PageHeader from "@shared/molecules/PageHeader/PageHeader.tsx";
import PageEmptyState from "@shared/molecules/PageEmptyState/PageEmptyState.tsx";
import { useSpaceAccess } from "@core/hooks/useSpaceAccess";
import { useMySpacesQuery, useTeamProjectsQuery } from "../../../../slices/controlPlane/controlPlaneApiEnhancements";
import { sessionQueryArgs } from "../../../../slices/controlPlane/controlPlaneApi";
import SpaceCreationDialog from "../TeamSettingsPage/SpaceCreationDialog";
import ProjectRow from "./ProjectRow";
import type { ProjectCard } from "../../../../slices/controlPlane/controlPlaneOpenApi";
import styles from "./TeamProjectsPage.module.css";

type ProjectSort = "name" | "activity" | "created";

/** A new array: the list is RTK Query state, frozen in dev. Most recent first,
 *  untouched projects last for activity; the server's name order breaks ties. */
function sortProjects(projects: ProjectCard[], sort: ProjectSort): ProjectCard[] {
  if (sort === "name") return projects;
  const time = (project: ProjectCard) => {
    const value = sort === "activity" ? project.last_activity_at : project.created_at;
    return value ? Date.parse(value) : Number.NEGATIVE_INFINITY;
  };
  return [...projects].sort((a, b) => time(b) - time(a));
}

/** The person's projects of the team, then its other visible ones, as full-width rows: members
 *  open one, others join it when it is open.
 *  The team's direct Owner also creates projects here. */
export default function TeamProjectsPage() {
  const { teamId } = useParams();
  const { t } = useTranslation();
  const query = useTeamProjectsQuery(sessionQueryArgs({ id: teamId ?? "" }), {
    skip: !teamId,
    refetchOnMountOrArgChange: true,
  });
  const access = useSpaceAccess(teamId ?? "", "manage");
  const mySpaces = useMySpacesQuery().currentData;
  const [creating, setCreating] = useState(false);
  const [sort, setSort] = useState<ProjectSort>("created");
  // currentData never carries a previous team's answer; a refetch keeps the cards in place.
  const projects = query.isError ? undefined : query.currentData && sortProjects(query.currentData, sort);

  return (
    <div className={styles.page} data-shell-scroll="none">
      <PageHeader
        title={t("rework.teamProjects.title")}
        subtitle={t("rework.teamProjects.subtitle")}
        actions={
          <>
            {!!projects?.length && (
              <div className={styles.sortSelect}>
                <Select<ProjectSort>
                  size="xs"
                  compact
                  value={sort}
                  onChange={setSort}
                  ariaLabel={t("rework.teamProjects.sortLabel")}
                  valueTooltip={false}
                  options={[
                    { value: "created", key: "created", label: t("rework.teamProjects.sort.created") },
                    { value: "activity", key: "activity", label: t("rework.teamProjects.sort.activity") },
                    { value: "name", key: "name", label: t("rework.teamProjects.sort.name") },
                  ]}
                />
              </div>
            )}
            {access.offered && (
              <Button
                color="primary"
                variant="filled"
                size="small"
                icon={{ category: "outlined", type: "add" }}
                onClick={() => setCreating(true)}
              >
                {t("rework.create")}
              </Button>
            )}
          </>
        }
      />
      {query.isError ? (
        <span role="alert" className={styles.status}>
          {t("rework.manager.unavailable")}
        </span>
      ) : !projects ? (
        <span role="status" className={styles.status}>
          {t("common.loading")}
        </span>
      ) : projects.length === 0 ? (
        <PageEmptyState icon="assignment" message={t("rework.teamProjects.empty")} />
      ) : (
        <div className={styles.scroll}>
          {[
            { key: "mine", items: projects.filter((project) => project.is_member) },
            { key: "others", items: projects.filter((project) => !project.is_member) },
          ].map(
            ({ key, items }) =>
              items.length > 0 && (
                <section key={key} className={styles.section} aria-labelledby={`team-projects-${key}`}>
                  <h2 id={`team-projects-${key}`} className={styles.sectionTitle}>
                    {t(`rework.teamProjects.${key}`)}
                  </h2>
                  <ul className={styles.list}>
                    {items.map((project) => (
                      <li key={project.id}>
                        <ProjectRow
                          project={project}
                          roles={mySpaces?.find((space) => space.id === project.id)?.roles}
                          onJoined={() => void query.refetch()}
                        />
                      </li>
                    ))}
                  </ul>
                </section>
              ),
          )}
        </div>
      )}
      {creating && teamId && (
        <SpaceCreationDialog kind="project" parentId={teamId} onClose={() => setCreating(false)} />
      )}
    </div>
  );
}
