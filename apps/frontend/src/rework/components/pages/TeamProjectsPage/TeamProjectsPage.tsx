// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useState } from "react";
import { useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import Button from "@shared/atoms/Button/Button";
import IconButton from "@shared/atoms/IconButton/IconButton";
import { ConfirmationDialog } from "@shared/molecules/ConfirmationDialog/ConfirmationDialog";
import { useToast } from "@shared/molecules/Toast/ToastProvider";
import { normalizeApiError } from "@core/errors/normalizeApiError";
import { useManagerPlatformAdmin } from "@core/hooks/useManagerPlatformAdmin";
import Select from "@shared/molecules/Select/Select";
import PageHeader from "@shared/molecules/PageHeader/PageHeader.tsx";
import PageEmptyState from "@shared/molecules/PageEmptyState/PageEmptyState.tsx";
import { useSpaceAccess } from "@core/hooks/useSpaceAccess";
import {
  useDeleteSpaceMutation,
  useMySpacesQuery,
  useTeamProjectsQuery,
  useUpdateTeamParametersMutation,
} from "../../../../slices/controlPlane/controlPlaneApiEnhancements";
import { sessionQueryArgs } from "../../../../slices/controlPlane/controlPlaneApi";
import SpaceCreationDialog from "../TeamSettingsPage/SpaceCreationDialog";
import SpaceNameForm from "@shared/organisms/TeamSettingsPanel/TeamSettingsParameters/SpaceNameForm";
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
  const memberships = useMySpacesQuery();
  const admin = useManagerPlatformAdmin();
  const { showSuccess } = useToast();
  const [renaming, setRenaming] = useState<ProjectCard | null>(null);
  const [rename, saving] = useUpdateTeamParametersMutation();
  const [deleteError, setDeleteError] = useState<string>();
  const [deleteSpace, deletion] = useDeleteSpaceMutation();
  const [deleting, setDeleting] = useState<ProjectCard | null>(null);
  const [creating, setCreating] = useState(false);
  const [sort, setSort] = useState<ProjectSort>("created");
  // currentData never carries a previous team's answer; a refetch keeps the cards in place.
  const projects = query.isError ? undefined : query.currentData && sortProjects(query.currentData, sort);

  const roles = (id: string) => memberships.currentData?.find((space) => space.id === id)?.roles;
  // Managing the parent team or platform does not grant project rename rights.
  const ownsProject = (id: string) => roles(id)?.includes("owner") === true;
  const mayDelete = (id: string) => access.offered || ownsProject(id) || admin.isAdmin;
  const canDelete = (id: string) =>
    !deletion.isLoading &&
    !query.isFetching &&
    access.settled &&
    (access.allowed || ownsProject(id) || (admin.isAdmin && !admin.isFetching));
  const current = projects?.find((project) => project.id === deleting?.id);
  const hasDocuments = (current?.document_count ?? 0) > 0;
  const canConfirm = current && current.name === deleting?.name && !hasDocuments && canDelete(current.id);
  const confirmDelete = async () => {
    if (!deleting || !canConfirm) return;
    try {
      await deleteSpace({ id: deleting.id }).unwrap();
      setDeleting(null);
      showSuccess({ summary: t("rework.teamProjects.deleted", { name: deleting.name }) });
    } catch (error) {
      const { status } = normalizeApiError(error);
      setDeleteError(t(status === 409 ? "rework.teamProjects.deleteConflict" : "rework.teamProjects.deleteFailed"));
    }
  };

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
                      <li key={project.id} className={styles.project}>
                        <ProjectRow project={project} roles={roles(project.id)} onJoined={() => void query.refetch()} />
                        {ownsProject(project.id) && (
                          <IconButton
                            variant="icon"
                            size="small"
                            color="on-surface-retreat"
                            icon={{ category: "outlined", type: "edit" }}
                            title={t("rework.projectParameters.name.save")}
                            aria-label={t("rework.teamProjects.rename", { name: project.name })}
                            disabled={!access.settled || query.isFetching || saving.isLoading}
                            onClick={() => setRenaming(project)}
                          />
                        )}
                        {mayDelete(project.id) && (
                          <IconButton
                            variant="icon"
                            size="small"
                            color="on-surface-retreat"
                            icon={{ category: "outlined", type: "delete" }}
                            title={t("rework.teamProjects.delete", { name: project.name })}
                            aria-label={t("rework.teamProjects.delete", { name: project.name })}
                            disabled={!canDelete(project.id)}
                            onClick={() => {
                              setDeleteError(undefined);
                              setDeleting(project);
                            }}
                          />
                        )}
                      </li>
                    ))}
                  </ul>
                </section>
              ),
          )}
        </div>
      )}
      {renaming && (
        <SpaceNameForm
          project
          name={renaming.name}
          busy={saving.isLoading}
          allowed={
            access.settled &&
            ownsProject(renaming.id) &&
            !query.isFetching &&
            !!projects?.some((p) => p.id === renaming.id && p.name === renaming.name)
          }
          onSave={(name) => rename({ id: renaming.id, teamParameters: { name } }).unwrap()}
          onClose={() => setRenaming(null)}
        />
      )}
      {deleting && (
        <ConfirmationDialog
          open
          title={t("rework.teamProjects.delete", { name: deleting.name })}
          message={t(hasDocuments ? "rework.teamProjects.deleteDocuments" : "rework.teamProjects.deleteMessage")}
          details={deleteError && <span role="alert">{deleteError}</span>}
          confirmLabel={t("common.delete")}
          cancelLabel={t("common.cancel")}
          criticalAction
          dismissible={false}
          confirmDisabled={!canConfirm}
          onConfirm={() => void confirmDelete()}
          onCancel={() => {
            if (!deletion.isLoading) setDeleting(null);
          }}
        />
      )}
      {creating && teamId && (
        <SpaceCreationDialog kind="project" parentId={teamId} onClose={() => setCreating(false)} />
      )}
    </div>
  );
}
